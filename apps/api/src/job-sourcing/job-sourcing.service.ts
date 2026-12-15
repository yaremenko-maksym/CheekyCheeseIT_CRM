import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { and, desc, eq, inArray, isNull, lt, notExists, sql } from 'drizzle-orm'
import type {
  CreateJobExclusionDto,
  JobCollectionFailureDto,
  JobCollectionResultDto,
  JobCollectionRunDto,
  JobExclusionDto,
  JobMeterUnit,
  JobMeterWindow,
  JobSourceDto,
  JobSourceMeterDto,
  JobSourceTriggerMode,
  JobSourceType,
  JobSuggestionDto,
  JobSuggestionListDto,
  OpenJobOpportunityResult,
  SessionUser,
  UpdateJobSuggestionStatusDto,
} from '@crm/shared'
import {
  budgetState,
  canonicalStackKeywords,
  jobHealthStateSchema,
  normalizeCompanyName,
  resolveBudget,
  spendBudget,
  stackMatchScore,
  type SourceBudgetState,
} from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { DEFAULT_JOB_MATCH_THRESHOLD, type Env } from '../config/env'
import { DatabaseService } from '../database/database.service'
import { dbErrorLogSuffix, describeDbError, safeErrorStack } from '../database/pg-errors'
import {
  type JobPosting,
  type JobSource,
  jobExclusionFilters,
  jobPostings,
  jobSources,
  jobSuggestions,
  projects,
  seniorResumes,
  teamMembers,
  users,
} from '../database/schema'
import type { DouRssProvider } from './dou.provider'
import { deriveProjectExclusions, findMatchingExclusion, manualExclusionDto } from './filtering'
import {
  assertManagerSourcingAccess,
  managerReadsAnyOf,
  SOURCING_WRITE,
  type SourcingWrite,
} from './manager-sourcing-scope'
import { SourceBlockedError } from './http/source-errors'
import {
  JobSourceBudgetContentionError,
  JobSourceBudgetExhaustedError,
  JobSourceDeliberateStopError,
} from './source-budget.error'
import { toSafeFailureMessage } from './safe-failure-message'
import { readSourcingNotice } from './sourcing-notice'
import type { NormalizedPosting } from './job-source.provider'
import { apiError } from '../common/api-error'
import { markExclusionDirty } from './dirty-producers'
import { DETAIL_FETCH, enqueueDirty } from './ownership/dirty-work.store'
import { detailFetchTargets, loadOpportunity } from './runtime/recompute-inputs'
import { productionLedgerCatalog, sourceDeadlines } from './runtime/production-catalog'
import { JobSourceRegistry } from './registry/job-source-registry'
import { type TypeFilter, sourceAcceptsTrigger, typePassesFilter } from './scheduling/due-policy'
import { resolveRegistry } from './registry/production-registry'
import { JobRunLedger, type RunEnding, inheritedCheckpoint } from './ownership/job-run-ledger'
import { AUTH_PAUSE_CODE } from './ownership/ledger-policy'
import { latestHealthTransitions } from './health/latest-transitions'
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
import { VACANCY_RETENTION_DAYS, vacancyRetentionEnabled } from './retention'

/**
 * Job sourcing — task-job-sourcing-slice1.
 *
 * Collect external vacancies → offer each senior the ones that pass their
 * filters → record what they did with it.
 *
 * RBAC mirrors the interviews board (docs/business/modules/interviews.md), which
 * is the surface this feature hangs off:
 *   ADMIN  — any senior's queue
 *   HR     — seniors in their own active teams (via the shared HrAccessService)
 *   SENIOR — their own queue only
 *   everyone else — 403.
 * The role SET is gated by `@Roles` on the controller; the per-senior SCOPE is
 * decided here, in one place (`assertCanAccessSenior`).
 */

/** How long a posting nobody applied to is kept: the owner's 60-day vacancy limit (2026-11-25). */
export const POSTING_RETENTION_DAYS = VACANCY_RETENTION_DAYS
/** The legacy purge's limit before the 60-day decision; kept while `VACANCY_RETENTION_ENABLED` is off. */
export const LEGACY_POSTING_RETENTION_DAYS = 90
/** Page size for a senior's queue — the modal shows one at a time. */
export const SUGGESTIONS_PAGE_SIZE = 20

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

/**
 * How many of the freshest suggestions are RANKED on one request.
 *
 * Security review MED-3. Scoring reads the whole description, and the queue is
 * unbounded: the feed adds ~25 postings a day and retention keeps them 90 days,
 * so a senior who never triages accumulates a couple of thousand NEW rows.
 *
 * MEASURED end to end against a real Postgres, 2250 NEW suggestions × 20 KB of
 * description, median of five runs on the same data and the same machine —
 * before and after are the SAME code path with only this window changed:
 *
 *     ranking every visible row (the previous behaviour)   3217 ms
 *     ranking the freshest 200 (this window)                306 ms
 *
 * Three seconds is not a slow endpoint — it is the single-threaded event loop
 * blocked for three seconds, i.e. the whole API unavailable to every other
 * request, because one senior opened a modal.
 *
 * The window bounds the WORK, not the queue: `total` stays exact (it is computed
 * from a cheap projection that never touches `description_md`), the page cap
 * already limited what is displayed, and the senior works down the queue as
 * before. The trade-off is honest and bounded: a vacancy older than the freshest
 * 200 visible ones is not ranked on this request, so a superb match from two
 * months ago waits its turn instead of jumping the queue.
 *
 * The exact fix — canonical match tokens computed ONCE at ingest and stored on
 * the posting — is the right long-term answer and is noted in the PR as
 * follow-up; it needs a column, a backfill and prod DDL, which is more than this
 * change should carry.
 */
export const SUGGESTION_RANKING_WINDOW = 200

type SuggestionRow = {
  id: string
  seniorId: string
  status: 'NEW' | 'APPLIED' | 'REJECTED'
  statusChangedAt: Date | null
  createdAt: Date
  statusChangedByName: string | null
  posting: JobPosting
}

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

/**
 * Task 7.5: one `sourceOperationalFacts` row's meter cells as the DTO slice. A cell of the wrong
 * type (no joined meter gives NULLs; `cost_unit` is the join's presence marker) means "no meter"
 * rather than a half-filled one the response schema would reject.
 */
function meterOf(r: Record<string, unknown>): JobSourceMeterDto | null {
  const { cost_unit: unit, meter_window: window } = r
  const used = r['meter_used']
  const reserved = r['meter_reserved']
  const uncertain = r['meter_uncertain']
  if (typeof unit !== 'string' || typeof window !== 'string') return null
  if (typeof used !== 'number' || typeof reserved !== 'number' || typeof uncertain !== 'number') {
    return null
  }
  const limit = r['meter_limit']
  const resetsAtMs = r['meter_resets_at_ms']
  return {
    unit: unit as JobMeterUnit,
    window: window as JobMeterWindow,
    limit: typeof limit === 'number' ? limit : null,
    used,
    reserved,
    uncertain,
    resetsAt: typeof resetsAtMs === 'number' ? new Date(resetsAtMs).toISOString() : null,
  }
}

@Injectable()
export class JobSourcingService {
  private readonly logger = new Logger(JobSourcingService.name)
  private readonly registry: JobSourceRegistry
  private readonly queueBridgeEnabled: boolean

  /**
   * `adapters` is THE registry (the module provides it through `createProductionRegistry`). It also
   * accepts a bare `DouRssProvider` -- the shape this constructor had before the registry existed --
   * and wraps it in a one-adapter registry, so the DOU golden specs, which build the service by hand
   * with a DOU provider, run unchanged. That is a convenience for those callers, not a second
   * registry: the service never holds more than one, and production always passes the real one.
   */
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(HrAccessService) private readonly hrAccess: HrAccessService,
    @Inject(JobSourceRegistry) adapters: JobSourceRegistry | DouRssProvider,
    @Optional() @Inject(ConfigService) private readonly config?: ConfigService<Env, true>,
    // S6d: the run ledger the flag-on (bridge) path claims and finishes a DOU run through. Optional
    // so hand-built flag-OFF specs still construct the service; the flag-on path asserts it.
    @Optional() @Inject(JobRunLedger) private readonly ledger?: JobRunLedger,
  ) {
    this.registry = resolveRegistry(adapters)
    // Read ONCE, at construction (never per request). Absent ConfigService (hand-built specs) = OFF.
    this.queueBridgeEnabled = config?.get('JOB_QUEUE_BRIDGE_ENABLED') === true
  }

  /**
   * The collapse threshold (task-vacancy-matching AC4) — a SETTING, read
   * through ConfigService, never a constant in this file.
   *
   * `@Optional()` on the injection is for the unit/integration specs that build
   * this service by hand; the fallback is the SAME constant the env schema
   * defaults to, so "no ConfigService" and "no env var" cannot mean two
   * different thresholds. The env value itself is already range-validated at
   * boot (0..1, blank → default), so nothing unvalidated reaches here.
   */
  private matchThreshold(): number {
    return this.config?.get('JOB_MATCH_THRESHOLD', { infer: true }) ?? DEFAULT_JOB_MATCH_THRESHOLD
  }

  // -------------------------------------------------------------------------
  // RBAC
  // -------------------------------------------------------------------------

  /**
   * task-sources-07c (owner decision 2026-11-19): the vacancy-sourcing queue is CLOSED to a
   * SENIOR — the suggestions, the opportunity-open action and the exclusion filters alike. A
   * senior does not triage vacancies; they see the RESULT of HR's work as interview cards on
   * their own Interviews page (`interviews.stage = 'SUBMITTED'`), written by
   * `JobQueueActionsService`.
   *
   * Called FIRST in every one of the six public methods the controller exposes, because
   * `@Roles(...)` on the controller is only the role-SET gate: it is one line away from being
   * widened again in a refactor, and `job-sourcing-rbac.integration.spec.ts` must be able to
   * prove the refusal with the guard chain out of the picture (the MED-1 defence-in-depth shape
   * already used for `assertCanManageSources`).
   *
   * Refused BEFORE any row is read, so a SENIOR cannot use the 403-vs-404 difference as an
   * existence oracle over somebody else's exclusion ids.
   */
  private assertSourcingRole(user: SessionUser): void {
    // Allowlist, not a deny-list: only ADMIN, HR and MANAGER run sourcing (a MANAGER only for the
    // people he reads — manager-role plan PR 3b); any other role (SENIOR, who sees the result as
    // interview cards, JUNIOR, DROP) is refused with the coded 403.
    if (user.role !== 'ADMIN' && user.role !== 'HR' && user.role !== 'MANAGER') {
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)
    }
  }

  /**
   * Authorize the senior whose queue is being touched, and echo the id back.
   *
   * It used to RESOLVE as well as authorize: a SENIOR got `user.id` whatever they asked for (the
   * "ignore the parameter" shape `InterviewsService` uses). task-sources-07c closed the queue to
   * that role, so there is nothing left to resolve — ADMIN, HR and MANAGER are the only callers that
   * return, and each returns `requestedSeniorId` unchanged. Treat this as an assertion whose
   * return value is a convenience, never as a source of a trustworthy id (CR-L-3).
   */
  private async assertCanAccessSenior(
    user: SessionUser,
    requestedSeniorId: string | undefined,
    write?: SourcingWrite,
  ): Promise<string> {
    // task-sources-07c: this used to return `user.id` — a SENIOR reading their own queue. The
    // queue is now closed to them (`assertSourcingRole`, called first by every public method), so
    // reaching here as a SENIOR means a caller skipped that guard. Refuse rather than serve.
    this.assertSourcingRole(user)

    if (!requestedSeniorId) {
      // Code review round 3: this used to read "seniorId обязателен", which is
      // an API-shape complaint aimed at a developer. The people who actually
      // hit it are an ADMIN or HR whose board has no senior selected yet.
      throw new BadRequestException(
        'Выберите синьора, для которого подбираются вакансии — на канбане пока не выбран ни один',
      )
    }

    if (user.role === 'ADMIN') return requestedSeniorId

    if (user.role === 'HR') {
      const shares = await this.hrAccess.hrSharesActiveTeamWith(user.id, requestedSeniorId)
      if (!shares) throw new ForbiddenException('Этот синьор не в ваших командах')
      return requestedSeniorId
    }

    // Stryker disable next-line ConditionalExpression: forcing `true` is equivalent — `assertSourcingRole` above admits only ADMIN, HR and MANAGER, and the first two returned already; `false` is the same fall-through the killed EqualityOperator/BlockStatement mutants of this line produce.
    if (user.role === 'MANAGER') {
      // Manager-role plan PR 3b: a senior he reads; a write also an exclusively-his SENIOR.
      await assertManagerSourcingAccess(this.db, user.id, requestedSeniorId, write)
      return requestedSeniorId
    }

    throw new ForbiddenException('Нет доступа к подбору вакансий')
  }

  /** GLOBAL exclusions are a studio-wide policy — ADMIN/HR only. */
  private assertCanManageGlobal(user: SessionUser): void {
    if (user.role !== 'ADMIN' && user.role !== 'HR') {
      throw new ForbiddenException('Общий список исключений редактируют ADMIN и HR')
    }
  }

  /**
   * Source configuration and spending — ADMIN only.
   *
   * Security review MED-1: `listSources`/`collectAll` used to be guarded ONLY by
   * the controller's `@Roles('ADMIN')` decorator, unlike every other route here,
   * which re-checks in the service body. That is the exact shape the #157/#158
   * lesson is about — the decorator is one edit away from being dropped, and
   * these two endpoints expose which sources exist plus a button that SPENDS a
   * paid quota. Now the guarantee survives losing the decorator, and a test
   * pins both halves.
   */
  private assertCanManageSources(user: SessionUser): void {
    if (user.role !== 'ADMIN') {
      throw new ForbiddenException('Источники подбора вакансий настраивает ADMIN')
    }
  }

  // -------------------------------------------------------------------------
  // Exclusions
  // -------------------------------------------------------------------------

  /**
   * Full exclusion set applied to one senior: studio-wide rows + that senior's
   * own rows + the entries DERIVED from their projects (never stored, so they
   * cannot go stale — see filtering.ts).
   */
  async buildExclusionSet(seniorId: string): Promise<JobExclusionDto[]> {
    const rows = await this.db.db
      .select()
      .from(jobExclusionFilters)
      .where(
        sql`${jobExclusionFilters.seniorId} IS NULL OR ${jobExclusionFilters.seniorId} = ${seniorId}`,
      )

    const manual: JobExclusionDto[] = rows.map(manualExclusionDto)

    const projectRows = await this.db.db
      .select({
        name: projects.name,
        companyName: projects.companyName,
        archivedAt: projects.archivedAt,
      })
      .from(projects)
      .where(eq(projects.seniorId, seniorId))

    return [...manual, ...deriveProjectExclusions(seniorId, projectRows)]
  }

  async listExclusions(
    requestedSeniorId: string | undefined,
    user: SessionUser,
  ): Promise<{ items: JobExclusionDto[] }> {
    this.assertSourcingRole(user)
    const seniorId = await this.assertCanAccessSenior(user, requestedSeniorId)
    return { items: await this.buildExclusionSet(seniorId) }
  }

  async createExclusion(dto: CreateJobExclusionDto, user: SessionUser): Promise<JobExclusionDto> {
    this.assertSourcingRole(user)
    const normalizedValue = normalizeCompanyName(dto.value)
    if (normalizedValue.length === 0) {
      throw new BadRequestException('Значение исключения не содержит букв или цифр')
    }

    let seniorId: string | null = null
    if (dto.scope === 'GLOBAL') {
      this.assertCanManageGlobal(user)
    } else {
      seniorId = await this.assertCanAccessSenior(user, dto.seniorId ?? undefined, SOURCING_WRITE)
    }

    // r5 4.6 S5: the exclusion and its dirty row commit together (a duplicate enqueues nothing).
    const [row] = await this.db.db.transaction(async (tx) => {
      const rows = await tx
        .insert(jobExclusionFilters)
        .values({
          seniorId,
          kind: dto.kind,
          value: dto.value.trim(),
          normalizedValue,
          createdBy: user.id,
        })
        .onConflictDoNothing()
        .returning()
      if (rows[0]) await markExclusionDirty(tx, rows[0].id, 'exclusion.create')
      return rows
    })

    if (row) {
      return {
        id: row.id,
        scope: row.seniorId === null ? 'GLOBAL' : 'SENIOR',
        seniorId: row.seniorId,
        kind: row.kind,
        value: row.value,
        normalizedValue: row.normalizedValue,
        origin: 'MANUAL',
        sourceLabel: null,
        createdAt: row.createdAt.toISOString(),
      }
    }

    // ON CONFLICT: the identical exclusion already exists. Return it instead of
    // erroring — adding the same company twice is a no-op, not a failure.
    const existing = await this.db.db
      .select()
      .from(jobExclusionFilters)
      .where(
        and(
          seniorId === null
            ? isNull(jobExclusionFilters.seniorId)
            : eq(jobExclusionFilters.seniorId, seniorId),
          eq(jobExclusionFilters.kind, dto.kind),
          eq(jobExclusionFilters.normalizedValue, normalizedValue),
        ),
      )
      .limit(1)
      .then((r) => r[0])

    if (!existing) throw new NotFoundException('Исключение не найдено')
    return {
      id: existing.id,
      scope: existing.seniorId === null ? 'GLOBAL' : 'SENIOR',
      seniorId: existing.seniorId,
      kind: existing.kind,
      value: existing.value,
      normalizedValue: existing.normalizedValue,
      origin: 'MANUAL',
      sourceLabel: null,
      createdAt: existing.createdAt.toISOString(),
    }
  }

  async deleteExclusion(id: string, user: SessionUser): Promise<void> {
    this.assertSourcingRole(user)
    const row = await this.db.db
      .select()
      .from(jobExclusionFilters)
      .where(eq(jobExclusionFilters.id, id))
      .limit(1)
      .then((r) => r[0])
    const hidden = new NotFoundException('Исключение не найдено')
    if (!row) throw hidden

    if (row.seniorId === null) {
      this.assertCanManageGlobal(user)
    } else {
      // IDOR guard — security-review round 2, HIGH-2; rewritten in code review round 1 (CR-L-3).
      //
      // Only ADMIN, HR and MANAGER reach here (`assertSourcingRole` above). The guards that matter
      // live in `assertCanAccessSenior`: an HR must share an active team with the senior
      // (`hrSharesActiveTeamWith`); a MANAGER must read the senior — else `hidden`, the same 404 as a
      // missing id (PR #1579 S6-1) — and the senior must be an exclusively-his SENIOR (S6-4). Without
      // them a caller could delete another team's exclusion by id, silently re-opening a company that
      // team had shut out. ADMIN is allowed any senior's row. The call is made FOR ITS REFUSAL; the
      // returned id is `row.seniorId` on every non-throwing path, so it is dropped (task-sources-07c
      // removed the SENIOR path that once resolved a different id).
      await this.assertCanAccessSenior(user, row.seniorId, { ...SOURCING_WRITE, hidden })
    }

    await this.db.db.transaction(async (tx) => {
      await tx.delete(jobExclusionFilters).where(eq(jobExclusionFilters.id, id))
      await markExclusionDirty(tx, id, 'exclusion.delete') // r5 4.6 S5: in the delete's tx
    })
  }

  // -------------------------------------------------------------------------
  // Suggestions
  // -------------------------------------------------------------------------

  /**
   * The senior's stack — task-vacancy-matching §1.
   *
   * SOURCE: the skills already stored on their resume (`senior_resumes.content`,
   * task-resume-base). Chosen over a second, dedicated "matching keywords" field
   * for the reason `deriveProjectExclusions` gives one level up: a stored COPY
   * of something the CRM already knows drifts, and it drifts SILENTLY — HR
   * updates the resume, matching keeps ranking on last quarter's stack, and
   * nothing anywhere says so. One list, one place to edit it, no sync.
   *
   * NOT EVERY SENIOR HAS ONE. Measured before choosing, not assumed: at the time
   * of writing 0 of 4 active seniors had a resume row at all. So an empty stack
   * is a FIRST-CLASS case, not an edge case — see `listSuggestions`, where it
   * disables ranking rather than scoring every vacancy zero and hiding the lot.
   */
  async getSeniorStack(seniorId: string): Promise<string[]> {
    const row = await this.db.db
      .select({ content: seniorResumes.content })
      .from(seniorResumes)
      .where(eq(seniorResumes.userId, seniorId))
      .limit(1)
      .then((r) => r[0])

    // `content` is jsonb — typed as the resume shape by Drizzle, but the ROW is
    // whatever is in the database, so the skills array is treated as unknown
    // until proven otherwise rather than trusted into the matcher.
    const skills: unknown = (row?.content as { skills?: unknown } | undefined)?.skills
    if (!Array.isArray(skills)) return []
    return canonicalStackKeywords(skills.filter((s): s is string => typeof s === 'string'))
  }

  private mapSuggestion(
    row: SuggestionRow,
    match: { score: number | null; matched: string[] } = { score: null, matched: [] },
  ): JobSuggestionDto {
    return {
      id: row.id,
      seniorId: row.seniorId,
      status: row.status,
      statusChangedAt: row.statusChangedAt?.toISOString() ?? null,
      statusChangedByName: row.statusChangedByName,
      createdAt: row.createdAt.toISOString(),
      matchScore: match.score,
      matchedKeywords: match.matched,
      posting: {
        id: row.posting.id,
        sourceType: row.posting.sourceType,
        externalId: row.posting.externalId,
        url: row.posting.url,
        title: row.posting.title,
        companyName: row.posting.companyName,
        location: row.posting.location,
        descriptionMd: row.posting.descriptionMd,
        publishedAt: row.posting.publishedAt?.toISOString() ?? null,
        collectedAt: row.posting.collectedAt.toISOString(),
      },
    }
  }

  /**
   * The senior's queue: NEW suggestions, RANKED BY STACK MATCH, with the CURRENT
   * exclusion set applied on read.
   *
   * Filtering happens at collection time too, but re-applying it here is what
   * makes a filter added AFTER collection take effect immediately — otherwise a
   * senior who just excluded their employer would keep being shown that
   * employer until the next cron run. The same argument applies to the ranking:
   * it is computed on READ, so editing the resume re-ranks the queue at once
   * instead of at the next collection.
   *
   * TWO LISTS, NEVER A SILENT DROP (task-vacancy-matching §3)
   * --------------------------------------------------------
   * The owner asked for less noise, which is right — but "hidden" and "deleted"
   * must not become the same thing: a suggestion nobody can see is a suggestion
   * nobody reviewed. So everything below the threshold goes to `lowMatch` with
   * an honest `lowMatchCount`, the UI collapses it behind one counter, and one
   * click brings it back. Nothing is discarded, and HR can always audit what the
   * ranking decided to demote.
   *
   * NO STACK → NO RANKING
   * ---------------------
   * A senior with no resume skills gets `matchScore: null` on every row and the
   * original freshness order, NOT a queue of zeroes — scoring everything 0 and
   * then collapsing below the threshold would empty the feature's own screen for
   * exactly the people it has not been configured for yet.
   */
  async listSuggestions(
    requestedSeniorId: string | undefined,
    user: SessionUser,
  ): Promise<JobSuggestionListDto> {
    this.assertSourcingRole(user)
    const seniorId = await this.assertCanAccessSenior(user, requestedSeniorId)
    const [exclusions, stackKeywords] = await Promise.all([
      this.buildExclusionSet(seniorId),
      this.getSeniorStack(seniorId),
    ])

    // PASS 1 — the cheap projection (MED-3).
    //
    // Everything the EXCLUSION rules and the honest `total` need, and nothing
    // else. `description_md` is deliberately absent: it is the big column (up to
    // ~20 KB a row) and pulling it for a couple of thousand rows to then discard
    // all but twenty is both the transfer cost and the scoring cost this pass
    // exists to avoid.
    const candidates = await this.db.db
      .select({
        id: jobSuggestions.id,
        companyName: jobPostings.companyName,
        title: jobPostings.title,
        url: jobPostings.url,
        sourceType: jobPostings.sourceType,
      })
      .from(jobSuggestions)
      .innerJoin(jobPostings, eq(jobSuggestions.postingId, jobPostings.id))
      .where(and(eq(jobSuggestions.seniorId, seniorId), eq(jobSuggestions.status, 'NEW')))
      // Freshness order is still the base ordering — it decides ties within the
      // same score, and it is the WHOLE ordering when there is no stack.
      .orderBy(desc(jobPostings.publishedAt), desc(jobPostings.collectedAt))

    const visible = candidates.filter((row) => findMatchingExclusion(row, exclusions) === null)
    const threshold = this.matchThreshold()
    // Exact, because pass 1 saw every row.
    const total = visible.length

    if (visible.length === 0) {
      return { items: [], lowMatch: [], lowMatchCount: 0, total, threshold, stackKeywords }
    }

    // PASS 2 — full rows, for the bounded set we might actually show.
    // Unranked queues need only one page; ranked queues need the window.
    const wanted = stackKeywords.length === 0 ? SUGGESTIONS_PAGE_SIZE : SUGGESTION_RANKING_WINDOW
    const rows = await this.loadSuggestionRows(
      seniorId,
      visible.slice(0, wanted).map((r) => r.id),
    )

    if (stackKeywords.length === 0) {
      return {
        items: rows.slice(0, SUGGESTIONS_PAGE_SIZE).map((row) => this.mapSuggestion(row)),
        lowMatch: [],
        lowMatchCount: 0,
        total,
        threshold,
        stackKeywords: [],
      }
    }

    const scored = rows.map((row) => {
      const match = stackMatchScore(
        { title: row.posting.title, body: row.posting.descriptionMd },
        stackKeywords,
      )
      return { row, score: match.score, matched: match.matched }
    })

    // Sort by score, keeping the freshness order inside a score band. `sort` is
    // stable in every engine we run on (ES2019+), so the ORDER BY above survives
    // as the tiebreak instead of being re-derived here.
    const ranked = [...scored].sort((a, b) => b.score - a.score)

    const above = ranked.filter((entry) => entry.score >= threshold)
    const below = ranked.filter((entry) => entry.score < threshold)

    const toDto = (entry: (typeof ranked)[number]) =>
      this.mapSuggestion(entry.row, { score: entry.score, matched: entry.matched })

    return {
      items: above.slice(0, SUGGESTIONS_PAGE_SIZE).map(toDto),
      lowMatch: below.slice(0, SUGGESTIONS_PAGE_SIZE).map(toDto),
      // The COUNT is the full number of DEMOTED suggestions, not the page — the
      // counter must not under-report what the threshold collapsed just because
      // the array is capped. Suggestions beyond the ranking window are not
      // counted here because they were not judged at all; they remain in `total`,
      // which the dialog shows as «Осталось: N», so nothing disappears silently.
      lowMatchCount: below.length,
      total,
      threshold,
      stackKeywords,
    }
  }

  /**
   * Full suggestion rows (description included) for an explicit id list. Scoped by itself to the
   * senior's NEW suggestions (backlog #40), so the query does not rest on the caller's filtering; a
   * suggestion answered between the two passes drops out here instead of flashing once.
   */
  private async loadSuggestionRows(seniorId: string, ids: string[]): Promise<SuggestionRow[]> {
    if (ids.length === 0) return []
    const rows = await this.db.db
      .select({
        id: jobSuggestions.id,
        seniorId: jobSuggestions.seniorId,
        status: jobSuggestions.status,
        statusChangedAt: jobSuggestions.statusChangedAt,
        createdAt: jobSuggestions.createdAt,
        statusChangedByName: users.displayName,
        posting: jobPostings,
      })
      .from(jobSuggestions)
      .innerJoin(jobPostings, eq(jobSuggestions.postingId, jobPostings.id))
      .leftJoin(users, eq(jobSuggestions.statusChangedBy, users.id))
      .where(
        and(
          inArray(jobSuggestions.id, ids),
          eq(jobSuggestions.seniorId, seniorId),
          eq(jobSuggestions.status, 'NEW'),
        ),
      )
      .orderBy(desc(jobPostings.publishedAt), desc(jobPostings.collectedAt))
    return rows
  }

  async updateStatus(
    id: string,
    dto: UpdateJobSuggestionStatusDto,
    user: SessionUser,
  ): Promise<JobSuggestionDto> {
    this.assertSourcingRole(user)
    const existing = await this.db.db
      .select({ id: jobSuggestions.id, seniorId: jobSuggestions.seniorId })
      .from(jobSuggestions)
      .where(eq(jobSuggestions.id, id))
      .limit(1)
      .then((r) => r[0])
    const hidden = new NotFoundException('Предложение не найдено')
    if (!existing) throw hidden

    // IDOR guard: `assertCanAccessSenior` refuses an HR outside the senior's teams and a MANAGER
    // as for `deleteExclusion` (`hidden` / S6-4). It returns the requested senior on every allowed
    // path, so the mismatch below is unreachable today; kept as defence in depth.
    const seniorId = await this.assertCanAccessSenior(user, existing.seniorId, {
      ...SOURCING_WRITE,
      hidden,
    })
    if (seniorId !== existing.seniorId) {
      throw new ForbiddenException('Нет доступа к этому предложению')
    }

    await this.db.db
      .update(jobSuggestions)
      .set({ status: dto.status, statusChangedAt: new Date(), statusChangedBy: user.id })
      .where(eq(jobSuggestions.id, id))

    const row = await this.db.db
      .select({
        id: jobSuggestions.id,
        seniorId: jobSuggestions.seniorId,
        status: jobSuggestions.status,
        statusChangedAt: jobSuggestions.statusChangedAt,
        createdAt: jobSuggestions.createdAt,
        statusChangedByName: users.displayName,
        posting: jobPostings,
      })
      .from(jobSuggestions)
      .innerJoin(jobPostings, eq(jobSuggestions.postingId, jobPostings.id))
      .leftJoin(users, eq(jobSuggestions.statusChangedBy, users.id))
      .where(eq(jobSuggestions.id, id))
      .limit(1)
      .then((r) => r[0])

    if (!row) throw new NotFoundException('Предложение не найдено')
    return this.mapSuggestion(row)
  }

  /**
   * SFS U10 (ADR 6a, step 2 "Want"): HR / ADMIN opens an opportunity. If its backing
   * ON_DEMAND records have no description yet, this enqueues one `DETAIL_FETCH` per record — a
   * database write only, NEVER an external call; the dirty-work unique key makes a second open a
   * no-op (fetch once). RBAC lives HERE, not only on the controller decorator (the #157/#158
   * lesson): open is restricted to ADMIN and HR only, and a SENIOR is refused (403) before any
   * read (`assertSourcingRole`). The viewer must be allowed to see the opportunity — an HR only when
   * it is for a senior in one of their active teams, an ADMIN always. The 403 is pinned by
   * job-sourcing-rbac.integration.spec against a real database, because a mocked E2E cannot prove
   * a backend guard.
   */
  async openOpportunity(
    opportunityId: string,
    user: SessionUser,
  ): Promise<OpenJobOpportunityResult> {
    this.assertSourcingRole(user)
    // SR-M-1 (open-scope): authorize against the LIVE roster, never a historical match. A
    // `job_opportunity_matches` row persists past the evaluation that wrote it, so a senior who has
    // since been archived or left every team, or a match left at a now-superseded opportunity
    // revision, must NOT grant visibility. The join mirrors `findEligibleSeniorIds` (active,
    // non-archived SENIOR, in an active team) and requires the match to be at the opportunity's
    // CURRENT revision — the same "relevant to a senior of the viewer's team" scope `listSuggestions`
    // enforces, so open and list never diverge. A manual card (`manual_team_id`, r5 Phase 6) is
    // never opened through a match: only its owner team sees it, through the queue (SR-M-1).
    const { rows } = await this.db.db.execute(
      sql`SELECT DISTINCT m.senior_id
            FROM job_opportunity_matches m
            JOIN job_opportunities o ON o.id = m.opportunity_id
            JOIN users u ON u.id = m.senior_id
           WHERE m.opportunity_id = ${opportunityId}::uuid
             AND m.outcome IN ('LEAD', 'TRIAGE')
             AND m.opportunity_revision = o.revision
             AND o.manual_team_id IS NULL
             AND u.role = 'SENIOR' AND u.archived_at IS NULL
             AND EXISTS (SELECT 1 FROM team_members tm
                          WHERE tm.user_id = u.id AND tm.left_at IS NULL)`,
    )
    const seniorIds = rows.map((r) => String(r['senior_id']))
    // SR existence-oracle: "not in anyone's live queue" and "out of your scope" must be
    // INDISTINGUISHABLE — both the SAME `JOB_OPPORTUNITY_NOT_FOUND` 404, never a 403 — or a SENIOR /
    // HR could probe whether another team's opportunity exists. The empty case is 404 for EVERYONE,
    // ADMIN included (an opportunity no live eligible senior matches is in nobody's queue).
    if (seniorIds.length === 0) throw apiError('JOB_OPPORTUNITY_NOT_FOUND', HttpStatus.NOT_FOUND)
    await this.assertOpportunityVisible(user, seniorIds)

    const onDemandTypes = productionLedgerCatalog().onDemandTypes()
    const loaded = await loadOpportunity(this.db.db, opportunityId, onDemandTypes)
    if (loaded === null) throw apiError('JOB_OPPORTUNITY_NOT_FOUND', HttpStatus.NOT_FOUND)

    let detailEnqueued = 0
    // U10: the records to (re-)fetch — those missing a detail (AC7) and those whose cached detail has
    // aged past DETAIL_STALE_DAYS (ADR 6a step 4, #6 / AC4-TTL). Both enqueue at the record's current
    // observation_seq; the unique key dedups. HR opening the opportunity IS the "still wanted" gate.
    const toFetch = detailFetchTargets(loaded)
    if (toFetch.length > 0) {
      await this.db.db.transaction(async (tx) => {
        for (const rec of toFetch) {
          const { inserted } = await enqueueDirty(
            tx,
            'SOURCE_RECORD',
            rec.recordId,
            rec.version,
            DETAIL_FETCH,
          )
          if (inserted) detailEnqueued += 1
        }
      })
    }
    return { opportunityId, detailEnqueued, detailPending: loaded.detailPending }
  }

  /**
   * The viewer may open an opportunity relevant to any of these (already live-filtered) seniors.
   * On failure it raises the SAME 404 as "no match" (the existence-oracle fix): a SENIOR only their
   * own queue, an HR only their teams' seniors, a MANAGER only seniors he reads, an ADMIN any. The message is the English api-error
   * fallback — the client re-translates by `code` (language policy), never a hand-written string.
   */
  private async assertOpportunityVisible(
    user: SessionUser,
    seniorIds: readonly string[],
  ): Promise<void> {
    const notFound = () => apiError('JOB_OPPORTUNITY_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (user.role === 'ADMIN') return
    if (user.role === 'HR') {
      // CR-M-10: one bounded query for the HR's whole active-team roster, then an in-memory
      // intersection — not `hrSharesActiveTeamWith` once per matched senior. `getActiveTeamPeers`
      // covers SENIOR targets (seniors are `team_members` rows) and the seniorIds here are already
      // role='SENIOR', so no JUNIOR-via-project gap applies.
      const peerIds = new Set(
        (await this.hrAccess.getActiveTeamPeers(user.id)).map((p) => p.userId),
      )
      if (seniorIds.some((id) => peerIds.has(id))) return
      throw notFound()
    }
    // Manager-role plan PR 3b: a MANAGER opens it when he reads one of the matched seniors; else
    // the same uniform 404, so the refusal is no existence oracle.
    // Stryker disable next-line ConditionalExpression: forcing `true` is equivalent — `openOpportunity` runs `assertSourcingRole` first (ADMIN, HR, MANAGER) and the first two returned above; `false` is the same uniform 404 the killed EqualityOperator mutant of this line produces.
    if (user.role === 'MANAGER') {
      if (await managerReadsAnyOf(this.db, user.id, seniorIds)) return
      throw notFound()
    }
    // Everyone else, SENIOR included (task-sources-07c removed the role from this surface
    // entirely; `assertSourcingRole` refuses it with a 403 before execution ever arrives here).
    throw notFound()
  }

  // -------------------------------------------------------------------------
  // Collection
  // -------------------------------------------------------------------------

  /** Seniors who can be offered anything: active, non-archived, in a team. */
  private async findEligibleSeniorIds(): Promise<string[]> {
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
    const seniorIds = await this.findEligibleSeniorIds()
    if (seniorIds.length === 0) return 0

    let inserted = 0
    for (const seniorId of seniorIds) {
      const exclusions = await this.buildExclusionSet(seniorId)
      const allowed = postings.filter((p) => findMatchingExclusion(p, exclusions) === null)
      if (allowed.length === 0) continue

      const rows = await this.db.db
        .insert(jobSuggestions)
        .values(allowed.map((posting) => ({ postingId: posting.id, seniorId })))
        .onConflictDoNothing()
        .returning({ id: jobSuggestions.id })
      inserted += rows.length
    }
    return inserted
  }

  /** Budget state of a source row, in the shape the shared arithmetic wants. */
  private budgetStateOf(source: BudgetedSource): SourceBudgetState {
    return {
      limit: source.budgetLimit ?? null,
      window: source.budgetWindow ?? null,
      used: source.budgetUsed ?? 0,
      windowStartedAt: source.budgetWindowStartedAt ?? null,
    }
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
      const state = this.budgetStateOf(current)
      const budget = resolveBudget(state, now)
      if (!budget.limited) return

      if (budget.exhausted) {
        throw new JobSourceBudgetExhaustedError(current.type, budget.limit ?? 0, budget.resetsAt)
      }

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
          `Источник ${current.type} был удалён во время начисления бюджета — сбор отменён`,
        )
      }
      current = fresh
    }

    // Contention outlived the retry budget. The outcome is the same refusal
    // either way (AC5, backlog #61 — not a retry fix), but the REASON told to
    // the operator must be re-derived from a fresh read, not assumed: the
    // retries could have been outrun by writers on the SAME row while the
    // budget itself still has room, and naming that "исчерпан" sends the
    // operator to the wrong place. Re-read what "outlived" actually means —
    // genuinely exhausted still throws the old, honest error; anything else
    // is contention, and says so.
    const state = this.budgetStateOf(current)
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
    const seniorIds = await this.findEligibleSeniorIds()
    const roster: RosterSenior[] = []
    for (const seniorId of seniorIds) {
      roster.push({ seniorId, exclusions: await this.buildExclusionSet(seniorId) })
    }
    return roster
  }

  private async collectLegacy(source: BudgetedSource): Promise<JobCollectionResultDto> {
    // ONE ROUTING (r5 Task 2.5 T7, SR-M-23): this is the LEGACY path. A type registered on the
    // reporting contract runs only through the run ledger and its worker; here it is refused before
    // the budget, the provider or any request.
    const kind = this.registry.get(source.type)?.contract
    if (kind !== undefined && kind !== 'LEGACY') throw new NotLegacySourceError(source.type)
    const provider = this.registry.legacyProvider(source.type)
    if (!provider) throw new BadRequestException(`Нет провайдера для источника ${source.type}`)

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
   * Run every enabled source that the given trigger is allowed to run. One
   * failing source is logged and skipped — a third-party outage must not stop
   * the others (or, when called from the cron, kill the scheduler).
   *
   * `trigger` is what makes §5 real: the cron passes `SCHEDULED` and never
   * touches a manual-only source (JSearch's ~6 requests a day would be spent by
   * the scheduler on nobody's behalf), while the admin button passes `MANUAL`.
   * A source set to `BOTH` answers to either.
   */
  /**
   * The MANUAL path, as a human triggers it — ADMIN only (MED-1).
   *
   * A separate entry point rather than an optional `actor` argument on
   * `collectAll`: an optional caller identity is a check you can forget to pass,
   * and this is the path that spends money. The cron keeps calling `collectAll`
   * directly with no actor, which is honest — it IS the system, not a user.
   */
  async collectAllAsActor(actor: SessionUser): Promise<JobCollectionRunDto> {
    this.assertCanManageSources(actor)
    // S6d: a MANUAL cycle names its actor (the ADMIN who clicked); the flag-on bridge threads it
    // into `claimLegacyRun`, which checks it against the cycle's `requested_by`.
    return this.collectAll('MANUAL', {}, actor.id)
  }

  /**
   * `filter` (Task 2.5 T4) narrows the run to a type set: `onlyTypes` runs nothing outside the set,
   * `excludeTypes` runs nothing inside it. Each of the two daily schedules selects its own types.
   * Absent = every type, which is what the existing callers get.
   */
  async collectAll(
    trigger: JobSourceTriggerMode = 'SCHEDULED',
    filter: TypeFilter = {},
    actor?: string,
  ): Promise<JobCollectionRunDto> {
    const all = await this.db.db.select().from(jobSources).where(eq(jobSources.enabled, true))
    const sources = all.filter(
      (source) =>
        sourceAcceptsTrigger(source.triggerMode, trigger) &&
        typePassesFilter(source.type, filter) &&
        // T7: reporting types are the run worker's, never this loop's (SR-M-23).
        this.registry.get(source.type)?.contract !== 'REPORTING',
    )

    const results: JobCollectionResultDto[] = []
    const failures: JobCollectionFailureDto[] = []

    for (const source of sources) {
      // A1k: the host refused us, which no retry fixes. The pause is the ledger's own
      // `ACCESS_POLICY` cell — the one `enableRefusal` reads as `AUTH_PAUSED` and an ADMIN
      // `resetFailures` is the single audited action that clears. Reported, never silently
      // dropped: a skipped source that produces no row in the report is the "breakage disguised as
      // silence" defect the catch below exists to prevent. The stored `job_sources.readiness`
      // column is deliberately NOT read here (ADR 2026-10-24: readiness is computed, and the seed
      // delta rewrites that column on every deploy).
      if (source.lastErrorCode === AUTH_PAUSE_CODE) {
        failures.push({
          sourceType: source.type,
          message: `Source ${source.type} is paused after an access refusal (${AUTH_PAUSE_CODE}); an ADMIN failure reset re-arms it`,
          budgetExhausted: false,
        })
        this.logger.warn(`Job collection skipped for paused source ${source.type}`)
        continue
      }
      try {
        results.push(await this.collectSource(source, actor))
      } catch (err: unknown) {
        // Sanitized + capped BEFORE it can reach the response schema — a raw
        // library message is both too long for the wire contract (turning this
        // very report into a 400) and, for a database error, a dump of the
        // statement and its parameters. See safe-failure-message.ts.
        const message = toSafeFailureMessage(err)
        // RETURNED, not just logged (code review round 4). Swallowing the error
        // here is right for the cron — one dead third party must not stop the
        // others — but the caller still has to be able to SEE it. The manual
        // ADMIN trigger answered `200 []` for a broken source, i.e. exactly what
        // a quiet day looks like: the same "breakage disguised as silence"
        // defect that was fixed inside collectSource, surfacing one level up.
        //
        // A budget stop is flagged so the UI can tell the two apart: "we chose
        // to stop, it comes back on the 1st" is not an incident, and dressing it
        // up as one trains the operator to ignore real incidents.
        //
        // PR #544 review, H1: this used to branch on
        // `instanceof JobSourceBudgetExhaustedError` alone, which routed
        // `JobSourceBudgetContentionError` (backlog #61 — ALSO a deliberate
        // stop, deliberately a DIFFERENT class, see source-budget.error.ts) to
        // the `logger.error` + stack-trace branch below: exactly the "dressed
        // up as an incident" outcome this comment warns against. Branching on
        // the shared `JobSourceDeliberateStopError` base keeps every
        // deliberate stop off the error-log path, while `err.budgetExhausted`
        // — read straight off the instance, not re-derived — keeps the DTO
        // flag honest per subclass (`true` only for genuine exhaustion).
        if (err instanceof SourceBlockedError) await this.pauseAfterRefusal(source, message)
        if (err instanceof JobSourceDeliberateStopError) {
          failures.push({ sourceType: source.type, message, budgetExhausted: err.budgetExhausted })
          this.logger.warn(`Job collection skipped for source ${source.type}: ${message}`)
          continue
        }
        failures.push({ sourceType: source.type, message, budgetExhausted: false })
        this.logger.error(
          `Job collection failed for source ${source.type} (${source.id})${dbErrorLogSuffix(err)}`,
          safeErrorStack(err),
        )
      }
    }
    // H.8: read after the run, so a model stage that stopped on limits in it has raised the flag.
    return { results, failures, sourcingNotice: await readSourcingNotice(this.db.db) }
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
  private async pauseAfterRefusal(source: BudgetedSource, message: string): Promise<void> {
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

  /**
   * Drop postings older than `POSTING_RETENTION_DAYS` that no senior has
   * ANSWERED. Without this the table only ever grows: the feed adds ~25 rows a
   * day forever, and a stale ad is worse than no ad.
   *
   * A posting is kept when any senior applied to it (their application history)
   * OR rejected it (deleting that row would let the vacancy be re-collected and
   * re-offered — see the AC4 note on the query below). Only postings nobody
   * ever decided on are dropped. Queue postings HR has taken (IN_PROGRESS) or
   * dismissed (DISMISSED) are kept too — see `shouldKeepPosting` in retention.ts,
   * the unit-level twin of this predicate.
   */
  async purgeStalePostings(now: Date = new Date()): Promise<number> {
    // SR-M-3: the kill switch restores the limit this purge had before vacancy retention.
    const days = vacancyRetentionEnabled() ? POSTING_RETENTION_DAYS : LEGACY_POSTING_RETENTION_DAYS
    const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000)

    // Code review round 3 — AC4 hole. This used to keep only APPLIED postings.
    // A REJECTED suggestion cascades away with its posting (`ON DELETE
    // CASCADE`), so after 90 days the vacancy could be collected again, find no
    // suggestion row, and be offered to the same senior a second time — the
    // exact "уже отклонённое не показывать повторно" promise, broken by the
    // retention job rather than by the filter. Anything the senior has ANSWERED
    // (applied or rejected) is a decision we must not forget.
    //
    // C-08 (r5 §1.4): this is a CORRELATED `NOT EXISTS`, not a `NOT IN` over a
    // materialised id list. The previous shape read every APPLIED/REJECTED posting
    // id into the API process and sent them all back as bind parameters, which grows
    // without bound in the size of `job_suggestions` — the one table here that only
    // ever grows, since a decision is exactly what retention must never forget. The
    // predicate is UNCHANGED: keep a posting when any senior applied to it OR
    // rejected it, and the `queue_status = 'NEW'` clause keeps IN_PROGRESS and
    // DISMISSED. `shouldKeepPosting` in retention.ts is the unit-level twin of these
    // three clauses; the two mirror each other and must move together.
    const decidedBySenior = this.db.db
      .select({ decided: sql`1` })
      .from(jobSuggestions)
      .where(
        and(
          eq(jobSuggestions.postingId, jobPostings.id),
          inArray(jobSuggestions.status, ['APPLIED', 'REJECTED']),
        ),
      )

    const deleted = await this.db.db
      .delete(jobPostings)
      .where(
        and(
          lt(jobPostings.collectedAt, cutoff),
          eq(jobPostings.queueStatus, 'NEW'),
          notExists(decidedBySenior),
        ),
      )
      .returning({ id: jobPostings.id })

    return deleted.length
  }

  /**
   * Configured sources with their CURRENT budget position — task-vacancy-matching
   * AC7 ("остаток виден в интерфейсе").
   *
   * The remainder is computed here rather than read raw off the row, so a window
   * that has rolled over reports a full allowance immediately instead of showing
   * last month's spend until the next collection happens to reset it.
   */
  async listSources(actor: SessionUser, now: Date = new Date()): Promise<JobSourceDto[]> {
    this.assertCanManageSources(actor)
    // Backlog 421: a stable order (the ADMIN source page's), so a toggled source keeps its place.
    const rows = await this.db.db.select().from(jobSources).orderBy(jobSources.type, jobSources.id)
    if (rows.length === 0) return []
    const facts = await this.sourceOperationalFacts()
    // The same latest-TRANSITION read the ADMIN source page uses, so both show one state.
    const health = await latestHealthTransitions(
      this.db.db,
      rows.map((r) => r.id),
    )
    return rows.map((row) => {
      const budget = resolveBudget(this.budgetStateOf(row), now)
      const fact = facts.get(row.id)
      const deadlines = sourceDeadlines(row.type, row.manifestId)
      return {
        id: row.id,
        type: row.type,
        enabled: row.enabled,
        triggerMode: row.triggerMode,
        lastCollectedAt: row.lastCollectedAt?.toISOString() ?? null,
        // `minIntervalHours` dropped from the DTO in U7 (stale since U1b); the cadence is now on the
        // ADMIN source page as a profile summary (JobSourceAdminService.listSourceHealth).
        disabledReason: row.disabledReason,
        budget: {
          // Stated, not inferred by the client (MED-4).
          state: budgetState(budget),
          limit: budget.limited ? (budget.limit ?? null) : null,
          window: budget.window,
          used: budget.used,
          remaining: budget.remaining,
          resetsAt: budget.resetsAt?.toISOString() ?? null,
        },
        // r5 Task 6.5: the operational facts the ADMIN switch panel shows (additive DTO fields).
        readiness: row.readiness,
        readinessReason: row.readinessReason,
        adminState: row.adminState,
        lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
        lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
        lastNonemptyAt: row.lastNonemptyAt?.toISOString() ?? null,
        nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
        cooldownUntil: row.cooldownUntil?.toISOString() ?? null,
        consecutiveFailures: row.consecutiveFailures,
        lastErrorCode: row.lastErrorCode,
        hostPausedUntil: fact?.hostPausedUntil ?? null,
        hostPauseReason: fact?.hostPauseReason ?? null,
        costUnit: fact?.costUnit ?? null,
        resumeCheckpoint: fact?.resumeCheckpoint ?? false,
        meter: fact?.meter ?? null,
        policyUntil: deadlines.policyUntil,
        authUntil: deadlines.authUntil,
        // A drifted DB value maps to null rather than failing the whole list's response schema.
        healthState: jobHealthStateSchema.safeParse(health.get(row.id)?.toState).data ?? null,
      }
    })
  }

  /**
   * r5 Task 6.5: per source, the facts that live off the row — its host's ban pause while in
   * force, its meter's unit, and whether the next run would resume from a stored checkpoint: the
   * ledger's own `inheritedCheckpoint` (the "Crash resume" rule) is not `{}`. One query; instants
   * as epoch ms (driver parsing of timestamptz is not relied on).
   *
   * Task 7.5 meter cells: a window reset happens in place and only on the meter's next write, so
   * once `resets_at` has passed the stored `used` belongs to the previous window — it is projected
   * as 0 and the elapsed reset instant as null. `reserved` and `uncertain` are not reset by the roll
   * and are shown as stored. Counters are bigint, hence `::float8` (a string otherwise).
   */
  private async sourceOperationalFacts(): Promise<
    Map<
      string,
      {
        hostPausedUntil: string | null
        hostPauseReason: string | null
        costUnit: JobMeterUnit | null
        resumeCheckpoint: boolean
        meter: JobSourceMeterDto | null
      }
    >
  > {
    const { rows } = await this.db.db.execute(sql`
      SELECT s.id,
             CASE WHEN h.paused_until > clock_timestamp()
                  THEN (extract(epoch FROM h.paused_until) * 1000)::float8 END AS paused_until_ms,
             CASE WHEN h.paused_until > clock_timestamp() THEN h.pause_reason END AS pause_reason,
             m.unit::text AS cost_unit,
             m.window_kind::text AS meter_window,
             m.limit_amount::float8 AS meter_limit,
             CASE WHEN m.resets_at IS NOT NULL AND m.resets_at <= clock_timestamp() THEN 0 ELSE m.used::float8 END AS meter_used,
             m.reserved::float8 AS meter_reserved,
             m.uncertain::float8 AS meter_uncertain,
             CASE WHEN m.resets_at > clock_timestamp() THEN (extract(epoch FROM m.resets_at) * 1000)::float8 END AS meter_resets_at_ms,
             ${inheritedCheckpoint(sql`s.id`, sql`s.config_version`, sql`true`)} <> '{}'::jsonb
               AS resume_checkpoint
        FROM job_sources s
        LEFT JOIN job_source_hosts h ON h.host_key = s.host_key
        LEFT JOIN job_account_meters m ON m.id = s.account_meter_id`)
    return new Map(
      rows.map((r) => [
        String(r['id']),
        {
          hostPausedUntil:
            typeof r['paused_until_ms'] === 'number'
              ? new Date(r['paused_until_ms']).toISOString()
              : null,
          hostPauseReason: typeof r['pause_reason'] === 'string' ? r['pause_reason'] : null,
          costUnit: typeof r['cost_unit'] === 'string' ? (r['cost_unit'] as JobMeterUnit) : null,
          resumeCheckpoint: r['resume_checkpoint'] === true,
          meter: meterOf(r),
        },
      ]),
    )
  }

  /** Exposed for the integration test's setup path. */
  async findSeniorsForTesting(): Promise<string[]> {
    return this.findEligibleSeniorIds()
  }

  /** Suggestions of one senior regardless of status — used by tests + audits. */
  async countSuggestionsByStatus(seniorId: string): Promise<Record<string, number>> {
    const rows = await this.db.db
      .select({ status: jobSuggestions.status, count: sql<number>`count(*)::int` })
      .from(jobSuggestions)
      .where(eq(jobSuggestions.seniorId, seniorId))
      .groupBy(jobSuggestions.status)
    return Object.fromEntries(rows.map((r) => [r.status, r.count]))
  }

  /** Narrow helper kept for symmetry with `inArray` usage above. */
  protected async postingsByIds(ids: string[]): Promise<JobPosting[]> {
    if (ids.length === 0) return []
    return await this.db.db.select().from(jobPostings).where(inArray(jobPostings.id, ids))
  }
}
