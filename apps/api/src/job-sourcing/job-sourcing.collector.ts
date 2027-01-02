/**
 * The collection of ONE source, on the legacy and the bridge path. `JobSourcingService` builds it
 * from its own dependencies and stays the only DI token; RBAC is decided there, never here.
 */

import { BadRequestException, type Logger, NotFoundException } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import {
  type JobCollectionResultDto,
  type JobExclusionDto,
  type JobSourceType,
  resolveBudget,
  spendBudget,
  type SourceBudgetState,
} from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { describeDbError } from '../database/pg-errors'
import {
  type JobPosting,
  type JobSource,
  jobPostings,
  jobSources,
  jobSuggestions,
  teamMembers,
  users,
} from '../database/schema'
import { findMatchingExclusion } from './filtering'
import {
  JobSourceBudgetContentionError,
  JobSourceBudgetExhaustedError,
} from './source-budget.error'
import { toSafeFailureMessage } from './safe-failure-message'
import type { NormalizedPosting } from './job-source.provider'
import type { JobSourceRegistry } from './registry/job-source-registry'
import type { JobRunLedger, RunEnding } from './ownership/job-run-ledger'
import {
  type BridgeRun,
  type RosterSenior,
  bridgeResultCounts,
  drainPostings,
  drainSuggestions,
  enqueueLegacyPostings,
  markCollected,
} from './bridge/bridge-delivery'
import { ZeroPostingsError, bridgeEnding } from './bridge/bridge-ending'
import { storeObservations } from './bridge/dou-store'

/**
 * Bound on `chargeBudget`'s re-read-and-retry loop (backlog #53).
 *
 * Two attempts cover the realistic case this fix targets: one caller wins the
 * first compare-and-set, a second loses it only because the row it read is
 * now stale, re-reads, and wins the second. A third+ attempt only matters
 * under genuine heavy contention (several processes charging the SAME source
 * in the SAME instant), which this codebase does not have today — the cron
 * runs `collectAll` sequentially and the manual trigger is one ADMIN clicking
 * a button. The bound exists so contention that outlives it still refuses
 * loudly rather than retrying forever.
 */
const CHARGE_BUDGET_MAX_ATTEMPTS = 3

/** Suggestion rows per INSERT: every row binds parameters, and Postgres takes at most 65,535. */
const SUGGESTION_INSERT_CHUNK = 1000

/**
 * What `collectSource` needs from a source row: identity, provider config and
 * the budget columns. Structural rather than `JobSource` itself so a test can
 * hand in a literal without inventing timestamps it does not care about.
 */
export type BudgetedSource = Pick<JobSource, 'id' | 'type'> & {
  config: unknown
  budgetLimit?: number | null
  budgetWindow?: 'DAY' | 'MONTH' | null
  budgetUsed?: number | null
  budgetWindowStartedAt?: Date | null
}

/** The legacy path was handed a type registered on the reporting contract (T7, SR-M-23). */
export class NotLegacySourceError extends Error {
  constructor(readonly sourceType: JobSourceType) {
    super(`${sourceType} is a reporting source: it runs only through the run ledger`)
    this.name = 'NotLegacySourceError'
  }
}

/** Budget state of a source row, in the shape the shared arithmetic wants. */
export function budgetStateOf(source: BudgetedSource): SourceBudgetState {
  return {
    limit: source.budgetLimit ?? null,
    window: source.budgetWindow ?? null,
    used: source.budgetUsed ?? 0,
    windowStartedAt: source.budgetWindowStartedAt ?? null,
  }
}

export class JobSourceCollector {
  constructor(
    private readonly db: DatabaseService,
    private readonly registry: JobSourceRegistry,
    private readonly ledger: JobRunLedger | undefined,
    private readonly queueBridgeEnabled: boolean,
    private readonly logger: Logger,
    private readonly buildExclusionSets: (
      seniorIds: readonly string[],
    ) => Promise<Map<string, JobExclusionDto[]>>,
  ) {}

  /** Seniors who can be offered anything: active, non-archived, in a team. */
  async findEligibleSeniorIds(): Promise<string[]> {
    const rows = await this.db.db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(teamMembers, eq(teamMembers.userId, users.id))
      .where(and(eq(users.role, 'SENIOR'), isNull(users.archivedAt), isNull(teamMembers.leftAt)))
    return rows.map((r) => r.id)
  }

  /**
   * Persist a batch of normalized postings, skipping ones already known.
   * Dedupe is the DB's job: a unique index on `fingerprint` + ON CONFLICT DO
   * NOTHING, so two collection runs racing each other cannot double-insert
   * either (AC1).
   */
  private async persistPostings(
    sourceId: string,
    postings: NormalizedPosting[],
  ): Promise<{ created: JobPosting[]; duplicates: number; invalid: number }> {
    const created: JobPosting[] = []
    let duplicates = 0
    let invalid = 0

    for (const posting of postings) {
      // Security-review round 2, MED-2: per-row isolation. A single row the
      // database refuses (a NUL byte that slipped past normalization, an
      // over-long value, anything we did not anticipate in a THIRD PARTY's
      // payload) used to abort the whole run and silently lose every posting
      // after it. Now it costs exactly that one row, loudly logged.
      try {
        const [row] = await this.db.db
          .insert(jobPostings)
          .values({
            sourceType: posting.sourceType,
            sourceId,
            externalId: posting.externalId,
            url: posting.url,
            title: posting.title,
            companyName: posting.companyName,
            companyNameNormalized: posting.companyNameNormalized,
            location: posting.location,
            descriptionMd: posting.descriptionMd,
            publishedAt: posting.publishedAt,
            fingerprint: posting.fingerprint,
          })
          .onConflictDoNothing({ target: jobPostings.fingerprint })
          .returning()

        if (row) created.push(row)
        else duplicates += 1
      } catch (err: unknown) {
        invalid += 1
        this.logger.warn(
          `Skipping unstorable posting ${posting.url}: ${describeDbError(err) ?? (err instanceof Error ? err.message : String(err))}`,
        )
      }
    }

    return { created, duplicates, invalid }
  }

  /**
   * Offer freshly collected postings to every eligible senior, skipping the ones
   * their filters exclude. The unique (posting_id, senior_id) index means a
   * posting a senior already REJECTED can never come back as NEW (AC4).
   */
  private async createSuggestions(postings: JobPosting[]): Promise<number> {
    if (postings.length === 0) return 0
    const exclusionSets = await this.buildExclusionSets(await this.findEligibleSeniorIds())
    const offers = [...exclusionSets].flatMap(([seniorId, exclusions]) =>
      postings
        .filter((p) => findMatchingExclusion(p, exclusions) === null)
        .map((p) => ({ postingId: p.id, seniorId })),
    )

    let inserted = 0
    for (let i = 0; i < offers.length; i += SUGGESTION_INSERT_CHUNK) {
      const rows = await this.db.db
        .insert(jobSuggestions)
        .values(offers.slice(i, i + SUGGESTION_INSERT_CHUNK))
        .onConflictDoNothing()
        .returning({ id: jobSuggestions.id })
      inserted += rows.length
    }
    return inserted
  }

  /**
   * Charge one request to a source's budget, or refuse.
   *
   * Called BEFORE the provider is asked for anything — the point of a budget is
   * that an exhausted source costs ZERO requests, not one more. Because the
   * charge happens here, it applies identically to the cron and to an admin
   * pressing the button: twenty clicks in a row spend twenty units and then stop
   * (AC6), rather than twenty clicks burning a month of JSearch's allowance.
   *
   * The counter is written with a CONDITIONAL update guarded by the FULL state
   * it was read at (both the count AND the window it belongs to — see the
   * window-pinning note below), so two runs racing each other cannot both
   * spend the same last unit: the loser's WHERE matches nothing and it is
   * refused.
   *
   * WINDOW-RESET BOUNDARY (backlog #53) — why this retries instead of refusing
   * on the first lost compare-and-set
   * -----------------------------------------------------------------------
   * `resolveBudget` above already accounts for a window rollover correctly
   * (it derives the window from `now`, not from the stale row), so two
   * callers who both read the row a moment before its window reset BOTH
   * correctly conclude "not exhausted". But a CAS keyed on `budgetUsed` alone
   * still compares against the SAME stale, pre-rollover value — only the
   * first write can match it. The second is not actually out of budget; it
   * lost a compare against a number that was about to be discarded anyway.
   * Refusing it there is a FALSE negative, and this repo's rule for a limiter
   * fed input it cannot fully trust (backlog #48) is "become stricter, never
   * looser" — a false refusal is not the stricter reading, it is simply the
   * wrong one for a caller who genuinely has quota.
   *
   * The fix: on a lost CAS, RE-READ the row and retry against its actual
   * current state, bounded by `CHARGE_BUDGET_MAX_ATTEMPTS`. Two outcomes:
   *   - the row had already rolled over and someone else's write landed first
   *     (the boundary case above) — the retry sees the fresh counter and, if
   *     there is remaining room, writes its own increment on top of it;
   *   - the row is genuinely at its limit — the retry sees `exhausted: true`
   *     and throws exactly as before. The conservative direction is
   *     unchanged; only the false trigger is removed.
   * Attempts exhausted under real contention still refuse — a gate that keeps
   * retrying forever under load is its own failure mode. Backlog #61: that
   * final refusal re-reads once more before naming a cause, because "the
   * retries were outrun" and "the budget is spent" are different facts —
   * see the throw at the bottom of this method.
   *
   * WHY THE CAS ALSO PINS `budgetWindowStartedAt`, NOT JUST `budgetUsed`
   * -----------------------------------------------------------------------
   * `budgetLimit` does not change across a rollover, so "the OLD window was
   * fully spent" and "the NEW window is ALSO fully spent" are, numerically,
   * the exact same `budgetUsed` value (both equal `budgetLimit`). A CAS keyed
   * on the count alone can therefore be fooled: a caller holding a snapshot
   * from BEFORE the rollover could, by this coincidence, match a row that has
   * since been rolled over AND fully re-spent — and overwrite it, which is a
   * real overspend, not a false refusal. Pinning `budgetWindowStartedAt` in
   * the SAME predicate closes that: a stale caller's remembered window start
   * can only equal the row's CURRENT one when nobody has rolled it over yet,
   * which is exactly the case where reusing the stale count is still correct.
   */
  private async chargeBudget(source: BudgetedSource, now: Date = new Date()): Promise<void> {
    let current: BudgetedSource = source

    for (let attempt = 1; attempt <= CHARGE_BUDGET_MAX_ATTEMPTS; attempt += 1) {
      const state = budgetStateOf(current)
      const budget = resolveBudget(state, now)

      if (budget.exhausted) {
        throw new JobSourceBudgetExhaustedError(current.type, budget.limit ?? 0, budget.resetsAt)
      }

      // No limit: `exhausted` is never true and there is nothing to write.
      const next = spendBudget(state, now)
      if (!next) return

      const currentWindowStartedAt = current.budgetWindowStartedAt ?? null
      const updated = await this.db.db
        .update(jobSources)
        .set({
          budgetUsed: next.used,
          budgetWindowStartedAt: next.windowStartedAt,
          updatedAt: now,
        })
        .where(
          and(
            eq(jobSources.id, current.id),
            // Compare-and-set on the FULL state we based the decision on —
            // both fields, see the doc block above for why the count alone
            // is not enough.
            eq(jobSources.budgetUsed, current.budgetUsed ?? 0),
            currentWindowStartedAt === null
              ? isNull(jobSources.budgetWindowStartedAt)
              : eq(jobSources.budgetWindowStartedAt, currentWindowStartedAt),
          ),
        )
        .returning({ id: jobSources.id })

      if (updated.length > 0) return

      // Lost the compare-and-set — re-read the row and let the next iteration
      // reason about its REAL current state (see the boundary note above).
      const fresh = await this.db.db
        .select()
        .from(jobSources)
        .where(eq(jobSources.id, current.id))
        .limit(1)
        .then((rows) => rows[0])
      if (!fresh) {
        // Security review round on #532, MED-1: the source vanished between
        // our read and our re-read (deletable only by an ADMIN, and only in
        // this exact window — near-zero odds, but backlog #48's rule does not
        // carve out an exception for "unlikely"). A limiter that cannot make
        // sense of its own row must REFUSE, not silently let the caller
        // through to `collectSource`'s `provider.collect()` — which is
        // exactly what an unconditional `return` here used to do: the row
        // being gone was read as "nothing left to charge", but the caller
        // never learns that and proceeds to spend a REAL, uncounted request
        // against the provider anyway.
        throw new NotFoundException(
          `Source ${current.type} was deleted while its budget was being charged; collection cancelled`,
        )
      }
      current = fresh
    }

    // Contention outlived the retry budget. The outcome is the same refusal
    // either way (AC5, backlog #61 — not a retry fix), but the REASON told to
    // the operator must be re-derived from a fresh read, not assumed: the
    // retries could have been outrun by writers on the SAME row while the
    // budget itself still has room, and naming that "exhausted" sends the
    // operator to the wrong place. Re-read what "outlived" actually means —
    // genuinely exhausted still throws the old, honest error; anything else
    // is contention, and says so.
    const state = budgetStateOf(current)
    const budget = resolveBudget(state, now)
    if (budget.exhausted) {
      throw new JobSourceBudgetExhaustedError(current.type, budget.limit ?? 0, budget.resetsAt)
    }
    throw new JobSourceBudgetContentionError(current.type, CHARGE_BUDGET_MAX_ATTEMPTS)
  }

  /**
   * Run one configured source end to end. The only branch on `JOB_QUEUE_BRIDGE_ENABLED` is here, at
   * the top of the LEGACY path (ADR 2026-10-31-dou-bridge-run-ownership D-4): until S6c/S6d the
   * bridge path is the legacy body, so both values behave identically.
   */
  async collectSource(source: BudgetedSource, actor?: string): Promise<JobCollectionResultDto> {
    return this.queueBridgeEnabled
      ? this.collectViaBridge(source, actor)
      : this.collectLegacy(source)
  }

  /**
   * Flag ON — the durable bridge (ADR `2026-10-31-dou-bridge-run-ownership.md`, sections 1-2). The
   * order, each step named by its symbol:
   *
   *   openCycle → claimLegacyRun (refused/busy → typed stop, ZERO units) → chargeBudget (ONE unit,
   *   before the provider) → provider.collect → T1 enqueue → T2 store (best-effort, Q3) → T3 posting
   *   drain → T4 suggestion drain → T5 lastCollectedAt (only after T3+T4 without a throw) →
   *   finish in a `finally` (run-row-only LEGACY ending; `job_sources` is never written here).
   */
  private async collectViaBridge(
    source: BudgetedSource,
    actor: string | undefined,
  ): Promise<JobCollectionResultDto> {
    const ledger = this.ledger
    if (ledger === undefined) {
      throw new Error('JOB_QUEUE_BRIDGE_ENABLED is on but no run ledger is wired')
    }

    // T7 / SR-M-23: the LEGACY path refuses a reporting type before any ledger or budget write.
    // The three guards below duplicate collectLegacy's (flag-off, already pinned); flag-on they are
    // reachable only with a non-LEGACY/unregistered type, which the hand-built unit harness (a
    // bare-DOU registry) cannot construct — the refusal is proven by bridge-delivery.integration.
    // Stryker disable next-line all: see above (integration-covered, mutation-gate-integration-specs.md).
    const kind = this.registry.get(source.type)?.contract
    // Stryker disable next-line all: see above (integration-covered).
    if (kind !== undefined && kind !== 'LEGACY') throw new NotLegacySourceError(source.type)
    const provider = this.registry.legacyProvider(source.type)
    // LANG-1: English, repo policy. The flag-off `collectLegacy` keeps its pre-existing Russian
    // string on main (untouched); this is a new occurrence in the flag-on path.
    // Stryker disable next-line all: see above (integration-covered).
    if (!provider) throw new BadRequestException(`No provider for source ${source.type}`)

    // The CYCLE's trigger is how the collection was initiated, not the source's trigger-mode
    // filter: an ADMIN click carries an actor (a MANUAL cycle); the cron and any system caller
    // carry none (a SCHEDULED cycle). `claimLegacyRun` matches the same actor against the cycle.
    // SPEC-L-2 INVARIANT: actor presence IS the MANUAL/SCHEDULED split. Today's only callers are the
    // cron (`collectAll()`, no actor → SCHEDULED) and `collectAllAsActor` (actor.id → MANUAL). A
    // future caller that passes a MANUAL intent WITHOUT an actor would, flag-on, throw at `openCycle`
    // (a manual cycle needs its actor) — deliberately loud, never a silent attribution change.
    const triggerKey = this.bridgeTriggerKey(actor)
    const { cycleId } = await ledger.openCycle(
      actor !== undefined
        ? { trigger: 'MANUAL', triggerKey, actor }
        : { trigger: 'SCHEDULED', triggerKey },
    )

    // Claim BEFORE charge: a refused or busy claim must cost ZERO units (ADR §1, Q2). A second
    // concurrent collection throws `JobSourceRunBusyError` from inside the claim (single-flight
    // 23505) before the budget is touched.
    const claim = await ledger.claimLegacyRun({
      cycleId,
      owner: this.bridgeOwner(),
      sourceId: source.id,
      // Stryker disable next-line all: spreading `{ actor: undefined }` equals spreading `{}` here
      // (claimLegacyRun reads `.actor`, undefined either way); actor PRESENCE is asserted by the
      // compat-barrier.spec cycle/claim orchestration test.
      ...(actor !== undefined ? { actor } : {}),
    })
    if (claim.kind === 'REFUSED') {
      throw new Error(`DOU run not claimed (${claim.reason}) — nothing fetched, zero units spent`)
    }
    // Stryker disable next-line all: the run handle is consumed only on the delivery path, which runs
    // against a real DB (bridge-delivery.integration + compat-barrier.integration).
    const run: BridgeRun = {
      // Stryker disable next-line all: see above (integration-covered).
      handle: {
        runId: claim.run.runId,
        ownerToken: claim.run.ownerToken,
        fencingEpoch: claim.run.fencingEpoch,
      },
      sourceId: source.id,
      sourceType: source.type,
    }

    // Stryker disable next-line all: the initial SUCCEEDED ending is the final value only on the
    // integration-covered success path; every unit failure path overwrites it via bridgeEnding.
    let ending: RunEnding = { outcome: 'SUCCEEDED', errorCode: null }
    try {
      await this.chargeBudget(source)

      const config = (source.config ?? {}) as Record<string, unknown>
      const postings = await provider.collect(config)
      // Stryker disable next-line ConditionalExpression: the `true` mutant (always treat as empty)
      // only changes the NON-empty path — the delivery/success path, which runs only against a real
      // DB (bridge-delivery.integration / compat-barrier.integration). The empty path is asserted by
      // compat-barrier.spec's finish-ending "zero postings -> FAILED / PARSE_DRIFT".
      if (postings.length === 0) {
        throw new ZeroPostingsError(
          `Source ${source.type} returned 0 usable postings — feed format changed, source is ` +
            'down, or every entry was rejected. lastCollectedAt left unchanged.',
        )
      }

      // T1 — the COMPLETE array to the legacy posting consumer, before the store (ADR ordering).
      await enqueueLegacyPostings(this.db.db, run, postings)
      // T2 — the observation store, best-effort: a failure is logged and NEVER fails the DOU run
      // (Q3). Its counters go through the ledger-side writer, never a direct service UPDATE.
      await storeObservations(this.db.db, run, postings, (m) => this.logger.warn(m))
      // T3 / T4 — the per-row drains; the roster is read ONCE per pass (AC6, O(S) not O(P×S)).
      const { created, invalid } = await drainPostings(this.db.db, run, (m) => this.logger.warn(m))
      const roster = await this.buildRoster()
      const suggestionsCreated = await drainSuggestions(this.db.db, run, roster)

      // T5 — fenced, only after T3 and T4 drained without a throw (the unchanged legacy rule).
      await markCollected(this.db.db, run)

      // The DTO counts (barrier parity + the CR-M-2 non-negative clamp) are derived by
      // `bridgeResultCounts`, tested directly in bridge-delivery.unit.
      return {
        sourceType: source.type,
        ...bridgeResultCounts(postings.length, created, invalid),
        merged: 0,
        filtered: 0,
        suggestionsCreated,
      }
    } catch (err: unknown) {
      ending = bridgeEnding(err)
      throw err
    } finally {
      // A finish hiccup on an already-successful delivery must not turn it into a failure; recovery
      // neutral-ends a still-STARTED LEGACY run later, and `lastCollectedAt` is already written.
      try {
        await ledger.finish(run.handle, ending)
      } catch (finishErr: unknown) {
        this.logger.warn(
          `DOU run finish failed: ${finishErr instanceof Error ? finishErr.message : String(finishErr)}`,
        )
      }
    }
  }

  /** The bridge run's owner token (OWNER regex: `[a-z0-9][a-z0-9._-]{0,63}`). */
  private bridgeOwner(): string {
    return `dou-bridge-${process.pid}`
  }

  /** `dou-bridge:(MANUAL:<actor>|SCHEDULED):<Kyiv date>` — one cycle per day shared across DOU sources. */
  private bridgeTriggerKey(actor: string | undefined): string {
    // Stryker disable next-line all: the timezone only shifts the day boundary of a per-day dedupe
    // key; the key's shape (MANUAL:<actor>:<date> vs SCHEDULED:<date>) is asserted by compat-barrier.spec.
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date())
    return actor !== undefined ? `dou-bridge:MANUAL:${actor}:${day}` : `dou-bridge:SCHEDULED:${day}`
  }

  /** The eligible seniors and each one's exclusion set, read ONCE per drain pass (AC6). */
  private async buildRoster(): Promise<RosterSenior[]> {
    const exclusionSets = await this.buildExclusionSets(await this.findEligibleSeniorIds())
    return [...exclusionSets].map(([seniorId, exclusions]) => ({ seniorId, exclusions }))
  }

  private async collectLegacy(source: BudgetedSource): Promise<JobCollectionResultDto> {
    // ONE ROUTING (r5 Task 2.5 T7, SR-M-23): this is the LEGACY path. A type registered on the
    // reporting contract runs only through the run ledger and its worker; here it is refused before
    // the budget, the provider or any request.
    const kind = this.registry.get(source.type)?.contract
    if (kind !== undefined && kind !== 'LEGACY') throw new NotLegacySourceError(source.type)
    const provider = this.registry.legacyProvider(source.type)
    if (!provider) throw new BadRequestException(`No provider for source ${source.type}`)

    // Budget FIRST — before the provider, before the network. A source that has
    // run out refuses to go and fetch data (§4), loudly, instead of quietly
    // returning nothing and looking like a quiet day.
    await this.chargeBudget(source)

    const config = (source.config ?? {}) as Record<string, unknown>
    const postings = await provider.collect(config)

    // Security/code review round 3: a source that changed its format (or
    // started serving an error page with a 200) yields ZERO postings while
    // every call still "succeeds". Marking that run as collected made a BROKEN
    // SOURCE indistinguishable from a quiet day — the senior just sees "no new
    // vacancies" forever and nobody is paged. An empty result is therefore an
    // ERROR, not a result: `lastCollectedAt` is left untouched (so the staleness
    // is visible in the data) and collectAll logs it as a failed source.
    if (postings.length === 0) {
      throw new Error(
        `Source ${source.type} returned 0 usable postings — feed format changed, ` +
          'source is down, or every entry was rejected. lastCollectedAt left unchanged.',
      )
    }

    const { created, duplicates, invalid } = await this.persistPostings(source.id, postings)
    const suggestionsCreated = await this.createSuggestions(created)

    await this.db.db
      .update(jobSources)
      .set({ lastCollectedAt: new Date(), updatedAt: new Date() })
      .where(eq(jobSources.id, source.id))

    return {
      sourceType: source.type,
      fetched: postings.length,
      created: created.length,
      duplicates,
      invalid,
      // Cross-source merge and the relevance funnel arrive in later phases.
      merged: 0,
      filtered: 0,
      suggestionsCreated,
    }
  }

  /**
   * A1k for the legacy loop: a refused source is paused through the ledger's audited
   * `ACCESS_POLICY` cell, which an ADMIN `resetFailures` clears. Scoped to the LEGACY contract
   * (spec M): every other type is the run worker's, whose `account()` already writes this cell.
   *
   * Best-effort BY CONTRACT (CR-H-2): the catch that calls this exists so one dead third party
   * cannot stop the others, and a rejected UPDATE here must not undo that — it is logged, the
   * failures entry is pushed by the caller either way, and the next run tries the source again.
   * Never a silent no-op: an absent ledger is a warn, because "no readiness, no event, no log line"
   * is how a broken source goes on looking like a clean skip.
   */
  async pauseAfterRefusal(source: BudgetedSource, message: string): Promise<void> {
    if (this.registry.get(source.type)?.contract !== 'LEGACY') return
    if (this.ledger === undefined) {
      this.logger.warn(`No run ledger wired: source ${source.type} was refused but is not paused`)
      return
    }
    try {
      const paused = await this.ledger.pauseLegacyAccess({ sourceId: source.id, message })
      if (!paused) {
        this.logger.warn(
          `Access pause matched no row for source ${source.type}: it was refused but is not paused`,
        )
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Access pause write failed for source ${source.type}: ${toSafeFailureMessage(err)}`,
      )
    }
  }
}
