import { z } from 'zod'
import { MAX_STACK_KEYWORD_CHARS, MAX_STACK_KEYWORDS } from '../../utils/stack-keywords'
import { seniorAvailabilitySchema } from '../senior-availability'
import { TECHNICAL_ROLES, technicalRoleSchema } from '../technical-roles'
import { jobSourceTypeSchema } from './enums'
import { DESCRIPTION_MD_MAX, externalHttpsUrlSchema } from './fields'
import {
  countSchema,
  intColumnPositiveSchema,
  jobAvailabilitySchema,
  jobPossibleDuplicateSchema,
  jobPossibleDuplicatesPreviewSchema,
  jobQueueSourceItemSchema,
} from './opportunity-store'
import { jobQueueAssignmentStateSchema, jobQueueScopeKindSchema } from './queue-workflow-store'
import { sourcingNoticeSchema } from './source-budgets'
import { jobSeniorityLevelSchema } from './vacancy-queue'

// ---------------------------------------------------------------------------
// Queue HR API (r5 Phase 6, T0) — the `/job-queue` wire contracts
// ---------------------------------------------------------------------------
//
// Built against the owner's queue model of 2026-10-18 (plan r5 §4 "Queue
// model"): a submission is PER SENIOR, there is no global "taken" state, and
// no team may learn anything about another team's activity. So, by
// construction, NO response shape below has a field for another team's
// identity — no assignee, actor, claimer team, "taken by", foreign count or
// foreign name. Every response object is `.strict()`, so a field added by
// mistake on the server is refused at the client's `.parse()` instead of
// leaking silently. The one name carried (`submittedByName`) is a same-team
// recruiter's, on a submission row the server only returns inside the
// viewer's own scope (Phase-6 service obligation).
//
// The legacy phase-1 shapes in `./vacancy-queue.ts` (`jobQueueStatusSchema`,
// `jobQueueItemSchema`, `jobQueueListSchema`, `jobQueueQuerySchema`,
// `dismissJobQueueItemSchema`) are unchanged and still parse (extend-in-place).

/** The three tabs: «Нові» · «Подані» · «Приховані». Beside the legacy `jobQueueStatusSchema`. */
export const jobQueueTabSchema = z.enum(['NEW', 'SUBMITTED', 'HIDDEN'])

/** The list's order: the generation's relevance order, or newest publication first (unknown dates last). */
export const jobQueueSortSchema = z.enum(['relevance', 'published'])

/** «Тип збігу»: a stack match, or an item that needs review. EXCLUDED is never listed. */
export const jobQueueEligibilitySchema = z.enum(['LEAD', 'TRIAGE'])

/** The viewer's OWN team's activity on an opportunity. Never another team's. */
export const jobQueueActivitySchema = z.enum(['OPENED', 'NOT_OPENED'])

/**
 * A multi-select query parameter: a comma-separated list of enum members,
 * de-duplicated. An empty or unknown member is a 400, never "no restriction".
 */
// Stryker disable next-line ArrowFunction: this helper runs only at module import (schema construction), before any test's per-test coverage window opens, so the vitest runner cannot activate the mutant inside a test (the static-mutant blind spot documented in interviews.ts). Replacing it with `() => undefined` makes `.optional()` throw at import, failing every test file; the multi-select behaviour is pinned by job-sourcing-queue-api.spec.ts.
const csvEnumListSchema = <E extends z.ZodType<string, string>>(member: E) =>
  z
    .string()
    // Every source type, comma-joined, is 647 characters at 47 types; 1000 leaves room for more.
    .max(1000)
    .transform((s) => [...new Set(s.split(',').map((v) => v.trim()))])
    .pipe(z.array(member))

/** How many seniors one list request may filter by. */
export const JOB_QUEUE_SENIOR_FILTER_MAX = 50

/**
 * The same comma-separated form for the senior filter, lower-cased here so the
 * de-duplication, the cursor signature and the SQL all see one spelling of an id.
 * The raw bound is 50 canonical ids (36 characters each) and their 49 commas.
 */
const seniorIdListSchema = z
  .string()
  .max(1849)
  .transform((s) => [...new Set(s.split(',').map((v) => v.trim().toLowerCase()))])
  .pipe(z.array(z.string().uuid()).max(JOB_QUEUE_SENIOR_FILTER_MAX))

/** Whether a posting states a salary (sources-17): the list's salary filter. */
export const jobQueueSalaryStatedSchema = z.enum(['STATED', 'NOT_STATED'])

/** An ISO 4217 code as the queue carries it: three upper-case letters. */
export const jobQueueSalaryCurrencySchema = z.string().regex(/^[A-Z]{3}$/)

/** The list filter's monthly minimum bound, in whole units of the chosen currency. */
export const JOB_QUEUE_SALARY_MIN_MONTHLY_MAX = 10_000_000

/**
 * A posting's structured salary as its source states it (never parsed from free text). One bound may
 * be absent, never both; `period` is the source's own. The canonical columns are `numeric(12,2)`.
 */
export const jobQueueSalarySchema = z
  .object({
    min: z.number().positive().max(1e9).nullable(),
    max: z.number().positive().max(1e9).nullable(),
    currency: jobQueueSalaryCurrencySchema,
    period: z.enum(['HOUR', 'MONTH', 'YEAR']),
  })
  .strict()
  // As strict as ck_job_opportunities_salary_shape: at least one bound, and min <= max.
  .superRefine((s, ctx) => {
    if (s.min === null && s.max === null) {
      ctx.addIssue({ code: 'custom', message: 'salary needs at least one bound', path: ['min'] })
    } else if ((s.min ?? 0) > (s.max ?? Infinity)) {
      ctx.addIssue({ code: 'custom', message: 'salary min exceeds max', path: ['min'] })
    }
  })

/**
 * GET `/job-queue`. `teamId` absent = the HR's first active team in stable
 * order, or the STUDIO scope for an ADMIN; when present it must be a team the
 * actor belongs to (Phase-6 obligation — a schema cannot see membership).
 * `seniorIds` is an OR: a row is listed if ANY of them matches. An id outside
 * the scope's own seniors is dropped; none left means an empty result.
 */
export const jobQueueListQuerySchema = z
  .object({
    teamId: z.string().uuid().optional(),
    tab: jobQueueTabSchema.default('NEW'),
    sort: jobQueueSortSchema.default('relevance'),
    search: z.string().trim().min(1).max(200).optional(),
    source: csvEnumListSchema(jobSourceTypeSchema).optional(),
    eligibility: csvEnumListSchema(jobQueueEligibilitySchema).optional(),
    availability: csvEnumListSchema(jobAvailabilitySchema).optional(),
    activity: csvEnumListSchema(jobQueueActivitySchema).optional(),
    seniorIds: seniorIdListSchema.optional(),
    salary: csvEnumListSchema(jobQueueSalaryStatedSchema).optional(),
    salaryCurrency: jobQueueSalaryCurrencySchema.optional(),
    salaryMinMonthly: z.coerce
      .number()
      .int()
      .min(1)
      .max(JOB_QUEUE_SALARY_MIN_MONTHLY_MAX)
      .optional(),
    cursor: z.string().min(1).max(300).optional(),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict()
  .superRefine((q, ctx) => {
    if (q.salaryMinMonthly !== undefined && q.salaryCurrency === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['salaryMinMonthly'],
        message: 'a monthly minimum compares within one currency: salaryCurrency is required',
      })
    }
    if (
      (q.salaryCurrency !== undefined || q.salaryMinMonthly !== undefined) &&
      q.salary?.includes('NOT_STATED') === true
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['salary'],
        message: 'a salary currency or minimum cannot select postings that state no salary',
      })
    }
  })

/** GET `/job-queue/:id[/sources|/seniors]`: the scope and, for a continuation, its cursor. */
export const jobQueueScopeQuerySchema = z
  .object({
    teamId: z.string().uuid().optional(),
    cursor: z.string().min(1).max(300).optional(),
  })
  .strict()

const jobQueuePrimarySourceSchema = z
  .object({
    sourceRecordId: z.string().uuid(),
    sourceType: jobSourceTypeSchema,
    url: externalHttpsUrlSchema,
  })
  .strict()

/** The list row's keyword chips are a summary, not the card's per-senior evidence. */
export const JOB_QUEUE_ROW_KEYWORDS_MAX = 20

/**
 * One list row. Every count is the VIEWER'S scope only (HR: own team; ADMIN:
 * studio). `stopListedSeniorCount` is how many of those seniors excluded the
 * opportunity — a count, never who (r5 §4). `matchedKeywords` is the union over
 * the same seniors `matchedSeniorCount` counts, never attributed to one of them.
 */
export const jobQueueListItemSchema = z
  .object({
    opportunityId: z.string().uuid(),
    revision: intColumnPositiveSchema,
    title: z.string().max(500),
    companyName: z.string().max(255).nullable(),
    /**
     * Why `companyName` is `null`, when the answer is known: `WITHHELD_AT_SOURCE` means the source
     * publishes no employer by design (Djinni), so the posting is complete and the employer simply
     * is not knowable from it. Absent for every other `null`, which may be a disagreement between
     * sources or an employer nobody claimed. Optional, not nullable: an API deployed before the web
     * (or after it) must still parse, and the row then reads as it did before this field existed.
     */
    employerDisclosure: z.literal('WITHHELD_AT_SOURCE').optional(),
    location: z.string().max(500).nullable(),
    /**
     * `null` exactly for a manual card (`POST /job-queue/manual`): a vacancy an HR or ADMIN
     * entered by hand has no source record. A sourced opportunity with no active source is
     * not a row at all, so `null` never means "sourced, source gone".
     */
    primarySource: jobQueuePrimarySourceSchema.nullable(),
    /** The employer's application link, when one is known (a manual card's stated URL). */
    applicationUrl: externalHttpsUrlSchema.nullable(),
    alsoSeenOnCount: countSchema,
    availability: jobAvailabilitySchema,
    eligibility: jobQueueEligibilitySchema,
    seniority: jobSeniorityLevelSchema,
    matchedKeywords: z
      .array(z.string().max(MAX_STACK_KEYWORD_CHARS))
      .max(JOB_QUEUE_ROW_KEYWORDS_MAX),
    matchedSeniorCount: countSchema,
    submittedSeniorCount: countSchema,
    stopListedSeniorCount: countSchema,
    openedByTeam: z.boolean(),
    hidden: z.boolean(),
    publishedAt: z.string().datetime().nullable(),
    firstSeenAt: z.string().datetime(),
    /**
     * The salary the source states in structured fields (sources-17). Absent when it states none:
     * optional rather than nullable, so a client and an API deployed a version apart still agree.
     */
    salary: jobQueueSalarySchema.optional(),
    /**
     * Backlog 414: `true` exactly when the card would say `noMatchReason: 'EXCLUDED'` (no matched or
     * stop-listed senior, the funnel excluded the vacancy at its current revision), so the row and the
     * card agree on the triage badge. Absent otherwise; optional for an API and a web a version apart.
     */
    excluded: z.literal(true).optional(),
  })
  .strict()

/**
 * The facts of the generation a page was read from: the rule and the moment its order was evaluated
 * (r5 Task 6.2). `capped` means it reached its entry cap, so a lower-ranked opportunity may be missing
 * from this list and from its counts.
 */
export const jobQueueGenerationFactsSchema = z
  .object({
    ruleVersion: z.string().min(1).max(100),
    evaluatedAt: z.string().datetime(),
    capped: z.boolean(),
  })
  .strict()

/**
 * The list page. Tab counts are the authorized totals of the scope, not narrowed by filters.
 * `generation` is null only for a scope with no queue, which reads no generation at all.
 */
export const jobQueueListResponseSchema = z
  .object({
    items: z.array(jobQueueListItemSchema).max(50),
    nextCursor: z.string().max(300).nullable(),
    counts: z.object({ NEW: countSchema, SUBMITTED: countSchema, HIDDEN: countSchema }).strict(),
    generation: jobQueueGenerationFactsSchema.nullable(),
    sourcingNotice: sourcingNoticeSchema,
  })
  .strict()

/**
 * A submission as the viewer's scope sees it. `TAKEN` = submitted, `RELEASED`
 * = cancelled (the row is kept; a re-submission is a versioned UPDATE).
 * `submittedByName` is a same-team recruiter, or null when the server does not
 * disclose it.
 */
export const jobQueueSubmissionSchema = z
  .object({
    id: z.string().uuid(),
    opportunityId: z.string().uuid(),
    seniorId: z.string().uuid(),
    state: jobQueueAssignmentStateSchema,
    submittedAt: z.string().datetime(),
    cancelledAt: z.string().datetime().nullable(),
    version: intColumnPositiveSchema,
    submittedByName: z.string().max(255).nullable(),
  })
  .strict()
  // One explicit case per state: a state added later has no case, returns
  // undefined and is refused, instead of silently passing as "not cancelled".
  .refine(
    (s) => {
      switch (s.state) {
        case 'TAKEN':
          return s.cancelledAt === null
        case 'RELEASED':
          return s.cancelledAt !== null
      }
    },
    {
      message: 'a cancelled submission records when, and only a cancelled one does',
      path: ['cancelledAt'],
    },
  )

/**
 * Another team's live submission of a SHARED senior (owner decision A3, option
 * (a) — pending): a bare marker, NEVER the submission object. No id, no
 * timestamps, no version, no name, no team. Phase 6's real-DB spec must assert
 * each of those fields is absent from the card JSON, not merely unparsed.
 */
export const jobQueueForeignSubmissionSchema = z
  .object({ submittedElsewhere: z.literal(true) })
  .strict()

/** How many seniors the list filter's picker offers. */
export const JOB_QUEUE_SENIOR_OPTIONS_MAX = 200

/**
 * GET `/job-queue/seniors`: per senior, the user id, the display name (at most 255 characters), one
 * team as an id (`teamId`, a uuid or null) and a display name (`teamName`, at most 255 characters or
 * null), and the senior's own technical roles, which preset the filters of the external feed links
 * (external vacancy intake PR 4). Two teams may share a name; only `teamId` tells them apart. The
 * schema ties neither null to the other nor to a scope. At most `JOB_QUEUE_SENIOR_OPTIONS_MAX` items.
 */
export const jobQueueSeniorOptionsResponseSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            name: z.string().max(255),
            teamId: z.string().uuid().nullable(),
            teamName: z.string().max(255).nullable(),
            technicalRoles: z.array(technicalRoleSchema).max(TECHNICAL_ROLES.length),
          })
          .strict(),
      )
      .max(JOB_QUEUE_SENIOR_OPTIONS_MAX),
  })
  .strict()

/** One matched keyword: CORE = the vacancy's core stack, OPTIONAL = a nice-to-have. */
export const jobQueueMatchEvidenceSchema = z
  .object({
    keyword: z.string().max(MAX_STACK_KEYWORD_CHARS),
    strength: z.enum(['CORE', 'OPTIONAL']),
    /**
     * Senior roles PR 4: `'ROLE'` says `keyword` is a `TechnicalRole` id, which the client renders
     * through `TECHNICAL_ROLE_LABELS` rather than verbatim (an enum id is not display text).
     * Absent = a technology keyword, already display text.
     */
    kind: z.literal('ROLE').optional(),
  })
  .strict()

/** One of the viewer's own seniors on the card. */
/**
 * Senior roles PR 4: a role-matched senior's resume skills against the vacancy's technologies.
 * OVERLAP: `matched` of `total` vacancy technologies; NO_RESUME: the senior has no resume skills.
 */
// Stryker disable next-line StringLiteral: an empty discriminator key makes `discriminatedUnion` throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
export const jobQueueSkillOverlapSchema = z.discriminatedUnion('kind', [
  z
    // Stryker disable next-line ObjectLiteral: an option without `kind` makes `discriminatedUnion` throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
    .object({
      kind: z.literal('OVERLAP'),
      matched: z.array(z.string().max(MAX_STACK_KEYWORD_CHARS)).max(200),
      total: z.number().int().positive(),
    })
    .strict(),
  // Stryker disable next-line ObjectLiteral: an option without `kind` makes `discriminatedUnion` throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
  z.object({ kind: z.literal('NO_RESUME') }).strict(),
])
export type JobQueueSkillOverlap = z.infer<typeof jobQueueSkillOverlapSchema>

export const jobQueueCardSeniorSchema = z
  .object({
    seniorId: z.string().uuid(),
    displayName: z.string().max(255),
    /** «Вільно з {d}» / «Зайнято» (§5.2): the senior's own availability; `null` = never set. */
    availability: seniorAvailabilitySchema.nullable(),
    /** «Збіг неточний»: match confidence, not availability. */
    matchApproximate: z.boolean(),
    matchedKeywords: z.array(z.string().max(MAX_STACK_KEYWORD_CHARS)).max(200),
    /** «Чому збіг» (§5.6): each matched keyword with its weight in the vacancy stack. */
    matchEvidence: z.array(jobQueueMatchEvidenceSchema).max(200),
    /** The senior's own skill overlap (never another senior's); `null` = no role-match evidence. */
    skillOverlap: jobQueueSkillOverlapSchema.nullable(),
    /**
     * Jev fit only, `round(100·fit)`; `null` = not graded yet (never `0` for an ungraded pair).
     * Never includes the date. An ordering hint, never a filter.
     */
    relevancePercent: z.number().int().min(0).max(100).nullable(),
    /** Own scope: the full row. Another team's (shared senior only): the bare marker. */
    submission: z.union([jobQueueSubmissionSchema, jobQueueForeignSubmissionSchema]).nullable(),
    /**
     * ADMIN-only team heading (§5.6). Filled for the STUDIO scope only; a TEAM scope (every HR)
     * omits the key, so HR never learns which other team a shared senior sits in.
     */
    team: z
      .object({ teamId: z.string().uuid(), teamName: z.string().max(255) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()

/** GET `/job-queue/:id/seniors` — and the card's preview (≤ 200, then continue). */
export const jobQueueSeniorsContinuationSchema = z
  .object({
    items: z.array(jobQueueCardSeniorSchema).max(200),
    totalCount: countSchema,
    nextCursor: z.string().max(300).nullable(),
  })
  .strict()

/** GET `/job-queue/:id/sources` — and the card's preview (≤ 20, then continue). */
export const jobQueueSourcesContinuationSchema = z
  .object({
    items: z.array(jobQueueSourceItemSchema.strict()).max(20),
    totalCount: countSchema,
    nextCursor: z.string().max(300).nullable(),
  })
  .strict()

/** The duplicates preview, strict down to each item. */
export const jobQueueDuplicatesPreviewSchema = jobPossibleDuplicatesPreviewSchema
  .extend({ items: z.array(jobPossibleDuplicateSchema.strict()).max(5) })
  .strict()

/**
 * The card's duplicates preview: each item also names the viewer's OWN-scope seniors already
 * submitted to it (§5.5 «На схожу вакансію вже подано: <назва> · <senior>»). Another team's
 * submissions never contribute a name.
 */
const jobQueueCardDuplicatesPreviewSchema = jobPossibleDuplicatesPreviewSchema
  .extend({
    items: z
      .array(
        jobPossibleDuplicateSchema
          .extend({ submittedSeniorNames: z.array(z.string().max(255)).max(200) })
          .strict(),
      )
      .max(5),
  })
  .strict()

/**
 * Why a card has no matched senior (§5.8): drives the four distinct empty states. EXCLUDED: the
 * funnel excluded the vacancy at its current revision (CR2-M-1), so NO_MATCH means an OPEN verdict.
 */
export const jobQueueNoMatchReasonSchema = z.enum(['STOP_LISTED', 'TRIAGE', 'NO_MATCH', 'EXCLUDED'])
export type JobQueueNoMatchReason = z.infer<typeof jobQueueNoMatchReasonSchema>

/** §5.1 «Форма співпраці»: only a form the posting states unambiguously; null names none. */
export const jobQueueEngagementFormSchema = z.enum(['B2B', 'EMPLOYMENT'])
export type JobQueueEngagementForm = z.infer<typeof jobQueueEngagementFormSchema>

/** GET `/job-queue/:id` — the latest canonical facts, authorized for the viewer. */
export const jobQueueCardResponseSchema = jobQueueListItemSchema
  .extend({
    // SECURITY: UNTRUSTED 3rd-party markdown; sanitized on render (no raw HTML).
    descriptionMd: z.string().max(DESCRIPTION_MD_MAX),
    /** The opportunity changed after the list was built — informational only. */
    newerThanList: z.boolean(),
    seniors: jobQueueSeniorsContinuationSchema,
    sources: jobQueueSourcesContinuationSchema,
    possibleDuplicates: jobQueueCardDuplicatesPreviewSchema.nullable(),
    /** §5.1 «Остання поява»: when any source last observed the vacancy. */
    lastSeenAt: z.string().datetime(),
    /** §5.2 the full vacancy stack (the row carries only the matched subset). */
    stackKeywords: z.array(z.string().max(MAX_STACK_KEYWORD_CHARS)).max(MAX_STACK_KEYWORDS),
    /** Null when at least one senior matched. */
    noMatchReason: jobQueueNoMatchReasonSchema.nullable(),
    /** The primary source's stated engagement form; null when unknown, mixed or not stated. */
    engagementForm: jobQueueEngagementFormSchema.nullable(),
    /**
     * The viewer's own-scope dismissal row, live or undone; null when never dismissed. Its
     * `version` is what a re-hide after undo must send (`hidden` says whether it is live).
     */
    dismissal: z
      .object({ scope: jobQueueScopeKindSchema, version: intColumnPositiveSchema })
      .strict()
      .nullable(),
    /**
     * ADMIN only (any view scope): the studio-wide triage policy version a team-triage grant or
     * subscription must send back. It changes on every team-membership, senior-profile or exclusion
     * write, so a write made from a card read before such a write is a version conflict (backlog
     * 425). Absent for an HR.
     */
    triagePolicyVersion: intColumnPositiveSchema.optional(),
    /**
     * ADMIN only, next to `triagePolicyVersion`: whether the grant would accept this item (no
     * manual card, not CLOSED / EXPIRED, not EXCLUDED at its revision, no live LEAD of any studio
     * senior). The server computes it from the same predicate the grant checks, so the web offers
     * no refused grant.
     */
    triageGrantable: z.boolean().optional(),
  })
  .strict()
