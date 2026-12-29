import type { JobMeterUnit, JobMeterWindow, JobSourceType } from '@crm/shared'
import { Logger } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import type { BoundedFetchOptions } from '../http/bounded-fetch'
import type { AccountMeter, MeterDb } from '../metering/account-meter.store'
import type {
  ClaimRefused,
  ClaimedRun,
  DetailPassScope,
  JobRunLedger,
} from '../ownership/job-run-ledger'
import type { LedgerCatalog } from '../ownership/ledger-catalog'
import type { ClaimPurpose } from '../ownership/ledger-policy'
import { type RunHandle, isRunFenced } from '../ownership/run-ownership'
import {
  type CollectionBatch,
  buildCollectionBatch,
  redactText,
} from '../providers/reporting-provider'
import type { JobSourceRegistry } from '../registry/job-source-registry'
import { chunkPage, saveObservationPage } from '../store/source-record.store'
import type { HostBan } from '../scheduling/host-state'
import { boundedWrite } from './bounded-write'
import { type RunControl, buildCollectionContext } from './collection-context'
import { heldIdentityKeys } from '../store/held-identity-keys'
import {
  type DetailTailPort,
  type DetailTailPortDeps,
  createDetailTailPort,
  runDetailTail,
} from './detail-tail'
import {
  ZERO_COUNTS,
  nameOf,
  RunSetupError,
  MeterBindingRefusedError,
  summaryCounts,
  refusalOf,
  endingOf,
  shutdownEnding,
} from './job-run-ending'
import type { RunReport, Settled } from './job-run-ending'
import {
  DEFAULT_WORKER_OPTIONS,
  SHUTDOWN_BAN_BUDGET_MS,
  validateWorkerOptions,
} from './job-run-worker.options'
import type { WorkerOptions } from './job-run-worker.options'

export { POOL_SIZE_CEILING, validateWorkerOptions } from './job-run-worker.options'
export type { WorkerOptions } from './job-run-worker.options'

export {
  RunSetupError,
  MeterBindingRefusedError,
  refusalOf,
  endingOf,
  shutdownEnding,
} from './job-run-ending'
export type { RunReport } from './job-run-ending'

/**
 * SFS U10 (ADR 6a): a run's scope. `LIST_AND_DETAIL` (the default) reads the list, then runs the
 * detail tail on this source's pending on-demand fetches. `DETAIL_ONLY` is the 08:30 detail pass:
 * the tail alone, with NO list request. Both run the tail only for an `ON_DEMAND` adapter (one that
 * carries `collectDetail`); for every other source the tail is a no-op, so the scope is inert.
 */
export type RunScope = 'LIST_AND_DETAIL' | 'DETAIL_ONLY'

/**
 * The batch of a `DETAIL_ONLY` run: it read NO list inventory, exactly like a 304, so it is a clean
 * SUCCEEDED attempt with no observations and a PARTIAL coverage (it claims no inventory). The detail
 * fetches it made ride on the ending's metrics, not here. Pure, so it is unit-tested directly.
 */
export function detailOnlyBatch(namespace: string, configVersion: number): CollectionBatch {
  return buildCollectionBatch({
    observations: [],
    facts: {
      stop: 'NOT_MODIFIED',
      pagesCompleted: 0,
      counts: ZERO_COUNTS,
      scope: { namespace, query: null, configVersion, window: null },
      // Stryker disable next-line BooleanLiteral: in `deriveCoverage` the `if (facts.resumed)` check
      // sits just BEFORE the `NOT_MODIFIED` guard and BOTH return 'PARTIAL', so flipping this to true
      // only changes which of the two consecutive guards returns the same coverage — no observable of
      // the batch changes, and nothing else reads `resumed`. false is the honest value (a detail-only
      // run resumes nothing). Proven equivalent.
      resumed: false,
    },
    requests: [],
    checkpoint: null,
    invalidSamples: [],
  })
}

export interface WorkerDeps {
  readonly ledger: Pick<
    JobRunLedger,
    'claimDue' | 'claimSource' | 'finish' | 'recoverExpired' | 'meterFor' | 'options'
  >
  /** The ledger's `heartbeat` on a connection reserved for it. */
  readonly heartbeat: (h: RunHandle) => Promise<boolean>
  readonly registry: JobSourceRegistry
  readonly catalog: LedgerCatalog
  /**
   * Reads the claimed run's row, its source and its meter, and writes its pages through the record
   * store (`saveObservationPage`, Task 4.6).
   */
  readonly db: MeterDb
  readonly recordBan: (ban: HostBan) => Promise<unknown>
  /** What the run's reports must never show: the type's credentials. */
  readonly secretsFor: (type: JobSourceType) => readonly string[]
  readonly transport?: ((url: string, opts: BoundedFetchOptions) => Promise<string>) | undefined
  readonly monotonicNow?: (() => number) | undefined
  readonly now?: (() => Date) | undefined
  /** Releases what the worker owns (the heartbeat's reserved connection) at shutdown. */
  readonly close?: () => Promise<void>
  /**
   * Where the worker records what it swallows (T7 CR-M-3): a failed `finish`, a ban it could not
   * write, a heartbeat that could not reach the database. Our sentences and error class names only,
   * never an exception's own text. Default: the Nest logger.
   */
  readonly logger?: Pick<Logger, 'error' | 'warn'> | undefined
  /**
   * SFS U10: builds the detail tail's DB port. Default `createDetailTailPort`; a test injects a
   * fake so the tail wiring (scope branching, list-then-tail) can be exercised without a database.
   */
  readonly detailTailPortFactory?: (deps: DetailTailPortDeps) => DetailTailPort
  /**
   * The post-run step, called once after every run ends (scheduled and manual alike), after the run
   * has released its slot: production wires the match drain (`requestDrain`), which turns the
   * records the run persisted into opportunities and matches. Not awaited: the run's report never
   * waits for it, and a throw is logged, never the run's.
   */
  readonly onRunEnded?: ((report: RunReport) => unknown) | undefined
}

/** Owner-verified free plans: TheirStack bills RECORDs, 200 a calendar month (ADR T7). */
export const FREE_PLAN_METERS: Partial<
  Record<JobSourceType, { unit: JobMeterUnit; window: JobMeterWindow; limit: number }>
> = Object.freeze({ THEIRSTACK_API: { unit: 'RECORD', window: 'MONTH', limit: 200 } })

interface RunRow {
  configVersion: number
  config: Record<string, unknown>
  policyVersion: number
  hostKey: string
  manifestId: string
  /** U10: the source's namespace, the scope of its on-demand detail fetches. */
  namespace: string
  /** U10: the adapter version this run was claimed under, recorded in DETAIL_GONE evidence. */
  adapterVersion: string
  meter: {
    accountKey: string
    unit: JobMeterUnit
    window: JobMeterWindow
    limit: number | null
  } | null
}

/**
 * The meter binding of a claimed run, or null for an unmetered source. The account is the RUN
 * ROW's `account_key` (SR-L-11) and is never recomputed: the source's CURRENT meter must still be
 * that account's, or the binding is refused -- even when `account_meter_id` changed after the claim
 * (AC 13). A free-plan type is bound only to a meter of its owner-verified shape and limit.
 */
export function meterWindowsFor(
  run: Pick<ClaimedRun, 'accountKey' | 'sourceId' | 'sourceType'>,
  meter: RunRow['meter'],
): Partial<Record<JobMeterUnit, JobMeterWindow>> | null {
  const currentKey = meter?.accountKey ?? `#source:${run.sourceId}`
  if (currentKey !== run.accountKey) {
    throw new MeterBindingRefusedError('the source`s meter is not the claimed run`s account')
  }
  const plan = FREE_PLAN_METERS[run.sourceType]
  if (plan !== undefined) {
    const fits =
      meter !== null &&
      meter.unit === plan.unit &&
      meter.window === plan.window &&
      meter.limit !== null &&
      meter.limit <= plan.limit
    if (!fits) {
      throw new MeterBindingRefusedError(
        `${run.sourceType} is bound only to a ${plan.unit} / ${plan.window} meter of at most ${plan.limit}`,
      )
    }
  }
  return meter === null ? null : { [meter.unit]: meter.window }
}

export class JobRunWorker {
  readonly options: WorkerOptions

  private started: Promise<number> | null = null

  private active = 0

  /** Set once Nest starts shutting down: no new claim, every live run is cancelled. */
  private stopping = false

  /** The context of each run still inside `collect`, by run id (the runs a shutdown cancels). */
  private readonly live = new Map<string, RunControl>()

  /** Run ids whose context the shutdown closed while the adapter was still running. */
  private readonly cut = new Set<string>()

  /**
   * Fix round 1: every claim in flight and every claimed run up to the end of its post-run step
   * (`hold`); a shutdown waits until this is empty, bounded by `shutdownBudgetMs`.
   */
  private readonly inflight = new Set<Promise<void>>()

  /** The heartbeat / deadline / grace timers of each run inside `collect`, by run id. */
  private readonly runTimers = new Map<string, Set<ReturnType<typeof setTimeout>>>()

  /** Ban writes not ended yet (`ContextDeps.lateBans`): a shutdown finishes them before `close`. */
  private readonly lateBans = new Set<() => Promise<void>>()

  private readonly now: () => Date

  private readonly mono: () => number

  private readonly logger: Pick<Logger, 'error' | 'warn'>

  constructor(
    private readonly deps: WorkerDeps,
    options: Partial<WorkerOptions> & Pick<WorkerOptions, 'owner'>,
  ) {
    this.options = { ...DEFAULT_WORKER_OPTIONS, ...options }
    validateWorkerOptions(this.options, deps.ledger.options)
    this.now = deps.now ?? (() => new Date())
    this.mono = deps.monotonicNow ?? (() => performance.now())
    this.logger = deps.logger ?? new Logger(JobRunWorker.name)
  }

  /**
   * Nest calls this at shutdown, before the database pool closes (destroy hooks run in reverse
   * module order). Refuse new claims, cancel every live run, wait at most `shutdownBudgetMs` for
   * the runs to finish through `finish` (so a deploy ends them `CANCELLED`, not `LEASE_EXPIRED`),
   * then at most `SHUTDOWN_BAN_BUDGET_MS` for the ban writes still open, then close. A run still
   * unfinished at the budget is left to start-up recovery, as before.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true
    for (const [runId, control] of this.live) {
      this.cut.add(runId)
      control.close('CANCELLED')
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const budget = new Promise<'TIMEOUT'>((resolve) => {
      timer = setTimeout(() => resolve('TIMEOUT'), this.options.shutdownBudgetMs)
    })
    // Fix round 1: a loop, not one snapshot -- a claim in flight when `stopping` flipped adds its
    // runs after the first wait began.
    while (this.inflight.size > 0) {
      const outcome = await Promise.race([Promise.all([...this.inflight]), budget])
      if (outcome === 'TIMEOUT') {
        this.halt()
        this.logger.warn(
          `run worker shutdown: ${this.inflight.size} run(s) or claim(s) did not finish within ${this.options.shutdownBudgetMs} ms; start-up recovery ends them`,
        )
        break
      }
    }
    clearTimeout(timer)
    await this.finishBans()
    await this.deps.close?.()
  }

  /**
   * A lost ban means the next process asks a host that refused us. Its own budget, because the runs
   * may have used up theirs; a loop, because a refusal may still arrive while the first ones write.
   */
  private async finishBans(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const budget = new Promise<'TIMEOUT'>((resolve) => {
      timer = setTimeout(() => resolve('TIMEOUT'), SHUTDOWN_BAN_BUDGET_MS)
    })
    while (this.lateBans.size > 0) {
      const writes = Promise.all([...this.lateBans].map((finish) => finish()))
      if ((await Promise.race([writes, budget])) === 'TIMEOUT') {
        this.logger.warn(
          `run worker shutdown: ${this.lateBans.size} host ban(s) not recorded within ${SHUTDOWN_BAN_BUDGET_MS} ms`,
        )
        break
      }
    }
    clearTimeout(timer)
  }

  /** The budget ran out: stop every run timer so none fires against the pool `close` releases. */
  private halt(): void {
    for (const timers of this.runTimers.values()) for (const t of timers) clearTimeout(t)
    this.runTimers.clear()
  }

  /**
   * Fix round 1: put a pending piece of work (a claim, a run and its post-run step) in `inflight`
   * until the returned release is called. Its promise never rejects.
   */
  private hold(): () => void {
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    this.inflight.add(pending)
    return () => {
      this.inflight.delete(pending)
      release()
    }
  }

  /**
   * Worker start: recover runs a previous process left expired, once, before any claim (AC 16). A
   * recovery that FAILED is not remembered (CR-M-1): the next pass tries again rather than
   * awaiting the same rejection forever.
   */
  start(): Promise<number> {
    this.started ??= this.deps.ledger.recoverExpired().catch((error: unknown) => {
      this.started = null
      this.logger.error(`run worker start-up recovery failed (${nameOf(error)}); retried next pass`)
      throw error
    })
    return this.started
  }

  /** One scheduled pass: claim up to the free slots and run them; each run's failure is its own. */
  async runDue(input: {
    cycleId: string
    onlyIds?: readonly string[]
    onlyTypes?: readonly JobSourceType[]
    /** U10: `DETAIL_ONLY` runs each claimed source's detail tail with no list request. */
    scope?: RunScope
  }): Promise<RunReport[]> {
    return (await this.startDue(input)).settled
  }

  /**
   * `runDue` split in two (T5): the claim is awaited, the runs are not. `settled` resolves with the
   * reports once every claimed run has ended; it never rejects (`runClaimed` never throws). The
   * handler's window polls for more work while these run.
   */
  async startDue(input: {
    cycleId: string
    onlyIds?: readonly string[]
    onlyTypes?: readonly JobSourceType[]
    /** U3: claim with the sweep predicate (the ledger's `claimDue` `sweep`). */
    sweep?: { readonly cycleId: string; readonly skipIds: readonly string[] }
    /** U10: claim with the DETAIL_ONLY-pass predicate (the ledger's `claimDue` `detailPass`). */
    detailPass?: DetailPassScope
    /** U10: the scope every run of this pass uses (default `LIST_AND_DETAIL`). */
    scope?: RunScope
    /** Backlog 343 (i): the tick's pass; its runs read only the fetch profile's `routinePages`. */
    routine?: true
  }): Promise<{ claimed: number; refused: ClaimRefused[]; settled: Promise<RunReport[]> }> {
    await this.start()
    const free = this.options.poolSize - this.active
    if (free < 1 || this.stopping) return { claimed: 0, refused: [], settled: Promise.resolve([]) }
    // The slots are held WHILE the claim runs, so two passes at once cannot both claim them.
    this.active += free
    // Held until every claimed run has entered `runClaimed` (which holds its own): a shutdown that
    // begins mid-claim waits for the runs this claim returns, too.
    const release = this.hold()
    try {
      let claimed: ClaimedRun[]
      let refused: ClaimRefused[]
      const claimedAt = this.mono()
      try {
        ;({ claimed, refused } = await this.deps.ledger.claimDue({
          cycleId: input.cycleId,
          owner: this.options.owner,
          limit: free,
          onlyIds: input.onlyIds,
          onlyTypes: input.onlyTypes,
          ...(input.sweep === undefined ? {} : { sweep: input.sweep }),
          ...(input.detailPass === undefined ? {} : { detailPass: input.detailPass }),
        }))
      } finally {
        this.active -= free
      }
      // `runClaimed` takes its slot (and its hold) synchronously, before this pass yields again.
      // Backlog 343 (i): only a pass marked routine (the tick) is capped; an unmarked pass (sweep,
      // detail pass, daily HTML) reads every page.
      const routine = input.routine === true
      const settled = Promise.all(
        claimed.map((run) => this.runClaimed(run, input.scope, routine, claimedAt)),
      )
      return { claimed: claimed.length, refused, settled }
    } finally {
      release()
    }
  }

  /** Runs held right now (a claim in flight holds its slots too). */
  get activeRuns(): number {
    return this.active
  }

  /**
   * The manual path: one named source, claimed under the actor's manual cycle. `purpose` goes to
   * `claimSource` as is (`ENABLE_CATCH_UP`: the ADMIN enable fetch only).
   */
  async runSource(input: {
    cycleId: string
    sourceId: string
    actor: string
    purpose?: ClaimPurpose
  }) {
    await this.start()
    if (this.stopping) return { kind: 'REFUSED' as const, reason: 'SHUTTING_DOWN' as const }
    if (this.active >= this.options.poolSize) {
      return { kind: 'REFUSED' as const, reason: 'POOL_FULL' as const }
    }
    this.active += 1
    const release = this.hold()
    let running: Promise<RunReport>
    try {
      let claim: Awaited<ReturnType<WorkerDeps['ledger']['claimSource']>>
      const claimedAt = this.mono()
      try {
        claim = await this.deps.ledger.claimSource({ ...input, owner: this.options.owner })
      } finally {
        this.active -= 1
      }
      if (claim.kind === 'REFUSED') return claim
      running = this.runClaimed(claim.run, undefined, false, claimedAt)
    } finally {
      release()
    }
    return { kind: 'RAN' as const, report: await running }
  }

  /**
   * Run one claimed run to its end. Never throws. `scope` undefined reads as `LIST_AND_DETAIL`.
   * `routine` (backlog 343 (i)): cap the run at its fetch profile's `routinePages` (a tick run).
   * `claimedAt`: this worker's monotonic clock before the claim, from which the lease runs.
   */
  async runClaimed(
    run: ClaimedRun,
    scope?: RunScope,
    routine = false,
    claimedAt = this.mono(),
  ): Promise<RunReport> {
    // Fix round 1: held through the post-run step too, so a shutdown waits for both.
    const release = this.hold()
    this.active += 1
    let report: RunReport
    try {
      report = await this.execute(run, scope, routine, claimedAt)
      // Stryker disable next-line BlockStatement: defensive only, `execute` catches its own throws, so no test can reach this block
    } catch (error: unknown) {
      // `execute` is not meant to throw; if it does, a shutdown must not wait on a hold nobody releases.
      release()
      throw error
    } finally {
      this.active -= 1
    }
    // A run that ends during a shutdown skips its post-run step: the pool is about to close.
    if (this.stopping) release()
    else void this.notifyRunEnded(report).finally(release)
    return report
  }

  /**
   * `onRunEnded`, isolated from the run: a throw or a rejection is logged by class name only. The
   * returned promise settles when the step does, and never rejects.
   */
  private notifyRunEnded(report: RunReport): Promise<void> {
    const failed = (error: unknown) => {
      this.logger.error(`post-run step failed (${nameOf(error)}); the run is unaffected`)
    }
    try {
      const result = this.deps.onRunEnded?.(report)
      if (result instanceof Promise) return result.then(() => undefined, failed)
    } catch (error: unknown) {
      failed(error)
    }
    return Promise.resolve()
  }

  private async execute(
    run: ClaimedRun,
    scope: RunScope | undefined,
    routine: boolean,
    claimedAt: number,
  ): Promise<RunReport> {
    const handle: RunHandle = {
      runId: run.runId,
      ownerToken: run.ownerToken,
      fencingEpoch: run.fencingEpoch,
    }
    // Stryker disable next-line ArrayDeclaration: read only when `secretsFor` itself threw, and then the ending is that error's class name, which no secret can redact
    let secrets: readonly string[] = []
    let settled: Settled
    let control: RunControl | null = null
    // CR-L-1: observations whose chunk committed inside a page the provider then discarded. They
    // are in the persisted `received` already, so the ending nets them off what it adds.
    let committedInLostPages = 0
    try {
      secrets = this.deps.secretsFor(run.sourceType)
      const row = await this.readRun(run.runId)
      const adapter = this.deps.registry.get(run.sourceType)
      if (adapter?.contract !== 'REPORTING') {
        throw new RunSetupError(`${run.sourceType} has no reporting adapter`)
      }
      const windows = meterWindowsFor(run, row.meter)
      const meter: AccountMeter | null =
        windows === null ? null : this.deps.ledger.meterFor(run, windows)
      // The claim resolved both through the same catalog (T3), so they exist for a claimed run;
      // read again here only for what the context needs, and refused if either vanished.
      const entry = this.deps.catalog.entry(row.manifestId)
      const policy = this.deps.catalog.hostPolicy(row.hostKey)
      if (entry === undefined || policy === undefined) {
        throw new RunSetupError('the run`s catalog entry or host policy is gone')
      }
      const config = adapter.provider.parseConfig({
        ...row.config,
        configVersion: row.configVersion,
      })
      control = buildCollectionContext(
        {
          recordBan: this.deps.recordBan,
          // A page above the store's cap is written in chunks; the checkpoint moves with the last.
          savePage: async (h, page, o) => {
            let committed = 0
            try {
              for (const chunk of chunkPage(page)) {
                await saveObservationPage(this.deps.db, h, chunk, o)
                committed += chunk.observations.length
              }
            } catch (error) {
              // CR-L-1 / SO-E2: each chunk is its own transaction, so these observations and the
              // `received` they moved are already committed on this run. The provider will discard
              // the WHOLE page; remembering what landed is what keeps the ending from counting
              // these items a second time (`refusalOf`).
              committedInLostPages += committed
              throw error
            }
          },
          transport: this.deps.transport,
          monotonicNow: this.mono,
          lateBans: this.lateBans,
          now: this.now,
          logger: this.logger,
          heldIdentityKeys: (keys) =>
            heldIdentityKeys(this.deps.db, {
              sourceType: run.sourceType,
              namespace: row.namespace,
              keys,
            }),
        },
        {
          run,
          hostKey: row.hostKey,
          floorHours: policy.floorHours,
          banScope: entry.banScope,
          allowedHosts: adapter.allowedHostsFor(config),
          // U11: the runtime ceiling applies ONLY to a host that declares a request budget (the
          // board hosts). A host with no budget is unlimited, exactly as T7/U2 behaved before U11.
          requestsPerRun: policy.requestBudget != null ? entry.requestsPerRun : null,
          meter,
          secrets,
          policyVersion: row.policyVersion,
          deadline: new Date(this.now().getTime() + this.options.runDeadlineMs),
          leaseMs: this.deps.ledger.options.leaseMs,
          claimedAt,
          pageWriteTimeoutMs: this.options.heartbeatMs,
          // shortcut: the list and the detail tail share this context and its page count. A capped
          // list skips the tail; a list that ends at exactly `routinePages` pages has its first
          // tail request refused, so the run ends PARTIAL without `present` though the list was
          // whole. Inert until a routinePages type has `collectDetail`; give the tail its own
          // budget then.
          pageCap: routine ? (entry.fetchProfile?.routinePages ?? null) : null,
        },
      )
      // U10 (ADR 6a, #4): the detail tail. Present only for an `ON_DEMAND` adapter (one that carries
      // `collectDetail`) with a positive `detailPerRun`; for every other source it is null and the
      // scope is inert. Writes go through the run handle, so the fetches obey the host budget, ban,
      // fencing, byte caps and deadline exactly like the list phase.
      const detailPerRun = entry.detailPerRun ?? 0
      const makePort = this.deps.detailTailPortFactory ?? createDetailTailPort
      const detailPort =
        adapter.provider.collectDetail !== undefined && detailPerRun >= 1
          ? makePort({
              db: this.deps.db,
              owner: this.options.owner,
              source: { type: run.sourceType, namespace: row.namespace },
              handle,
              runId: run.runId,
              adapterVersion: row.adapterVersion,
              configVersion: row.configVersion,
              now: this.now,
              leaseMs: this.deps.ledger.options.leaseMs,
            })
          : null
      const runTail = (port: DetailTailPort) =>
        runDetailTail(adapter.provider, config, control!.ctx, port, detailPerRun)
      const listWork = () => adapter.provider.collectReport(config, control!.ctx)
      let work: () => Promise<CollectionBatch>
      if (scope === 'DETAIL_ONLY') {
        // CR-M-7 / SPEC-M-1: a DETAIL_ONLY run reads NO list request, regardless of the port
        // (section 6a + `RunScope` doc). With a tail port it runs the tail; with none (IN_LIST, or
        // `detailPerRun` 0/undefined) it is a pure no-op pass. The scope is checked BEFORE the
        // no-tail branch so a no-tail source can no longer fall through to a full list request.
        work = async () => {
          // Stryker disable next-line ConditionalExpression: forcing this guard to `true` is an equivalent mutant. `detailPort === null` holds EXACTLY when `adapter.provider.collectDetail === undefined || detailPerRun < 1`, the identical condition on which `runDetailTail` (the body of `runTail`) returns ZERO before touching the port. So `runTail(null)` is an unconditional no-op: no DB write, no port call, same returned batch. (The `false` variant — never running the tail for a real port — IS killed by the "DETAIL_ONLY runs the tail" test; only `true` is equivalent, but the directive is per line+mutator.)
          if (detailPort !== null) await runTail(detailPort)
          return detailOnlyBatch(row.namespace, row.configVersion)
        }
      } else {
        // Stryker disable next-line ConditionalExpression: forcing this guard to `false` is an equivalent mutant. It would route an IN_LIST run (detailPort === null) into the sweep branch below, whose only extra step is `runTail(detailPort)` — i.e. `runTail(null)`, an unconditional no-op (same reasoning as the DETAIL_ONLY guard above). So list-then-(no-op) === list; no test can distinguish the two. (The `true` variant — skipping the tail for a real port on a sweep — IS killed by the "runs the tail after a SUCCEEDED list" test.)
        if (detailPort === null) {
          // IN_LIST (no `collectDetail`): the original list-only work, unchanged and inert for U10.
          work = listWork
        } else {
          // A sweep / tick / routine run: the list, then the tail — only if the list succeeded.
          work = async () => {
            const batch = await listWork()
            if (batch.outcome === 'SUCCEEDED') await runTail(detailPort)
            return batch
          }
        }
      }
      settled = await this.collect(control, work, handle)
    } catch (error) {
      settled = { kind: 'THREW', error }
    }
    // A ban write still retrying is finished before `state` is read (CR-M-6 / SR-L-3); one that
    // starts after this is the context's own to log and retry. Bounded by the deadline grace
    // (CR-M-1): nothing renews the lease here, so a hung write must not hold the run from finish.
    await control?.drain(this.options.deadlineGraceMs)
    const state = control?.state ?? { closed: null, banCode: null, unrecordedBan: null }
    // CR-L-3: computed ONCE, and read both for the ending below and for the summary returned at
    // the end of this method.
    const counts = settled.kind === 'BATCH' ? summaryCounts(settled.batch.counts) : null
    const cut = this.cut.delete(run.runId)
    const base = shutdownEnding(endingOf(settled, state, secrets), cut, state, settled)
    // sources-09: the attempt's own count of what it read and could not keep, which only this
    // batch knows — the page writes record what they PERSISTED. Absent when the adapter never
    // returned a batch, and when its counts do not balance (`counts` is null then, the same
    // condition the in-memory report already uses); the columns then stay as the page writes left
    // them.
    const refusal =
      counts !== null &&
      // Stryker disable next-line ConditionalExpression: `counts !== null` above already implies a BATCH (it is `null` for every other kind), so forcing THIS conjunct to `true` is an equivalent mutant -- no test can tell it apart. It stays because TypeScript needs it to narrow `settled.batch`.
      settled.kind === 'BATCH'
        ? refusalOf(settled.batch.counts, base.errorCode, committedInLostPages)
        : null
    // U2: the run's metrics ride on the ending; a run whose context was never built has none.
    const ending = {
      ...base,
      ...(control !== null && { metrics: control.metrics() }),
      ...(refusal !== null && {
        refused: refusal.refused,
        quarantined: refusal.quarantined,
        lost: refusal.lost,
      }),
    }
    let finished = true
    try {
      await this.deps.ledger.finish(handle, ending)
    } catch (error) {
      // Fenced (recovery ends the run) or a database error: the run stays for recovery either way,
      // and the two are told apart in the log (CR-M-3).
      finished = false
      if (isRunFenced(error)) {
        this.logger.warn(`run ${run.runId} was fenced out before it finished; recovery ends it`)
      } else {
        this.logger.error(
          `run ${run.runId} could not be finished (${nameOf(error)}); left for recovery`,
        )
      }
    }
    // Backlog 481: the samples were built and then read by nobody; one structured line per run.
    if (settled.kind === 'BATCH' && settled.batch.invalidSamples.length > 0) {
      const samples = settled.batch.invalidSamples.map((s) => ({
        page: s.page,
        reason: redactText(s.reason, secrets),
        sample: redactText(s.sample, secrets),
      }))
      this.logger.warn({
        event: 'collector_invalid_samples',
        source: run.sourceType,
        count: samples.length,
        samples,
      })
    }
    if (state.unrecordedBan !== null) {
      const ban = state.unrecordedBan
      // Bounded (T5, SR-M-3 of #1165): a hung ban store must not hold this slot, and with it the
      // handler's window, for ever. The write may still land later; a same-source repeat is a no-op.
      await boundedWrite(this.deps.recordBan(ban), this.options.deadlineGraceMs).catch(
        (error: unknown) => {
          this.logger.error(
            `host ${ban.hostKey} refused run ${run.runId} (${ban.reason}) and its ban could not be recorded (${nameOf(error)})`,
          )
        },
      )
    }
    return {
      runId: run.runId,
      sourceId: run.sourceId,
      sourceType: run.sourceType,
      outcome: ending.outcome,
      errorCode: ending.errorCode,
      finished,
      counts,
    }
  }

  /** Run the adapter under the heartbeat loop, the deadline and its grace. */
  private async collect(
    control: RunControl,
    work: () => Promise<CollectionBatch>,
    handle: RunHandle,
  ): Promise<Settled> {
    // A run that reaches its adapter after the shutdown began is cut at once, and its adapter is
    // never started (fix round 1): no request, no timer; it ends `CANCELLED` through `shutdownEnding`.
    if (this.stopping) {
      this.cut.add(handle.runId)
      control.close('CANCELLED')
      return { kind: 'UNSETTLED' }
    }
    const timers = new Set<ReturnType<typeof setTimeout>>()
    this.runTimers.set(handle.runId, timers)
    const beat = () => {
      timers.add(
        setTimeout(() => {
          const sentAt = control.monotonicNow()
          // Inside a promise, so a heartbeat that THROWS (not only rejects) is caught too (CR-M-2):
          // a throw in a timer callback would be an uncaught exception and stop the loop.
          Promise.resolve()
            .then(() => this.deps.heartbeat(handle))
            .then(
              (ok) => {
                if (ok) control.renewLease(sentAt)
                else control.close('FENCED')
              },
              // A heartbeat that could not reach the database proves nothing either way: the local
              // lease (SR-L-22) stops sends if it is never renewed.
              (error: unknown) => {
                this.logger.warn(`run ${handle.runId}: heartbeat failed (${nameOf(error)})`)
              },
            )
          beat()
        }, this.options.heartbeatMs),
      )
    }
    this.live.set(handle.runId, control)
    beat()
    timers.add(setTimeout(() => control.close('DEADLINE'), this.options.runDeadlineMs))
    const grace = new Promise<Settled>((resolve) => {
      timers.add(
        setTimeout(
          () => resolve({ kind: 'UNSETTLED' }),
          this.options.runDeadlineMs + this.options.deadlineGraceMs,
        ),
      )
    })
    try {
      return await Promise.race([
        work().then(
          (batch): Settled => ({ kind: 'BATCH', batch }),
          (error: unknown): Settled => ({ kind: 'THREW', error }),
        ),
        grace,
      ])
    } finally {
      for (const t of timers) clearTimeout(t)
      this.runTimers.delete(handle.runId)
      this.live.delete(handle.runId)
      // Whatever the adapter does after this, it does through a closed context.
      control.close('CANCELLED')
    }
  }

  private async readRun(runId: string): Promise<RunRow> {
    const { rows } = await this.deps.db.execute(
      sql`SELECT r.config_version, r.source_config_snapshot AS config, r.adapter_version,
                 s.policy_version, s.host_key, s.manifest_id, s.namespace,
                 m.account_key AS meter_account_key, m.unit AS meter_unit,
                 m.window_kind AS meter_window, m.limit_amount AS meter_limit
            FROM job_collection_runs r
            JOIN job_sources s ON s.id = r.source_id
            LEFT JOIN job_account_meters m ON m.id = s.account_meter_id
           WHERE r.id = ${runId}::uuid`,
    )
    const r = rows[0]
    if (r === undefined) throw new RunSetupError('the claimed run has no row')
    const hostKey = r['host_key']
    const manifestId = r['manifest_id']
    // A claim requires both (T3's gate); a row without them was changed after the claim.
    if (typeof hostKey !== 'string' || typeof manifestId !== 'string') {
      throw new RunSetupError('the run`s source has no host key or manifest entry')
    }
    return {
      configVersion: Number(r['config_version']),
      config: r['config'] as Record<string, unknown>,
      policyVersion: Number(r['policy_version']),
      hostKey,
      manifestId,
      namespace: String(r['namespace'] ?? ''),
      adapterVersion: String(r['adapter_version'] ?? ''),
      meter:
        typeof r['meter_account_key'] === 'string'
          ? {
              accountKey: r['meter_account_key'],
              unit: r['meter_unit'] as JobMeterUnit,
              window: r['meter_window'] as JobMeterWindow,
              limit: r['meter_limit'] === null ? null : Number(r['meter_limit']),
            }
          : null,
    }
  }
}
