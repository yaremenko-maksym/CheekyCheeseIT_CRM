import { z } from 'zod'
import { apiErrorEnvelopeSchema } from '../api-errors'
import {
  DESCRIPTION_MD_MAX,
  externalHttpsUrlSchema,
  MANUAL_COMPANY_MAX,
  MANUAL_PARSE_TEXT_MAX,
  MANUAL_TITLE_MAX,
} from './fields'
import { intColumnPositiveSchema } from './opportunity-store'
import { jobQueueDuplicatesPreviewSchema, jobQueueSubmissionSchema } from './queue-api'
import { jobQueueScopeKindSchema } from './queue-workflow-store'
import {
  createJobQueueTeamTriageSubscriptionSchema,
  revokeJobQueueTeamTriageSubscriptionSchema,
  triageReasonSchema,
} from './team-triage'
import { jobQueueDismissReasonSchema } from './vacancy-queue'

/** POST `/job-queue/:id/submissions` — log ONE senior as submitted (it sends nothing). */
export const jobQueueSubmitRequestSchema = z
  .object({
    teamId: z.string().uuid().optional(),
    seniorId: z.string().uuid(),
    /** Client-generated; a retry with the same key returns the earlier success. */
    idempotencyKey: z.string().uuid(),
    expectedOpportunityRevision: intColumnPositiveSchema,
    /** The submission's version when re-submitting a cancelled one; absent for a first one. */
    expectedVersion: intColumnPositiveSchema.optional(),
    /**
     * The id of the submission that `expectedVersion` was read from: two rows can share a version.
     * Optional, because a tab opened before this field existed sends the version alone.
     * Lower case, as the database writes the id it is compared with.
     */
    expectedSubmissionId: z.string().uuid().toLowerCase().optional(),
    /** Required `true` once the server answered `JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED`. */
    confirmPossibleDuplicate: z.boolean().default(false),
  })
  .strict()
  .refine((req) => req.expectedSubmissionId === undefined || req.expectedVersion !== undefined, {
    message: 'expectedSubmissionId needs expectedVersion',
    path: ['expectedVersion'],
  })

/**
 * POST `/job-queue/:id/submissions/:submissionId/cancel` — own team's recruiter or ADMIN.
 * A `submissionId` that does not exist, belongs to another opportunity or to another team
 * answers `JOB_OPPORTUNITY_NOT_FOUND` (404) — the same as a missing one; no distinct code.
 */
export const jobQueueCancelSubmissionRequestSchema = z
  .object({
    teamId: z.string().uuid().optional(),
    idempotencyKey: z.string().uuid(),
    expectedVersion: intColumnPositiveSchema,
  })
  .strict()

export const jobQueueSubmissionResponseSchema = z
  .object({
    submission: jobQueueSubmissionSchema,
    /**
     * Backlog 468: the senior had archived this vacancy's interview card, and it stays archived.
     * Sent only when true: the object is strict, so a tab with an older bundle refuses an answer
     * that carries a key it does not know.
     */
    seniorCardArchived: z.literal(true).optional(),
  })
  .strict()

/**
 * POST `/job-queue/manual` (ADMIN, HR) — a card for a vacancy found OUTSIDE the automatic
 * sources, created together with its first submission in ONE transaction. There is no card
 * without a submission and no submission without a resume, so `submission` and its
 * `resumeId` are required here: a body without them is a 400 before any route logic runs.
 * `resumeId` names an existing CRM resume of that senior; this route never uploads one.
 * The answer is `jobQueueSubmissionResponseSchema` (201); `submission.opportunityId` is the
 * new card. An `applicationUrl` some opportunity already carries is `JOB_QUEUE_MANUAL_DUPLICATE`
 * (409); the senior's live submission to a possible duplicate in the actor's scope is
 * `JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED` (409) until `confirmPossibleDuplicate` is `true`.
 */
export const jobQueueManualCardRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(MANUAL_TITLE_MAX),
    companyName: z.string().trim().min(1).max(MANUAL_COMPANY_MAX),
    applicationUrl: externalHttpsUrlSchema.optional(),
    descriptionMd: z.string().min(1).max(DESCRIPTION_MD_MAX),
    /** Client-generated; a retry with the same key returns the earlier success. */
    idempotencyKey: z.string().uuid(),
    submission: z
      .object({
        teamId: z.string().uuid(),
        seniorId: z.string().uuid(),
        resumeId: z.string().uuid(),
      })
      .strict(),
    /** Required `true` once the server answered `JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED`. */
    confirmPossibleDuplicate: z.boolean().default(false),
  })
  .strict()

/**
 * POST `/job-queue/manual/parse` (ADMIN, HR) — the external-submission dialog's paste box and the
 * bookmarklet's page-text fallback: plain text in, the vacancy fields a model read from it out.
 * Nothing is stored. The text cap is the worker's `MAX_EXTRACTION_INPUT_CHARS`.
 */
export const jobQueueManualParseRequestSchema = z
  .object({ text: z.string().trim().min(1).max(MANUAL_PARSE_TEXT_MAX) })
  .strict()

/**
 * `isVacancy: false` comes alone. Every field is optional: a fact the text does not state is
 * absent. A model outage is `JOB_QUEUE_PARSE_UNAVAILABLE` (503), never a partial answer.
 */
export const jobQueueManualParseResponseSchema = z
  .object({
    isVacancy: z.boolean(),
    title: z.string().max(MANUAL_TITLE_MAX).optional(),
    companyName: z.string().max(MANUAL_COMPANY_MAX).optional(),
    descriptionMd: z.string().max(DESCRIPTION_MD_MAX).optional(),
  })
  .strict()

/** Maximum text characters per individual PageBlock in the bookmarklet block map. */
export const BLOCK_TEXT_MAX = 2000

/** Maximum number of PageBlocks sent in a single jobQueueBlockPickRequest. */
export const BLOCKS_MAX = 600

/** Ceiling for the summed block text across all blocks in a jobQueueBlockPickRequest. */
export const EXTERNAL_BLOCKS_MAX = 32000

/** Maximum tab-title characters in a jobQueueBlockPickRequest and the worker's pick-blocks body. */
export const TAB_TITLE_MAX = 500

/**
 * A visible text block with its layout attributes, sent by the bookmarklet
 * so the CRM can ask the model which blocks contain the vacancy fields.
 */
export const pageBlockSchema = z
  .object({
    t: z.string().max(BLOCK_TEXT_MAX),
    // a custom element's tag name can be long; cut it rather than refuse the whole map
    k: z
      .string()
      .max(256)
      .transform((k) => k.slice(0, 40)),
    fs: z.number().finite(),
    fw: z.number().finite(),
    x: z.number().finite(),
    y: z.number().finite(),
    w: z.number().finite(),
    r: z.enum(['nav', 'header', 'footer', 'aside', 'dialog', 'main', '-']),
  })
  .strict()

/** POST `/job-queue/manual/pick` request payload. */
export const jobQueueBlockPickRequestSchema = z
  .object({
    url: externalHttpsUrlSchema.optional(),
    tabTitle: z.string().max(TAB_TITLE_MAX),
    blocks: z.array(pageBlockSchema).min(1).max(BLOCKS_MAX),
  })
  .strict()
  .refine((req) => req.blocks.reduce((sum, b) => sum + b.t.length, 0) <= EXTERNAL_BLOCKS_MAX, {
    message: 'zod.SUMMED_BLOCK_TEXT_TOO_LONG',
    path: ['blocks'],
  })

/** POST `/job-queue/manual/pick` response: either not a vacancy, or picked vacancy fields. */
// Stryker disable next-line ArrayDeclaration: schema construction array evaluated at import time
export const jobQueueBlockPickResponseSchema = z.union([
  z.object({ isVacancy: z.literal(false) }).strict(),
  z
    .object({
      isVacancy: z.literal(true),
      title: z.string().max(MANUAL_TITLE_MAX).optional(),
      companyName: z.string().max(MANUAL_COMPANY_MAX).optional(),
      descriptionMd: z.string().max(DESCRIPTION_MD_MAX).optional(),
    })
    .strict(),
])

/** The 409 body of `JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED`: the viewer-authorized duplicates only. */
export const jobQueuePossibleDuplicateConflictSchema = z
  .object({
    code: z.literal('JOB_QUEUE_POSSIBLE_DUPLICATE_CLAIMED'),
    possibleDuplicates: jobQueueDuplicatesPreviewSchema,
  })
  .strict()

/**
 * 409 of POST `/job-queue/manual` when the link is already in the queue: the generic error envelope,
 * plus `opportunityId` only when the actor can open that card ("open it and submit there").
 */
export const jobQueueManualDuplicateConflictSchema = apiErrorEnvelopeSchema
  .extend({
    code: z.literal('JOB_QUEUE_MANUAL_DUPLICATE'),
    opportunityId: z.string().uuid().optional(),
  })
  .strict()

/** STUDIO = whole studio, ADMIN only. TEAM = the request's own team. */
export const jobQueueDismissScopeSchema = jobQueueScopeKindSchema

/** POST `/job-queue/:id/dismiss`. The reason is a fixed choice — no free text. */
export const jobQueueDismissRequestSchema = z
  .object({
    teamId: z.string().uuid().optional(),
    scope: jobQueueDismissScopeSchema,
    reason: jobQueueDismissReasonSchema,
    idempotencyKey: z.string().uuid(),
    /** The dismissal's version on a re-dismiss; absent for a first one. */
    expectedVersion: intColumnPositiveSchema.optional(),
  })
  .strict()

/** POST `/job-queue/:id/undo` — undoes the dismissal in exactly this scope. */
export const jobQueueUndoRequestSchema = z
  .object({
    teamId: z.string().uuid().optional(),
    scope: jobQueueDismissScopeSchema,
    idempotencyKey: z.string().uuid(),
    expectedVersion: intColumnPositiveSchema,
  })
  .strict()

export const jobQueueDismissalResponseSchema = z
  .object({
    opportunityId: z.string().uuid(),
    scope: jobQueueDismissScopeSchema,
    reason: jobQueueDismissReasonSchema,
    hidden: z.boolean(),
    version: intColumnPositiveSchema,
  })
  .strict()

/** POST `/job-queue/:id/opened` — click telemetry; 204, never blocks navigation. */
export const jobQueueOpenedRequestSchema = z
  .object({
    teamId: z.string().uuid().optional(),
    sourceRecordId: z.string().uuid(),
  })
  .strict()

/**
 * POST `/job-queue/:id/suppress` (ADMIN, studio-wide; 204). Takes the opportunity down for every
 * team scope. A retry with the same key is answered from the log and writes nothing.
 */
export const jobQueueSuppressRequestSchema = z
  .object({ idempotencyKey: z.string().uuid() })
  .strict()

/** POST `/job-queue/recompute` (ADMIN) — enqueued, never inline; 202 + the run id. */
export const jobQueueRecomputeResponseSchema = z.object({ runId: z.string().uuid() }).strict()

/*
 * r5 Task 6.4b — the ADMIN triage writes. The target ids (opportunity, team,
 * subscription) come from the route; the body carries the expected versions,
 * the reason and the per-actor idempotency key every queue write carries.
 */

/** The ceiling of a triage grant's expiry, counted from the server's clock (owner decision, backlog 426). */
export const JOB_QUEUE_TRIAGE_GRANT_MAX_DAYS = 90

/**
 * Backlog 426: `expiresAt` ends at most `JOB_QUEUE_TRIAGE_GRANT_MAX_DAYS` after `now`. The one
 * predicate the request schemas and the service's own re-check (at the server's clock) share. An
 * unparsable value is never within it.
 */
export function withinTriageGrantCeiling(expiresAt: string, now: number): boolean {
  return Date.parse(expiresAt) <= now + JOB_QUEUE_TRIAGE_GRANT_MAX_DAYS * 86_400_000
}

/** A grant or subscription expiry: an ISO instant within the ceiling of the parsing clock. */
const triageExpirySchema = z
  .string()
  .datetime()
  .refine((expiresAt) => withinTriageGrantCeiling(expiresAt, Date.now()), {
    message: 'zod.TRIAGE_EXPIRY_BEYOND_CEILING',
  })

/** POST `/job-queue/:id/team-triage` (ADMIN; 201 + the grant). */
export const jobQueueTeamTriageGrantRequestSchema = z
  .object({
    teamId: z.string().uuid(),
    // `job_opportunities.revision` starts at 1, so 0 can never match.
    expectedOpportunityRevision: intColumnPositiveSchema,
    /** The card's `triagePolicyVersion`; a stale one is `JOB_QUEUE_VERSION_CONFLICT` (backlog 425). */
    policyVersion: intColumnPositiveSchema,
    reason: triageReasonSchema,
    /** At most `JOB_QUEUE_TRIAGE_GRANT_MAX_DAYS` ahead of the server's clock (backlog 426). */
    expiresAt: triageExpirySchema,
    idempotencyKey: z.string().uuid(),
  })
  .strict()

/** DELETE `/job-queue/:id/team-triage/:teamId` (ADMIN; 200 + the revoked grant). */
export const jobQueueTeamTriageRevokeRequestSchema = z
  .object({
    expectedGrantVersion: intColumnPositiveSchema,
    reason: triageReasonSchema,
    idempotencyKey: z.string().uuid(),
  })
  .strict()

/** POST `/job-queue/team-triage-subscriptions` (ADMIN; 201 + the subscription). */
export const jobQueueTeamTriageSubscribeRequestSchema =
  createJobQueueTeamTriageSubscriptionSchema.extend({
    /** Any ADMIN card's `triagePolicyVersion` (studio-wide); a stale one is a version conflict (SR-M-1). */
    policyVersion: intColumnPositiveSchema,
    /** The grant's ceiling applies to a standing rule too (SR-M-1). */
    expiresAt: triageExpirySchema,
    idempotencyKey: z.string().uuid(),
  })

/** DELETE `/job-queue/team-triage-subscriptions/:id` (ADMIN; 200 + the revoked subscription). */
export const jobQueueTeamTriageUnsubscribeRequestSchema = revokeJobQueueTeamTriageSubscriptionSchema
  .omit({ subscriptionId: true })
  .extend({ idempotencyKey: z.string().uuid() })
