import {
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import type {
  CreateJobExclusionDto,
  JobCollectionFailureDto,
  JobCollectionResultDto,
  JobCollectionRunDto,
  JobExclusionDto,
  JobSourceDto,
  JobSourceTriggerMode,
  JobSuggestionDto,
  JobSuggestionListDto,
  OpenJobOpportunityResult,
  SessionUser,
  UpdateJobSuggestionStatusDto,
} from '@crm/shared'
import { canonicalStackKeywords, normalizeCompanyName } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { DEFAULT_JOB_MATCH_THRESHOLD, type Env } from '../config/env'
import { DatabaseService } from '../database/database.service'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import {
  jobExclusionFilters,
  jobPostings,
  jobSources,
  jobSuggestions,
  projects,
  seniorResumes,
  users,
} from '../database/schema'
import type { DouRssProvider } from './dou.provider'
import { deriveProjectExclusions, manualExclusionDto } from './filtering'
import {
  assertManagerSourcingAccess,
  managerReadsAnyOf,
  SOURCING_WRITE,
  type SourcingWrite,
} from './manager-sourcing-scope'
import { SourceBlockedError } from './http/source-errors'
import { JobSourceDeliberateStopError } from './source-budget.error'
import { toSafeFailureMessage } from './safe-failure-message'
import { apiError } from '../common/api-error'
import { markExclusionDirty } from './dirty-producers'
import { DETAIL_FETCH, enqueueDirty } from './ownership/dirty-work.store'
import { detailFetchTargets, loadOpportunity } from './runtime/recompute-inputs'
import { productionLedgerCatalog } from './runtime/production-catalog'
import { type BudgetedSource, JobSourceCollector } from './job-sourcing.collector'
import { mapSuggestion, readRankedQueue } from './job-sourcing.suggestions'
import { readSourceList } from './job-sourcing.source-list'
import { JobSourceRegistry } from './registry/job-source-registry'
import { type TypeFilter, sourceAcceptsTrigger, typePassesFilter } from './scheduling/due-policy'
import { resolveRegistry } from './registry/production-registry'
import { JobRunLedger } from './ownership/job-run-ledger'
import { AUTH_PAUSE_CODE } from './ownership/ledger-policy'
import { purgeStalePostings } from './retention'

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

@Injectable()
export class JobSourcingService {
  private readonly logger = new Logger(JobSourcingService.name)
  private readonly registry: JobSourceRegistry
  private readonly collector: JobSourceCollector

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
    @Optional() @Inject(JobRunLedger) ledger?: JobRunLedger,
  ) {
    this.registry = resolveRegistry(adapters)
    // Read ONCE, at construction (never per request). Absent ConfigService (hand-built specs) = OFF.
    const queueBridgeEnabled = config?.get('JOB_QUEUE_BRIDGE_ENABLED') === true
    this.collector = new JobSourceCollector(
      db,
      this.registry,
      ledger,
      queueBridgeEnabled,
      this.logger,
      (seniorIds) => this.buildExclusionSets(seniorIds),
    )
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
      // Code review round 3: this used to read "seniorId is required", which is
      // an API-shape complaint aimed at a developer. The people who actually
      // hit it are an ADMIN or HR whose board has no senior selected yet.
      throw apiError('JOB_SOURCING_SENIOR_REQUIRED', HttpStatus.BAD_REQUEST)
    }

    if (user.role === 'ADMIN') return requestedSeniorId

    if (user.role === 'HR') {
      const shares = await this.hrAccess.hrSharesActiveTeamWith(user.id, requestedSeniorId)
      if (!shares) throw new ForbiddenException('This senior is not in your teams')
      return requestedSeniorId
    }

    // Stryker disable next-line ConditionalExpression: forcing `true` is equivalent — `assertSourcingRole` above admits only ADMIN, HR and MANAGER, and the first two returned already; `false` is the same fall-through the killed EqualityOperator/BlockStatement mutants of this line produce.
    if (user.role === 'MANAGER') {
      // Manager-role plan PR 3b: a senior he reads; a write also an exclusively-his SENIOR.
      await assertManagerSourcingAccess(this.db, user.id, requestedSeniorId, write)
      return requestedSeniorId
    }

    throw new ForbiddenException('No access to job sourcing')
  }

  /** GLOBAL exclusions are a studio-wide policy — ADMIN/HR only. */
  private assertCanManageGlobal(user: SessionUser): void {
    if (user.role !== 'ADMIN' && user.role !== 'HR') {
      throw new ForbiddenException('Only ADMIN and HR may edit the global exclusion list')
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
      throw new ForbiddenException('Only ADMIN may configure job sources')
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
    return (await this.buildExclusionSets([seniorId])).get(seniorId) ?? []
  }

  /** The same set for many seniors, in two queries. Every requested id is a key of the result. */
  async buildExclusionSets(seniorIds: readonly string[]): Promise<Map<string, JobExclusionDto[]>> {
    if (seniorIds.length === 0) return new Map()
    const rows = await this.db.db
      .select()
      .from(jobExclusionFilters)
      .where(
        or(
          isNull(jobExclusionFilters.seniorId),
          inArray(jobExclusionFilters.seniorId, [...seniorIds]),
        ),
      )
    const projectRows = await this.db.db
      .select({
        seniorId: projects.seniorId,
        name: projects.name,
        companyName: projects.companyName,
        archivedAt: projects.archivedAt,
      })
      .from(projects)
      .where(inArray(projects.seniorId, [...seniorIds]))

    // Postgres returns a uuid in lower case; a request may carry it in upper case.
    const bySenior = new Map(
      seniorIds.map((id) => [
        id.toLowerCase(),
        { manual: [] as JobExclusionDto[], projects: [] as typeof projectRows },
      ]),
    )
    for (const row of rows) {
      const dto = manualExclusionDto(row)
      if (row.seniorId === null) for (const own of bySenior.values()) own.manual.push(dto)
      else bySenior.get(row.seniorId)?.manual.push(dto)
    }
    for (const row of projectRows) bySenior.get(row.seniorId)?.projects.push(row)

    return new Map(
      seniorIds.map((id) => {
        const own = bySenior.get(id.toLowerCase())!
        return [id, [...own.manual, ...deriveProjectExclusions(id, own.projects)]]
      }),
    )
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
      throw apiError('JOB_EXCLUSION_VALUE_EMPTY', HttpStatus.BAD_REQUEST)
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

    if (!existing) throw new NotFoundException('Exclusion not found')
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
    const hidden = new NotFoundException('Exclusion not found')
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

    return readRankedQueue(this.db, seniorId, exclusions, stackKeywords, this.matchThreshold())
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
    const hidden = new NotFoundException('Suggestion not found')
    if (!existing) throw hidden

    // IDOR guard: `assertCanAccessSenior` refuses an HR outside the senior's teams and a MANAGER
    // as for `deleteExclusion` (`hidden` / S6-4). It returns the requested senior on every allowed
    // path, so the mismatch below is unreachable today; kept as defence in depth.
    const seniorId = await this.assertCanAccessSenior(user, existing.seniorId, {
      ...SOURCING_WRITE,
      hidden,
    })
    if (seniorId !== existing.seniorId) {
      throw new ForbiddenException('No access to this suggestion')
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

    if (!row) throw new NotFoundException('Suggestion not found')
    return mapSuggestion(row)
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

  /** One source end to end: `JobSourceCollector`. `collectAll` calls it per source. */
  async collectSource(source: BudgetedSource, actor?: string): Promise<JobCollectionResultDto> {
    return this.collector.collectSource(source, actor)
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
        if (err instanceof SourceBlockedError)
          await this.collector.pauseAfterRefusal(source, message)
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
    return { results, failures }
  }

  /** The daily retention pass over the legacy store: `purgeStalePostings` in retention.ts. */
  async purgeStalePostings(now: Date = new Date()): Promise<number> {
    return purgeStalePostings(this.db, now)
  }

  /**
   * Configured sources with their CURRENT budget position — task-vacancy-matching
   * AC7 ("the remainder is visible in the UI").
   *
   * The remainder is computed here rather than read raw off the row, so a window
   * that has rolled over reports a full allowance immediately instead of showing
   * last month's spend until the next collection happens to reset it.
   */
  async listSources(actor: SessionUser, now: Date = new Date()): Promise<JobSourceDto[]> {
    this.assertCanManageSources(actor)
    return readSourceList(this.db, now)
  }

  /** Exposed for the integration test's setup path. */
  async findSeniorsForTesting(): Promise<string[]> {
    return this.collector.findEligibleSeniorIds()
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
}
