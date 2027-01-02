import { HttpException, HttpStatus, Logger } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../../database/database.service'
import { classifyHealth } from './classify-health'
import { JobSourceHealthService } from './job-source-health.service'
import type { SourceHealthAlertService } from './source-health-alert.service'

vi.mock('./classify-health', () => ({ classifyHealth: vi.fn() }))

/**
 * Unit seam for the FAILING streak branch of `runDetectorPass`: an unchanged state writes no event,
 * and the second consecutive failure alerts keyed on the FAILING event already in the log. The
 * classifier is stubbed (its rules are `classify-health.spec`); the real pass against Postgres is
 * `source-health-alerts.integration.spec`, which the mutation gate cannot run.
 */
const SOURCE_ID = '22222222-2222-4222-8222-222222222222'
const SECOND_SOURCE_ID = '44444444-4444-4444-8444-444444444444'
const EVENT_ID = '11111111-1111-4111-8111-111111111111'
const EVENT_AT = new Date('2026-03-10T08:00:00.000Z')
const NOW = new Date('2026-03-10T09:00:00.000Z')
const NEW_EVENT_ID = '33333333-3333-4333-8333-333333333333'
const NEW_EVENT_AT = new Date('2026-03-10T09:00:01.000Z')

/** A drizzle-like query: every builder call returns itself, awaiting it yields `rows`. */
function query(rows: unknown[]): unknown {
  const q: Record<string, unknown> = {}
  for (const m of ['from', 'where', 'orderBy']) q[m] = () => q
  q['then'] = (resolve: (v: unknown[]) => unknown) => resolve(rows)
  return q
}

function harness(opts: {
  failures: number
  verdict: { state: string; reasonCode: string | null }
  latest?: { toState: string; reasonCode: string | null } | null
  withAlerts?: boolean
  manifestId?: string | null
  type?: string
  lastErrorCode?: string | null
  runs?: unknown[]
  /** A second source after the first, with no event in the log yet. */
  second?: boolean
}) {
  vi.mocked(classifyHealth).mockReturnValue(opts.verdict as never)
  const source = {
    id: SOURCE_ID,
    type: opts.type ?? 'REMOTIVE_API',
    adminState: 'ACTIVE',
    readiness: 'READY',
    consecutiveFailures: opts.failures,
    hostKey: null,
    manifestId: opts.manifestId === undefined ? 'remotive_api' : opts.manifestId,
    lastErrorCode: opts.lastErrorCode ?? null,
  }
  const latest = opts.latest === undefined ? { toState: 'FAILING', reasonCode: null } : opts.latest
  const selects = [
    opts.second ? [source, { ...source, id: SECOND_SOURCE_ID }] : [source],
    (opts.runs ?? []).map((r) => ({ sourceId: SOURCE_ID, ...(r as object) })),
  ]
  const values = vi.fn((_row: Record<string, unknown>) => ({
    returning: async () => [{ id: NEW_EVENT_ID, at: NEW_EVENT_AT }],
  }))
  const insert = vi.fn(() => ({ values }))
  const tx = { insert }
  const db = {
    select: () => query(selects.shift() ?? []),
    selectDistinctOn: () =>
      query(
        latest === null
          ? []
          : [{ sourceId: SOURCE_ID, eventId: EVENT_ID, at: EVENT_AT, ...latest }],
      ),
    transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
  }
  const alertOnTransition = vi.fn().mockResolvedValue(undefined)
  const alerts = { alertOnTransition } as unknown as SourceHealthAlertService
  const service = new JobSourceHealthService(
    { db } as unknown as DatabaseService,
    opts.withAlerts === false ? undefined : alerts,
  )
  return { service, alertOnTransition, db, insert, values, tx }
}

describe('JobSourceHealthService.runDetectorPass — the FAILING streak branch', () => {
  beforeEach(() => vi.mocked(classifyHealth).mockReset())

  it('the 2nd consecutive failure in an unchanged FAILING state raises one alert keyed on the existing FAILING event', async () => {
    const h = harness({ failures: 2, verdict: { state: 'FAILING', reasonCode: null } })

    const result = await h.service.runDetectorPass(NOW)

    expect(result).toEqual({ sources: 1, eventsWritten: 0 })
    expect(h.insert).not.toHaveBeenCalled()
    expect(h.alertOnTransition).toHaveBeenCalledTimes(1)
    expect(h.alertOnTransition).toHaveBeenCalledWith(h.tx, {
      eventId: EVENT_ID,
      // budgeted on the pass's day, not the FAILING event's (EVENT_AT); deduped by the event id
      at: NOW,
      sourceId: SOURCE_ID,
      sourceName: 'remotive_api',
      to: { state: 'FAILING', reason: null, failures: 2, nearCap: false },
      since: null,
    })
  })

  // The alert's notification may be the victim of a deadlock (`emitInTx` lets it out).
  it.each([
    ['a repeat alert', 'FAILING', 0],
    ['an event with its alert', 'HEALTHY', 1],
  ])('%s runs again after a deadlock', async (_name, toState, eventsWritten) => {
    const h = harness({
      failures: 2,
      verdict: { state: 'FAILING', reasonCode: null },
      latest: { toState, reasonCode: null },
    })
    h.db.transaction.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '40P01' }))

    await expect(h.service.runDetectorPass(NOW)).resolves.toEqual({ sources: 1, eventsWritten })
    expect(h.db.transaction).toHaveBeenCalledTimes(2)
    expect(h.alertOnTransition).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a repeat alert', 'FAILING'],
    ['an event with its alert', 'HEALTHY'],
  ])('%s lost to three deadlocks skips that source only', async (_name, toState) => {
    const h = harness({
      failures: 2,
      verdict: { state: 'FAILING', reasonCode: null },
      latest: { toState, reasonCode: null },
      second: true,
    })
    const deadlock = Object.assign(new Error('x'), { code: '40P01' })
    for (let i = 0; i < 3; i += 1) h.db.transaction.mockRejectedValueOnce(deadlock)
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const result = await h.service.runDetectorPass(NOW)

    expect(result).toEqual({ sources: 2, eventsWritten: 1 }) // the second source's event
    expect(h.values.mock.calls.map(([row]) => row['sourceId'])).toEqual([SECOND_SOURCE_ID])
    expect(h.alertOnTransition.mock.calls.map(([, a]) => a.sourceId)).toEqual([SECOND_SOURCE_ID])
    expect(error.mock.calls).toEqual([
      [
        `health detector pass: source ${SOURCE_ID} skipped until the next pass, a deadlock every try`,
      ],
    ])
    error.mockRestore()
  })

  it.each([
    ['a repeat alert', 'FAILING', new Error('connection lost')],
    ['an event with its alert', 'HEALTHY', new Error('connection lost')],
    ['an event with its alert', 'HEALTHY', new HttpException('refused', HttpStatus.FORBIDDEN)],
  ])('%s that fails for any other reason stops the pass', async (_name, toState, reason) => {
    const h = harness({
      failures: 2,
      verdict: { state: 'FAILING', reasonCode: null },
      latest: { toState, reasonCode: null },
      second: true,
    })
    h.db.transaction.mockRejectedValueOnce(reason)

    await expect(h.service.runDetectorPass(NOW)).rejects.toBe(reason)
    expect(h.db.transaction).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['UPSTREAM_GONE', ['BOARD_GONE']],
    ['UPSTREAM', []],
    [null, []],
  ])(
    'with no run in the window, a source whose last error is %s has the reasons %j (backlog 573)',
    async (lastErrorCode, reasons) => {
      const h = harness({
        failures: 1,
        verdict: { state: 'FAILING', reasonCode: null },
        lastErrorCode,
      })
      await h.service.runDetectorPass(NOW)
      expect(vi.mocked(classifyHealth).mock.calls[0]![0].reasons).toEqual(reasons)
    },
  )

  // GermanTechJobs declares a 10 MiB cap; one request, so the run's bytes are its page.
  const gtjRun = (bytesRead: number) => ({
    runId: 'run-1',
    startedAt: new Date(NOW.getTime() - 60_000),
    endedAt: new Date(NOW.getTime() - 30_000),
    outcome: 'SUCCEEDED',
    received: 2_000,
    created: 0,
    invalid: 0,
    bytesRead,
    requestCount: 1,
    lastHttpStatus: 200,
    newestItemPublishedAt: null,
    envelopeFingerprint: null,
    errorCode: null,
    errorMessage: null,
    adapterVersion: null,
    configVersion: null,
  })
  const growth = { state: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' }

  it('an unchanged PAYLOAD_GROWTH that reaches 75% of the cap alerts once, keyed on the existing event', async () => {
    const h = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'GERMANTECHJOBS_API',
      runs: [gtjRun(Math.ceil(0.75 * 10 * 1024 * 1024))],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.insert).not.toHaveBeenCalled()
    expect(h.alertOnTransition).toHaveBeenCalledTimes(1)
    expect(h.alertOnTransition.mock.calls[0]![1]).toMatchObject({
      eventId: EVENT_ID,
      to: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true },
    })
  })

  it('a near-cap repeat alert is budgeted on the pass day, keyed on the days-old event', async () => {
    const h = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'GERMANTECHJOBS_API',
      runs: [gtjRun(9 * 1024 * 1024)],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition.mock.calls[0]![1]).toMatchObject({ eventId: EVENT_ID, at: NOW })
    expect(EVENT_AT).not.toEqual(NOW)
  })

  it('a source without an adapter-specific cap is held to the 2 MiB transport default', async () => {
    const h = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'REMOTIVE_API',
      runs: [gtjRun(Math.ceil(0.75 * 2 * 1024 * 1024))],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition.mock.calls[0]![1]).toMatchObject({
      to: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true },
    })
  })

  it('an ATS source is held to its own declared cap (10 MiB), not the default', async () => {
    const below = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'ASHBY_ATS',
      runs: [gtjRun(7 * 1024 * 1024)],
    })
    await below.service.runDetectorPass(NOW)
    expect(below.alertOnTransition).not.toHaveBeenCalled()
    const near = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'ASHBY_ATS',
      runs: [gtjRun(Math.ceil(0.75 * 10 * 1024 * 1024))],
    })
    await near.service.runDetectorPass(NOW)
    expect(near.alertOnTransition).toHaveBeenCalledTimes(1)
  })

  it('a 304 after a near-cap answer keeps nearCap and the same event key: no second alert', async () => {
    const notModified = {
      ...gtjRun(0),
      runId: 'run-304',
      startedAt: new Date(NOW.getTime() - 10_000),
      endedAt: new Date(NOW.getTime() - 9_000),
      received: 0,
      lastHttpStatus: 304,
    }
    const h = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'GERMANTECHJOBS_API',
      runs: [notModified, gtjRun(9 * 1024 * 1024)],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.insert).not.toHaveBeenCalled()
    // the same event id as the first alert: the dedupe key finds it and nothing new is sent
    expect(h.alertOnTransition.mock.calls[0]![1]).toMatchObject({
      eventId: EVENT_ID,
      to: { nearCap: true },
    })
  })

  it('an unchanged PAYLOAD_GROWTH below 75% of the cap raises none', async () => {
    const h = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'GERMANTECHJOBS_API',
      runs: [gtjRun(Math.floor(0.75 * 10 * 1024 * 1024) - 1)],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition).not.toHaveBeenCalled()
    expect(h.db.transaction).not.toHaveBeenCalled()
  })

  // #1638: the cadence comes from the source's catalog entry (GermanTechJobs: one run per 1440 min).
  it('a near-cap run older than the cataloged cadence raises none; within the cadence it alerts', async () => {
    const twoDaysAgo = new Date(NOW.getTime() - 2 * 24 * 60 * 60_000)
    const stale = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'GERMANTECHJOBS_API',
      manifestId: 'germantechjobs.api.jobs',
      runs: [{ ...gtjRun(9 * 1024 * 1024), startedAt: twoDaysAgo, endedAt: twoDaysAgo }],
    })
    await stale.service.runDetectorPass(NOW)
    expect(stale.alertOnTransition).not.toHaveBeenCalled()
    const fresh = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'GERMANTECHJOBS_API',
      manifestId: 'germantechjobs.api.jobs',
      runs: [gtjRun(9 * 1024 * 1024)],
    })
    await fresh.service.runDetectorPass(NOW)
    expect(fresh.alertOnTransition.mock.calls[0]![1]).toMatchObject({ to: { nearCap: true } })
  })

  it('a source with no manifest id has no known cadence: an old near-cap run still alerts', async () => {
    const twoDaysAgo = new Date(NOW.getTime() - 2 * 24 * 60 * 60_000)
    const h = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' },
      type: 'GERMANTECHJOBS_API',
      manifestId: null,
      runs: [{ ...gtjRun(9 * 1024 * 1024), startedAt: twoDaysAgo, endedAt: twoDaysAgo }],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition.mock.calls[0]![1]).toMatchObject({ to: { nearCap: true } })
  })

  it('an unchanged SCHEMA_DRIFT near the cap raises none from here: it alerted on its own event', async () => {
    const h = harness({
      failures: 0,
      verdict: { state: 'DEGRADED', reasonCode: 'SCHEMA_DRIFT' },
      latest: { toState: 'DEGRADED', reasonCode: 'SCHEMA_DRIFT' },
      type: 'GERMANTECHJOBS_API',
      runs: [gtjRun(9 * 1024 * 1024)],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition).not.toHaveBeenCalled()
  })

  it('a new PAYLOAD_GROWTH event hands nearCap to the alerts', async () => {
    const h = harness({
      failures: 0,
      verdict: growth,
      latest: { toState: 'HEALTHY', reasonCode: null },
      type: 'GERMANTECHJOBS_API',
      runs: [gtjRun(3_000_000)],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition.mock.calls[0]![1]).toMatchObject({
      eventId: NEW_EVENT_ID,
      to: { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: false },
    })
  })

  it('names the source by its type when it has no manifest id', async () => {
    const h = harness({
      failures: 2,
      verdict: { state: 'FAILING', reasonCode: null },
      manifestId: null,
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition.mock.calls[0]![1].sourceName).toBe('REMOTIVE_API')
  })

  it('the 1st failure of an unchanged FAILING state raises none', async () => {
    const h = harness({ failures: 1, verdict: { state: 'FAILING', reasonCode: null } })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition).not.toHaveBeenCalled()
    expect(h.db.transaction).not.toHaveBeenCalled()
  })

  it('an unchanged non-FAILING alerting state (CAPPED) raises none: only a FAILING streak alerts from here', async () => {
    const h = harness({
      failures: 5,
      verdict: { state: 'CAPPED', reasonCode: null },
      latest: { toState: 'CAPPED', reasonCode: null },
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition).not.toHaveBeenCalled()
    expect(h.db.transaction).not.toHaveBeenCalled()
  })

  it('without an alert service the unchanged streak is skipped quietly', async () => {
    const h = harness({
      failures: 2,
      verdict: { state: 'FAILING', reasonCode: null },
      withAlerts: false,
    })
    const result = await h.service.runDetectorPass(NOW)
    expect(result).toEqual({ sources: 1, eventsWritten: 0 })
    expect(h.db.transaction).not.toHaveBeenCalled()
  })
  it('a changed state writes a new event and hands THAT event to the alerts, not the streak branch', async () => {
    const h = harness({
      failures: 1,
      verdict: { state: 'FAILING', reasonCode: null },
      latest: { toState: 'HEALTHY', reasonCode: null },
    })
    const result = await h.service.runDetectorPass(NOW)
    expect(result).toEqual({ sources: 1, eventsWritten: 1 })
    expect(h.insert).toHaveBeenCalledTimes(1)
    expect(h.alertOnTransition).toHaveBeenCalledTimes(1)
    expect(h.alertOnTransition.mock.calls[0]![1]).toMatchObject({
      eventId: NEW_EVENT_ID,
      at: NEW_EVENT_AT,
      to: { state: 'FAILING', reason: null, failures: 1 },
    })
  })

  // `stateBeforeSql` reads `evidence.nearCap` back, so the written evidence is part of the contract.
  it('a new event stores the provenance evidence together with its nearCap flag', async () => {
    const h = harness({
      failures: 1,
      verdict: { state: 'FAILING', reasonCode: null },
      latest: { toState: 'HEALTHY', reasonCode: null },
    })
    await h.service.runDetectorPass(NOW)
    expect(h.values).toHaveBeenCalledTimes(1)
    expect(h.values.mock.calls[0]![0].evidence).toMatchObject({
      reasons: expect.any(Array),
      metrics: expect.objectContaining({ PAYLOAD_GROWTH: expect.any(Object) }),
      nearCap: false,
    })
  })

  it('a reason change inside FAILING is a new event too, never a streak alert on the old one', async () => {
    const h = harness({
      failures: 2,
      verdict: { state: 'FAILING', reasonCode: 'ACCESS_CHANGED' },
      latest: { toState: 'FAILING', reasonCode: null },
    })
    const result = await h.service.runDetectorPass(NOW)
    expect(result).toEqual({ sources: 1, eventsWritten: 1 })
    expect(h.alertOnTransition.mock.calls[0]![1].eventId).toBe(NEW_EVENT_ID)
  })
  it('a source with no event yet writes its first one', async () => {
    const h = harness({
      failures: 0,
      verdict: { state: 'HEALTHY', reasonCode: null },
      latest: null,
    })
    const result = await h.service.runDetectorPass(NOW)
    expect(result).toEqual({ sources: 1, eventsWritten: 1 })
    expect(h.insert).toHaveBeenCalledTimes(1)
  })

  it('the alert of a new failure is dated from the first run of the bad streak', async () => {
    const run = (runId: string, minutesAgo: number, outcome: string) => ({
      ...gtjRun(1_000),
      runId,
      outcome,
      startedAt: new Date(NOW.getTime() - minutesAgo * 60_000),
    })
    const h = harness({
      failures: 2,
      verdict: { state: 'FAILING', reasonCode: null },
      latest: { toState: 'HEALTHY', reasonCode: null },
      runs: [
        run('r4', 1, 'FAILED'),
        run('r3', 2, 'FAILED'),
        run('r2', 3, 'SUCCEEDED'),
        run('r1', 4, 'FAILED'),
      ],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.values.mock.calls[0]?.[0]).toMatchObject({ firstBadRunId: 'r3' })
    expect(h.alertOnTransition.mock.calls[0]?.[1]).toMatchObject({
      since: new Date(NOW.getTime() - 2 * 60_000),
    })
  })

  it('a transition without a bad run in the window has no start date', async () => {
    const h = harness({
      failures: 0,
      verdict: { state: 'DEGRADED', reasonCode: null },
      latest: { toState: 'HEALTHY', reasonCode: null },
      runs: [gtjRun(1_000)],
    })
    await h.service.runDetectorPass(NOW)
    expect(h.alertOnTransition.mock.calls[0]?.[1]).toMatchObject({ since: null })
  })
})
