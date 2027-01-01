import type { JobSourceType } from '@crm/shared'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { identityObservations } from '../../test/ledger-fixtures'
import { SourceRateLimitedError } from '../http/source-errors'
import type { MeterDb } from '../metering/account-meter.store'
import type { ClaimedRun, RunEnding } from '../ownership/job-run-ledger'
import { RunFencedError } from '../ownership/run-ownership'
import {
  type CollectionBatch,
  type CollectionContext,
  type CollectionErrorCode,
  type DetailOutcome,
  type ReportingJobSourceProvider,
  type ValidatedCheckpoint,
  buildCollectionBatch,
  buildRequestReport,
} from '../providers/reporting-provider'
import { JobSourceRegistry } from '../registry/job-source-registry'
import { ReportingAdapter } from '../registry/registered-adapter'
import type { HostBan } from '../scheduling/host-state'
import { secretsForType } from '../quota-credentials'
import { MAX_OBSERVATIONS_PER_PAGE } from '../store/source-record.store'
import type { DetailTailPort, DetailTailPortDeps } from './detail-tail'
import {
  type WorkerDeps,
  type WorkerOptions,
  RunSetupError,
  FREE_PLAN_METERS,
  JobRunWorker,
  detailOnlyBatch,
  MeterBindingRefusedError,
  endingOf,
  meterWindowsFor,
  refusalOf,
  shutdownEnding,
  validateWorkerOptions,
} from './job-run-worker'
import { SHUTDOWN_BAN_BUDGET_MS } from './job-run-worker.options'

/**
 * r5 Task 2.5 T7 — the worker through its interface, with the ledger and the database as
 * recording doubles. The same behaviours against a real Postgres are in
 * `job-run-worker.integration.spec.ts`.
 */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const claimed = (n: number, over: Partial<ClaimedRun> = {}): ClaimedRun => ({
  runId: uuid(100 + n),
  ownerToken: `spec:${n}`,
  fencingEpoch: 1,
  sourceId: uuid(200 + n),
  cycleId: uuid(1),
  attemptId: `run-${n}`,
  accountKey: `#source:${uuid(200 + n)}`,
  sourceType: 'REMOTIVE_API',
  checkpoint: null,
  ...over,
})

const NOW = new Date('2026-10-25T10:00:00Z')

/** The lease of the ledger double: long, so a pause of a loaded machine never spends it. */
const LEASE_MS = 10_000

function report(code: CollectionErrorCode | null, message = 'provider answered HTTP 500') {
  return buildRequestReport(
    {
      attempt: 1,
      page: 1,
      url: 'https://h.example/x',
      status: code === null ? 200 : null,
      startedAt: NOW,
      endedAt: NOW,
      cost: null,
      error: code === null ? null : { code, message },
    },
    ['sekrit-key'],
  )
}

function batch(
  stop: 'EXHAUSTED' | 'ERROR' | 'COST_STOP' | 'CANCELLED',
  code: CollectionErrorCode | null = null,
  pages = 0,
): CollectionBatch {
  return buildCollectionBatch({
    observations: [],
    facts: {
      stop,
      pagesCompleted: pages,
      counts: { raw: 0, normalized: 0, invalid: 0, quarantined: 0, discarded: 0 },
      scope: { namespace: 'n', query: null, configVersion: 1, window: null },
      resumed: false,
    },
    requests: [report(code)],
    checkpoint: null,
    invalidSamples: [],
  })
}

type Collect = (config: unknown, ctx: CollectionContext) => Promise<CollectionBatch>

const RUN_ROW = {
  config_version: 3,
  config: { a: 1 },
  policy_version: 4,
  host_key: 'h.example',
  manifest_id: 'm1',
  namespace: 'ns',
  adapter_version: 'r-1',
  meter_account_key: null,
  meter_unit: null,
  meter_window: null,
  meter_limit: null,
} as Record<string, unknown>

const dialect = new PgDialect()

const PAGE_ONE: ValidatedCheckpoint = {
  configVersion: 3,
  policyVersion: 4,
  adapterVersion: 'r-1',
  position: { kind: 'CURSOR', page: 1, cursor: 'c1' },
  completedAt: NOW,
}

function world(
  opts: {
    collect?: Collect
    claims?: ClaimedRun[]
    heartbeat?: () => Promise<boolean>
    /** Overrides of the run row the worker reads; `null` returns no row at all. */
    row?: Record<string, unknown> | null
    entry?: 'MISSING'
    policy?: 'MISSING'
    /** U11: when set, the host declares this request budget (so the run gets a runtime ceiling). */
    requestBudget?: { perMinute: number; perHour: number }
    deps?: Partial<WorkerDeps>
    options?: Partial<WorkerOptions>
    registry?: JobSourceRegistry
    /** U10: make the adapter an ON_DEMAND one (a provider that carries `collectDetail`). */
    collectDetail?: ReportingJobSourceProvider['collectDetail']
    /** U10: the catalog entry's `detailPerRun` (the tail is built only when this is >= 1). */
    detailPerRun?: number
    /** Fix round 1: both claims wait for this before they answer (a claim in flight). */
    claimGate?: Promise<void>
  } = {},
) {
  const log: string[] = []
  const finishes: { runId: string; ending: RunEnding }[] = []
  const bans: HostBan[] = []
  const configs: unknown[] = []
  const meterBindings: unknown[] = []
  /** The statements of the page writes, in order (the record store against a recording `tx`). */
  const saves: { sql: string; params: unknown[] }[] = []
  const readIds: unknown[] = []
  let finishThrows: unknown = null
  const provider: ReportingJobSourceProvider = {
    type: 'REMOTIVE_API',
    parseConfig: (raw) => {
      configs.push(raw)
      return raw as never
    },
    collectReport: (config, ctx) => (opts.collect ?? (async () => batch('EXHAUSTED')))(config, ctx),
    ...(opts.collectDetail ? { collectDetail: opts.collectDetail } : {}),
  }
  const db = {
    async execute(query: SQL) {
      // The contract double: the worker reads THE claimed run's row, joined to its source and meter.
      const q = dialect.sqlToQuery(query)
      readIds.push(q.params[0])
      if (!/FROM job_collection_runs r\s+JOIN job_sources s/.test(q.sql)) return { rows: [] }
      if (opts.row === null) return { rows: [] }
      return { rows: [{ ...RUN_ROW, ...opts.row }] }
    },
    // The page write (`saveObservationPage`): the run is owned, its source is REMOTIVE_API, and
    // the checkpoint UPDATE matches one row.
    async transaction(fn: (tx: unknown) => Promise<unknown>) {
      return fn({
        async execute(query: SQL) {
          const q = dialect.sqlToQuery(query)
          saves.push(q)
          if (/SELECT id, account_key, source_id FROM job_collection_runs/.test(q.sql)) {
            return { rows: [{ id: q.params[0], account_key: 'a', source_id: uuid(201) }] }
          }
          if (/SELECT type FROM job_sources/.test(q.sql))
            return { rows: [{ type: 'REMOTIVE_API' }] }
          if (/^\s*UPDATE job_collection_runs/.test(q.sql)) return { rows: [{ ok: 1 }] }
          return { rows: [] }
        },
      })
    },
  } as unknown as MeterDb
  const deps: WorkerDeps = {
    ledger: {
      options: { leaseMs: LEASE_MS, runMaxAgeMs: 10_000 } as never,
      async recoverExpired() {
        log.push('recover')
        return 1
      },
      async claimDue(input) {
        log.push(`claim:${input.limit}`)
        await opts.claimGate
        return { claimed: opts.claims ?? [claimed(1)], refused: [] }
      },
      async claimSource() {
        log.push('claimSource')
        await opts.claimGate
        return { kind: 'CLAIMED', run: claimed(9) }
      },
      async finish(h, ending) {
        log.push(`finish:${ending.outcome}`)
        if (finishThrows !== null) throw finishThrows
        finishes.push({ runId: h.runId, ending })
      },
      meterFor: (run, windows) => {
        meterBindings.push({ accountKey: run.accountKey, windows })
        return {
          async reserve(unit, amount) {
            log.push('meter:reserve')
            return { id: 'm1', unit, amount }
          },
          async markSent() {
            log.push('meter:markSent')
          },
          async reconcile() {
            log.push('meter:reconcile')
          },
        }
      },
    },
    heartbeat: opts.heartbeat ?? (async () => true),
    registry:
      opts.registry ??
      new JobSourceRegistry([
        new ReportingAdapter(provider, { adapterVersion: 'r-1', allowedHosts: ['h.example'] }),
      ]),
    catalog: {
      entry: (id) =>
        opts.entry === 'MISSING' || id !== 'm1'
          ? undefined
          : {
              type: 'REMOTIVE_API',
              activationFacts: () => ({
                readiness: 'CANDIDATE',
                blockerCodes: [],
                payloadVerified: true,
              }),
              entryReadiness: () => 'CANDIDATE',
              quotaDeclared: false,
              fetchProfile: { intervalMinutes: 1440, offIntervalMinutes: null, window: null },
              floorHours: 0,
              banScope: 'SOURCE',
              requestsPerRun: 1,
              ...(opts.detailPerRun === undefined ? {} : { detailPerRun: opts.detailPerRun }),
            },
      hostPolicy: (key) =>
        opts.policy === 'MISSING' || key !== 'h.example'
          ? undefined
          : {
              rate: null,
              floorHours: 5,
              ...(opts.requestBudget ? { requestBudget: opts.requestBudget } : {}),
            },
      onDemandTypes: () => [],
    },
    db,
    recordBan: async (ban) => {
      log.push('ban')
      bans.push(ban)
    },
    secretsFor: () => ['sekrit-key'],
    now: () => NOW,
    ...opts.deps,
  }
  const worker = new JobRunWorker(deps, {
    owner: 'spec',
    poolSize: 2,
    heartbeatMs: 20,
    runDeadlineMs: 120,
    deadlineGraceMs: 60,
    ...opts.options,
  })
  return {
    worker,
    log,
    finishes,
    bans,
    configs,
    meterBindings,
    saves,
    readIds,
    failFinish: (e: unknown) => {
      finishThrows = e
    },
  }
}

describe('worker start and the pool', () => {
  it('recovers expired runs once, before its first claim (AC 16)', async () => {
    const w = world()
    await w.worker.runDue({ cycleId: uuid(1) })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(w.log.filter((l) => l === 'recover' || l.startsWith('claim'))).toEqual([
      'recover',
      'claim:2',
      'claim:2',
    ])
  })

  it('claims only the free slots: a full pool claims nothing', async () => {
    let release: () => void = () => undefined
    const w = world({
      collect: () =>
        new Promise((resolve) => {
          release = () => resolve(batch('EXHAUSTED'))
        }),
      claims: [claimed(1), claimed(2)],
    })
    const first = w.worker.runDue({ cycleId: uuid(1) })
    await new Promise((r) => setTimeout(r, 5))
    expect(await w.worker.runDue({ cycleId: uuid(1) })).toEqual([])
    expect(
      (await w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) })).kind,
    ).toBe('REFUSED')
    release()
    await first
    expect(w.log.filter((l) => l.startsWith('claim'))).toEqual(['claim:2'])
  })

  it('two passes at once never claim more than the pool: the slots are held during the claim', async () => {
    const w = world({ claims: [] })
    await w.worker.start()
    await Promise.all([
      w.worker.runDue({ cycleId: uuid(1) }),
      w.worker.runDue({ cycleId: uuid(1) }),
      w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) }),
    ])
    expect(w.log.filter((l) => l.startsWith('claim'))).toEqual(['claim:2'])
    // and the slots come back once the claim is done
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(w.log.filter((l) => l.startsWith('claim'))).toEqual(['claim:2', 'claim:2'])
  })

  it.each(['the scheduled pass', 'the manual path'])(
    'the lease runs from before the claim: an answer later than the lease sends nothing (%s)',
    async (path) => {
      let clock = 0
      let sent = 0
      let release: () => void = () => undefined
      const w = world({
        claimGate: new Promise<void>((resolve) => {
          release = resolve
        }),
        collect: async (_c, ctx) => {
          await ctx.fetchText({ url: 'https://h.example/x' }).catch(() => undefined)
          return batch('EXHAUSTED')
        },
        deps: {
          monotonicNow: () => clock,
          transport: async () => {
            sent += 1
            return 'ok'
          },
        },
      })
      const running =
        path === 'the manual path'
          ? w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) })
          : w.worker.runDue({ cycleId: uuid(1) })
      await vi.waitFor(() => expect(w.log.some((l) => l.startsWith('claim'))).toBe(true))
      clock = LEASE_MS // the lease of this ledger, spent while the claim's answer was on its way
      release()
      await running
      expect(sent).toBe(0)
      expect(w.finishes[0]?.ending).toMatchObject({ outcome: 'FAILED', errorCode: 'RUN_FENCED' })
    },
  )

  it('a claim that throws gives its slots back', async () => {
    const w = world()
    const ledger = (w.worker as unknown as { deps: WorkerDeps }).deps.ledger as {
      claimDue: unknown
    }
    let fail = true
    const real = ledger.claimDue as WorkerDeps['ledger']['claimDue']
    ledger.claimDue = (async (input: Parameters<WorkerDeps['ledger']['claimDue']>[0]) => {
      if (fail) {
        fail = false
        throw new Error('db down')
      }
      return real(input)
    }) as never
    await expect(w.worker.runDue({ cycleId: uuid(1) })).rejects.toThrow('db down')
    expect(await w.worker.runDue({ cycleId: uuid(1) })).toHaveLength(1)
  })

  it('one throwing source leaves the other SUCCEEDED (AC 4)', async () => {
    const w = world({
      claims: [claimed(1), claimed(2)],
      collect: async (_c, ctx) => {
        if (ctx.run.attemptId === 'run-1') throw new Error('kaboom with sekrit-key inside')
        return batch('EXHAUSTED')
      },
    })
    const reports = await w.worker.runDue({ cycleId: uuid(1) })
    expect(reports.map((r) => [r.runId, r.outcome, r.errorCode])).toEqual([
      [uuid(101), 'FAILED', 'ADAPTER_INVARIANT'],
      [uuid(102), 'SUCCEEDED', null],
    ])
    // the exception's own text never reaches the row
    expect(w.finishes[0]?.ending.errorMessage).toBe('the adapter threw Error')
  })

  it('the manual path claims the named source and runs it', async () => {
    const w = world()
    const r = await w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) })
    expect(r).toMatchObject({ kind: 'RAN', report: { runId: uuid(109), outcome: 'SUCCEEDED' } })
    expect(w.log).toEqual(['recover', 'claimSource', 'finish:SUCCEEDED'])
  })
})

describe('the run row is ended before the summary is built (AC 5)', () => {
  it('a summary that cannot be built still leaves the run finished', async () => {
    const w = world({
      collect: async () => {
        const b = batch('EXHAUSTED')
        return { ...b, counts: { raw: 5, normalized: 0, invalid: 0, quarantined: 0, discarded: 0 } }
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r).toMatchObject({ outcome: 'SUCCEEDED', finished: true, counts: null })
    expect(w.log).toContain('finish:SUCCEEDED')
  })

  it('a batch summarises its counts', async () => {
    const w = world()
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r?.counts).toEqual({ received: 0, invalid: 0, quarantined: 0, normalized: 0 })
  })

  /**
   * sources-09. The page writes record what they PERSISTED, so the only thing that knows how many
   * items the attempt read and threw away is this batch — and `finish` is the one call that still
   * has it. The ledger's own half (the two columns, against the run's CHECK constraints) is
   * `job-run-worker.counts.integration.spec.ts`; the gate cannot execute that one.
   */
  describe('the ending carries what the attempt could not keep', () => {
    const endingOfCounts = async (counts: CollectionBatch['counts']) => {
      const w = world({
        collect: async () => ({ ...batch('EXHAUSTED'), counts }),
      })
      await w.worker.runDue({ cycleId: uuid(1) })
      return w.finishes[0]?.ending as RunEnding
    }
    const refusedOf = async (counts: CollectionBatch['counts']) =>
      (await endingOfCounts(counts)).refused

    // Fix round 2: quarantined (2) is never `refused`, so `refused` is schema-invalid plus discarded.
    it('adds up the schema-invalid and discarded items, and leaves quarantine out', async () => {
      expect(
        await refusedOf({ raw: 4, normalized: 0, invalid: 1, quarantined: 2, discarded: 1 }),
      ).toBe(2)
    })

    // Backlog 471: the quarantined items ride on the ending in their own field, so the ledger can
    // store received = N, quarantined = N for a board whose every posting is quarantined.
    it('carries the quarantined count in its own field (an all-quarantined batch)', async () => {
      const ending = await endingOfCounts({
        raw: 5,
        normalized: 0,
        invalid: 0,
        quarantined: 5,
        discarded: 0,
      })
      expect({
        refused: ending.refused,
        quarantined: ending.quarantined,
        lost: ending.lost,
      }).toEqual({ refused: 0, quarantined: 5, lost: 0 })
    })

    it('is 0, not absent, for a batch that kept everything', async () => {
      expect(
        await refusedOf({ raw: 2, normalized: 2, invalid: 0, quarantined: 0, discarded: 0 }),
      ).toBe(0)
    })

    /**
     * CR-M-1 / SO-E1 (fix round 1). A page our own database write lost is `persistence_errors`,
     * never `invalid`: `invalid / received` is what raises `SCHEMA_DRIFT`, and a lock or statement
     * timeout on a page write is not the provider's schema changing.
     */
    it('a PERSISTENCE ending puts the lost page in `lost` and leaves `invalid` to the refusals', async () => {
      const w = world({
        collect: async () => ({
          ...batch('ERROR', 'PERSISTENCE'),
          counts: { raw: 5, normalized: 0, invalid: 1, quarantined: 1, discarded: 3 },
        }),
      })
      await w.worker.runDue({ cycleId: uuid(1) })
      const ending = w.finishes[0]?.ending as RunEnding
      expect({ refused: ending.refused, lost: ending.lost }).toEqual({ refused: 1, lost: 3 })
    })

    // The same `discarded` on an ending that is NOT a database failure: `observePage` threw, or the
    // page cap dropped the page. Those items never reached a write, so they are not persistence
    // errors — they stay exactly where this code put them before fix round 1.
    it('a non-PERSISTENCE ending keeps `discarded` in `refused`, with nothing lost', async () => {
      const w = world({
        collect: async () => ({
          ...batch('ERROR', 'PARSE_DRIFT'),
          counts: { raw: 5, normalized: 0, invalid: 1, quarantined: 1, discarded: 3 },
        }),
      })
      await w.worker.runDue({ cycleId: uuid(1) })
      const ending = w.finishes[0]?.ending as RunEnding
      expect({ refused: ending.refused, lost: ending.lost }).toEqual({ refused: 4, lost: 0 })
    })

    // The KEY, not the value: `exactOptionalPropertyTypes` is what keeps `refused: undefined` out
    // of the ending, and the ledger's `?? 0` would read such a key as 0 silently.
    it('is absent when the counts do not balance, so the columns stay as the page writes left them', async () => {
      const ending = await endingOfCounts({
        raw: 5,
        normalized: 0,
        invalid: 0,
        quarantined: 0,
        discarded: 0,
      })
      expect(ending.refused).toBeUndefined()
      expect('refused' in ending).toBe(false)
      expect('quarantined' in ending).toBe(false)
      expect('lost' in ending).toBe(false)
    })

    it('is absent when the adapter threw, so no count is invented for a run with no batch', async () => {
      const w = world({
        collect: async () => {
          throw new Error('kaboom')
        },
      })
      await w.worker.runDue({ cycleId: uuid(1) })
      const ending = w.finishes[0]?.ending as RunEnding
      expect(ending.refused).toBeUndefined()
      expect('refused' in ending).toBe(false)
      expect('lost' in ending).toBe(false)
    })
  })

  /**
   * sources-09 fix round 1, the arithmetic on its own. The one identity the run's two CHECK
   * constraints need is `refused + lost === (what `received` grows by)`, and every case below
   * states it, because an increment of `received` that no disposition column answers for is
   * refused by Postgres outright (measured: `ck_job_collection_runs_succeeded_complete`).
   */
  describe('refusalOf: which bucket answers for an item the attempt did not keep', () => {
    const counts = (over: Partial<CollectionBatch['counts']> = {}): CollectionBatch['counts'] => ({
      raw: 0,
      normalized: 0,
      invalid: 0,
      quarantined: 0,
      discarded: 0,
      ...over,
    })

    it('schema-invalid is `refused`', () => {
      expect(refusalOf(counts({ raw: 3, invalid: 3 }), null, 0)).toEqual({
        refused: 3,
        quarantined: 0,
        lost: 0,
      })
    })

    // Backlog 471: quarantine is its own bucket, never `refused` (CR-M-2: as `invalid` it read as
    // SCHEMA_DRIFT), so an all-quarantined attempt is counted, not an empty feed.
    it('quarantined items are only in `quarantined`', () => {
      expect(refusalOf(counts({ raw: 3, quarantined: 3 }), null, 0)).toEqual({
        refused: 0,
        quarantined: 3,
        lost: 0,
      })
    })

    it('beside schema-invalid and lost items, quarantined stays in its own bucket', () => {
      expect(
        refusalOf(counts({ raw: 10, invalid: 2, quarantined: 3, discarded: 5 }), 'PERSISTENCE', 0),
      ).toEqual({ refused: 2, quarantined: 3, lost: 5 })
    })

    it('a PERSISTENCE ending moves `discarded` out of `refused` and into `lost`', () => {
      expect(refusalOf(counts({ raw: 4, invalid: 1, discarded: 3 }), 'PERSISTENCE', 0)).toEqual({
        refused: 1,
        quarantined: 0,
        lost: 3,
      })
    })

    it('any other error code leaves `discarded` in `refused`', () => {
      expect(refusalOf(counts({ raw: 4, invalid: 1, discarded: 3 }), 'PARSE_DRIFT', 0)).toEqual({
        refused: 4,
        quarantined: 0,
        lost: 0,
      })
    })

    // CR-L-1 / SO-E2: the committed chunks are already in the persisted `received`, so the ending
    // adds only the remainder — 500 of the 600-item page landed, 100 did not.
    it('nets the chunks that committed off the lost page', () => {
      expect(refusalOf(counts({ raw: 600, discarded: 600 }), 'PERSISTENCE', 500)).toEqual({
        refused: 0,
        quarantined: 0,
        lost: 100,
      })
    })

    it('nets them off `refused` too when the ending is not a database failure', () => {
      expect(refusalOf(counts({ raw: 600, discarded: 600 }), 'UPSTREAM', 500)).toEqual({
        refused: 100,
        quarantined: 0,
        lost: 0,
      })
    })

    // A committed chunk belongs to a page the provider discarded, so this cannot happen — and if a
    // future change breaks that, the clamp keeps the two increments summing to the third instead of
    // sending a negative number into the CHECK and losing the whole ending.
    it('never returns a negative count when more is claimed committed than was discarded', () => {
      expect(refusalOf(counts({ raw: 2, discarded: 2 }), 'PERSISTENCE', 9)).toEqual({
        refused: 0,
        quarantined: 0,
        lost: 0,
      })
    })
  })

  it('a finish the ledger refuses (fenced) is reported, not thrown', async () => {
    const w = world()
    w.failFinish(new RunFencedError())
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r).toMatchObject({ finished: false })
  })
})

describe('the deadline and the heartbeat (SR-M-18)', () => {
  it('an adapter whose request never settles has its run ended PARTIAL / DEADLINE', async () => {
    let signal: AbortSignal | null = null
    const w = world({
      collect: (_c, ctx) => {
        signal = ctx.signal
        return new Promise(() => {})
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r).toMatchObject({ outcome: 'PARTIAL', errorCode: 'DEADLINE', finished: true })
    expect(signal!.aborted).toBe(true)
  })

  it('a heartbeat that finds the run fenced closes the context: the next request is refused', async () => {
    // Item 391: drive the heartbeat with fake timers instead of racing wall-clock setTimeout
    // sleeps — under load the real 20 ms beat could land after the adapter's 50 ms wait.
    vi.useFakeTimers()
    try {
      const w = world({
        heartbeat: async () => false,
        collect: async (_c, ctx) => {
          await new Promise((r) => setTimeout(r, 50))
          await ctx.fetchText({ url: 'https://h.example/x' })
          return batch('EXHAUSTED')
        },
      })
      const run = w.worker.runDue({ cycleId: uuid(1) })
      // One beat (20 ms) fences the run; the adapter's own 50 ms wait then wakes into a closed
      // context. Advancing 50 ms fires both, in order, whatever the machine load.
      await vi.advanceTimersByTimeAsync(50)
      const [r] = await run
      expect(r).toMatchObject({ outcome: 'FAILED', errorCode: 'RUN_FENCED' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the ban the context could not write is written again after finish (SR-M-21)', () => {
  /** Long enough for the waits between the attempts of one ban write. */
  const banRetries = { runDeadlineMs: 5_000, deadlineGraceMs: 5_000 }

  it('a HOST_BAN_UNRECORDED run calls recordHostBan after finish', async () => {
    let attempts = 0
    const banned: HostBan[] = []
    const w = world({
      options: banRetries,
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' }).catch(() => undefined)
        return batch('ERROR', 'RATE_LIMIT')
      },
      deps: {
        transport: async () => {
          throw new SourceRateLimitedError('h.example')
        },
        recordBan: async (ban) => {
          attempts += 1
          log.push('ban')
          if (attempts <= 3) throw new Error('db down')
          banned.push(ban)
        },
      },
    })
    const log = w.log
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r).toMatchObject({ outcome: 'FAILED', errorCode: 'HOST_BAN_UNRECORDED' })
    expect(w.log.slice(-2)).toEqual(['finish:FAILED', 'ban'])
    expect(attempts).toBe(4)
    // the ban carries the run's host, source and the host policy's floor
    expect(banned).toEqual([
      {
        hostKey: 'h.example',
        reason: 'HTTP_429',
        sourceId: uuid(201),
        retryAfter: null,
        floorHours: 5,
      },
    ])
  })

  it('a ban that was written is not written again, and a failing late write is swallowed', async () => {
    const w = world({
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' }).catch(() => undefined)
        return batch('ERROR', 'RATE_LIMIT')
      },
      deps: {
        transport: async () => {
          throw new SourceRateLimitedError('h.example')
        },
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r).toMatchObject({ errorCode: 'RATE_LIMIT' })
    expect(w.log.filter((l) => l === 'ban')).toHaveLength(1)

    let calls = 0
    const failing = world({
      options: banRetries,
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' }).catch(() => undefined)
        return batch('ERROR', 'RATE_LIMIT')
      },
      deps: {
        transport: async () => {
          throw new SourceRateLimitedError('h.example')
        },
        recordBan: async () => {
          calls += 1
          throw new Error('still down')
        },
      },
    })
    await expect(failing.worker.runDue({ cycleId: uuid(1) })).resolves.toHaveLength(1)
    expect(calls).toBe(4)
  })
})

describe('endingOf: every way a run ends', () => {
  const open = { closed: null, banCode: null, unrecordedBan: null } as const
  const S = ['sekrit-key']

  it.each([
    [batch('EXHAUSTED'), 'SUCCEEDED', null],
    [batch('COST_STOP', 'COST_STOP'), 'PARTIAL', 'COST_STOP'],
    [batch('ERROR', 'DEADLINE', 1), 'PARTIAL', 'DEADLINE'],
    [batch('ERROR', 'PAGE_CAP'), 'PARTIAL', 'PAGE_CAP'],
    [batch('ERROR', 'TRANSIENT_NETWORK', 2), 'FAILED', 'TRANSIENT_NETWORK'],
    [batch('ERROR', 'RUN_FENCED'), 'FAILED', 'RUN_FENCED'],
    [batch('ERROR', 'NOT_MARKED_SENT'), 'FAILED', 'NOT_MARKED_SENT'],
    [batch('ERROR', 'LEASE_EXPIRED'), 'FAILED', 'ADAPTER_INVARIANT'],
    [batch('CANCELLED', 'CANCELLED'), 'CANCELLED', 'CANCELLED'],
  ] as const)('a batch %#', (b, outcome, code) => {
    expect(endingOf({ kind: 'BATCH', batch: b }, open, S)).toMatchObject({
      outcome,
      errorCode: code,
    })
  })

  it('backlog 470: a SUCCEEDED batch hands its coverage and listed presence to the ledger', () => {
    const present = { held: ['["h"]'], quarantined: ['["q"]'] }
    const full = { ...batch('EXHAUSTED'), coverage: 'FULL_INVENTORY', present } as CollectionBatch
    expect(endingOf({ kind: 'BATCH', batch: full }, open, S)).toEqual({
      outcome: 'SUCCEEDED',
      errorCode: null,
      coverage: 'FULL_INVENTORY',
      present,
    })
    const bare = { ...batch('EXHAUSTED'), coverage: 'WINDOW' } as CollectionBatch
    expect(endingOf({ kind: 'BATCH', batch: bare }, open, S)).not.toHaveProperty('present')
  })

  it('a failed batch with no request error is an adapter invariant', () => {
    const b = { ...batch('ERROR', 'UPSTREAM'), requests: [] } as unknown as CollectionBatch
    expect(endingOf({ kind: 'BATCH', batch: b }, open, S)).toEqual({
      outcome: 'FAILED',
      errorCode: 'ADAPTER_INVARIANT',
      errorMessage: 'the batch failed without a request error',
    })
  })

  it('the persisted message is the request report`s, redacted and capped', () => {
    const b = buildCollectionBatch({
      observations: [],
      facts: {
        stop: 'ERROR',
        pagesCompleted: 0,
        counts: { raw: 0, normalized: 0, invalid: 0, quarantined: 0, discarded: 0 },
        scope: { namespace: 'n', query: null, configVersion: 1, window: null },
        resumed: false,
      },
      requests: [report('UPSTREAM', `x`.repeat(1000))],
      checkpoint: null,
      invalidSamples: [],
    })
    const e = endingOf({ kind: 'BATCH', batch: b }, open, ['later-secret'])
    expect(e.errorMessage).toHaveLength(300)
    const withSecret = endingOf({ kind: 'BATCH', batch: batch('ERROR', 'UPSTREAM') }, open, [
      'provider answered',
    ])
    expect(withSecret.errorMessage).not.toContain('provider answered')
  })

  it('a ban wins over the batch; an unrecorded ban is flagged', () => {
    const b = { kind: 'BATCH', batch: batch('EXHAUSTED') } as const
    expect(
      endingOf(b, { closed: 'BANNED', banCode: 'RATE_LIMIT', unrecordedBan: null }, S),
    ).toMatchObject({
      outcome: 'FAILED',
      errorCode: 'RATE_LIMIT',
    })
    expect(
      endingOf(
        b,
        { closed: 'BANNED', banCode: null, unrecordedBan: { reason: 'HTTP_403' } as HostBan },
        S,
      ),
    ).toMatchObject({ outcome: 'FAILED', errorCode: 'HOST_BAN_UNRECORDED' })
    expect(endingOf(b, { closed: 'BANNED', banCode: null, unrecordedBan: null }, S).errorCode).toBe(
      'ACCESS_POLICY',
    )
  })

  it('a run that lost its lease claims nothing, whatever the adapter returned', () => {
    expect(
      endingOf({ kind: 'BATCH', batch: batch('EXHAUSTED') }, { ...open, closed: 'FENCED' }, S),
    ).toEqual({
      outcome: 'FAILED',
      errorCode: 'RUN_FENCED',
      errorMessage: 'the run lost its lease (fenced out) before it ended',
    })
  })

  it('an unsettled adapter or a deadline close is PARTIAL / DEADLINE', () => {
    expect(endingOf({ kind: 'UNSETTLED' }, open, S)).toMatchObject({
      outcome: 'PARTIAL',
      errorCode: 'DEADLINE',
      errorMessage: 'the adapter did not settle within the deadline grace',
    })
    expect(
      endingOf({ kind: 'BATCH', batch: batch('EXHAUSTED') }, { ...open, closed: 'DEADLINE' }, S),
    ).toMatchObject({
      outcome: 'PARTIAL',
      errorCode: 'DEADLINE',
      errorMessage: 'the run reached its deadline',
    })
  })

  it('a thrown error keeps a known code; its own text is replaced unless it is ours', () => {
    const coded = Object.assign(new Error('sekrit-key leaked'), { code: 'RUN_FENCED' })
    expect(endingOf({ kind: 'THREW', error: coded }, open, S)).toEqual({
      outcome: 'FAILED',
      errorCode: 'RUN_FENCED',
      errorMessage: '[REDACTED] leaked',
    })
    expect(
      endingOf({ kind: 'THREW', error: Object.assign(new Error('x'), { code: 'NOPE' }) }, open, S),
    ).toEqual({
      outcome: 'FAILED',
      errorCode: 'ADAPTER_INVARIANT',
      errorMessage: 'the adapter threw Error',
    })
    expect(endingOf({ kind: 'THREW', error: 'str' }, open, S).errorMessage).toBe(
      'the adapter threw string',
    )
    expect(endingOf({ kind: 'THREW', error: null }, open, S).errorCode).toBe('ADAPTER_INVARIANT')
    expect(
      endingOf(
        { kind: 'THREW', error: Object.assign(new Error('x'), { code: 'LEASE_EXPIRED' }) },
        open,
        S,
      ).errorCode,
    ).toBe('ADAPTER_INVARIANT')
  })
})

describe('the meter binding (AC 13, free plan)', () => {
  const run = (type: JobSourceType = 'JSEARCH_API', accountKey = 'jsearch:main') => ({
    accountKey,
    sourceId: uuid(7),
    sourceType: type,
  })

  it('binds the run`s account at the meter row`s unit and window', () => {
    expect(
      meterWindowsFor(run(), {
        accountKey: 'jsearch:main',
        unit: 'REQUEST',
        window: 'MONTH',
        limit: 200,
      }),
    ).toEqual({ REQUEST: 'MONTH' })
  })

  it('an unmetered run whose source still has no meter is unmetered', () => {
    expect(meterWindowsFor(run('REMOTIVE_API', `#source:${uuid(7)}`), null)).toBeNull()
  })

  it('a meter of another account (the source`s meter changed after the claim) is refused', () => {
    expect(() =>
      meterWindowsFor(run(), {
        accountKey: 'jsearch:other',
        unit: 'REQUEST',
        window: 'MONTH',
        limit: 1,
      }),
    ).toThrow(MeterBindingRefusedError)
    expect(() => meterWindowsFor(run(), null)).toThrow(MeterBindingRefusedError)
    expect(() =>
      meterWindowsFor(run('REMOTIVE_API', `#source:${uuid(7)}`), {
        accountKey: 'x:y',
        unit: 'REQUEST',
        window: 'DAY',
        limit: 1,
      }),
    ).toThrow(MeterBindingRefusedError)
  })

  it('TheirStack is bound only to a RECORD / MONTH meter of at most 200', () => {
    expect(FREE_PLAN_METERS.THEIRSTACK_API).toEqual({ unit: 'RECORD', window: 'MONTH', limit: 200 })
    const ts = run('THEIRSTACK_API', 'theirstack:api-main')
    const m = (over = {}) => ({
      accountKey: 'theirstack:api-main',
      unit: 'RECORD' as const,
      window: 'MONTH' as const,
      limit: 200,
      ...over,
    })
    expect(meterWindowsFor(ts, m())).toEqual({ RECORD: 'MONTH' })
    expect(meterWindowsFor(ts, m({ limit: 1 }))).toEqual({ RECORD: 'MONTH' })
    for (const bad of [
      m({ limit: 201 }),
      m({ limit: null }),
      m({ unit: 'REQUEST' }),
      m({ window: 'DAY' }),
    ]) {
      expect(() => meterWindowsFor(ts, bad)).toThrow(
        /THEIRSTACK_API is bound only to a RECORD \/ MONTH meter of at most 200/,
      )
    }
    expect(() => meterWindowsFor({ ...ts, accountKey: `#source:${uuid(7)}` }, null)).toThrow(
      MeterBindingRefusedError,
    )
  })
})

describe('worker options carry ceilings', () => {
  const ledger = { leaseMs: 300_000, runMaxAgeMs: 7_200_000 }
  const ok = {
    owner: 'api-1',
    poolSize: 2,
    heartbeatMs: 60_000,
    runDeadlineMs: 3_600_000,
    deadlineGraceMs: 60_000,
    shutdownBudgetMs: 45_000,
  }

  it('accepts the defaults against the ledger defaults', () => {
    expect(() => validateWorkerOptions(ok, ledger)).not.toThrow()
    expect(() =>
      validateWorkerOptions({ ...ok, poolSize: 8, heartbeatMs: 100_000 }, ledger),
    ).not.toThrow()
    expect(() =>
      validateWorkerOptions({ ...ok, runDeadlineMs: 7_100_000, deadlineGraceMs: 100_000 }, ledger),
    ).not.toThrow()
  })

  it.each([
    [{ owner: 'Bad Owner' }, /owner/],
    [{ poolSize: 0 }, /poolSize/],
    [{ poolSize: 9 }, /poolSize/],
    [{ poolSize: 1.5 }, /poolSize/],
    [{ heartbeatMs: 100_001 }, /third of the lease/],
    [{ heartbeatMs: 0 }, /third of the lease/],
    [{ runDeadlineMs: 0 }, /positive/],
    [{ deadlineGraceMs: -1 }, /positive/],
    [{ runDeadlineMs: 7_100_000, deadlineGraceMs: 100_001 }, /RUN_MAX_AGE/],
  ])('refuses %o', (over, message) => {
    expect(() => validateWorkerOptions({ ...ok, ...over }, ledger)).toThrow(message)
  })

  it('the owner pattern is anchored at both ends', () => {
    expect(() => validateWorkerOptions({ ...ok, owner: 'api-1 X' }, ledger)).toThrow(
      'worker: invalid owner',
    )
  })
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('setting a run up: every refusal is named on the run row', () => {
  const setup = async (w: ReturnType<typeof world>) => {
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    return { r, message: w.finishes[0]?.ending.errorMessage }
  }

  it.each([
    [{ row: null }, 'the claimed run has no row'],
    [{ row: { host_key: null } }, 'the run`s source has no host key or manifest entry'],
    [{ row: { manifest_id: null } }, 'the run`s source has no host key or manifest entry'],
    [{ entry: 'MISSING' as const }, 'the run`s catalog entry or host policy is gone'],
    [{ policy: 'MISSING' as const }, 'the run`s catalog entry or host policy is gone'],
    [{ registry: new JobSourceRegistry([]) }, 'REMOTIVE_API has no reporting adapter'],
  ])('%o', async (opts, message) => {
    let collected = false
    const w = world({
      ...opts,
      collect: async () => {
        collected = true
        return batch('EXHAUSTED')
      },
    })
    const { r, message: persisted } = await setup(w)
    expect(r).toMatchObject({ outcome: 'FAILED', errorCode: 'ADAPTER_INVARIANT', finished: true })
    expect(persisted).toBe(message)
    expect(collected).toBe(false)
    // a run that never got a context has no ban to write again, and finishes ITS run
    expect(w.log).not.toContain('ban')
    expect(w.finishes.map((f) => f.runId)).toEqual([uuid(101)])
  })

  it('a refused meter binding is named too', async () => {
    const w = world({
      row: { meter_account_key: 'someone:else', meter_unit: 'REQUEST', meter_window: 'DAY' },
    })
    const { message } = await setup(w)
    expect(message).toBe('the source`s meter is not the claimed run`s account')
  })
})

describe('what a run is handed', () => {
  it('reads ITS run row, parses the snapshot with its version, and builds the context from both', async () => {
    let seen: CollectionContext | null = null
    const w = world({
      collect: async (_c, ctx) => {
        seen = ctx
        await ctx.checkpoints.savePage({ observations: [], checkpoint: PAGE_ONE })
        return batch('EXHAUSTED')
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(w.readIds).toEqual([uuid(101)])
    expect(w.finishes.map((f) => f.runId)).toEqual([uuid(101)])
    expect(w.configs).toEqual([{ a: 1, configVersion: 3 }])
    expect(seen!.policyVersion).toBe(4)
    expect(seen!.secrets).toEqual(['sekrit-key'])
    expect(seen!.deadline.getTime()).toBe(NOW.getTime() + 120)
    expect(seen!.now()).toBe(NOW)
    // Task 4.6: the page goes through the record store, under the page-write budget H = 20 ms
    // (statement AND lock timeout), fenced on THIS run's handle, and moves the checkpoint.
    expect(w.saves[0]).toMatchObject({
      sql: "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
      params: ['20ms', '20ms'],
    })
    expect(w.saves[1]?.params.slice(0, 3)).toEqual([uuid(101), 'spec:1', 1])
    const update = w.saves.at(-1)
    expect(update?.sql).toMatch(/^\s*UPDATE job_collection_runs\s+SET checkpoint = COALESCE/)
    expect(JSON.parse(String(update?.params[0]))).toMatchObject({ position: PAGE_ONE.position })
    expect(update?.params.slice(1, 5)).toEqual([0, 0, 0, 0])
    expect(update?.params.slice(-3)).toEqual([uuid(101), 'spec:1', 1])
  })

  it('heldIdentityKeys asks the store for THIS run`s type and THIS source`s namespace (sources-12)', async () => {
    const held: unknown[][] = []
    let answer: ReadonlySet<string> | undefined
    const w = world({
      deps: {
        db: {
          async execute(query: SQL) {
            const q = dialect.sqlToQuery(query)
            if (/FROM job_source_records/.test(q.sql)) {
              held.push(q.params)
              return { rows: [{ identity_key: '["a"]' }] }
            }
            if (!/FROM job_collection_runs r\s+JOIN job_sources s/.test(q.sql)) return { rows: [] }
            return { rows: [{ ...RUN_ROW, namespace: 'nextleveljobs' }] }
          },
        } as unknown as MeterDb,
      },
      collect: async (_c, ctx) => {
        answer = await ctx.heldIdentityKeys?.(['["a"]', '["b"]'])
        return batch('EXHAUSTED')
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(held).toEqual([['REMOTIVE_API', 'nextleveljobs', '["[\\"a\\"]","[\\"b\\"]"]']])
    expect(answer).toEqual(new Set(['["a"]']))
  })

  /**
   * CR-L-1 / SO-E2 (sources-09 fix round 1): the >cap, second-chunk-fails case. A page above
   * `MAX_OBSERVATIONS_PER_PAGE` is written in chunks, each its own transaction, so when a later
   * chunk fails the earlier ones are COMMITTED — their observations and the `received` they moved
   * are on this run already. The provider discards the whole page all the same, so the ending must
   * add only the part that never landed, or the committed chunks sit in `received` twice.
   */
  it('a chunked page whose second chunk fails counts only the chunks that never landed', async () => {
    const observations = identityObservations(
      Array.from({ length: MAX_OBSERVATIONS_PER_PAGE + 100 }, (_, i) => `k${i}`),
      'n',
    )
    let chunk = 0
    const w = world({
      deps: {
        db: {
          // The worker's own read of the claimed run's row, as in the default double.
          async execute(query: SQL) {
            const q = dialect.sqlToQuery(query)
            if (!/FROM job_collection_runs r\s+JOIN job_sources s/.test(q.sql)) return { rows: [] }
            return { rows: [{ ...RUN_ROW }] }
          },
          // One transaction per chunk. The first commits, the second fails the way a statement
          // timeout on a page above the cap does. The chunk's own body is NOT run here: what is
          // under test is which of them the worker counts, and the store writes themselves have
          // their own specs (`source-record.store`) and the integration suite.
          async transaction() {
            chunk += 1
            if (chunk > 1) throw new Error('canceling statement due to statement timeout')
            return undefined
          },
        } as unknown as MeterDb,
      },
      collect: async (_c, ctx) => {
        await ctx.checkpoints
          .savePage({ observations, checkpoint: PAGE_ONE })
          .catch(() => undefined)
        // What the provider does after a failed page write: the WHOLE page goes to `discarded`
        // (`discardPageCounts`), and the attempt ends on PERSISTENCE.
        return {
          ...batch('ERROR', 'PERSISTENCE'),
          counts: {
            raw: observations.length,
            normalized: 0,
            invalid: 0,
            quarantined: 0,
            discarded: observations.length,
          },
        }
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    const ending = w.finishes[0]?.ending as RunEnding
    // 500 committed with the first chunk, so only the remaining 100 are counted here.
    expect({ refused: ending.refused, lost: ending.lost }).toEqual({ refused: 0, lost: 100 })
  })

  it('CR-M-2: a page whose one identity exceeds the store cap writes nothing at all', async () => {
    let refused: unknown = null
    const w = world({
      collect: async (_c, ctx) => {
        const observations = [
          ...identityObservations(['ok'], 'n'),
          ...identityObservations(
            Array.from({ length: 501 }, () => 'same'),
            'n',
          ),
        ]
        refused = await ctx.checkpoints
          .savePage({ observations, checkpoint: PAGE_ONE })
          .catch((e: unknown) => e)
        return batch('EXHAUSTED')
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(refused).toBeInstanceOf(RangeError)
    expect(w.saves).toEqual([])
  })

  it('a 403 on the entry`s SOURCE scope bans nothing (the scope comes from the catalog entry)', async () => {
    const w = world({
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' }).catch(() => undefined)
        return batch('ERROR', 'ACCESS_POLICY')
      },
      deps: {
        transport: async () => {
          const { SourceBlockedError } = await import('../http/source-errors')
          throw new SourceBlockedError('h.example', 403)
        },
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r).toMatchObject({ errorCode: 'ACCESS_POLICY' })
    expect(w.log).not.toContain('ban')
  })

  it('a metered source is bound to the run`s account at its meter row`s unit and window', async () => {
    const accountKey = 'jsearch:main'
    const w = world({
      claims: [claimed(1, { accountKey })],
      row: {
        meter_account_key: accountKey,
        meter_unit: 'REQUEST',
        meter_window: 'MONTH',
        meter_limit: '7',
      },
      collect: async (_c, ctx) => {
        await ctx.meter.reserve('REQUEST', 1)
        return batch('EXHAUSTED')
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(w.meterBindings).toEqual([{ accountKey, windows: { REQUEST: 'MONTH' } }])
    expect(w.log).toContain('meter:reserve')
  })

  it.each([
    ['200', 'SUCCEEDED'],
    [null, 'FAILED'],
  ])('a TheirStack meter limit read as %s binds or is refused', async (limit, outcome) => {
    const accountKey = 'theirstack:main'
    const ts = {
      type: 'THEIRSTACK_API',
      parseConfig: (raw: unknown) => raw,
      collectReport: async () => batch('EXHAUSTED'),
    } as unknown as ReportingJobSourceProvider
    const w = world({
      claims: [claimed(1, { accountKey, sourceType: 'THEIRSTACK_API' })],
      registry: new JobSourceRegistry([new ReportingAdapter(ts, { allowedHosts: ['h.example'] })]),
      row: {
        meter_account_key: accountKey,
        meter_unit: 'RECORD',
        meter_window: 'MONTH',
        meter_limit: limit,
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r?.outcome).toBe(outcome)
  })
})

describe('the worker`s own clock', () => {
  it('without an injected clock, the deadline runs from the real now', async () => {
    let deadline = 0
    const w = world({
      deps: { now: undefined },
      collect: async (_c, ctx) => {
        deadline = ctx.deadline.getTime()
        return batch('EXHAUSTED')
      },
    })
    const before = Date.now()
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(deadline).toBeGreaterThanOrEqual(before + 120)
    expect(deadline).toBeLessThanOrEqual(Date.now() + 120)
  })
})

describe('the heartbeat, the deadline and the end of a run', () => {
  it('a successful heartbeat renews the local lease, so a long run keeps sending', async () => {
    let beats = 0
    let clock = 0
    const w = world({
      heartbeat: async () => {
        beats += 1
        return true
      },
      deps: { transport: async () => 'ok', monotonicNow: () => clock },
      options: { runDeadlineMs: 5_000, deadlineGraceMs: 100 },
      collect: async (_c, ctx) => {
        // Three steps of 0.7 of the lease (at least six beats): only a renewal carries the run past its end.
        for (let step = 0; step < 3; step += 1) {
          clock += LEASE_MS * 0.7
          const seen = beats
          // Each step waits for two more beats, so the lease is renewed before the next step moves the clock.
          await vi.waitFor(() => expect(beats).toBeGreaterThanOrEqual(seen + 2), {
            timeout: 2_000,
          })
        }
        await ctx.fetchText({ url: 'https://h.example/x' })
        return batch('EXHAUSTED')
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r?.outcome).toBe('SUCCEEDED')
  })

  it('U11: a run on a host WITH a request budget is capped at its requestsPerRun (the 2nd request is refused)', async () => {
    let sends = 0
    const w = world({
      // entry.requestsPerRun is 1; the budget makes the runtime ceiling apply.
      requestBudget: { perMinute: 5, perHour: 100 },
      deps: {
        transport: async () => {
          sends += 1
          return 'ok'
        },
      },
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' })
        await ctx.fetchText({ url: 'https://h.example/x' }) // refused before I/O: ceiling is 1
        return batch('EXHAUSTED')
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r?.outcome).toBe('FAILED')
    expect(w.finishes[0]?.ending.errorCode).toBe('REQUEST_CEILING')
    expect(sends).toBe(1)
  })

  it('U11: a run on a host with NO budget is UNLIMITED — both requests are sent (T7/U2 unchanged)', async () => {
    let sends = 0
    const w = world({
      deps: {
        transport: async () => {
          sends += 1
          return 'ok'
        },
      },
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' })
        await ctx.fetchText({ url: 'https://h.example/x' })
        return batch('EXHAUSTED')
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r?.outcome).toBe('SUCCEEDED')
    expect(sends).toBe(2)
  })

  it('a heartbeat that cannot reach the database is not a fence, and is not an unhandled error', async () => {
    let failed = 0
    const w = world({
      heartbeat: async () => {
        failed += 1
        throw new Error('db down')
      },
      deps: { transport: async () => 'ok' },
      options: { runDeadlineMs: 5_000, deadlineGraceMs: 100 },
      collect: async (_c, ctx) => {
        await vi.waitFor(() => expect(failed).toBeGreaterThanOrEqual(2), { timeout: 2_000 })
        await ctx.fetchText({ url: 'https://h.example/x' })
        return batch('EXHAUSTED')
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r?.outcome).toBe('SUCCEEDED')
  })

  it('after the run, its timers stop and its context refuses whatever the adapter still tries', async () => {
    let beats = 0
    let late: unknown = null
    let sends = 0
    const w = world({
      heartbeat: async () => {
        beats += 1
        return true
      },
      deps: {
        transport: async () => {
          sends += 1
          return 'ok'
        },
      },
      collect: async (_c, ctx) => {
        setTimeout(() => {
          ctx.fetchText({ url: 'https://h.example/x' }).catch((e: unknown) => {
            late = e
          })
        }, 50)
        await sleep(45)
        return batch('EXHAUSTED')
      },
    })
    // Fake clock: the late request (50 ms) always comes after the run's end (45 ms).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let beatsAtEnd = -1
    try {
      const running = w.worker.runDue({ cycleId: uuid(1) })
      await vi.advanceTimersByTimeAsync(45)
      await running
      beatsAtEnd = beats
      await vi.advanceTimersByTimeAsync(120)
    } finally {
      vi.useRealTimers()
    }
    expect(beats).toBe(beatsAtEnd)
    expect((late as { code?: string } | null)?.code).toBe('CANCELLED')
    expect(sends).toBe(0)
  })

  it('the deadline aborts the signal; an adapter that stops then ends PARTIAL / DEADLINE before the grace', async () => {
    let reason: unknown = null
    const w = world({
      options: { runDeadlineMs: 120 },
      collect: (_c, ctx) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => {
            reason = ctx.signal.reason
            resolve(batch('EXHAUSTED'))
          })
        }),
    })
    vi.useFakeTimers()
    let r: Awaited<ReturnType<typeof w.worker.runDue>>[number] | undefined
    try {
      const running = w.worker.runDue({ cycleId: uuid(1) })
      await vi.advanceTimersByTimeAsync(119)
      expect(reason).toBeNull()
      await vi.advanceTimersByTimeAsync(1)
      expect(reason).toBe('DEADLINE')
      // The clock stands still from here, so the run ends without its grace.
      ;[r] = await running
    } finally {
      vi.useRealTimers()
    }
    expect(w.finishes[0]?.ending).toEqual({
      outcome: 'PARTIAL',
      errorCode: 'DEADLINE',
      errorMessage: 'the run reached its deadline',
      // U2: the run's context counted what it sent; this adapter stopped before any request.
      metrics: {
        requestCount: 0,
        bytesRead: 0,
        lastHttpStatus: null,
        envelopeFingerprint: null,
        validatorsSeen: false,
        maxPageBytes: 0,
        nextValidators: null,
      },
      // sources-09: the adapter did return a batch before the grace ran out, and it read nothing.
      refused: 0,
      quarantined: 0,
      lost: 0,
    })
    expect(r?.outcome).toBe('PARTIAL')
  })

  it('an adapter that never settles is ended only after the deadline AND its grace', async () => {
    const started = Date.now()
    const w = world({ collect: () => new Promise(() => {}) })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(Date.now() - started).toBeGreaterThanOrEqual(175)
    expect(w.finishes[0]?.ending.errorMessage).toBe(
      'the adapter did not settle within the deadline grace',
    )
  })

  it('shutdown releases what the worker owns, and is a no-op when it owns nothing', async () => {
    let closed = 0
    const w = world({
      deps: {
        close: async () => {
          closed += 1
        },
      },
    })
    await w.worker.onModuleDestroy()
    expect(closed).toBe(1)
    await expect(world().worker.onModuleDestroy()).resolves.toBeUndefined()
  })
})

describe('graceful shutdown (self-heal 2026-12-12)', () => {
  const longRun = { runDeadlineMs: 5_000, deadlineGraceMs: 1_000 }

  it('a run in flight is cancelled and FINISHED as CANCELLED / CANCELLED before close', async () => {
    let reason: unknown = null
    let started = false
    let closedAfter: string[] = []
    const w = world({
      options: longRun,
      // The adapter answers its abort the way a real one can: with a FAILED transport batch.
      collect: (_c, ctx) => {
        started = true
        return new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => {
            reason = ctx.signal.reason
            resolve(batch('ERROR', 'TRANSIENT_NETWORK'))
          })
        })
      },
      deps: {
        close: async () => {
          closedAfter = [...w.log]
        },
      },
    })
    const pass = await w.worker.startDue({ cycleId: uuid(1) })
    expect(pass.claimed).toBe(1)
    await vi.waitFor(() => expect(started).toBe(true))
    await w.worker.onModuleDestroy()
    expect(reason).toBe('CANCELLED')
    expect(w.finishes[0]?.ending).toMatchObject({
      outcome: 'CANCELLED',
      errorCode: 'CANCELLED',
      errorMessage: 'the worker shut down before the run ended',
    })
    expect(closedAfter).toContain('finish:CANCELLED')
    const [report] = await pass.settled
    expect(report?.outcome).toBe('CANCELLED')
  })

  it('an adapter that THROWS on the abort still ends CANCELLED, not a counted failure', async () => {
    let started = false
    const w = world({
      options: longRun,
      collect: (_c, ctx) => {
        started = true
        return new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
      },
    })
    await w.worker.startDue({ cycleId: uuid(1) })
    await vi.waitFor(() => expect(started).toBe(true))
    await w.worker.onModuleDestroy()
    expect(w.finishes[0]?.ending.outcome).toBe('CANCELLED')
    expect(w.finishes[0]?.ending.errorCode).toBe('CANCELLED')
  })

  it('AC 3: runs that do not settle within the budget leave shutdown bounded; recovery ends them', async () => {
    let closed = 0
    const w = world({
      options: { ...longRun, shutdownBudgetMs: 60 },
      collect: () => new Promise(() => {}),
      deps: {
        close: async () => {
          closed += 1
        },
      },
    })
    vi.useFakeTimers()
    try {
      await w.worker.startDue({ cycleId: uuid(1) })
      await vi.advanceTimersByTimeAsync(10)
      const stop = w.worker.onModuleDestroy()
      await vi.advanceTimersByTimeAsync(59)
      expect(closed).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(closed).toBe(1)
      await stop
    } finally {
      vi.useRealTimers()
    }
    expect(w.finishes).toHaveLength(0)
  })

  it('after shutdown began, no pass claims and the manual path is refused', async () => {
    const w = world()
    await w.worker.onModuleDestroy()
    const pass = await w.worker.startDue({ cycleId: uuid(1) })
    expect(pass.claimed).toBe(0)
    expect(w.log.some((l) => l.startsWith('claim'))).toBe(false)
    await expect(
      w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(9), actor: 'a' }),
    ).resolves.toEqual({ kind: 'REFUSED', reason: 'SHUTTING_DOWN' })
  })

  it('fix round 1: a claim in flight when the shutdown begins is awaited; its run is cancelled before the adapter starts', async () => {
    let answer: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      answer = resolve
    })
    let adapterCalls = 0
    let notified = 0
    let closed = 0
    let closedAfter: string[] = []
    const w = world({
      options: longRun,
      claimGate: gate,
      collect: async () => {
        adapterCalls += 1
        return batch('EXHAUSTED')
      },
      deps: {
        onRunEnded: () => {
          notified += 1
        },
        close: async () => {
          closed += 1
          closedAfter = [...w.log]
        },
      },
    })
    const pass = w.worker.startDue({ cycleId: uuid(1) })
    await vi.waitFor(() => expect(w.log.some((l) => l.startsWith('claim'))).toBe(true))
    const stop = w.worker.onModuleDestroy()
    await sleep(20)
    expect(closed).toBe(0)
    answer()
    await stop
    const [report] = await (await pass).settled
    expect(adapterCalls).toBe(0)
    expect(report?.outcome).toBe('CANCELLED')
    expect(w.finishes[0]?.ending).toMatchObject({
      outcome: 'CANCELLED',
      errorCode: 'CANCELLED',
      errorMessage: 'the worker shut down before the run ended',
    })
    expect(closedAfter).toContain('finish:CANCELLED')
    // A run that ends during the shutdown skips its post-run step: the pool is about to close.
    expect(notified).toBe(0)
  })

  it('fix round 1: a manual claim in flight when the shutdown begins is awaited and cancelled too', async () => {
    let answer: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      answer = resolve
    })
    let closed = 0
    const w = world({
      options: longRun,
      claimGate: gate,
      deps: {
        close: async () => {
          closed += 1
        },
      },
    })
    const manual = w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(9), actor: 'a' })
    await vi.waitFor(() => expect(w.log.some((l) => l.startsWith('claim'))).toBe(true))
    const stop = w.worker.onModuleDestroy()
    await sleep(20)
    expect(closed).toBe(0)
    answer()
    await stop
    expect(closed).toBe(1)
    await expect(manual).resolves.toMatchObject({ kind: 'RAN', report: { outcome: 'CANCELLED' } })
    expect(w.log).toContain('finish:CANCELLED')
  })

  it('fix round 1: a post-run step still running when the shutdown begins is awaited before close', async () => {
    let done: () => void = () => undefined
    let closed = 0
    const w = world({
      options: longRun,
      deps: {
        onRunEnded: () =>
          new Promise<void>((resolve) => {
            done = resolve
          }),
        close: async () => {
          closed += 1
        },
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    const stop = w.worker.onModuleDestroy()
    await sleep(20)
    expect(closed).toBe(0)
    done()
    await stop
    expect(closed).toBe(1)
  })

  it('fix round 1: the budget still bounds a claim that never answers, and says so', async () => {
    const warns: string[] = []
    let closed = 0
    const w = world({
      options: { ...longRun, shutdownBudgetMs: 60 },
      claimGate: new Promise<void>(() => {}),
      deps: {
        logger: { warn: (m: string) => warns.push(m), error: () => undefined },
        close: async () => {
          closed += 1
        },
      },
    })
    vi.useFakeTimers()
    try {
      void w.worker.startDue({ cycleId: uuid(1) })
      await vi.advanceTimersByTimeAsync(5)
      const stop = w.worker.onModuleDestroy()
      await vi.advanceTimersByTimeAsync(59)
      expect(closed).toBe(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(closed).toBe(1)
      await stop
    } finally {
      vi.useRealTimers()
    }
    expect(warns).toEqual([
      'run worker shutdown: 1 run(s) or claim(s) did not finish within 60 ms; start-up recovery ends them',
    ])
  })

  describe('a ban refused after its run ended is written before close', () => {
    /** Cycle 1's requests answer after their run ended (`refuse`); any later cycle hangs. */
    function lateBans(opts: {
      failures?: number
      requests?: number
      shutdownBudgetMs?: number
      onWrite?: (n: number) => Promise<unknown>
    }) {
      const refusals: ((e: unknown) => void)[] = []
      const state = { attempts: 0, written: [] as HostBan[], atClose: -1, warns: [] as string[] }
      let failures = opts.failures ?? 0
      let collected = 0
      const w = world({
        options: { ...longRun, shutdownBudgetMs: opts.shutdownBudgetMs ?? 45_000 },
        collect: async (_c, ctx) => {
          collected += 1
          if (collected > 1) return new Promise(() => {})
          await Promise.all(
            Array.from({ length: opts.requests ?? 1 }, (_, i) =>
              ctx.fetchText({ url: `https://h.example/${i}` }).catch(() => undefined),
            ),
          )
          return batch('ERROR', 'DEADLINE')
        },
        deps: {
          logger: { warn: (m: string) => state.warns.push(m), error: () => undefined },
          transport: () =>
            new Promise<string>((_resolve, reject) => {
              refusals.push(reject)
            }),
          recordBan: async (ban) => {
            state.attempts += 1
            if (failures > 0) {
              failures -= 1
              throw new Error('db down')
            }
            await opts.onWrite?.(state.attempts)
            state.written.push(ban)
          },
          close: async () => {
            state.atClose = state.written.length
          },
        },
      })
      const refuse = (i = 0) => refusals[i]?.(new SourceRateLimitedError('h.example'))
      return { w, state, refuse }
    }

    it('when only the late retry is left', async () => {
      const { w, state, refuse } = lateBans({ failures: 3 })
      await w.worker.runDue({ cycleId: uuid(1) })
      refuse()
      // its three attempts fail; the next one is due only after half a minute
      await vi.waitFor(() => expect(state.attempts).toBe(3), { timeout: 4_000 })
      await sleep(10)
      expect(state.written).toEqual([])
      await w.worker.onModuleDestroy()
      expect(state.atClose).toBe(1)
      expect(state.written).toEqual([
        expect.objectContaining({ hostKey: 'h.example', reason: 'HTTP_429' }),
      ])
    }, 8_000)

    it('when its first attempts still run', async () => {
      const { w, state, refuse } = lateBans({ failures: 1 })
      await w.worker.runDue({ cycleId: uuid(1) })
      refuse()
      await vi.waitFor(() => expect(state.attempts).toBe(1))
      expect(state.written).toEqual([])
      await w.worker.onModuleDestroy()
      expect(state.atClose).toBe(1)
      expect(state.warns).toEqual([])
    })

    it('when it arrives while the shutdown writes another one', async () => {
      let firstWritten = () => {}
      const first = new Promise<void>((resolve) => {
        firstWritten = resolve
      })
      const { w, state, refuse } = lateBans({
        requests: 2,
        onWrite: (n) => (n === 1 ? first : sleep(20)),
      })
      await w.worker.runDue({ cycleId: uuid(1) })
      refuse(0)
      await vi.waitFor(() => expect(state.attempts).toBe(1))
      // Fake clock: the ban write budget (5 s) cannot run out between the shutdown and `firstWritten`.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const stop = w.worker.onModuleDestroy()
        await vi.advanceTimersByTimeAsync(5)
        refuse(1)
        await vi.advanceTimersByTimeAsync(5)
        firstWritten()
        await vi.advanceTimersByTimeAsync(20)
        await stop
      } finally {
        vi.useRealTimers()
      }
      expect(state.atClose).toBe(2)
    })

    it('when the runs have used up the shutdown budget', async () => {
      const { w, state, refuse } = lateBans({ failures: 1, shutdownBudgetMs: 20 })
      await w.worker.runDue({ cycleId: uuid(1) })
      await w.worker.startDue({ cycleId: uuid(2) }) // never settles
      refuse()
      await vi.waitFor(() => expect(state.attempts).toBe(1))
      await w.worker.onModuleDestroy()
      expect(state.warns).toEqual([expect.stringContaining('did not finish within 20 ms')])
      expect(state.atClose).toBe(1)
    })

    it('and a write that never settles holds the close for its own budget only', async () => {
      const { w, state, refuse } = lateBans({ onWrite: () => new Promise(() => {}) })
      await w.worker.runDue({ cycleId: uuid(1) })
      refuse()
      await vi.waitFor(() => expect(state.attempts).toBe(1))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const stop = w.worker.onModuleDestroy()
        await vi.advanceTimersByTimeAsync(SHUTDOWN_BAN_BUDGET_MS - 1)
        expect(state.atClose).toBe(-1)
        await vi.advanceTimersByTimeAsync(1)
        await stop
      } finally {
        vi.useRealTimers()
      }
      expect(state.atClose).toBe(0)
      expect(state.warns).toEqual([
        `run worker shutdown: 1 host ban(s) not recorded within ${SHUTDOWN_BAN_BUDGET_MS} ms`,
      ])
    })
  })

  it('fix round 1: a shutdown with nothing in flight closes at once and warns nothing', async () => {
    const warns: string[] = []
    let closed = 0
    const w = world({
      options: { shutdownBudgetMs: 60_000 },
      deps: {
        logger: { warn: (m: string) => warns.push(m), error: () => undefined },
        close: async () => {
          closed += 1
        },
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    vi.useFakeTimers()
    try {
      const stop = w.worker.onModuleDestroy()
      await vi.advanceTimersByTimeAsync(0)
      expect(closed).toBe(1)
      await stop
    } finally {
      vi.useRealTimers()
    }
    expect(warns).toEqual([])
  })

  it('fix round 1: when the budget runs out, the run timers stop (no heartbeat against a closed pool)', async () => {
    let beats = 0
    const w = world({
      options: { ...longRun, shutdownBudgetMs: 50 },
      collect: () => new Promise(() => {}),
      heartbeat: async () => {
        beats += 1
        return true
      },
    })
    await w.worker.startDue({ cycleId: uuid(1) })
    await vi.waitFor(() => expect(beats).toBeGreaterThan(0), { timeout: 4_000 })
    await w.worker.onModuleDestroy()
    const atClose = beats
    await sleep(100) // five heartbeat periods (heartbeatMs 20)
    expect(beats).toBe(atClose)
  })

  it('fix round 1: an adapter that answers the abort with its own verdict keeps it', async () => {
    let started = false
    const w = world({
      options: longRun,
      collect: (_c, ctx) => {
        started = true
        return new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve(batch('ERROR', 'PARSE_DRIFT')))
        })
      },
    })
    await w.worker.startDue({ cycleId: uuid(1) })
    await vi.waitFor(() => expect(started).toBe(true))
    await w.worker.onModuleDestroy()
    expect(w.finishes[0]?.ending).toMatchObject({ outcome: 'FAILED', errorCode: 'PARSE_DRIFT' })
  })

  it('the shutdown budget is a positive option', () => {
    expect(() => world({ options: { shutdownBudgetMs: 0 } })).toThrow(/shutdown budget/)
  })
})

describe('shutdownEnding', () => {
  const base: RunEnding = { outcome: 'FAILED', errorCode: 'TRANSIENT_NETWORK' }
  const open = { closed: 'CANCELLED', banCode: null, unrecordedBan: null } as const
  const threw = { kind: 'THREW', error: new Error('x') } as const

  it('keeps the ending of a run the shutdown did not cut', () => {
    expect(shutdownEnding(base, false, open, threw)).toBe(base)
  })

  it('keeps a ban, a fence or a deadline that closed the run first', () => {
    for (const closed of ['BANNED', 'FENCED', 'DEADLINE'] as const) {
      expect(shutdownEnding(base, true, { ...open, closed }, threw)).toBe(base)
    }
  })

  it('never overrides a batch that SUCCEEDED', () => {
    const ok: RunEnding = { outcome: 'SUCCEEDED', errorCode: null }
    const settled = { kind: 'BATCH', batch: batch('EXHAUSTED') } as const
    expect(shutdownEnding(ok, true, open, settled)).toBe(ok)
  })

  it('fix round 1: a batch the adapter settled with its own verdict keeps it', () => {
    for (const code of ['PARSE_DRIFT', 'UPSTREAM', 'COST_STOP'] as const) {
      const own: RunEnding = { outcome: 'FAILED', errorCode: code }
      const settled = { kind: 'BATCH', batch: batch('ERROR', code) } as const
      expect(shutdownEnding(own, true, open, settled)).toBe(own)
    }
  })

  it('fix round 1: a CANCELLED batch or an aborted fetch (TRANSIENT_NETWORK) ends CANCELLED', () => {
    const cancelled = { kind: 'BATCH', batch: batch('CANCELLED') } as const
    const neutral: RunEnding = { outcome: 'CANCELLED', errorCode: 'CANCELLED' }
    expect(shutdownEnding(neutral, true, open, cancelled).errorMessage).toBe(
      'the worker shut down before the run ended',
    )
    const aborted = { kind: 'BATCH', batch: batch('ERROR', 'TRANSIENT_NETWORK') } as const
    expect(shutdownEnding(base, true, open, aborted)).toMatchObject({
      outcome: 'CANCELLED',
      errorCode: 'CANCELLED',
    })
  })

  it('fix round 1: a coded throw keeps its verdict unless the code is abort-shaped', () => {
    const drift: RunEnding = { outcome: 'FAILED', errorCode: 'PARSE_DRIFT' }
    const coded = (code: string) =>
      ({ kind: 'THREW', error: Object.assign(new Error(code), { code }) }) as const
    expect(shutdownEnding(drift, true, open, coded('PARSE_DRIFT'))).toBe(drift)
    for (const code of ['CANCELLED', 'TRANSIENT_NETWORK']) {
      expect(shutdownEnding(base, true, open, coded(code)).outcome).toBe('CANCELLED')
    }
  })

  it('a cut run that threw uncoded or never settled ends CANCELLED / CANCELLED', () => {
    expect(shutdownEnding(base, true, open, threw)).toEqual({
      outcome: 'CANCELLED',
      errorCode: 'CANCELLED',
      errorMessage: 'the worker shut down before the run ended',
    })
    expect(shutdownEnding(base, true, open, { kind: 'UNSETTLED' }).outcome).toBe('CANCELLED')
  })
})

describe('the manual path and the pool boundaries', () => {
  it('a manual claim holds its slot while it claims, and passes the owner and the source', async () => {
    const args: unknown[] = []
    const w = world({ claims: [] })
    const ledger = (w.worker as unknown as { deps: WorkerDeps }).deps.ledger as {
      claimSource: WorkerDeps['ledger']['claimSource']
    }
    const real = ledger.claimSource
    ledger.claimSource = async (input) => {
      args.push(input)
      return real(input)
    }
    await w.worker.start()
    await Promise.all([
      w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) }),
      w.worker.runDue({ cycleId: uuid(1) }),
    ])
    expect(w.log.filter((l) => l.startsWith('claim'))).toEqual(['claimSource', 'claim:1'])
    expect(args).toEqual([{ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6), owner: 'spec' }])
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(w.log.filter((l) => l.startsWith('claim')).at(-1)).toBe('claim:2')
  })

  it('the enable catch-up purpose reaches claimSource unchanged', async () => {
    const args: unknown[] = []
    const w = world()
    const ledger = (w.worker as unknown as { deps: WorkerDeps }).deps.ledger as {
      claimSource: WorkerDeps['ledger']['claimSource']
    }
    const real = ledger.claimSource
    ledger.claimSource = async (input) => {
      args.push(input)
      return real(input)
    }
    await w.worker.runSource({
      cycleId: uuid(1),
      sourceId: uuid(5),
      actor: uuid(6),
      purpose: 'ENABLE_CATCH_UP',
    })
    expect(args).toEqual([
      {
        cycleId: uuid(1),
        sourceId: uuid(5),
        actor: uuid(6),
        purpose: 'ENABLE_CATCH_UP',
        owner: 'spec',
      },
    ])
  })

  it('a refused manual claim runs nothing', async () => {
    const w = world()
    const ledger = (w.worker as unknown as { deps: WorkerDeps }).deps.ledger as {
      claimSource: unknown
    }
    ledger.claimSource = async () => ({ kind: 'REFUSED', reason: 'HOST_BUSY' })
    expect(
      await w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) }),
    ).toEqual({
      kind: 'REFUSED',
      reason: 'HOST_BUSY',
    })
    expect(w.log).not.toContain('finish:SUCCEEDED')
  })

  it('with one slot taken, a pass claims exactly the one free slot', async () => {
    let release: () => void = () => undefined
    const w = world({
      claims: [claimed(1)],
      collect: () =>
        new Promise((resolve) => {
          release = () => resolve(batch('EXHAUSTED'))
        }),
      options: { runDeadlineMs: 5_000, deadlineGraceMs: 100 },
    })
    const first = w.worker.runClaimed(claimed(7))
    await sleep(5)
    const second = w.worker.runDue({ cycleId: uuid(1) })
    await vi.waitFor(() => expect(w.log.some((l) => l.startsWith('claim'))).toBe(true))
    expect(w.log.filter((l) => l.startsWith('claim'))).toEqual(['claim:1'])
    release()
    release()
    await Promise.all([first, second])
  })
})

describe('U10 detail tail wiring (ADR 6a #4)', () => {
  function withPort() {
    const calls = { claim: 0 }
    let received: DetailTailPortDeps | undefined
    const port: DetailTailPort = {
      claim: async () => {
        calls.claim += 1
        return []
      },
      writeFound: async () => 'DONE',
      recordGone: async () => 'GONE',
      fail: async () => 'RETRY',
      release: async () => undefined,
    }
    const factory = (d: DetailTailPortDeps) => {
      received = d
      return port
    }
    return { factory, calls, deps: () => received }
  }
  const onDemand = async (): Promise<DetailOutcome> => ({ kind: 'GONE' })

  it('runs the tail after a SUCCEEDED list and builds the port from the run row', async () => {
    const t = withPort()
    const w = world({
      collectDetail: onDemand,
      detailPerRun: 5,
      collect: async () => batch('EXHAUSTED'),
      deps: { detailTailPortFactory: t.factory },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(t.calls.claim).toBe(1)
    expect(w.log).toContain('finish:SUCCEEDED')
    // The port's source and evidence fields come from the run row (namespace, adapter_version).
    expect(t.deps()).toMatchObject({
      source: { type: 'REMOTIVE_API', namespace: 'ns' },
      adapterVersion: 'r-1',
      configVersion: 3,
    })
    expect(t.deps()?.runId).toBe(claimed(1).runId)
  })

  it('does not run the tail when the list did not succeed', async () => {
    const t = withPort()
    const w = world({
      collectDetail: onDemand,
      detailPerRun: 5,
      collect: async () => batch('ERROR'),
      deps: { detailTailPortFactory: t.factory },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(t.calls.claim).toBe(0)
  })

  it('builds the tail at the boundary detailPerRun === 1', async () => {
    const t = withPort()
    const w = world({
      collectDetail: onDemand,
      detailPerRun: 1,
      collect: async () => batch('EXHAUSTED'),
      deps: { detailTailPortFactory: t.factory },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(t.calls.claim).toBe(1)
  })

  it('DETAIL_ONLY runs the tail with NO list request and finishes SUCCEEDED', async () => {
    const t = withPort()
    let listed = false
    const w = world({
      collectDetail: onDemand,
      detailPerRun: 5,
      collect: async () => {
        listed = true
        return batch('EXHAUSTED')
      },
      deps: { detailTailPortFactory: t.factory },
    })
    await w.worker.runDue({ cycleId: uuid(1), scope: 'DETAIL_ONLY' })
    expect(listed).toBe(false)
    expect(t.calls.claim).toBe(1)
    expect(w.log).toContain('finish:SUCCEEDED')
  })

  it('CR-M-7/SPEC-M-1: DETAIL_ONLY on a no-tail source issues NO list request (reads nothing)', async () => {
    let listed = false
    const w = world({
      // No collectDetail (IN_LIST) → no tail port; a DETAIL_ONLY run must STILL read no list, not
      // fall through to a full list request. Pre-CR-M-7 this listed; the `RunScope` doc forbids it.
      detailPerRun: 5,
      collect: async () => {
        listed = true
        return batch('EXHAUSTED')
      },
    })
    await w.worker.runDue({ cycleId: uuid(1), scope: 'DETAIL_ONLY' })
    expect(listed).toBe(false)
    expect(w.log).toContain('finish:SUCCEEDED')
  })

  it('builds no tail port for an IN_LIST adapter (no collectDetail)', async () => {
    let built = 0
    const w = world({
      detailPerRun: 5,
      deps: { detailTailPortFactory: () => ({ built: built++ }) as never },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(built).toBe(0)
  })

  it('builds no tail port when detailPerRun is 0, even for an ON_DEMAND adapter', async () => {
    let built = 0
    const w = world({
      collectDetail: onDemand,
      detailPerRun: 0,
      deps: { detailTailPortFactory: () => ({ built: built++ }) as never },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(built).toBe(0)
  })
})

describe('detailOnlyBatch', () => {
  it('is a clean SUCCEEDED batch with no observations and PARTIAL coverage', () => {
    const b = detailOnlyBatch('acme', 7)
    expect(b.outcome).toBe('SUCCEEDED')
    expect(b.coverage).toBe('PARTIAL')
    expect(b.observations).toEqual([])
    expect(b.requests).toEqual([])
    expect(b.invalidSamples).toEqual([])
    expect(b.counts).toEqual({ raw: 0, normalized: 0, invalid: 0, quarantined: 0, discarded: 0 })
    expect(b.scope).toEqual({ namespace: 'acme', query: null, configVersion: 7, window: null })
  })
})

describe('errors the worker names', () => {
  it('a refused binding and a setup refusal carry their own names', () => {
    expect(new MeterBindingRefusedError('x')).toMatchObject({
      name: 'MeterBindingRefusedError',
      message: 'x',
    })
    expect(new MeterBindingRefusedError('x')).toBeInstanceOf(RunSetupError)
    expect(new RunSetupError('y')).toMatchObject({ name: 'RunSetupError', message: 'y' })
  })

  it('the binding refusals say exactly what was refused', () => {
    expect(() =>
      meterWindowsFor(
        { accountKey: 'a:b', sourceId: uuid(7), sourceType: 'JSEARCH_API' },
        { accountKey: 'c:d', unit: 'REQUEST', window: 'DAY', limit: 1 },
      ),
    ).toThrow(new MeterBindingRefusedError('the source`s meter is not the claimed run`s account'))
  })
})

describe('endingOf: the sentences on the row', () => {
  const open = { closed: null, banCode: null, unrecordedBan: null } as const
  const b = { kind: 'BATCH', batch: batch('EXHAUSTED') } as const

  it('a ban, recorded or not, and a cancelled batch', () => {
    expect(
      endingOf(b, { closed: 'BANNED', banCode: 'ACCESS_POLICY', unrecordedBan: null }, []),
    ).toEqual({
      outcome: 'FAILED',
      errorCode: 'ACCESS_POLICY',
      errorMessage: 'the host refused a request; the run stopped',
    })
    expect(
      endingOf(b, { closed: 'BANNED', banCode: 'RATE_LIMIT', unrecordedBan: {} as HostBan }, []),
    ).toEqual({
      outcome: 'FAILED',
      errorCode: 'HOST_BAN_UNRECORDED',
      errorMessage: 'the host refused a request and its ban could not be recorded',
    })
    expect(endingOf({ kind: 'BATCH', batch: batch('CANCELLED', 'CANCELLED') }, open, [])).toEqual({
      outcome: 'CANCELLED',
      errorCode: 'CANCELLED',
      errorMessage: 'the run was cancelled',
    })
  })

  it('the LAST request error decides, not the first and not a later success', () => {
    const many = buildCollectionBatch({
      observations: [],
      facts: {
        stop: 'COST_STOP',
        pagesCompleted: 1,
        counts: { raw: 0, normalized: 0, invalid: 0, quarantined: 0, discarded: 0 },
        scope: { namespace: 'n', query: null, configVersion: 1, window: null },
        resumed: false,
      },
      requests: [report('UPSTREAM', 'first'), report('COST_STOP', 'second'), report(null)],
      checkpoint: null,
      invalidSamples: [],
    })
    expect(endingOf({ kind: 'BATCH', batch: many }, open, [])).toEqual({
      outcome: 'PARTIAL',
      errorCode: 'COST_STOP',
      errorMessage: 'second',
    })
  })

  it('a thrown setup refusal keeps its own sentence, redacted', () => {
    expect(
      endingOf({ kind: 'THREW', error: new RunSetupError('setup with sekrit-key') }, open, [
        'sekrit-key',
      ]),
    ).toEqual({
      outcome: 'FAILED',
      errorCode: 'ADAPTER_INVARIANT',
      errorMessage: 'setup with [REDACTED]',
    })
    expect(
      endingOf(
        { kind: 'THREW', error: Object.assign(new Error('x'), { code: 'NOT_MARKED_SENT' }) },
        open,
        [],
      ).errorCode,
    ).toBe('NOT_MARKED_SENT')
  })
})

/**
 * BACKLOG-followups 308, "Nothing proves a quota key reaches the redaction list": the configured
 * key travels the production path — `secretsForType` reading the env, the worker's `secretsFor`,
 * the run's `CollectionContext.secrets` — and is asserted ABSENT from what the run emits (its
 * report, its persisted ending, its logs), not on the reader's return value.
 *
 * The adapter here registers NOTHING itself (it builds its request report with no secrets), so the
 * only thing that can redact the key is the worker's run secrets. The key is BARE in the error
 * text (no `?token=` / userinfo shape), so structural redaction cannot catch it. The control run
 * with `secretsFor: () => []` leaks it, which proves the main assertion is not vacuous.
 */
describe('backlog 308: a configured quota key never reaches the run report', () => {
  const KEY = 'qk7f3a9c2e5b1d4068'
  const env = (name: string) => (name === 'RAPIDAPI_KEY' ? KEY : undefined)
  const leakyAdapter: Collect = async () => ({
    ...batch('ERROR', 'PARSE_DRIFT'),
    requests: [
      buildRequestReport(
        {
          attempt: 1,
          page: 1,
          url: 'https://h.example/x',
          status: null,
          startedAt: NOW,
          endedAt: NOW,
          cost: null,
          error: { code: 'PARSE_DRIFT', message: `provider rejected key ${KEY} as invalid` },
        },
        [],
      ),
    ],
  })

  async function emitted(secretsFor: WorkerDeps['secretsFor']) {
    const warns: unknown[] = []
    const w = world({
      collect: leakyAdapter,
      deps: {
        secretsFor,
        logger: { warn: (m: unknown) => void warns.push(m), error: () => undefined },
      },
    })
    const reports = await w.worker.runDue({ cycleId: uuid(1) })
    return { reports, finishes: w.finishes, warns }
  }

  it('the key the reader returns is redacted from the report, the ending and the logs', async () => {
    // The worker's spec adapter is keyless, so the keyed type is named here; the reader is real.
    const out = await emitted(() => secretsForType('JSEARCH_API', env))
    expect(out.finishes).toHaveLength(1)
    expect(out.finishes[0]?.ending.errorMessage).toBe('provider rejected key [REDACTED] as invalid')
    expect(JSON.stringify(out)).not.toContain(KEY)
  })

  it('control: with no run secrets the same run leaks the key (the assertion above can fail)', async () => {
    const out = await emitted(() => [])
    expect(JSON.stringify(out)).toContain(KEY)
  })
})

describe('backlog 481: the collector invalid samples reach one structured log line', () => {
  function withSamples(samples: CollectionBatch['invalidSamples']): CollectionBatch {
    return { ...batch('EXHAUSTED'), invalidSamples: samples }
  }

  it('logs the samples once at run end, redacted against the run secrets', async () => {
    const warns: unknown[] = []
    const w = world({
      deps: { logger: { warn: (m: unknown) => void warns.push(m), error: () => undefined } },
      collect: async () =>
        withSamples([
          { page: 1, reason: 'no title', sample: '{"url":"https://x/?k=sekrit-key"}' },
          { page: 2, reason: 'apply-button: none', sample: 'Authorization: Bearer abcd1234' },
        ]),
    })

    await w.worker.runDue({ cycleId: uuid(1) })

    const lines = warns.filter(
      (m): m is Record<string, unknown> => typeof m === 'object' && m !== null && 'event' in m,
    )
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ event: 'collector_invalid_samples', count: 2 })
    expect(typeof lines[0]!.source).toBe('string')
    const text = JSON.stringify(lines[0])
    expect(text).not.toContain('sekrit-key')
    expect(text).not.toContain('abcd1234')
    expect(text).toContain('apply-button: none')
  })

  it('logs nothing when the batch has no samples', async () => {
    const warns: unknown[] = []
    const w = world({
      deps: { logger: { warn: (m: unknown) => void warns.push(m), error: () => undefined } },
      collect: async () => batch('EXHAUSTED'),
    })

    await w.worker.runDue({ cycleId: uuid(1) })

    expect(warns.filter((m) => typeof m === 'object')).toEqual([])
  })
})

/** A logger that records what the worker swallows (T7 CR-M-3). */
function recordingLogger() {
  const lines: string[] = []
  return {
    lines,
    logger: {
      error: (m: string) => void lines.push(`error: ${m}`),
      warn: (m: string) => void lines.push(`warn: ${m}`),
    },
  }
}

describe('review round 1: the worker survives and reports what it swallows', () => {
  it('CR-M-1: a start-up recovery that failed is retried by the next pass, not remembered', async () => {
    const rec = recordingLogger()
    let recovers = 0
    const w = world({ deps: { logger: rec.logger } })
    const ledger = (w.worker as unknown as { deps: WorkerDeps }).deps.ledger as {
      recoverExpired: () => Promise<number>
    }
    ledger.recoverExpired = async () => {
      recovers += 1
      if (recovers === 1) throw new Error('db blip')
      return 0
    }
    await expect(w.worker.runDue({ cycleId: uuid(1) })).rejects.toThrow('db blip')
    expect(rec.lines).toEqual([
      'error: run worker start-up recovery failed (Error); retried next pass',
    ])
    await expect(w.worker.runDue({ cycleId: uuid(1) })).resolves.toHaveLength(1)
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(recovers).toBe(2)
  })

  it('CR-M-2: a heartbeat that THROWS synchronously is caught, logged, and the loop goes on', async () => {
    const rec = recordingLogger()
    let beats = 0
    const w = world({
      heartbeat: () => {
        beats += 1
        throw new TypeError('no config')
      },
      deps: { logger: rec.logger },
      // Wait for the beats, not for a fixed time: under load a 20 ms timer fires late.
      options: { runDeadlineMs: 5_000, deadlineGraceMs: 100 },
      collect: async () => {
        await vi.waitFor(() => expect(beats).toBeGreaterThanOrEqual(2), { timeout: 4_000 })
        return batch('EXHAUSTED')
      },
    })
    const [r] = await w.worker.runDue({ cycleId: uuid(1) })
    expect(r?.outcome).toBe('SUCCEEDED')
    expect(beats).toBeGreaterThanOrEqual(2)
    expect(rec.lines[0]).toBe(`warn: run ${uuid(101)}: heartbeat failed (TypeError)`)
  })

  it('CR-M-3: a finish refused by a fence and one failing on the database are told apart', async () => {
    const fenced = recordingLogger()
    const a = world({ deps: { logger: fenced.logger } })
    a.failFinish(new RunFencedError())
    await a.worker.runDue({ cycleId: uuid(1) })
    expect(fenced.lines).toEqual([
      `warn: run ${uuid(101)} was fenced out before it finished; recovery ends it`,
    ])
    const broken = recordingLogger()
    const b = world({ deps: { logger: broken.logger } })
    b.failFinish(
      Object.assign(new Error('connection terminated, password=hunter2'), { code: '57P01' }),
    )
    await b.worker.runDue({ cycleId: uuid(1) })
    expect(broken.lines).toEqual([
      `error: run ${uuid(101)} could not be finished (Error); left for recovery`,
    ])
  })

  it('CR-M-3: a ban that could not be recorded even after the run is logged, without the error text', async () => {
    const rec = recordingLogger()
    const w = world({
      options: { runDeadlineMs: 5_000, deadlineGraceMs: 5_000 },
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' }).catch(() => undefined)
        return batch('ERROR', 'RATE_LIMIT')
      },
      deps: {
        logger: rec.logger,
        transport: async () => {
          throw new SourceRateLimitedError('h.example')
        },
        recordBan: async () => {
          throw new Error('still down: secret-ish detail')
        },
      },
    })
    await w.worker.runDue({ cycleId: uuid(1) })
    expect(rec.lines).toEqual([
      // T6 (CR-M-6 / SR-L-3): the context says its own last failed attempt, in our own words
      'error: host h.example: ban HTTP_429 could not be recorded after 3 attempts',
      `error: host h.example refused run ${uuid(101)} (HTTP_429) and its ban could not be recorded (Error)`,
    ])
  })

  it('CR-M-1: a ban write that never settles holds the run from finish no longer than the grace, and is written again after', async () => {
    let calls = 0
    const written: HostBan[] = []
    const w = world({
      collect: async (_c, ctx) => {
        await ctx.fetchText({ url: 'https://h.example/x' }).catch(() => undefined)
        return batch('ERROR', 'RATE_LIMIT')
      },
      deps: {
        transport: async () => {
          throw new SourceRateLimitedError('h.example', '7200')
        },
        recordBan: async (ban) => {
          calls += 1
          // the first write hangs, as a write on a stuck connection would; the retry lands
          if (calls === 1) return new Promise<never>(() => undefined)
          written.push(ban)
        },
      },
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let r: Awaited<ReturnType<typeof w.worker.runDue>>[number] | undefined
    try {
      const running = w.worker.runDue({ cycleId: uuid(1) })
      // The run ends at its deadline (120 ms) plus the grace (60 ms): 180 ms on the fake clock.
      await vi.advanceTimersByTimeAsync(179)
      expect(w.log.filter((l) => l.startsWith('finish:'))).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(w.log.filter((l) => l.startsWith('finish:'))).toHaveLength(1)
      ;[r] = await running
    } finally {
      vi.useRealTimers()
    }
    expect(r).toMatchObject({ finished: true, errorCode: 'HOST_BAN_UNRECORDED' })
    expect(w.log.filter((l) => l.startsWith('finish:'))).toHaveLength(1)
    expect(calls).toBe(2)
    expect(written).toEqual([expect.objectContaining({ reason: 'HTTP_429', retryAfter: '7200' })])
  }, 5_000)
})

describe('the post-run step (onRunEnded): the match drain after every run', () => {
  it('is called once per run, after the run released its slot, with the run report', async () => {
    const seen: [string, number][] = []
    const w = world({
      claims: [claimed(1), claimed(2)],
      deps: { onRunEnded: (r) => void seen.push([r.runId, w.worker.activeRuns]) },
    })
    const reports = await w.worker.runDue({ cycleId: uuid(1) })
    expect(seen.map(([id]) => id)).toEqual(reports.map((r) => r.runId))
    // the last run's step sees its own slot already freed: no run held
    expect(seen.at(-1)?.[1]).toBe(0)
  })

  it('the manual path ends with it too', async () => {
    const onRunEnded = vi.fn()
    const w = world({ deps: { onRunEnded } })
    await w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) })
    expect(onRunEnded).toHaveBeenCalledTimes(1)
    expect(onRunEnded.mock.calls[0]?.[0]).toMatchObject({ runId: uuid(109), outcome: 'SUCCEEDED' })
  })

  it('is not awaited: the report returns while the step is still running', async () => {
    let release!: () => void
    const pending = new Promise<void>((r) => (release = r))
    const w = world({ deps: { onRunEnded: () => pending } })
    const r = await w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) })
    expect(r).toMatchObject({ kind: 'RAN', report: { outcome: 'SUCCEEDED' } })
    release()
  })

  it('a step that throws or rejects leaves the report unchanged and is logged by class name', async () => {
    const error = vi.fn()
    for (const onRunEnded of [
      () => {
        throw new TypeError('secret detail')
      },
      () => Promise.reject(new RangeError('secret detail')),
    ]) {
      const w = world({ deps: { onRunEnded, logger: { error, warn: vi.fn() } } })
      const r = await w.worker.runSource({ cycleId: uuid(1), sourceId: uuid(5), actor: uuid(6) })
      expect(r).toMatchObject({ kind: 'RAN', report: { runId: uuid(109), outcome: 'SUCCEEDED' } })
    }
    await new Promise((r) => setImmediate(r))
    expect(error.mock.calls.map((c) => c[0])).toEqual([
      'post-run step failed (TypeError); the run is unaffected',
      'post-run step failed (RangeError); the run is unaffected',
    ])
  })
})
