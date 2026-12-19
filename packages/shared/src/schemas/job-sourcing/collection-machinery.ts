import { z } from 'zod'
import {
  countSchema,
  intColumnCountSchema,
  intColumnPositiveSchema,
  jobCollectionCoverageSchema,
  jobCollectionOutcomeSchema,
} from './opportunity-store'

// ---------------------------------------------------------------------------
// Collection machinery (r5 Task 1.2 part 2) — cycles, attempts, metering
// ---------------------------------------------------------------------------
//
// These describe HOW a collection is driven, not what it found (that is
// `jobCollectionReportSchema` in `./opportunity-store.ts`). The legacy one-unit `chargeBudget` path
// and `jobSourceBudgetSchema` stay exactly as they are for DOU (A1h): the
// meters below are the real-unit accounting the new sources need, and the two
// never share a counter.

/** What caused an occurrence: the cron, or a human pressing the button. */
export const jobCollectionTriggerSchema = z.enum(['SCHEDULED', 'MANUAL'])

/** A cycle is OPEN until every child run / work item is terminal or deferred. */
export const jobCollectionCycleStatusSchema = z.enum(['OPEN', 'CLOSED'])

/**
 * A seeded row is a CANDIDATE config, not a verified one: HTTP 200 is not
 * readiness (r5 Phase 3 common protocol). BLOCKED is a policy / credential
 * refusal and is reported apart from `enabled` and from the paused admin state.
 */
export const jobSourceReadinessSchema = z.enum(['CANDIDATE', 'VERIFIED', 'BLOCKED'])

/** Administrative state. RETIRED is a soft state: provenance is never deleted. */
export const jobSourceAdminStateSchema = z.enum(['ACTIVE', 'PAUSED', 'RETIRED'])

/**
 * What a meter counts. Request / record / model units never share a counter
 * (r5): TheirStack bills per returned record, JSearch per request, the HTML
 * extractor per model call, OpenRouter in money.
 */
export const jobMeterUnitSchema = z.enum(['REQUEST', 'RECORD', 'MODEL_CALL', 'USD_MICROS'])

/** LIFETIME meters never reset and are kept distinct from the rolling windows. */
export const jobMeterWindowSchema = z.enum(['DAY', 'MONTH', 'LIFETIME'])

/**
 * RESERVED before any I/O; SENT once the request provably left; USED on
 * exactly-once conversion; RELEASED only for provably unsent cost; UNCERTAIN
 * held until reconciliation (a timeout may or may not have been billed).
 */
export const jobMeterReservationStatusSchema = z.enum([
  'RESERVED',
  'SENT',
  'USED',
  'RELEASED',
  'UNCERTAIN',
])

/** The dirty producers r5 names: revisions, senior edits, exclusions, client changes. */
export const jobDirtyWorkEntityKindSchema = z.enum([
  'SOURCE_RECORD',
  'OPPORTUNITY',
  'SENIOR',
  'EXCLUSION',
  'PROJECT_CLIENT',
])

/** DEFERRED is terminal for cycle-closing purposes, not a failure. */
export const jobDirtyWorkStatusSchema = z.enum(['PENDING', 'CLAIMED', 'DONE', 'FAILED', 'DEFERRED'])

/** A stable attempt id: it survives retries, so a retry re-uses the reservation. */
const attemptIdSchema = z.string().min(1).max(200)

/**
 * An account identity that carries NO secrets: a short lowercase id, never a
 * key, a token or a URL with credentials. The same shape the database CHECK
 * enforces (`ck_job_account_meters_account_key_format`), so an identity that
 * parses here is accepted there.
 */
// Stryker disable next-line ArrowFunction: returning undefined makes the first method call on the result throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-collection.spec.ts.
const publicIdSchema = (noun: string) =>
  z
    .string()
    .regex(/^[a-z0-9][a-z0-9._:-]{0,99}$/, `must be a short lowercase ${noun} without secrets`)
    /**
     * SR-M-1. The alphabet above rejects uppercase, base64 (`+ / =`), URLs and
     * anything over 100 characters — but a pasted raw lowercase hex or
     * alphanumeric key still reads as a lawful id. A real identity is SEGMENTED
     * (`jsearch:rapidapi-main`, `dou.rss.jobs`), so a run of 24 or more
     * characters with no separator is refused and the paste fails loudly. Still
     * not a secret detector; it is the one structural difference between an
     * identity and a credential that a pattern CAN see.
     *
     * SR-L-1 — an obligation for Task 3.7, which backfills `manifest_id`: a
     * 32-character hex digest or a UUID with its hyphens stripped is ONE
     * unbroken run and this rule refuses it. The backfill must emit segmented
     * ids (`jsearch:rapidapi-main`), or a hyphenated UUID, not a digest.
     */
    .refine(
      (v) => !/[a-z0-9]{24}/.test(v),
      'must be segmented: a run of 24 or more characters without a separator is a pasted key',
    )

/**
 * A provider account key. One shape, declared once (see `publicIdSchema`),
 * because `manifest_id` and `account_key` carry the SAME column constraints —
 * a second copy is how the two drift apart.
 */
export const jobAccountKeySchema = publicIdSchema('account id')

/**
 * SR-L-2. A manifest id on the wire. The column carries both
 * `ck_job_sources_manifest_id_format` and `..._segmented`, while the response
 * field carried only `.max(100)` — so a value the database refuses used to
 * parse. Response-only is not a reason to disagree with the column.
 */
export const jobManifestIdSchema = publicIdSchema('manifest id')

/**
 * A TYPED error code — never free text, never an upstream body. Upper-snake,
 * at most 64 characters, starting with a letter: the shape a documented status
 * or error classification has (`HTTP_403`, `VERSION_STALE`, `QUOTA_EXHAUSTED`).
 *
 * The bound is the enforceable half of "classify from documented status codes,
 * never from page text" (r5): a 400-character provider body — which may carry a
 * key — cannot be stored in a column documented as holding a code. The same
 * shape the database CHECKs enforce (`ck_job_sources_last_error_code_format`,
 * `ck_job_collection_runs_error_code_format`,
 * `ck_job_dirty_work_last_error_code_format`), so a code that parses here is
 * accepted there. It is NOT a closed enum: the vocabulary is per adapter and
 * r5 does not fix one, so inventing one would constrain Phase 2 on no evidence.
 */
export const jobErrorCodeSchema = z
  .string()
  .regex(
    /^[A-Z][A-Z0-9_]{0,63}$/,
    'must be a typed upper-snake error code of at most 64 characters',
  )

/**
 * One account meter. `limit` NULL = no published limit — the single value that
 * means that, exactly as on `jobSourceBudgetSchema` (`./source-budgets.ts`).
 *
 * `remaining` is derived, not stored: `limit - (used + reserved + uncertain)`.
 */
export const jobAccountMeterSchema = z
  .object({
    id: z.string().uuid(),
    accountKey: jobAccountKeySchema,
    unit: jobMeterUnitSchema,
    window: jobMeterWindowSchema,
    limit: z.number().int().nonnegative().nullable(),
    used: countSchema,
    reserved: countSchema,
    uncertain: countSchema,
    /** `null` for a LIFETIME meter, which has no window to start. */
    windowStartedAt: z.string().datetime().nullable(),
    /** `null` when unlimited OR when the meter is LIFETIME (it never resets). */
    resetsAt: z.string().datetime().nullable(),
    /** `integer` column, unlike the three amounts above — hence the ceiling (CR-M-3). */
    policyVersion: intColumnPositiveSchema,
  })
  .superRefine((m, ctx) => {
    if (m.limit !== null && m.used + m.reserved + m.uncertain > m.limit) {
      ctx.addIssue({
        code: 'custom',
        message: 'used + reserved + uncertain may not exceed the limit',
        path: ['used'],
      })
    }
    if (m.window === 'LIFETIME' && (m.resetsAt !== null || m.windowStartedAt !== null)) {
      ctx.addIssue({
        code: 'custom',
        message: 'a LIFETIME meter never resets and has no window start',
        path: ['window'],
      })
    }
  })

/**
 * Task 7.5 — the slice of a meter the ADMIN source list projects. No `id` / `accountKey` /
 * `policyVersion`: the panel needs the three amounts, the limit and the reset instant only.
 * `used` is already zero when the window has elapsed; `reserved` and `uncertain` are shown as
 * stored (an in-place window reset does not touch them).
 */
export const jobSourceMeterSchema = z.strictObject({
  unit: jobMeterUnitSchema,
  window: jobMeterWindowSchema,
  limit: z.number().int().nonnegative().nullable(),
  used: countSchema,
  reserved: countSchema,
  uncertain: countSchema,
  resetsAt: z.string().datetime().nullable(),
})

/** One reservation against a meter, keyed by its attempt so a retry is idempotent. */
export const jobMeterReservationSchema = z
  .object({
    id: z.string().uuid(),
    meterId: z.string().uuid(),
    attemptId: attemptIdSchema,
    /** `null` for a reservation that is not a collection attempt (e.g. a model call). */
    runId: z.string().uuid().nullable(),
    /** Every reservation carries its cycle (r5): reservations are taken before spawn. */
    cycleId: z.string().uuid(),
    status: jobMeterReservationStatusSchema,
    /** Worst-case cost reserved up front. */
    amount: z.number().int().positive(),
    /** Cost provably converted to `used`; never more than was reserved. */
    usedAmount: countSchema,
    reservedAt: z.string().datetime(),
    sentAt: z.string().datetime().nullable(),
    settledAt: z.string().datetime().nullable(),
  })
  .superRefine((r, ctx) => {
    if (r.usedAmount > r.amount) {
      ctx.addIssue({
        code: 'custom',
        message: 'used cost may not exceed the reserved amount',
        path: ['usedAmount'],
      })
    }
    if (r.status === 'RELEASED' && r.usedAmount !== 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'only provably unsent cost may be released',
        path: ['usedAmount'],
      })
    }
    if (r.status !== 'RESERVED' && r.status !== 'RELEASED' && r.sentAt === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'a request that left must carry its send instant',
        path: ['sentAt'],
      })
    }
    // CR-L-1, the converse the rule above did not state: a RELEASED
    // reservation spent nothing, so it never left. Mirrors
    // `ck_job_account_meter_reservations_released_unsent`.
    if (r.status === 'RELEASED' && r.sentAt !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'a released reservation never left, so it carries no send instant',
        path: ['sentAt'],
      })
    }
  })

/** One trigger occurrence. `triggerKey` is the dedupe key across replicas. */
export const jobCollectionCycleSchema = z
  .object({
    id: z.string().uuid(),
    trigger: jobCollectionTriggerSchema,
    /** Schedule slot for SCHEDULED, the client request id for MANUAL. */
    triggerKey: z.string().min(1).max(200),
    /** The ADMIN who pressed the button; `null` for the cron. */
    requestedBy: z.string().uuid().nullable(),
    /** Shared HTML call budget for this occurrence — 20 across all HTML providers. */
    htmlCallReservation: intColumnPositiveSchema,
    status: jobCollectionCycleStatusSchema,
    startedAt: z.string().datetime(),
    closedAt: z.string().datetime().nullable(),
  })
  .superRefine((c, ctx) => {
    if ((c.trigger === 'MANUAL') !== (c.requestedBy !== null)) {
      ctx.addIssue({
        code: 'custom',
        message: 'a MANUAL cycle names its actor; a SCHEDULED cycle has none',
        path: ['requestedBy'],
      })
    }
    if ((c.status === 'CLOSED') !== (c.closedAt !== null)) {
      ctx.addIssue({
        code: 'custom',
        message: 'a CLOSED cycle carries its closing instant',
        path: ['closedAt'],
      })
    }
  })

/**
 * One collection attempt. This is the run/cycle gap `jobCollectionReportSchema`
 * does not cover: the report says what an attempt found, this says who owned
 * it, under which versions, and where it got to.
 */
// Stryker disable next-line ObjectLiteral: an empty object makes the `.omit()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-collection.spec.ts.
const jobCollectionAttemptFields = z.object({
  id: z.string().uuid(),
  sourceId: z.string().uuid(),
  cycleId: z.string().uuid(),
  /** Stable across retries: UNIQUE(source, attemptId) in the database. */
  attemptId: attemptIdSchema,
  /** A change here invalidates the checkpoint — it belongs to the old config. */
  configVersion: intColumnPositiveSchema,
  adapterVersion: z.string().min(1).max(100),
  trigger: jobCollectionTriggerSchema,
  outcome: jobCollectionOutcomeSchema,
  coverage: jobCollectionCoverageSchema,
  /** Who holds the run. Present exactly while the run is STARTED. */
  ownerToken: z.string().min(1).max(200).nullable(),
  /** Monotonic epoch: a write from a fenced-out owner is refused. */
  fencingEpoch: z.number().int().positive(),
  leaseExpiresAt: z.string().datetime().nullable(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().nullable(),
  /** Typed and sanitized — never a provider secret, never a raw upstream body. */
  errorCode: jobErrorCodeSchema.nullable(),
  errorMessage: z.string().max(500).nullable(),
})

/** A terminal attempt carries its end instant; a running one does not. */
const refineAttemptTermination = (
  a: { outcome: string; endedAt: string | null },
  ctx: z.RefinementCtx,
) => {
  if ((a.outcome === 'STARTED') !== (a.endedAt === null)) {
    ctx.addIssue({
      code: 'custom',
      message: 'a terminal attempt carries its end instant; a running one does not',
      path: ['endedAt'],
    })
  }
}

/**
 * The WORKER-INTERNAL attempt shape. Carries `ownerToken` and `fencingEpoch`,
 * which a worker needs and nobody else does.
 *
 * SR-M-5 — the NAMING CONVENTION for this module, and the reason for it: the
 * PLAIN name (`jobCollectionAttemptSchema`) is the shape safe to answer a
 * request with, and the internal one is marked `...Worker...`. Round 1 had it
 * the other way round, so the name a Phase-6 endpoint author reaches for first
 * resolved to the leaky shape, with only a doc comment between the import and
 * the leak. A wrong import now has to read "Worker" to be written.
 */
export const jobCollectionAttemptWorkerSchema = jobCollectionAttemptFields.superRefine((a, ctx) => {
  refineAttemptTermination(a, ctx)
  if (a.outcome === 'STARTED' && (a.ownerToken === null || a.leaseExpiresAt === null)) {
    ctx.addIssue({
      code: 'custom',
      message: 'a running attempt is owned under a lease',
      path: ['ownerToken'],
    })
  }
})

/**
 * SR-M-4. The shape a NON-WORKER response is built from — and, per SR-M-5, the
 * one holding the plain name. `ownerToken` and `fencingEpoch` are
 * lease-and-fencing bookkeeping — who holds the row and with what authority —
 * and an operator screen has no use for either.
 *
 * Omitted structurally rather than documented as "Phase 6 must strip these":
 * a note is honoured by whoever reads it, while a field the schema does not
 * have cannot be serialized by accident. No endpoint consumes the attempt yet,
 * so this costs nothing now and removes the leak before it can exist.
 */
export const jobCollectionAttemptSchema = jobCollectionAttemptFields
  .omit({ ownerToken: true, fencingEpoch: true })
  .superRefine(refineAttemptTermination)

/**
 * Operational health of one source. Deliberately a SEPARATE schema rather than
 * fields added to `jobSourceSchema`: that DTO is already on the wire, and
 * disabled / paused / readiness-blocked are three distinct states (r5 6.5, 7.5)
 * that an existing client must not have to understand to keep parsing.
 */
export const jobSourceHealthSchema = z
  .object({
    sourceId: z.string().uuid(),
    /** `null` until Task 3.7 backfills the stable manifest identity (C-16). */
    manifestId: jobManifestIdSchema.nullable(),
    namespace: z.string().max(200),
    manifestVersion: intColumnPositiveSchema,
    policyVersion: intColumnPositiveSchema,
    configVersion: intColumnPositiveSchema,
    readiness: jobSourceReadinessSchema,
    /** Bounded here and by `ck_job_sources_readiness_reason_bounded`. */
    readinessReason: z.string().max(500).nullable(),
    adminState: jobSourceAdminStateSchema,
    lastAttemptAt: z.string().datetime().nullable(),
    lastSuccessAt: z.string().datetime().nullable(),
    /** Last attempt that returned at least one record — a SUCCEEDED attempt may return none. */
    lastNonemptyAt: z.string().datetime().nullable(),
    nextAttemptAt: z.string().datetime().nullable(),
    cooldownUntil: z.string().datetime().nullable(),
    consecutiveFailures: intColumnCountSchema,
    lastErrorCode: jobErrorCodeSchema.nullable(),
    lastErrorMessage: z.string().max(500).nullable(),
  })
  .superRefine((s, ctx) => {
    if (s.readiness === 'BLOCKED' && s.readinessReason === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'a BLOCKED source states why',
        path: ['readinessReason'],
      })
    }
  })

/** One durable unit of recompute work, keyed so a producer can enqueue idempotently. */
// Stryker disable next-line ObjectLiteral: an empty object makes the `.omit()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-collection.spec.ts.
const jobDirtyWorkItemFields = z.object({
  id: z.string().uuid(),
  entityKind: jobDirtyWorkEntityKindSchema,
  entityId: z.string().uuid(),
  /** The version the worker must reach before installing output. */
  targetVersion: z.number().int().positive(),
  /** UNIQUE(entityKind, entityId, targetVersion, reason) in the database. */
  reason: z.string().min(1).max(100),
  status: jobDirtyWorkStatusSchema,
  claimOwner: z.string().min(1).max(200).nullable(),
  claimedAt: z.string().datetime().nullable(),
  leaseExpiresAt: z.string().datetime().nullable(),
  fencingEpoch: z.number().int().positive(),
  retryCount: intColumnCountSchema,
  cycleId: z.string().uuid().nullable(),
  lastErrorCode: jobErrorCodeSchema.nullable(),
  createdAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
})

/** A terminal item (DONE / FAILED / DEFERRED) carries its completion instant. */
const refineDirtyWorkTermination = (
  w: { status: string; completedAt: string | null },
  ctx: z.RefinementCtx,
) => {
  const terminal = w.status === 'DONE' || w.status === 'FAILED' || w.status === 'DEFERRED'
  if (terminal !== (w.completedAt !== null)) {
    ctx.addIssue({
      code: 'custom',
      message: 'a terminal item (DONE / FAILED / DEFERRED) carries its completion instant',
      path: ['completedAt'],
    })
  }
}

/**
 * The WORKER-INTERNAL item shape: it carries the claim and the fencing epoch.
 * Marked `...Worker...` for the reason given on the attempt above (SR-M-5).
 */
export const jobDirtyWorkItemWorkerSchema = jobDirtyWorkItemFields.superRefine((w, ctx) => {
  // CR-M-1. NOT one equality of two booleans: `status !== 'CLAIMED'` with an
  // owner and NO lease made both sides false, so the equality held and the
  // state this message calls impossible parsed. Each branch therefore names
  // the columns it requires, and the OTHER branch names them cleared.
  const claimed = w.status === 'CLAIMED'
  const owned = w.claimOwner !== null && w.leaseExpiresAt !== null
  const cleared = w.claimOwner === null && w.leaseExpiresAt === null
  if (claimed ? !owned : !cleared) {
    ctx.addIssue({
      code: 'custom',
      message: 'a CLAIMED item is owned under a lease, and only a CLAIMED item is',
      path: ['claimOwner'],
    })
  }
  refineDirtyWorkTermination(w, ctx)
})

/**
 * SR-M-4. The shape a NON-WORKER response is built from: no `claimOwner`, no
 * `fencingEpoch`, and the plain name (SR-M-5). Same reasoning as
 * `jobCollectionAttemptSchema` — the boundary is structural, so Phase 6 cannot
 * forget to strip them.
 */
export const jobDirtyWorkItemSchema = jobDirtyWorkItemFields
  .omit({ claimOwner: true, fencingEpoch: true })
  .superRefine(refineDirtyWorkTermination)
