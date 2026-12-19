import { z } from 'zod'
import { MAX_STACK_KEYWORD_CHARS } from '../../utils/stack-keywords'
import { jobSourceTypeSchema } from './enums'
import { DESCRIPTION_MD_MAX, externalHttpsUrlSchema } from './fields'

// ---------------------------------------------------------------------------
// Vacancy queue (HR-facing, vacancy-sourcing phase 1)
// ---------------------------------------------------------------------------

export const jobSeniorityLevelSchema = z.enum(['MIDDLE', 'SENIOR', 'LEAD', 'UNKNOWN'])
export const jobQueueStatusSchema = z.enum(['NEW', 'IN_PROGRESS', 'DISMISSED'])
export const jobSignalKindSchema = z.enum(['OPENED', 'TAKEN', 'DEAD_LINK', 'SPAM'])

export const jobAlsoSeenOnSchema = z.object({
  source: jobSourceTypeSchema,
  url: externalHttpsUrlSchema,
})

export const jobQueueMatchedSeniorSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string().max(255),
})

export const jobQueueItemSchema = z.object({
  id: z.string().uuid(),
  sourceType: jobSourceTypeSchema,
  url: externalHttpsUrlSchema,
  title: z.string().max(500),
  companyName: z.string().max(255),
  location: z.string().max(500).nullable(),
  seniority: jobSeniorityLevelSchema,
  /** Canonical stack keywords the posting mentions (union over seniors). */
  matchedKeywords: z.array(z.string().max(MAX_STACK_KEYWORD_CHARS)).max(200),
  /** ONLY seniors the viewer may see (HR: own active teams). */
  matchedSeniors: z.array(jobQueueMatchedSeniorSchema).max(200),
  /** The posting had nothing to judge the stack by — shown with a low rank. */
  stackUnknown: z.boolean(),
  alsoSeenOn: z.array(jobAlsoSeenOnSchema).max(20),
  publishedAt: z.string().datetime().nullable(),
  firstSeenAt: z.string().datetime(),
  queueStatus: jobQueueStatusSchema,
  takenByName: z.string().max(255).nullable(),
  takenAt: z.string().datetime().nullable(),
})

/** The card = list row + the (markdown, never raw HTML) description. */
export const jobQueueCardSchema = jobQueueItemSchema.extend({
  // SECURITY: UNTRUSTED 3rd-party markdown. Bound caps DoS; must be sanitized (no raw HTML) on render in HR UI — future ingest phase.
  descriptionMd: z.string().max(DESCRIPTION_MD_MAX),
})

export const jobQueueListSchema = z.object({
  items: z.array(jobQueueItemSchema),
  nextCursor: z.string().max(300).nullable(),
  counts: z.object({
    NEW: z.number().int().nonnegative(),
    IN_PROGRESS: z.number().int().nonnegative(),
    DISMISSED: z.number().int().nonnegative(),
  }),
})

export const jobQueueQuerySchema = z.object({
  status: jobQueueStatusSchema.default('NEW'),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

/**
 * Why a dismissal happened. Extracted from `dismissJobQueueItemSchema` so the
 * member set is pinnable as an exact list the way every other enum here is
 * (R11-M-7): inline, the suite accepted the three values and refused a fourth
 * it named itself, so ADDING a fourth reason passed every test.
 */
export const jobQueueDismissReasonSchema = z.enum(['NOT_RELEVANT', 'SPAM', 'DEAD_LINK'])

export const dismissJobQueueItemSchema = z.object({
  reason: jobQueueDismissReasonSchema.default('NOT_RELEVANT'),
})
