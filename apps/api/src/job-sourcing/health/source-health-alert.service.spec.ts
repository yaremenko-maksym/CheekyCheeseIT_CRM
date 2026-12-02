import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { NOTIFICATION_TITLES } from '@crm/shared'
import type { DrizzleTx } from '../../database/types'
import type { NotificationsService } from '../../notifications/notifications.service'
import {
  earlierEventsTodaySql,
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
    failures: 2,
    since: new Date('2026-03-02T08:00:00.000Z'),
    ...over,
  }
}

interface Earlier {
  from: string | null
  /** The reason of the previous TRANSITION, as `LAG(reason_code)` gives it (R3-2). */
  fromReason?: string
  /** The failure count of the previous TRANSITION, as `LAG(evidence.consecutiveFailures)` gives it. */
  fromFailures?: number
  to: string
  reason?: string
  failures?: number
}

function harness(
  opts: {
    admins?: string[]
    /** The latest OTHER event of the source, as the log has it under the lock. */
    before?: { state: string; reason?: string; failures?: number } | null
    earlier?: Earlier[]
  } = {},
) {
  const admins = (opts.admins ?? [ADMIN_A, ADMIN_B]).map((id) => ({ id }))
  const before = opts.before === undefined ? { state: 'HEALTHY' } : opts.before
  const statements: string[] = []
  const execute = vi.fn(async (q: SQL) => {
    const text = dialect.sqlToQuery(q).sql
    statements.push(text)
    if (text.includes('pg_advisory_xact_lock')) return { rows: [] }
    if (text.trimStart().startsWith('SELECT to_state')) {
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
                },
              ],
      }
    }
    return {
      rows: (opts.earlier ?? []).map((e) => ({
        prev_state: e.from,
        prev_reason: e.fromReason ?? null,
        prev_failures: e.fromFailures,
        to_state: e.to,
        reason_code: e.reason ?? null,
        failures: e.failures,
      })),
    }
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

const entry: Earlier = { from: 'HEALTHY', to: 'FAILING', failures: 2 }
const recovery: Earlier = { from: 'FAILING', to: 'HEALTHY' }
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
        to: { state: 'CAPPED', reason: null },
        failures: 5,
        since: new Date('2026-03-01T22:15:00.000Z'),
      }),
    )
    expect(h.createManyInTx.mock.calls[0]![1][0].data).toEqual({
      sourceName: 'remotive_api',
      state: 'CAPPED',
      reason: null,
      failures: 5,
      since: '2026-03-01T22:15:00.000Z',
    })
  })

  it('a CAPPED alert with no known first failing run says so with nulls, not a made-up date', async () => {
    const h = harness({ before: { state: 'FAILING' } })
    await h.service.alertOnTransition(
      h.tx,
      transition({ to: { state: 'CAPPED', reason: null }, failures: 5, since: null }),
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
      transition({ to: { state: 'FAILING', reason: null, failures: 1 }, failures: 1 }),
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
        failures: 2,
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
    expect(h.statements[2]).toContain('prev_reason')
    expect(h.emitInTx).toHaveBeenCalledTimes(1)
  })

  it('alerts DEGRADED only with the SCHEMA_DRIFT or PAYLOAD_GROWTH reason', async () => {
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

    // sources-10: a page near its declared cap reaches the same channel as SCHEMA_DRIFT.
    const growth = harness()
    await growth.service.alertOnTransition(
      growth.tx,
      transition({ to: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH' } }),
    )
    expect(growth.createManyInTx.mock.calls[0]![1][0].data.state).toBe('DEGRADED')
    // The reason rides in the data, so the text names a size signal, not a format change (N1).
    expect(growth.createManyInTx.mock.calls[0]![1][0].data.reason).toBe('PAYLOAD_GROWTH')
  })

  it('with 2 alerting entries earlier today the 3rd still emails; with 3 it does not', async () => {
    const two = harness({ earlier: [entry, recovery, entry, recovery] })
    await two.service.alertOnTransition(two.tx, transition())
    expect(skipOf(two)).toBe(false)

    const three = harness({ earlier: [entry, recovery, entry, recovery, entry, recovery] })
    await three.service.alertOnTransition(three.tx, transition())
    expect(
      three.createManyInTx.mock.calls[0]![1].map((i: { skipEmail: boolean }) => i.skipEmail),
    ).toEqual([true, true])
  })

  it('counts only entries: events that were not alert entries never use up the budget', async () => {
    const h = harness({
      earlier: [
        { from: 'HEALTHY', to: 'SILENT' },
        { from: 'SILENT', to: 'HEALTHY' },
        { from: 'HEALTHY', to: 'SILENT' },
        { from: 'SILENT', to: 'HEALTHY' },
      ],
    })
    await h.service.alertOnTransition(h.tx, transition())
    expect(skipOf(h)).toBe(false)
  })

  it('a single failure never uses up the email budget: it is not an alert entry', async () => {
    const once = { from: 'HEALTHY', to: 'FAILING', failures: 1 }
    const h = harness({ earlier: [once, recovery, once, recovery, once, recovery] })
    await h.service.alertOnTransition(h.tx, transition())
    expect(skipOf(h)).toBe(false)
  })

  it('a count missing from the row reads as 0: a FAILING with no count is no entry and uses no budget', async () => {
    const noCount = { from: 'HEALTHY', to: 'FAILING' }
    const h = harness({ earlier: [noCount, recovery, noCount, recovery, noCount, recovery] })
    await h.service.alertOnTransition(h.tx, transition())
    expect(skipOf(h)).toBe(false)
  })

  it('a FAILING before with no count is a streak start: the second failure is still the entry', async () => {
    const h = harness({ before: { state: 'FAILING' } })
    await h.service.alertOnTransition(h.tx, transition())
    expect(h.createManyInTx).toHaveBeenCalledTimes(1)
  })

  it('a reason-only change inside one state is not an entry, so it never uses up the email budget', async () => {
    const reasonOnly = {
      from: 'FAILING',
      fromFailures: 2,
      to: 'FAILING',
      reason: 'ACCESS_CHANGED',
      failures: 2,
    }
    const h = harness({ earlier: [reasonOnly, reasonOnly, reasonOnly] })
    await h.service.alertOnTransition(h.tx, transition())
    expect(skipOf(h)).toBe(false)
  })

  it('DEGRADED counts toward the budget only with the SCHEMA_DRIFT reason', async () => {
    const drift = { from: 'HEALTHY', to: 'DEGRADED', reason: 'SCHEMA_DRIFT' }
    const recoveryD = { from: 'DEGRADED', to: 'HEALTHY' }
    const used = harness({
      earlier: [drift, recoveryD, drift, recoveryD, drift, recoveryD],
    })
    await used.service.alertOnTransition(used.tx, transition())
    expect(skipOf(used)).toBe(true)

    const slow = { from: 'HEALTHY', to: 'DEGRADED', reason: 'SLOW' }
    const unused = harness({ earlier: [slow, recoveryD, slow, recoveryD, slow, recoveryD] })
    await unused.service.alertOnTransition(unused.tx, transition())
    expect(skipOf(unused)).toBe(false)
  })

  it('a SCHEMA_DRIFT <-> PAYLOAD_GROWTH change counts as an entry, judged with the previous reason (R3-2)', async () => {
    const drift = { from: 'HEALTHY', to: 'DEGRADED', reason: 'SCHEMA_DRIFT' }
    const toGrowth = {
      from: 'DEGRADED',
      fromReason: 'SCHEMA_DRIFT',
      to: 'DEGRADED',
      reason: 'PAYLOAD_GROWTH',
    }
    const toDrift = {
      from: 'DEGRADED',
      fromReason: 'PAYLOAD_GROWTH',
      to: 'DEGRADED',
      reason: 'SCHEMA_DRIFT',
    }
    const used = harness({ earlier: [drift, toGrowth, toDrift] })
    await used.service.alertOnTransition(used.tx, transition())
    expect(skipOf(used)).toBe(true)

    // A non-alerting DEGRADED reason before it: the change into an alerting one is an entry.
    const fromSlow = {
      from: 'DEGRADED',
      fromReason: 'SLOW',
      to: 'DEGRADED',
      reason: 'SCHEMA_DRIFT',
    }
    const slowStart = harness({ earlier: [fromSlow, toGrowth, toDrift] })
    await slowStart.service.alertOnTransition(slowStart.tx, transition())
    expect(skipOf(slowStart)).toBe(true)

    // The same alerting reason again (a racing duplicate) is not an entry and leaves budget.
    const dup = {
      from: 'DEGRADED',
      fromReason: 'SCHEMA_DRIFT',
      to: 'DEGRADED',
      reason: 'SCHEMA_DRIFT',
    }
    const dupDay = harness({ earlier: [drift, dup, dup] })
    await dupDay.service.alertOnTransition(dupDay.tx, transition())
    expect(skipOf(dupDay)).toBe(false)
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
    expect(q.params).toEqual([t.sourceId, t.eventId])
    for (const fragment of [
      "SELECT to_state, reason_code, (evidence->>'consecutiveFailures')::int AS failures FROM job_source_health_events",
      'source_id = $1',
      "kind = 'TRANSITION'",
      'id <> $2',
      'ORDER BY at DESC, id DESC LIMIT 1',
    ]) {
      expect(q.sql, fragment).toContain(fragment)
    }
  })

  it('earlier today: bounded to the Kyiv day plus its one predecessor, this event excluded, each with the previous reason', () => {
    const q = dialect.sqlToQuery(earlierEventsTodaySql(t))
    const k = 'Europe/Kyiv'
    expect(q.params).toEqual([
      ...[t.sourceId, t.eventId, t.at],
      ...[t.sourceId, t.eventId, t.at, k, k],
      ...[t.at, k, k],
      ...[t.at, k, k],
    ])
    for (const fragment of [
      'SELECT prev_state, prev_reason, prev_failures, to_state, reason_code, failures FROM (',
      'LAG(to_state) OVER w AS prev_state, LAG(reason_code) OVER w AS prev_reason',
      "LAG((evidence->>'consecutiveFailures')::int) OVER w AS prev_failures",
      'FROM job_source_health_events',
      "WHERE source_id = $1 AND kind = 'TRANSITION' AND id <> $2 AND at <= $3",
      "WHERE source_id = $4 AND kind = 'TRANSITION' AND id <> $5 AND at < (date_trunc('day', $6::timestamptz AT TIME ZONE $7) AT TIME ZONE $8)",
      'ORDER BY at DESC, id DESC LIMIT 1),',
      "(date_trunc('day', $9::timestamptz AT TIME ZONE $10) AT TIME ZONE $11))",
      'WINDOW w AS (ORDER BY at, id)',
      "WHERE at >= (date_trunc('day', $12::timestamptz AT TIME ZONE $13) AT TIME ZONE $14)",
    ]) {
      expect(q.sql, fragment).toContain(fragment)
    }
  })
})
