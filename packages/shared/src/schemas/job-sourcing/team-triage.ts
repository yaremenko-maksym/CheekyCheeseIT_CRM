import { z } from 'zod'
import { jobSourceTypeSchema } from './enums'
import {
  countSchema,
  intColumnCountSchema,
  intColumnPositiveSchema,
  JOB_REASON_MAX_CHARS,
  JOB_SHORT_TEXT_MAX_CHARS,
} from './opportunity-store'

// --- ADMIN team triage -------------------------------------------------------

/**
 * CR-M-3 (PR #1017 round 2). What Postgres's `[[:space:]]` matches on the
 * catalog these columns live in, ENUMERATED on PG16 / en_US.utf8 (every BMP
 * code point tested with `chr(cp) ~ '[[:space:]]'`): the ASCII six, U+0085,
 * U+2000-2006, U+2008-200A, U+2028, U+2029, U+205F, U+3000. A value with no
 * character outside this set is what a `~ '[^[:space:]]'` CHECK refuses.
 *
 * `.trim()` is NOT enough: JS `trim()` keeps U+0085, so a reason of only
 * U+0085 parsed here and the column answered with a raw 23514 instead of a
 * 400. The set is locale-measured: the production catalog's locale must match
 * (it is the same postgres:16-alpine image); a locale that treated FEWER code
 * points as space would only make this refusal stricter than the column,
 * never looser.
 */
const PG_NOT_BLANK = /[^\t\n\v\f\r \u0085\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]/

/** A REQUEST string bound for a non-blank column: refuses what the column refuses. */
const requestTextSchema = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((v) => PG_NOT_BLANK.test(v), 'must not be blank')

export const triageReasonSchema = requestTextSchema(JOB_REASON_MAX_CHARS)

export const createJobQueueTeamTriageGrantSchema = z
  .object({
    opportunityId: z.string().uuid(),
    teamId: z.string().uuid(),
    expectedOpportunityRevision: countSchema,
    policyVersion: countSchema,
    reason: triageReasonSchema,
    expiresAt: z.string().datetime(),
  })
  .strict()

export const revokeJobQueueTeamTriageGrantSchema = z
  .object({
    opportunityId: z.string().uuid(),
    teamId: z.string().uuid(),
    expectedGrantVersion: countSchema,
    reason: triageReasonSchema,
  })
  .strict()

export const jobQueueTeamTriageGrantSchema = z.object({
  id: z.string().uuid(),
  opportunityId: z.string().uuid(),
  teamId: z.string().uuid(),
  assignedBy: z.string().uuid(),
  policyVersion: countSchema,
  opportunityRevision: countSchema,
  grantVersion: countSchema,
  evidence: z.record(z.string(), z.unknown()),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
})

/**
 * The layer-1 classifier's role families (`RoleFamily` in the API funnel).
 * UNKNOWN is what the classifier says when it cannot tell.
 */
// Stryker disable next-line ArrayDeclaration: an enum without UNKNOWN makes the `.exclude()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
export const jobRoleFamilySchema = z.enum([
  'SOFTWARE',
  'DEVOPS',
  'DATA',
  'QA',
  'DESIGN',
  'PRODUCT',
  'OTHER',
  // Stryker disable next-line StringLiteral: an enum without UNKNOWN makes the `.exclude()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
  'UNKNOWN',
])

/**
 * SR-L-2: a triage subscription names a real family. UNKNOWN is refused — a
 * standing subscription to "the classifier could not tell" would route every
 * unclassified job to one team.
 */
// Stryker disable next-line StringLiteral: excluding a key the enum does not have throws while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
export const jobTriageRoleFamilySchema = jobRoleFamilySchema.exclude(['UNKNOWN'])

export const createJobQueueTeamTriageSubscriptionSchema = z
  .object({
    teamId: z.string().uuid(),
    roleFamily: jobTriageRoleFamilySchema,
    /** Empty = every source. Bounded by the number of provider types. */
    sourceTypes: z.array(jobSourceTypeSchema).max(jobSourceTypeSchema.options.length),
    // r5 Task 1.2c: `job_team_triage_subscriptions.policy_version` is an
    // integer column, so the contract carries its ceiling (lesson CR-M-2).
    policyVersion: intColumnCountSchema,
    expiresAt: z.string().datetime(),
    reason: triageReasonSchema,
  })
  .strict()

export const revokeJobQueueTeamTriageSubscriptionSchema = z
  // Stryker disable next-line ObjectLiteral: an empty object makes the `.omit()` in ./queue-api-requests.ts throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-store.spec.ts.
  .object({
    subscriptionId: z.string().uuid(),
    // The column starts at 1 (`ck_job_team_triage_subscriptions_version_positive`),
    // so 0 can never match a row and is refused here instead of at the UPDATE.
    expectedSubscriptionVersion: intColumnPositiveSchema,
    reason: triageReasonSchema,
  })
  .strict()

/**
 * SR-M-6 (PR #1017 round 2). The stored subscription row, WORKER-internal: it
 * carries `actorId`, the ADMIN who created it. Same convention as the queue
 * shapes in `./queue-workflow-store.ts` (plain name = what a client may receive).
 */
// Stryker disable next-line ObjectLiteral: an empty object makes the `.omit()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
export const jobQueueTeamTriageSubscriptionWorkerSchema = z.object({
  id: z.string().uuid(),
  teamId: z.string().uuid(),
  roleFamily: z.string().max(JOB_SHORT_TEXT_MAX_CHARS),
  sourceTypes: z.array(jobSourceTypeSchema).max(jobSourceTypeSchema.options.length),
  policyVersion: intColumnCountSchema,
  subscriptionVersion: intColumnPositiveSchema,
  actorId: z.string().uuid(),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
})

/**
 * The public subscription: no actor identity. `teamId` stays — it is the
 * SUBJECT of the subscription (the team that gains visibility), not an actor,
 * and every subscription endpoint is ADMIN-only (Phase-6 obligation).
 */
export const jobQueueTeamTriageSubscriptionSchema = jobQueueTeamTriageSubscriptionWorkerSchema.omit(
  {
    actorId: true,
  },
)
