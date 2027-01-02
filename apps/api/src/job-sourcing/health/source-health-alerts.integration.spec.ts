import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  openCrmAppSession,
  type CrmAppSession,
} from '../../database/__test-helpers__/crm-app-session'
import { jobSourceHealthEvents } from '../../database/schema'
import { NotificationsService } from '../../notifications/notifications.service'
import { makeTelemetryErrorsStub } from '../../telemetry/__test-helpers__/telemetry-errors-stub'
import { LedgerFixtures } from '../../test/ledger-fixtures'
import { untilBlocked } from '../../test/record-store-fixtures'
import { hasDatabaseUrl } from '../../test/require-real-db'
import { JobSourceHealthService } from './job-source-health.service'
import type { StateRef } from './health-alert-policy'
import { alertsTodaySql, SourceHealthAlertService } from './source-health-alert.service'

/**
 * Source-fetch-strategy U5a AC 1-4 against a REAL Postgres, as `crm_app`.
 *
 *  - AC 1: entering FAILING enqueues one notification (and one email) per ACTIVE ADMIN, none to any
 *    other role.
 *  - AC 2: staying FAILING across passes enqueues nothing more.
 *  - AC 3: the 4th alert of one source in one Kyiv day is in-app only (no 4th email), FAILING
 *    streak alerts included (raised on a pass that writes no event).
 *  - AC 4: a deactivated (archived) ADMIN receives nothing.
 * Plus: the cap is per KYIV day (events either side of Kyiv midnight), and two racing passes
 * produce one alert, not two (CR-M-1).
 *
 * AC 1, 2, 4 and the streak budget case drive the real detector pass. AC 3, the midnight case and the race drive the alert
 * service directly with events at FIXED instants, so no result depends on the wall clock.
 * NEVER crm_db; DATABASE_URL points at a scratch database, inline.
 */
const HEALTH_EVENTS_DDL_FILE = join(
  __dirname,
  '..',
  '..',
  '..',
  'drizzle',
  'manual',
  '2026-10-31_job_source_health_events.sql',
)

let session: CrmAppSession
let admin: Pool
let fx: LedgerFixtures
let health: JobSourceHealthService
let alerts: SourceHealthAlertService
/** Database clock at the start of this file: everything this file's alerts created is newer. */
let startedAt: Date
const userIds: string[] = []
const NOW = new Date('2026-02-01T12:00:00.000Z')

async function makeUser(role: string, archived = false): Promise<string> {
  const id = randomUUID()
  userIds.push(id)
  await admin.query(
    `INSERT INTO users (id, email, display_name, role, archived_at)
     VALUES ($1, $2, 'u5a-spec', $3::role, ${archived ? 'now()' : 'NULL'})`,
    [id, `u5a-${id}@example.invalid`, role],
  )
  return id
}

async function setFailures(sourceId: string, n: number): Promise<void> {
  await admin.query(`UPDATE job_sources SET consecutive_failures = $2 WHERE id = $1`, [sourceId, n])
}

interface AlertRow {
  user_id: string
  role: string
  archived: boolean
  email_rows: number
}

/** Every SOURCE_HEALTH_ALERT notification of one source, oldest first, with the email-row count. */
async function alertsFor(manifestId: string): Promise<AlertRow[]> {
  const { rows } = await admin.query<AlertRow>(
    `SELECT n.user_id, u.role::text AS role, (u.archived_at IS NOT NULL) AS archived,
            (SELECT count(*)::int FROM notification_emails e WHERE e.notification_id = n.id) AS email_rows
       FROM notifications n JOIN users u ON u.id = n.user_id
      WHERE n.type = 'SOURCE_HEALTH_ALERT' AND n.data->>'sourceName' = $1
      ORDER BY n.created_at, n.id`,
    [manifestId],
  )
  return rows
}

function plusMinutes(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString()
}

/**
 * One transition at a FIXED instant, written and alerted in one transaction, as the pass does.
 * `failures` is the `evidence.consecutiveFailures` the event carries; by default a fired FAILING is
 * the second consecutive failure (the alert threshold) and any other state follows a success (0).
 */
async function fire(
  sourceId: string,
  sourceName: string,
  at: string,
  fromState: string | null,
  toState: string,
  reason: string | null = null,
  failures = toState === 'FAILING' ? 2 : 0,
  hold?: () => Promise<void>,
  // Only near-cap PAYLOAD_GROWTH alerts; by default this suite's growth events are the near-cap kind.
  nearCap = reason === 'PAYLOAD_GROWTH',
): Promise<void> {
  await session.databaseService.db.transaction(async (tx) => {
    const [event] = await tx
      .insert(jobSourceHealthEvents)
      .values({
        sourceId,
        kind: 'TRANSITION',
        fromState,
        toState,
        reasonCode: reason,
        evidence: { consecutiveFailures: failures, nearCap },
        at: new Date(at),
      } as typeof jobSourceHealthEvents.$inferInsert)
      .returning({ id: jobSourceHealthEvents.id, at: jobSourceHealthEvents.at })
    await alerts.alertOnTransition(tx, {
      eventId: event!.id,
      at: event!.at,
      sourceId,
      sourceName,
      to: { state: toState, reason, failures, nearCap },
      since: null,
    })
    if (hold !== undefined) await hold()
  })
}

describe.skipIf(!hasDatabaseUrl())('U5a ADMIN alerts on health transitions', () => {
  let activeAdminA: string
  let activeAdminB: string
  let archivedAdmin: string
  let senior: string
  let hr: string
  // manager-role plan PR 2: an active MANAGER is not an operational-data recipient (`activeAdminIds`)
  let manager: string

  beforeAll(async () => {
    session = await openCrmAppSession()
    admin = session.admin
    const { rows } = await admin.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
    await admin.query('BEGIN')
    await admin.query(readFileSync(HEALTH_EVENTS_DDL_FILE, 'utf8'))
    await admin.query('COMMIT')
    startedAt = (await admin.query(`SELECT clock_timestamp() AS t`)).rows[0].t as Date
    fx = new LedgerFixtures(admin, `u5a${Date.now().toString(36)}`)
    const notifications = new NotificationsService(
      session.databaseService,
      makeTelemetryErrorsStub() as never,
    )
    alerts = new SourceHealthAlertService(notifications)
    health = new JobSourceHealthService(session.databaseService, alerts)
    activeAdminA = await makeUser('ADMIN')
    activeAdminB = await makeUser('ADMIN')
    archivedAdmin = await makeUser('ADMIN', true)
    senior = await makeUser('SENIOR')
    hr = await makeUser('HR')
    manager = await makeUser('MANAGER')
  }, 120_000)

  afterAll(async () => {
    if (session === undefined) return
    try {
      await admin
        .query(
          `ALTER TABLE job_source_health_events DISABLE TRIGGER trg_job_source_health_events_append_only`,
        )
        .catch(() => undefined)
      for (const id of fx?.sourceIds ?? []) {
        await admin.query(`DELETE FROM job_source_health_events WHERE source_id = $1`, [id])
      }
      // The detector pass and the alerts reach EVERY active admin of a shared database, seeded ones
      // included, and a seeded admin outlives this file. Remove what this file created (the email
      // rows cascade), or later specs (the email drain) find a pile of due QUEUED rows.
      await admin.query(
        `DELETE FROM notifications WHERE type = 'SOURCE_HEALTH_ALERT' AND created_at >= $1`,
        [startedAt],
      )
      // notifications and notification_emails of the users made here cascade with them.
      for (const id of userIds) await admin.query(`DELETE FROM users WHERE id = $1`, [id])
      await fx?.cleanup()
    } finally {
      await session.close()
    }
  })

  it('a single failure is no alert: FAILING is recorded, nobody is notified', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const manifestId = await fx.manifestIdOf(sourceId)
    await setFailures(sourceId, 1)

    await health.runDetectorPass(NOW)

    expect(await alertsFor(manifestId)).toHaveLength(0)
  })

  it('AC 1 + 4: the second consecutive failure alerts every ACTIVE admin once, with one email each, and nobody else', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const manifestId = await fx.manifestIdOf(sourceId)
    await setFailures(sourceId, 1)
    await health.runDetectorPass(NOW)
    await setFailures(sourceId, 2)

    await health.runDetectorPass(NOW)

    const rows = await alertsFor(manifestId)
    const recipients = rows.map((r) => r.user_id)
    expect(recipients).toEqual(expect.arrayContaining([activeAdminA, activeAdminB]))
    // Exactly one notification per recipient, and every recipient is an active ADMIN.
    expect(new Set(recipients).size).toBe(recipients.length)
    expect(rows.every((r) => r.role === 'ADMIN' && !r.archived)).toBe(true)
    expect(recipients).not.toContain(archivedAdmin)
    expect(recipients).not.toContain(senior)
    expect(recipients).not.toContain(hr)
    expect(recipients).not.toContain(manager)
    expect(rows.every((r) => r.email_rows === 1)).toBe(true)
  })

  it('AC 2: staying FAILING at the threshold across passes enqueues nothing more', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const manifestId = await fx.manifestIdOf(sourceId)
    await setFailures(sourceId, 1)
    await health.runDetectorPass(NOW)
    await setFailures(sourceId, 2)
    await health.runDetectorPass(NOW)
    const afterStreak = (await alertsFor(manifestId)).length
    expect(afterStreak).toBeGreaterThanOrEqual(2)

    // Still FAILING at count 2 (3 would be CAPPED, a different state with its own alert).
    // Repeat passes write no event and hit the same dedupe key: the row count stays flat.
    await health.runDetectorPass(NOW)
    await health.runDetectorPass(NOW)

    expect(await alertsFor(manifestId)).toHaveLength(afterStreak)
  })

  it('a new alert follows recovery plus a new breakage; one transient failure stays silent', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const manifestId = await fx.manifestIdOf(sourceId)
    await setFailures(sourceId, 1)
    await health.runDetectorPass(NOW)
    await setFailures(sourceId, 2)
    await health.runDetectorPass(NOW)
    const first = (await alertsFor(manifestId)).length
    expect(first).toBeGreaterThanOrEqual(2)

    await setFailures(sourceId, 0)
    await health.runDetectorPass(NOW) // recovery: HEALTHY, no alert
    expect(await alertsFor(manifestId)).toHaveLength(first)

    await setFailures(sourceId, 1)
    await health.runDetectorPass(NOW) // one transient failure: FAILING recorded, no alert
    expect(await alertsFor(manifestId)).toHaveLength(first)

    await setFailures(sourceId, 2)
    await health.runDetectorPass(NOW) // second consecutive failure: a new alert
    expect(await alertsFor(manifestId)).toHaveLength(first * 2)
  })

  it('AC 3 with the real pass: the 4th FAILING streak alert of a Kyiv day is in-app only', async () => {
    // Each cycle is fail (FAILING event, count 1, no alert), fail (streak alert keyed on that event,
    // no new event), recover. The events take the database clock, so the four cycles fall on one Kyiv
    // day unless the run straddles Kyiv midnight (milliseconds wide).
    // The pass takes the wall clock too: a streak alert is budgeted on the pass day, as in production.
    const now = new Date()
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const manifestId = await fx.manifestIdOf(sourceId)
    const emailsPerCycle: number[][] = []
    for (let cycle = 0; cycle < 4; cycle++) {
      const before = (await alertsFor(manifestId)).length
      await setFailures(sourceId, 1)
      await health.runDetectorPass(now)
      await setFailures(sourceId, 2)
      await health.runDetectorPass(now)
      await setFailures(sourceId, 0)
      await health.runDetectorPass(now)
      const raised = (await alertsFor(manifestId)).slice(before)
      expect(raised.length).toBeGreaterThanOrEqual(2)
      emailsPerCycle.push(raised.map((r) => r.email_rows))
    }
    const { rows } = await admin.query<{ failures: number }>(
      `SELECT (evidence->>'consecutiveFailures')::int AS failures FROM job_source_health_events
        WHERE source_id = $1 AND to_state = 'FAILING' ORDER BY at, id`,
      [sourceId],
    )
    // The pass wrote each FAILING event at the first failure, so the alert is the streak branch's.
    expect(rows.map((r) => r.failures)).toEqual([1, 1, 1, 1])
    expect(
      emailsPerCycle
        .slice(0, 3)
        .flat()
        .every((n) => n === 1),
    ).toBe(true)
    expect(emailsPerCycle[3]!.every((n) => n === 0)).toBe(true)
  })

  it('AC 3: the 4th alerting entry of one source in one Kyiv day is in-app only (fixed clock)', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const name = await fx.manifestIdOf(sourceId)
    // 10:00 to 11:00 on 10 March 2026 in Kyiv (UTC+2): one Kyiv day.
    for (const entryAt of [
      '2026-03-10T08:00:00Z',
      '2026-03-10T08:20:00Z',
      '2026-03-10T08:40:00Z',
      '2026-03-10T09:00:00Z',
    ]) {
      await fire(sourceId, name, entryAt, 'HEALTHY', 'FAILING')
      // The recovery is always 10 minutes after its entry: no two events ever share an instant.
      await fire(sourceId, name, plusMinutes(entryAt, 10), 'FAILING', 'HEALTHY')
    }
    const rows = await alertsFor(name)
    for (const adminId of [activeAdminA, activeAdminB]) {
      const mine = rows.filter((r) => r.user_id === adminId)
      expect(mine.map((r) => r.email_rows)).toEqual([1, 1, 1, 0])
    }
  })

  it('the cap is per KYIV day: the 4th entry before Kyiv midnight is in-app only, the first after it emails', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const name = await fx.manifestIdOf(sourceId)
    // Kyiv midnight between 9 and 10 March 2026 is 2026-03-09T22:00:00Z (UTC+2).
    const entries = [
      '2026-03-09T20:00:00Z',
      '2026-03-09T20:20:00Z',
      '2026-03-09T20:40:00Z',
      '2026-03-09T21:50:00Z', // 4th of the Kyiv day of the 9th, 23:50 local
      '2026-03-09T22:10:00Z', // first of the Kyiv day of the 10th, 00:10 local
    ]
    for (const at of entries) {
      await fire(sourceId, name, at, 'HEALTHY', 'FAILING')
      await fire(sourceId, name, plusMinutes(at, 5), 'FAILING', 'HEALTHY')
    }
    const mine = (await alertsFor(name)).filter((r) => r.user_id === activeAdminA)
    expect(mine.map((r) => r.email_rows)).toEqual([1, 1, 1, 0, 1])
  })

  it('a SCHEMA_DRIFT <-> PAYLOAD_GROWTH day: each change alerts, duplicates do not, and the budget counts what was sent (R3-1, R3-2)', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const name = await fx.manifestIdOf(sourceId)
    const [D, DRIFT, GROWTH] = ['DEGRADED', 'SCHEMA_DRIFT', 'PAYLOAD_GROWTH'] as const
    // Kyiv midnight between 9 and 10 March 2026 is 2026-03-09T22:00:00Z (UTC+2).
    await fire(sourceId, name, '2026-03-09T21:50:00Z', 'HEALTHY', D, GROWTH) // 9th: entry
    // 10th. A racing duplicate first: its predecessor is the event before midnight, so it is no
    // entry and must not use up the budget of the 10th.
    await fire(sourceId, name, '2026-03-09T22:05:00Z', D, D, GROWTH)
    await fire(sourceId, name, '2026-03-09T22:10:00Z', D, D, DRIFT) // entry 1 of the 10th
    await fire(sourceId, name, '2026-03-09T22:15:00Z', D, D, DRIFT) // duplicate, no entry
    await fire(sourceId, name, '2026-03-09T22:20:00Z', D, D, GROWTH) // entry 2
    await fire(sourceId, name, '2026-03-09T22:30:00Z', D, D, DRIFT) // entry 3
    await fire(sourceId, name, '2026-03-09T22:40:00Z', D, D, GROWTH) // entry 4: in-app only

    const mine = (await alertsFor(name)).filter((r) => r.user_id === activeAdminA)
    expect(mine.map((r) => r.email_rows)).toEqual([1, 1, 1, 1, 0])
  })

  it('median-only PAYLOAD_GROWTH (below 75% of the cap) alerts nobody; a later near-cap entry does', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const name = await fx.manifestIdOf(sourceId)
    const [D, GROWTH] = ['DEGRADED', 'PAYLOAD_GROWTH'] as const
    // Growth over the 14-day median only: recorded, no notification.
    await fire(sourceId, name, '2026-03-10T08:00:00Z', 'HEALTHY', D, GROWTH, 0, undefined, false)
    expect(await alertsFor(name)).toHaveLength(0)
    // A near-cap PAYLOAD_GROWTH after it: the predecessor neither entered near the cap nor alerted,
    // so this one is the entry and alerts.
    await fire(sourceId, name, '2026-03-10T09:00:00Z', D, D, GROWTH, 0, undefined, true)
    expect((await alertsFor(name)).filter((r) => r.user_id === activeAdminA)).toHaveLength(1)
  })

  it('two racing passes on one source produce ONE alert, not two (CR-M-1)', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const name = await fx.manifestIdOf(sourceId)

    let firstHasAlerted: () => void = () => undefined
    const alerted = new Promise<void>((resolve) => (firstHasAlerted = resolve))
    let release: () => void = () => undefined
    const released = new Promise<void>((resolve) => (release = resolve))

    // Pass A writes its event, alerts, and holds its transaction open.
    const a = fire(
      sourceId,
      name,
      '2026-03-11T10:00:00Z',
      'HEALTHY',
      'FAILING',
      null,
      2,
      async () => {
        firstHasAlerted()
        await released
      },
    )
    await alerted
    // Pass B wrote the SAME transition from the same stale previous state; its alert must wait for
    // A's lock, then find A's event as its predecessor.
    const b = fire(sourceId, name, '2026-03-11T10:00:01Z', 'HEALTHY', 'FAILING')
    try {
      await untilBlocked(admin)
    } finally {
      // A's transaction ends only after this, so a failed wait must not skip it.
      release()
      await Promise.allSettled([a, b])
    }
    await Promise.all([a, b])

    const rows = await alertsFor(name)
    for (const adminId of [activeAdminA, activeAdminB]) {
      const mine = rows.filter((r) => r.user_id === adminId)
      expect(mine).toHaveLength(1)
      expect(mine[0]!.email_rows).toBe(1)
    }
  })

  it('CR-M-2 (#1638): after the repeat pass alerts on PAYLOAD_GROWTH event A, a duplicate near-cap event B alerts nobody', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const name = await fx.manifestIdOf(sourceId)
    const [D, GROWTH] = ['DEGRADED', 'PAYLOAD_GROWTH'] as const
    // Event A enters by median growth only: recorded, no alert.
    await fire(sourceId, name, '2026-03-12T08:00:00Z', 'HEALTHY', D, GROWTH, 0, undefined, false)
    const eventA = await latestEventId(sourceId)
    expect(await alertsFor(name)).toHaveLength(0)
    // The repeat pass finds the source near its cap now: it alerts, keyed on A (no new event).
    await alertOnEvent(sourceId, name, eventA, '2026-03-12T09:00:00Z', {
      state: D,
      reason: GROWTH,
      nearCap: true,
    })
    expect((await alertsFor(name)).filter((r) => r.user_id === activeAdminA)).toHaveLength(1)
    // A racing pass wrote duplicate event B from the stale state: A already alerted near-cap.
    await fire(sourceId, name, '2026-03-12T09:00:01Z', D, D, GROWTH, 0, undefined, true)
    const eventB = await latestEventId(sourceId)
    expect(eventB).not.toBe(eventA)
    const { rows } = await admin.query<{ dedupe_key: string }>(
      `SELECT DISTINCT dedupe_key FROM notifications
        WHERE type = 'SOURCE_HEALTH_ALERT' AND data->>'sourceName' = $1`,
      [name],
    )
    expect(rows.map((r) => r.dedupe_key)).toEqual([`SOURCE_HEALTH_ALERT:${eventA}`])
  })

  it('#1638: an alert sent today for a yesterday event counts against TODAY (two alerts sent on day N = 2)', async () => {
    const sourceId = await fx.source({ type: 'REMOTIVE_API', hostKey: null })
    const name = await fx.manifestIdOf(sourceId)
    // Day N-1 (Kyiv, UTC+2): the first failure writes FAILING at count 1, no alert.
    await fire(sourceId, name, '2026-03-13T10:00:00Z', 'HEALTHY', 'FAILING', null, 1)
    const yesterday = await latestEventId(sourceId)
    expect(await alertsFor(name)).toHaveLength(0)
    // Day N: the second failure's streak alert, keyed on the day N-1 event, sent on day N.
    const dayN = '2026-03-14T08:00:00Z'
    await alertOnEvent(sourceId, name, yesterday, dayN, {
      state: 'FAILING',
      reason: null,
      failures: 2,
    })
    // Then recovery and a new FAILING entry, both on day N: the second alert of day N.
    await fire(sourceId, name, plusMinutes(dayN, 10), 'FAILING', 'HEALTHY')
    await fire(sourceId, name, plusMinutes(dayN, 20), 'HEALTHY', 'FAILING')
    expect((await alertsFor(name)).filter((r) => r.user_id === activeAdminA)).toHaveLength(2)
    const { rows } = await admin.query<{ sent_at: string }>(
      `SELECT DISTINCT data->>'sentAt' AS sent_at FROM notifications
        WHERE type = 'SOURCE_HEALTH_ALERT' AND dedupe_key = $1`,
      [`SOURCE_HEALTH_ALERT:${yesterday}`],
    )
    expect(rows.map((r) => r.sent_at)).toEqual([new Date(dayN).toISOString()])
    const counted = await session.databaseService.db.execute(
      alertsTodaySql({
        eventId: randomUUID(),
        at: new Date(plusMinutes(dayN, 30)),
        sourceId,
        sourceName: name,
        to: { state: 'FAILING', reason: null },
        since: null,
      }),
    )
    expect(Number(counted.rows[0]!['alerts'])).toBe(2)
    // Day N-1 counts none of them: its own event carries an alert sent on day N, and the day N
    // events are after the end of day N-1 (the scan stops there).
    const dayBefore = await session.databaseService.db.execute(
      alertsTodaySql({
        eventId: randomUUID(),
        at: new Date('2026-03-13T20:00:00Z'),
        sourceId,
        sourceName: name,
        to: { state: 'FAILING', reason: null },
        since: null,
      }),
    )
    expect(Number(dayBefore.rows[0]!['alerts'])).toBe(0)
  })
})

async function latestEventId(sourceId: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT id FROM job_source_health_events WHERE source_id = $1 ORDER BY at DESC, id DESC LIMIT 1`,
    [sourceId],
  )
  return rows[0]!.id
}

/** An alert raised on a pass that writes no event (streak / repeat near-cap), keyed on `eventId`. */
async function alertOnEvent(
  sourceId: string,
  sourceName: string,
  eventId: string,
  at: string,
  to: StateRef,
): Promise<void> {
  await session.databaseService.db.transaction((tx) =>
    alerts.alertOnTransition(tx, {
      eventId,
      at: new Date(at),
      sourceId,
      sourceName,
      to,
      since: null,
    }),
  )
}
