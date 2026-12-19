import { z } from 'zod'
import { jobSourceTypeSchema } from './enums'
import { externalHttpsUrlSchema } from './fields'
import { jobQueueMatchedSeniorSchema, jobQueueQuerySchema } from './vacancy-queue'

// ---------------------------------------------------------------------------
// Opportunity store (r5 Phase 1 — job_opportunities family)
//
// The NEW canonical store: provider-scoped source records, immutable revisions,
// canonical opportunities, per-senior matches, ADMIN team triage. It lives next
// to the legacy posting DTOs in `./postings.ts` (extend-in-place) and shares none of their
// identity: records are keyed by NATIVE scoped identity, never by the legacy
// `sha256(sourceType|canonicalUrl)` fingerprint. All content is UNTRUSTED.
//
// "Opportunity" is deliberate: `Vacancy` is reserved for the studio's own
// landing postings (CONTEXT.md).
// ---------------------------------------------------------------------------

/** Whether the posting is still open at the provider. Order = pg enum `job_availability`. */
export const jobAvailabilitySchema = z.enum(['OPEN', 'UNKNOWN', 'CLOSED', 'EXPIRED'])

/** Outcome of one collection attempt. A valid empty feed is SUCCEEDED, not FAILED. */
export const jobCollectionOutcomeSchema = z.enum([
  'STARTED',
  'PARTIAL',
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
])

/** How much of the provider's inventory an attempt covered. */
export const jobCollectionCoverageSchema = z.enum(['FULL_INVENTORY', 'WINDOW', 'PARTIAL'])

/** NATIVE_ID = provider-issued id; URL_FALLBACK = canonical URL when no id exists. */
export const jobIdentityKindSchema = z.enum(['NATIVE_ID', 'URL_FALLBACK'])

/** Stored outcome of a per-senior evaluation. A plain mismatch is recomputed on demand, never stored. */
export const jobOpportunityMatchOutcomeSchema = z.enum(['LEAD', 'TRIAGE', 'EXCLUDED'])

/** How a source record was attached to a canonical opportunity. */
export const jobOpportunityLinkDecisionSchema = z.enum(['AUTO', 'CONFIRMED'])

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/, 'must be 64 lowercase hex characters')

/** Scoped native identity of a source record: UNIQUE(provider type, namespace, key). */
export const jobSourceIdentitySchema = z
  .object({
    sourceType: jobSourceTypeSchema,
    /** Board / account scope (e.g. an ATS company slug). Empty for global providers. */
    namespace: z.string().max(200).default(''),
    identityKind: jobIdentityKindSchema,
    identityKey: z.string().min(1).max(2048),
  })
  .strict()

/** field name -> id of the revision that supplied the selected value. */
export const jobFieldProvenanceSchema = z
  .record(z.string().min(1).max(60), z.string().uuid())
  .refine((v) => Object.keys(v).length <= 40, 'too many provenance entries')

/** One immutable observation of a source record. */
export const jobSourceRevisionSchema = z.object({
  id: z.string().uuid(),
  sourceRecordId: z.string().uuid(),
  adapterVersion: z.string().min(1).max(100),
  normalizerVersion: z.string().min(1).max(100),
  /** UNIQUE(record, contentHash, normalizerVersion): re-observing identical content adds no row. */
  contentHash: sha256HexSchema,
  /** Key into content-addressed `job_text_blobs`; the description text is not duplicated per revision. */
  descriptionSha256: sha256HexSchema.nullable(),
  title: z.string().max(500),
  companyName: z.string().max(255).nullable(),
  location: z.string().max(500).nullable(),
  applicationUrl: externalHttpsUrlSchema.nullable(),
  /** The date exactly as the provider sent it, and what we parsed from it. */
  publishedAtRaw: z.string().max(200).nullable(),
  publishedAt: z.string().datetime().nullable(),
  fieldProvenance: jobFieldProvenanceSchema,
  /** Monotonic arrival order — revisions can arrive out of order of their publish date. */
  receivedSeq: z.number().int().positive(),
  receivedAt: z.string().datetime(),
})

export const countSchema = z.number().int().nonnegative()

/**
 * CR-M-2. The ceiling of a PostgreSQL `integer` column. Zod v4's `.int()`
 * already refuses anything past `Number.MAX_SAFE_INTEGER`, which is what a
 * `bigint` column holds comfortably — so the meter and reservation counters
 * were widened to `bigint` instead of being narrowed here. The counters that
 * rightly stay `integer` (version numbers, retry and failure counts, the
 * per-cycle HTML call budget, and the collection report's received/disposition
 * counts) get the column's own ceiling, so the contract never accepts a value
 * the column answers with 22003.
 *
 * CR-M-3: round 1 claimed this held for every integer-backed counter while two
 * places still lacked it — `jobAccountMeterSchema.policyVersion` and all seven
 * `jobCollectionReportSchema` counts. Declared below the report schema's own
 * fields so the next reader can see the rule applied, not asserted.
 */
export const PG_INT_MAX = 2_147_483_647
export const intColumnCountSchema = countSchema.max(PG_INT_MAX)
export const intColumnPositiveSchema = z.number().int().positive().max(PG_INT_MAX)

/**
 * CR-L-5. The text ceilings of the queue columns, each declared ONCE in this
 * package. They mirror `JOB_HANDLE_MAX` / `JOB_SHORT_TEXT_MAX` /
 * `JOB_SANITIZED_TEXT_MAX` in the api's `job-patterns.ts`; the package
 * boundary keeps them two declarations, and the api unit twin pins the column
 * side of each one by its rendered CHECK.
 */
export const JOB_HANDLE_MAX_CHARS = 200
export const JOB_SHORT_TEXT_MAX_CHARS = 100
export const JOB_REASON_MAX_CHARS = 500

/**
 * Report of one collection attempt. Exactly one disposition per input item;
 * persistence failures are their own bucket (they are OUR fault, not the
 * provider's) and a SUCCEEDED attempt cannot contain any.
 */
export const jobCollectionReportSchema = z
  .object({
    sourceId: z.string().uuid(),
    outcome: jobCollectionOutcomeSchema,
    coverage: jobCollectionCoverageSchema,
    received: intColumnCountSchema,
    created: intColumnCountSchema,
    revised: intColumnCountSchema,
    unchanged: intColumnCountSchema,
    duplicates: intColumnCountSchema,
    invalid: intColumnCountSchema,
    /**
     * Backlog 471: items the identity / observation seam quarantined — a disposition of their own,
     * never `invalid` (that ratio raises SCHEMA_DRIFT). Defaults to 0 like the run column.
     */
    quarantined: intColumnCountSchema.default(0),
    persistenceErrors: intColumnCountSchema,
  })
  .superRefine((r, ctx) => {
    const dispositions =
      r.created +
      r.revised +
      r.unchanged +
      r.duplicates +
      r.invalid +
      r.quarantined +
      r.persistenceErrors
    if (dispositions !== r.received) {
      ctx.addIssue({
        code: 'custom',
        message: 'exactly one disposition per received item',
        path: ['received'],
      })
    }
    if (r.outcome === 'SUCCEEDED' && r.persistenceErrors > 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'a SUCCEEDED attempt cannot carry persistence errors',
        path: ['persistenceErrors'],
      })
    }
  })

// --- team scope --------------------------------------------------------------

/** Every list / card / continuation / action request names the team it acts for. */
export const jobQueueScopedQuerySchema = jobQueueQuerySchema.extend({
  teamId: z.string().uuid(),
})

export const jobQueueSeniorPageSchema = z.object({
  items: z.array(jobQueueMatchedSeniorSchema).max(200),
  totalMatchedSeniorCount: countSchema,
  nextCursor: z.string().max(300).nullable(),
})

export const jobQueueSourceItemSchema = z.object({
  sourceRecordId: z.string().uuid(),
  sourceType: jobSourceTypeSchema,
  /** The source's own posting URL; kept apart from the application URL. */
  url: externalHttpsUrlSchema,
  linkedAt: z.string().datetime(),
})

export const jobQueueSourcePageSchema = z
  .object({
    items: z.array(jobQueueSourceItemSchema).max(50),
    totalSourceCount: countSchema,
    /** Always max(totalSourceCount - 1, 0): the primary source is not "also seen on". */
    totalAlsoSeenOnCount: countSchema,
    primarySourceRecordId: z.string().uuid().nullable(),
    relationVersion: countSchema,
    nextCursor: z.string().max(300).nullable(),
  })
  .refine((p) => p.totalAlsoSeenOnCount === Math.max(p.totalSourceCount - 1, 0), {
    message: 'totalAlsoSeenOnCount must equal max(totalSourceCount - 1, 0)',
    path: ['totalAlsoSeenOnCount'],
  })
  // R11-L-3. The primary exists EXACTLY when the page has sources, and both
  // directions are stated rather than implied: a page with sources has a
  // primary among them (the invariant above already counts the primary as one
  // of `totalSourceCount`), and a page with none has nothing a primary could
  // point at. Before this, `{ totalSourceCount: 7, primarySourceRecordId: null }`
  // parsed — a page claiming seven sources and no canonical one.
  .refine((p) => !(p.totalSourceCount > 0 && p.primarySourceRecordId === null), {
    message: 'a positive totalSourceCount requires primarySourceRecordId',
    path: ['primarySourceRecordId'],
  })
  .refine((p) => !(p.totalSourceCount === 0 && p.primarySourceRecordId !== null), {
    message: 'a zero totalSourceCount forbids primarySourceRecordId',
    path: ['primarySourceRecordId'],
  })

export const jobPossibleDuplicateSchema = z.object({
  opportunityId: z.string().uuid(),
  title: z.string().max(500),
  companyName: z.string().max(255).nullable(),
})

/** Bounded preview; the full set is paged separately. */
export const jobPossibleDuplicatesPreviewSchema = z.object({
  items: z.array(jobPossibleDuplicateSchema).max(5),
  totalCount: z.number().int().positive(),
})

export const confirmPossibleDuplicateSchema = z
  .object({
    opportunityId: z.string().uuid(),
    duplicateOpportunityId: z.string().uuid(),
    expectedRelationVersion: countSchema,
  })
  .strict()
  .refine((v) => v.opportunityId !== v.duplicateOpportunityId, {
    message: 'an opportunity cannot be a duplicate of itself',
    path: ['duplicateOpportunityId'],
  })
