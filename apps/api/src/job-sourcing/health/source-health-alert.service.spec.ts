import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { NOTIFICATION_TITLES } from '@crm/shared'
import type { DrizzleTx } from '../../database/types'
import type { NotificationsService } from '../../notifications/notifications.service'
import {
  ALERT_DEDUPE_PREFIX,
  alertsTodaySql,
  SourceHealthAlertService,
  sourceLockSql,
  stateBeforeSql,
  type AlertTransition,
} from './source-health-alert.service'

/**
 * Unit seam: what the service hands to `NotificationsService` (who, what, with or without email),
 * the order of its statements, and the statements themselves. The real enqueue / role / cap /
 * concurrency behaviour against Postgres is `source-health-alerts.integration.spec`.
 */
const EVENT_ID = '11111111-1111-4111-8111-111111111111'
const ADMIN_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ADMIN_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const dialect = new PgDialect()

function transition(over: Partial<AlertTransition> = {}): AlertTransition {
  return {
    eventId: EVENT_ID,
    at: new Date('2026-03-02T10:00:00.000Z'),
    sourceId: '22222222-2222-4222-8222-222222222222',
    sourceName: 'remotive_api',
    to: { state: 'FAILING', reason: null, failures: 2 },
    since: new Date('2026-03-02T08:00:00.000Z'),
    ...over,
  }
}

function harness(
  opts: {
    admins?: string[]
    /** The latest OTHER event of the source, as the log has it under the lock. */
    before?: {
      state: string
      reason?: string
      failures?: number
      near_cap?: boolean | string | null
    } | null
    /** Alerts this source already raised earlier the same Kyiv day, as the count query returns it. */
    alertsToday?: number | string
  } = {},
) {
  const admins = (opts.admins ?? [ADMIN_A, ADMIN_B]).map((id) => ({ id }))
  const before = opts.before === undefined ? { state: 'HEALTHY' } : opts.before
  const statements: string[] = []
  const execute = vi.fn(async (q: SQL) => {
    const text = dialect.sqlToQuery(q).sql
    statements.push(text)
    if (text.includes('pg_advisory_xact_lock')) return { rows: [] }
    if (text.trimStart().startsWith('SELECT e.to_state')) {
      return {
        rows:
          before === null
            ? []
            : [
                {
                  to_state: before.state,
                  reason_code: before.reason ?? null,
                  // Absent when undefined: the driver always sends the key, so both shapes must read as 0.
                  failures: before.failures,
                  near_cap: before.near_cap ?? null,
                },
              ],
      }
    }
    return { rows: [{ alerts: opts.alertsToday ?? 0 }] }
  })
  const where = vi.fn().mockResolvedValue(admins)
  const tx = { select: () => ({ from: () => ({ where }) }), execute } as unknown as DrizzleTx
  const createManyInTx = vi.fn().mockResolvedValue(undefined)
  const emitInTx = vi.fn(async (t: DrizzleTx, produce: (sp: DrizzleTx) => Promise<void>) =>
    produce(t),
  )
  const service = new SourceHealthAlertService({
    emitInTx,
    createManyInTx,
  } as unknown as NotificationsService)
  return { service, tx, createManyInTx, emitInTx, execute, statements }
}

const skipOf = (h: ReturnType<typeof harness>) => h.createManyInTx.mock.calls[0]![1][0].skipEmail

describe('SourceHealthAlertService.alertOnTransition', () => {
  it('enqueues one SOURCE_HEALTH_ALERT per admin with the entered state, an event dedupe key, and email on', async () => {
    const h = harness()
    await h.service.alertOnTransition(h.tx, transition())
    expect(h.createManyInTx).toHaveBeenCalledTimes(1)
    const [, inputs] = h.createManyInTx.mock.calls[0]!
    expect(inputs).toEqual(
      [ADMIN_A, ADMIN_B].map((userId) => ({
        userId,
        type: 'SOURCE_HEALTH_ALERT',
        title: NOTIFICATION_TITLES.SOURCE_HEALTH_ALERT,
        data: {
          sourceName: 'remotive_api',
          state: 'FAILING',
          reason: null,
          failures: null,
          since: null,
          // The send moment, the pass clock handed in as `at` (#1638: the email budget day).
          sentAt: '2026-03-02T10:00:00.000Z',
        },
        dedupeKey: `SOURCE_HEALTH_ALERT:${EVENT_ID}`,
        skipEmail: false,
      })),
    )
  })

  it('a CAPPED alert carries the failure count and when the failures began', async () => {
    const h = harness({ before: { state: 'FAILING' } })
    await h.service.alertOnTransition(
      h.tx,
      transition({
        to: { state: 'CAPPED', reason: null, failures: 5 },
        since: new Date('2026-03-01T22:15:00.000Z'),
      }),
    )
    expect(h.createManyInTx.mock.calls[0]![1][0].data).toEqual({
      sourceName: 'remotive_api',
      state: 'CAPPED',
      reason: null,
      failures: 5,
      since: '2026-03-01T22:15:00.000Z',
      sentAt: '2026-03-02T10:00:00.000Z',
    })
  })

  it('a CAPPED alert with no known first failing run says so with nulls, not a made-up date', async () => {
    const h = harness({ before: { state: 'FAILING' } })
    await h.service.alertOnTransition(
      h.tx,
      transition({ to: { state: 'CAPPED', reason: null, failures: 5 }, since: null }),
    )
    expect(h.createManyInTx.mock.calls[0]![1][0].data).toMatchObject({
      failures: 5,
      since: null,
    })
  })

  it('does nothing for a target that is not an alerting state, and takes no lock for it', async () => {
    const h = harness()
    await h.service.alertOnTransition(h.tx, transition({ to: { state: 'HEALTHY', reason: null } }))
    await h.service.alertOnTransition(
      h.tx,
      transition({ to: { state: 'SILENT', reason: 'NO_NEW_ITEMS' } }),
    )
    expect(h.emitInTx).not.toHaveBeenCalled()
    expect(h.execute).not.toHaveBeenCalled()
  })

  it('does nothing when the log says the source was ALREADY in that state (a racing duplicate or a reason change)', async () => {
    for (const before of [
      { state: 'FAILING', failures: 2 },
      { state: 'FAILING', reason: 'ACCESS_CHANGED', failures: 2 },
    ]) {
      const h = harness({ before })
      await h.service.alertOnTransition(h.tx, transition())
      expect(h.createManyInTx).not.toHaveBeenCalled()
    }
  })

  it('one failure is not an alert: nothing is locked, read or enqueued', async () => {
    const h = harness()
    await h.service.alertOnTransition(
      h.tx,
      transition({ to: { state: 'FAILING', reason: null, failures: 1 } }),
    )
    expect(h.emitInTx).not.toHaveBeenCalled()
    expect(h.execute).not.toHaveBeenCalled()
  })

  it('the second consecutive failure alerts once: a reason flip on the streak is the entry', async () => {
    const h = harness({ before: { state: 'FAILING', failures: 1 } })
    await h.service.alertOnTransition(
      h.tx,
      transition({
        to: { state: 'FAILING', reason: 'ACCESS_CHANGED', failures: 2 },
      }),
    )
    expect(h.createManyInTx).toHaveBeenCalledTimes(1)
    expect(h.createManyInTx.mock.calls[0]![1][0].data).toMatchObject({
      state: 'FAILING',
      reason: 'ACCESS_CHANGED',
    })
  })

  it('a racing duplicate of a DEGRADED/SCHEMA_DRIFT entry is recognised by its reason too', async () => {
    const dup = harness({ before: { state: 'DEGRADED', reason: 'SCHEMA_DRIFT' } })
    await dup.service.alertOnTransition(
      dup.tx,
      transition({ to: { state: 'DEGRADED', reason: 'SCHEMA_DRIFT' } }),
    )
    expect(dup.createManyInTx).not.toHaveBeenCalled()

    // From DEGRADED for another reason, entering schema drift IS an entry.
    const entry2 = harness({ before: { state: 'DEGRADED', reason: 'SLOW' } })
    await entry2.service.alertOnTransition(
      entry2.tx,
      transition({ to: { state: 'DEGRADED', reason: 'SCHEMA_DRIFT' } }),
    )
    expect(entry2.createManyInTx).toHaveBeenCalledTimes(1)
  })

  it('trusts the log under the lock, not the pass: a first-ever event into a bad state is an entry', async () => {
    const h = harness({ before: null })
    await h.service.alertOnTransition(h.tx, transition({ to: { state: 'EMPTY', reason: null } }))
    expect(h.createManyInTx.mock.calls[0]![1][0].data.state).toBe('EMPTY')
  })

  it('takes the per-source lock BEFORE it reads anything, then reads the state before, then the day', async () => {
    const h = harness()
    await h.service.alertOnTransition(h.tx, transition())
    expect(h.statements).toHaveLength(3)
    expect(h.statements[0]).toContain('pg_advisory_xact_lock')
    expect(h.statements[1]).toContain('LIMIT 1')
    expect(h.statements[2]).toContain('AS alerts')
    expect(h.emitInTx).toHaveBeenCalledTimes(1)
  })

  it('alerts DEGRADED only with SCHEMA_DRIFT, or PAYLOAD_GROWTH near the cap', async () => {
    const h = harness()
    await h.service.alertOnTransition(
      h.tx,
      transition({ to: { state: 'DEGRADED', reason: 'SCHEMA_DRIFT' } }),
    )
    expect(h.createManyInTx.mock.calls[0]![1][0].data.state).toBe('DEGRADED')

    const slow = harness()
    await slow.service.alertOnTransition(
      slow.tx,
      transition({ to: { state: 'DEGRADED', reason: 'SLOW' } }),
    )
    expect(slow.createManyInTx).not.toHaveBeenCalled()

    // Payload headroom (2026-12-12): growth below 75% of the cap is recorded, never alerted.
    const belowCap = harness()
    await belowCap.service.alertOnTransition(
      belowCap.tx,
      transition({ to: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: false } }),
    )
    expect(belowCap.createManyInTx).not.toHaveBeenCalled()
    expect(belowCap.emitInTx).not.toHaveBeenCalled()

    // sources-10: a page near its declared cap reaches the same channel as SCHEMA_DRIFT.
    const growth = harness()
    await growth.service.alertOnTransition(
      growth.tx,
      transition({ to: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true } }),
    )
    expect(growth.createManyInTx.mock.calls[0]![1][0].data.state).toBe('DEGRADED')
    // The reason rides in the data, so the text names a size signal, not a format change (N1).
    expect(growth.createManyInTx.mock.calls[0]![1][0].data.reason).toBe('PAYLOAD_GROWTH')
  })

  it('a racing duplicate of a near-cap PAYLOAD_GROWTH event reads nearCap from the log and sends nothing', async () => {
    const to = { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true }
    for (const near_cap of [true, 't']) {
      const dup = harness({ before: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', near_cap } })
      await dup.service.alertOnTransition(dup.tx, transition({ to }))
      expect(dup.createManyInTx).not.toHaveBeenCalled()
    }
    // A PAYLOAD_GROWTH event below the cap (or written before nearCap existed) is no alert yet.
    for (const near_cap of [false, null]) {
      const up = harness({ before: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', near_cap } })
      await up.service.alertOnTransition(up.tx, transition({ to }))
      expect(up.createManyInTx).toHaveBeenCalledTimes(1)
    }
  })

  it('with 2 alerts raised earlier today the 3rd still emails; with 3 it does not', async () => {
    const two = harness({ alertsToday: 2 })
    await two.service.alertOnTransition(two.tx, transition())
    expect(skipOf(two)).toBe(false)

    // The driver may hand a count over as text.
    const three = harness({ alertsToday: '3' })
    await three.service.alertOnTransition(three.tx, transition())
    expect(
      three.createManyInTx.mock.calls[0]![1].map((i: { skipEmail: boolean }) => i.skipEmail),
    ).toEqual([true, true])
  })

  it('a CAPPED alert with no count on its target says so with null, not undefined', async () => {
    const h = harness({ before: { state: 'FAILING' } })
    await h.service.alertOnTransition(
      h.tx,
      transition({ to: { state: 'CAPPED', reason: null }, since: null }),
    )
    expect(h.createManyInTx.mock.calls[0]![1][0].data.failures).toBeNull()
  })

  it('a FAILING before with no count is a streak start: the second failure is still the entry', async () => {
    const h = harness({ before: { state: 'FAILING' } })
    await h.service.alertOnTransition(h.tx, transition())
    expect(h.createManyInTx).toHaveBeenCalledTimes(1)
  })

  it('sends to no one when there is no active admin (the query already excludes archived users)', async () => {
    const h = harness({ admins: [] })
    await h.service.alertOnTransition(h.tx, transition())
    expect(h.createManyInTx.mock.calls[0]![1]).toEqual([])
  })
})

describe('the statements (pinned)', () => {
  const t = transition()

  it('lock: one advisory transaction lock per source', () => {
    const q = dialect.sqlToQuery(sourceLockSql(t.sourceId))
    expect(q.sql).toBe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))')
    expect(q.params).toEqual([t.sourceId])
  })

  it('state before: the latest OTHER TRANSITION of this source', () => {
    const q = dialect.sqlToQuery(stateBeforeSql(t))
    expect(q.params).toEqual([ALERT_DEDUPE_PREFIX, t.sourceId, t.eventId])
    for (const fragment of [
      "SELECT e.to_state, e.reason_code, (e.evidence->>'consecutiveFailures')::int AS failures,",
      "((e.evidence->>'nearCap')::boolean",
      'OR EXISTS (SELECT 1 FROM notifications n',
      "WHERE n.type = 'SOURCE_HEALTH_ALERT'",
      'AND n.dedupe_key = $1::text || e.id::text)) AS near_cap',
      'FROM job_source_health_events e',
      'e.source_id = $2',
      "e.kind = 'TRANSITION'",
      'e.id <> $3',
      'ORDER BY e.at DESC, e.id DESC LIMIT 1',
    ]) {
      expect(q.sql, fragment).toContain(fragment)
    }
  })

  it("alerts today: this source's other events whose alert notification was SENT that Kyiv day", () => {
    const q = dialect.sqlToQuery(alertsTodaySql(t))
    const k = 'Europe/Kyiv'
    expect(q.params).toEqual([
      ...[t.sourceId, t.eventId],
      ...[t.at, k, k],
      ALERT_DEDUPE_PREFIX,
      ...[t.at, k, k],
      ...[t.at, k, k],
    ])
    expect(ALERT_DEDUPE_PREFIX).toBe('SOURCE_HEALTH_ALERT:')
    for (const fragment of [
      'SELECT count(*)::int AS alerts FROM job_source_health_events e',
      'WHERE e.source_id = $1 AND e.id <> $2',
      'AND EXISTS (SELECT 1 FROM notifications n',
      "WHERE n.type = 'SOURCE_HEALTH_ALERT'",
      'AND n.dedupe_key = $6::text || e.id::text',
      // The send moment decides the day; a row without `sentAt` falls back to its event's time.
      // The scan stops at the end of that day: an alert is never sent before its event.
      "AND e.at < (date_trunc('day', $3::timestamptz AT TIME ZONE $4) AT TIME ZONE $5) + interval '1 day'",
      "AND coalesce((n.data->>'sentAt')::timestamptz, e.at) >= (date_trunc('day', $7::timestamptz AT TIME ZONE $8) AT TIME ZONE $9)",
      "AND coalesce((n.data->>'sentAt')::timestamptz, e.at) < (date_trunc('day', $10::timestamptz AT TIME ZONE $11) AT TIME ZONE $12) + interval '1 day')",
    ]) {
      expect(q.sql, fragment).toContain(fragment)
    }
  })
})
