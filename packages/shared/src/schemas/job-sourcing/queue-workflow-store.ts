import { z } from 'zod'
import {
  intColumnCountSchema,
  intColumnPositiveSchema,
  JOB_HANDLE_MAX_CHARS,
  JOB_REASON_MAX_CHARS,
  JOB_SHORT_TEXT_MAX_CHARS,
  PG_INT_MAX,
} from './opportunity-store'

// --- Queue workflow store (r5 Task 1.2 part 3) -------------------------------
//
// The DTOs of `job_queue_assignments`, `job_queue_dismissals`,
// `job_queue_actions`, `job_queue_generations` and their entries. Every
// cross-field rule below is ALSO a database CHECK on the matching table
// (apps/api/src/database/schema/job-queue.ts). These are STORED-ROW shapes:
// every row the database accepted parses unchanged. The one place the two
// sides are not identical is non-blank text — see `storedTextSchema`.
//
// Naming follows part 2 (SR-M-5): the plain name is the shape a client may
// receive; a `...Worker...` shape carries server-internal fields (actor
// identities, policy signatures, rank) and is never serialized to a client.
//
// What NO schema here can carry is the actor's ROLE: "STUDIO scope is
// ADMIN-only", "release / reassign / suppress are ADMIN-only". Those are
// Phase-6 service obligations, listed on the tables.

/**
 * Whose view a queue decision belongs to. TEAM = one team's view; STUDIO = the
 * studio-wide view, which only an ADMIN may act in (Phase-6 obligation — the
 * role is not visible to a schema).
 */
export const jobQueueScopeKindSchema = z.enum(['TEAM', 'STUDIO'])

/** A claim row is kept after release, so a re-take is a versioned UPDATE. */
export const jobQueueAssignmentStateSchema = z.enum(['TAKEN', 'RELEASED'])

/**
 * Kinds of the action log (append-only by intent; NOT yet enforced by the
 * database — see `schema/job-queue.ts`, Task 1.3 obligation). The first four
 * keep the legacy signal names (`jobSignalKindSchema`, which stays untouched
 * with its own table).
 */
export const jobQueueActionKindSchema = z.enum([
  'OPENED',
  'TAKEN',
  'DEAD_LINK',
  'SPAM',
  'DISMISSED',
  'UNDONE',
  'RELEASED',
  'REASSIGNED',
  'SUPPRESSED',
  'TRIAGE_GRANTED',
  'TRIAGE_REVOKED',
  'TRIAGE_SUBSCRIBED',
  'TRIAGE_UNSUBSCRIBED',
  // The redaction evidence row (r5 Task 1.4b-ii) — the one kind whose subject is
  // another row OF THIS LOG rather than an opportunity or a subscription.
  'REASON_REDACTED',
])

/** BUILDING -> PUBLISHED -> INVALIDATED; a BUILDING one may be abandoned straight to INVALIDATED. */
export const jobQueueGenerationStatusSchema = z.enum(['BUILDING', 'PUBLISHED', 'INVALIDATED'])

/**
 * The scope's shape per kind — the same rule as the `..._scope_shape` CHECKs:
 * a TEAM scope names exactly one team, a STUDIO scope names none.
 */
// Stryker disable next-line StringLiteral: an empty discriminator key makes `discriminatedUnion` throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
export const jobQueueScopeSchema = z.discriminatedUnion('kind', [
  // Stryker disable next-line ObjectLiteral: an option without `kind` makes `discriminatedUnion` throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
  z.object({ kind: z.literal('TEAM'), teamId: z.string().uuid() }).strict(),
  // Stryker disable next-line ObjectLiteral: an option without `kind` makes `discriminatedUnion` throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
  z.object({ kind: z.literal('STUDIO'), teamId: z.null() }).strict(),
])

/**
 * CR-L-2. A STORED text column (`~ '[^[:space:]]' AND length(x) <= max`),
 * described — never normalised. Two rules:
 *   - no `.trim()`: a row schema that rewrites the value it reads is not
 *     describing the row;
 *   - "blank" here means ASCII whitespace only (` \t\n\v\f\r`). Postgres's
 *     `[[:space:]]` is locale-dependent beyond ASCII — measured on PG16 /
 *     en_US.utf8 it EXCLUDES U+00A0, U+2007, U+202F, U+FEFF and INCLUDES
 *     U+0085, i.e. it disagrees with JS `\s` in both directions. The ASCII set
 *     is a space in every locale, so what this refuses is a subset of what the
 *     CHECK refuses: every stored row parses. The rest is the CHECK's call.
 * Request DTOs (the triage create/revoke reason) keep their `.trim()`.
 */
// Stryker disable next-line ArrowFunction: returning undefined makes the first method call on the result throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
const storedTextSchema = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/[^ \t\n\v\f\r]/, 'must not be blank')

/** A stored sentence a person typed — the column bound of a reason. */
const queueReasonSchema = storedTextSchema(JOB_REASON_MAX_CHARS)

/** The full range of a PostgreSQL `integer` (a rank score may be negative). */
const intColumnSchema = z
  .number()
  .int()
  .min(-PG_INT_MAX - 1)
  .max(PG_INT_MAX)

// Stryker disable next-line ObjectLiteral: an empty object makes the `.pick()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
const jobQueueAssignmentFields = z.object({
  id: z.string().uuid(),
  opportunityId: z.string().uuid(),
  state: jobQueueAssignmentStateSchema,
  /** The scope the claimer acted in: their team, or STUDIO for an ADMIN. */
  scope: jobQueueScopeSchema,
  assigneeId: z.string().uuid(),
  takenAt: z.string().datetime(),
  version: intColumnPositiveSchema,
  releasedAt: z.string().datetime().nullable(),
  releasedBy: z.string().uuid().nullable(),
  releaseReason: queueReasonSchema.nullable(),
  reassignedAt: z.string().datetime().nullable(),
  reassignedBy: z.string().uuid().nullable(),
  reassignedFromId: z.string().uuid().nullable(),
  updatedAt: z.string().datetime(),
  /** The senior this submission is for (`senior_id`, staged 2026-11-04 per-senior DDL). */
  seniorId: z.string().uuid(),
})

/** `ck_job_queue_assignments_release_pair`, the half both shapes carry. */
const refineAssignmentRelease = (
  a: { state: string; releasedAt: string | null },
  ctx: z.RefinementCtx,
) => {
  const releasedState = a.state === 'RELEASED'
  if (releasedState ? a.releasedAt === null : a.releasedAt !== null) {
    ctx.addIssue({
      code: 'custom',
      message: 'a RELEASED assignment records when it was released, and only a released one does',
      path: ['releasedAt'],
    })
  }
}

/**
 * The server-internal claim row. Two explicit branches per pair (CR-M-1 of
 * #1015), never an equality of two booleans.
 */
export const jobQueueAssignmentWorkerSchema = jobQueueAssignmentFields.superRefine((a, ctx) => {
  refineAssignmentRelease(a, ctx)
  const releasedState = a.state === 'RELEASED'
  if (releasedState ? a.releasedBy === null : a.releasedBy !== null) {
    ctx.addIssue({
      code: 'custom',
      message: 'a RELEASED assignment records who released it, and only a released one does',
      path: ['releasedBy'],
    })
  }
  // One direction only: a release reason is optional, but a TAKEN row (a
  // re-take included) must not keep the previous holder's reason.
  if (!releasedState && a.releaseReason !== null) {
    ctx.addIssue({
      code: 'custom',
      message: 'only a RELEASED assignment carries a release reason',
      path: ['releaseReason'],
    })
  }
  const all = a.reassignedAt !== null && a.reassignedBy !== null && a.reassignedFromId !== null
  const none = a.reassignedAt === null && a.reassignedBy === null && a.reassignedFromId === null
  if (!all && !none) {
    ctx.addIssue({
      code: 'custom',
      message: 'reassignment metadata (when, by whom, from whom) is all present or all absent',
      path: ['reassignedAt'],
    })
  }
})

/**
 * The public claim shape: NO actor identity and NO claimer scope. "Already
 * taken" is shown without a name outside the viewer's scope (r5 Task 6.3), and
 * the claimer's team id is itself a cross-team disclosure — the name is added
 * by the Phase-6 projection only after authorization.
 */
export const jobQueueAssignmentSchema = jobQueueAssignmentFields
  .pick({
    id: true,
    opportunityId: true,
    state: true,
    takenAt: true,
    releasedAt: true,
    version: true,
  })
  .superRefine(refineAssignmentRelease)

// Stryker disable next-line ObjectLiteral: an empty object makes the `.omit()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
const jobQueueDismissalFields = z.object({
  id: z.string().uuid(),
  opportunityId: z.string().uuid(),
  scope: jobQueueScopeSchema,
  reason: queueReasonSchema,
  dismissedBy: z.string().uuid(),
  dismissedAt: z.string().datetime(),
  version: intColumnPositiveSchema,
  undoneAt: z.string().datetime().nullable(),
  undoneBy: z.string().uuid().nullable(),
})

/**
 * One scoped dismissal, as stored — WORKER-internal (CR-M-2 / SR-M-4): it
 * carries the actor identities `dismissedBy` / `undoneBy`. UNIQUE(opportunity,
 * scope kind, scope team) in the database: an undo keeps the row and a
 * re-dismiss UPDATEs it.
 */
export const jobQueueDismissalWorkerSchema = jobQueueDismissalFields.superRefine((d, ctx) => {
  const undone = d.undoneAt !== null && d.undoneBy !== null
  const live = d.undoneAt === null && d.undoneBy === null
  if (!undone && !live) {
    ctx.addIssue({
      code: 'custom',
      message: 'an undo records who undid it and when — both or neither',
      path: ['undoneAt'],
    })
  }
})

/** The public dismissal: no actor identity; who dismissed is a Phase-6 authorized projection. */
export const jobQueueDismissalSchema = jobQueueDismissalFields.omit({
  dismissedBy: true,
  undoneBy: true,
})

const SUBSCRIPTION_ACTIONS: ReadonlySet<string> = new Set([
  'TRIAGE_SUBSCRIBED',
  'TRIAGE_UNSUBSCRIBED',
])
const TELEMETRY_ACTIONS: ReadonlySet<string> = new Set(['OPENED', 'DEAD_LINK', 'SPAM'])
/**
 * The redaction evidence kind (r5 Task 1.4b-ii). Deliberately NOT a member of
 * `TELEMETRY_ACTIONS`: that set also drives the clicked-source rule, which a
 * redaction cannot satisfy — it references no source record. Same seam decision
 * as `TELEMETRY_KINDS` in `schema/job-queue.ts`; the two must agree.
 */
const REDACTION_ACTION = 'REASON_REDACTED'

/**
 * One row of the action log (the audit trail of every queue mutation and
 * click; append-only by intent, NOT yet enforced by the database — see
 * `schema/job-queue.ts`). Each rule mirrors a CHECK on `job_queue_actions`.
 *
 * WORKER-internal only (CR-M-2 / SR-M-4): it carries `actorId`,
 * `idempotencyKey` and `subjectUserId`. There is deliberately no plain-named
 * action shape yet — no client reads the log, and an ADMIN audit view is a
 * Phase-6 projection with its own authorization.
 */
export const jobQueueActionWorkerSchema = z
  .object({
    id: z.string().uuid(),
    kind: jobQueueActionKindSchema,
    opportunityId: z.string().uuid().nullable(),
    sourceRecordId: z.string().uuid().nullable(),
    subscriptionId: z.string().uuid().nullable(),
    actorId: z.string().uuid(),
    scope: jobQueueScopeSchema,
    /** The team a TRIAGE_* action grants to / subscribes for. */
    subjectTeamId: z.string().uuid().nullable(),
    /** The new assignee of a REASSIGNED action. */
    subjectUserId: z.string().uuid().nullable(),
    /**
     * The row of this same log that a `REASON_REDACTED` row evidences, and the
     * only target that points INSIDE this log. It has no foreign key in the
     * database on purpose — the subject is purged before its evidence row falls
     * due — so a non-null value here may name a row that no longer exists.
     */
    subjectActionId: z.string().uuid().nullable(),
    beforeVersion: intColumnCountSchema.nullable(),
    afterVersion: intColumnPositiveSchema.nullable(),
    /** UNIQUE per actor in the database. */
    idempotencyKey: storedTextSchema(JOB_HANDLE_MAX_CHARS),
    reason: queueReasonSchema.nullable(),
    createdAt: z.string().datetime(),
  })
  .superRefine((a, ctx) => {
    const redaction = a.kind === REDACTION_ACTION
    const onSubscription =
      a.opportunityId === null &&
      a.subscriptionId !== null &&
      a.sourceRecordId === null &&
      a.subjectActionId === null
    const onOpportunity =
      a.opportunityId !== null && a.subscriptionId === null && a.subjectActionId === null
    // The third branch of `ck_job_queue_actions_target`: a redaction names the
    // action row it is about and nothing outside this log.
    const onRedactedAction =
      a.subjectActionId !== null &&
      // SR-M-2: not itself. An evidence row that is its own subject is not
      // evidence of anything.
      a.subjectActionId !== a.id &&
      a.opportunityId === null &&
      a.subscriptionId === null &&
      a.sourceRecordId === null
    const targeted = redaction
      ? onRedactedAction
      : SUBSCRIPTION_ACTIONS.has(a.kind)
        ? onSubscription
        : onOpportunity
    if (!targeted) {
      ctx.addIssue({
        code: 'custom',
        message:
          'a subscription action targets a subscription only; a REASON_REDACTED action targets the action row it redacts; every other action targets an opportunity and no subscription',
        // Point at the column the reader must fix, which for a redaction is the
        // new one rather than the opportunity it deliberately does not carry.
        path: [redaction ? 'subjectActionId' : 'opportunityId'],
      })
    }
    const telemetry = TELEMETRY_ACTIONS.has(a.kind)
    if (telemetry && a.sourceRecordId === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'OPENED / DEAD_LINK / SPAM reference the clicked source record',
        path: ['sourceRecordId'],
      })
    }
    if (a.kind.startsWith('TRIAGE_') ? a.subjectTeamId === null : a.subjectTeamId !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'a TRIAGE_* action names the team it concerns, and only a TRIAGE_* action does',
        path: ['subjectTeamId'],
      })
    }
    if (a.kind === 'REASSIGNED' ? a.subjectUserId === null : a.subjectUserId !== null) {
      ctx.addIssue({
        code: 'custom',
        message: 'a REASSIGNED action names the new assignee, and only a REASSIGNED action does',
        path: ['subjectUserId'],
      })
    }
    const unversioned = a.beforeVersion === null && a.afterVersion === null
    // SPEC-M-1: no r5 entity holds suppression state, so SUPPRESSED may carry
    // none; a triage grant targets `grant_version` and stays versioned.
    const versionless = a.kind === 'SUPPRESSED' && unversioned
    // A NULL after-version reads as -1, so it can never move forward from a
    // before-version >= 0 (a separate `!== null` operand was redundant — the
    // mutation gate showed it could be replaced by `true` unobserved).
    const forward = a.beforeVersion !== null && (a.afterVersion ?? -1) > a.beforeVersion
    // MUST be unversioned, not MAY: a redaction carries no target state at all,
    // so unlike SUPPRESSED it is excluded from the moving-pair branch rather
    // than also allowed into it. Mirrors `kind <> 'REASON_REDACTED'` on the
    // last branch of `ck_job_queue_actions_versions`.
    const mustBeUnversioned = telemetry || redaction
    if (mustBeUnversioned ? !unversioned : !forward && !versionless) {
      ctx.addIssue({
        code: 'custom',
        message:
          'telemetry (OPENED / DEAD_LINK / SPAM) and REASON_REDACTED carry no version; SUPPRESSED may carry none; every other action moves the version forward',
        path: ['afterVersion'],
      })
    }
  })

// Stryker disable next-line ObjectLiteral: an empty object makes the `.pick()` below throw while the module loads, so no spec file can run and the runner reports zero tests (the load-time blind spot described at csvEnumListSchema in ./queue-api.ts); the shape is pinned by job-sourcing-queue.spec.ts.
const jobQueueGenerationFields = z.object({
  id: z.string().uuid(),
  scope: jobQueueScopeSchema,
  /** Opaque digest of the policy inputs (membership / exclusion versions). */
  policySignature: storedTextSchema(JOB_HANDLE_MAX_CHARS),
  ruleVersion: storedTextSchema(JOB_SHORT_TEXT_MAX_CHARS),
  status: jobQueueGenerationStatusSchema,
  evaluatedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  publishedAt: z.string().datetime().nullable(),
  invalidatedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
})

/** `ck_job_queue_generations_expiry_after_evaluation`. */
const refineGenerationExpiry = (
  g: { evaluatedAt: string; expiresAt: string },
  ctx: z.RefinementCtx,
) => {
  if (Date.parse(g.expiresAt) <= Date.parse(g.evaluatedAt)) {
    ctx.addIssue({
      code: 'custom',
      message: 'a generation expires after it was evaluated',
      path: ['expiresAt'],
    })
  }
}

/** The publisher's row. `ck_job_queue_generations_status_instants`, one branch per status. */
export const jobQueueGenerationWorkerSchema = jobQueueGenerationFields.superRefine((g, ctx) => {
  const ok =
    (g.status === 'BUILDING' && g.publishedAt === null && g.invalidatedAt === null) ||
    (g.status === 'PUBLISHED' && g.publishedAt !== null && g.invalidatedAt === null) ||
    (g.status === 'INVALIDATED' && g.invalidatedAt !== null)
  if (!ok) {
    ctx.addIssue({
      code: 'custom',
      message:
        'BUILDING has no publish or invalidation instant; PUBLISHED has a publish instant only; INVALIDATED has an invalidation instant',
      path: ['status'],
    })
  }
  refineGenerationExpiry(g, ctx)
})

/** The public generation: what a cursor is checked against. No policy signature, no lifecycle. */
export const jobQueueGenerationSchema = jobQueueGenerationFields
  .pick({ id: true, evaluatedAt: true, expiresAt: true })
  .superRefine(refineGenerationExpiry)

/**
 * One entry, keyed (generation, opportunity). WORKER-only: the rank score is
 * authorized separately from the payload (r5 Task 6.1), so there is no
 * plain-named entry shape — the public list item is `jobQueueItemSchema`.
 */
export const jobQueueGenerationEntryWorkerSchema = z.object({
  generationId: z.string().uuid(),
  opportunityId: z.string().uuid(),
  rankScore: intColumnSchema,
  /** Position within the generation; UNIQUE(generation, order key) in the database. */
  orderKey: intColumnCountSchema,
  /** The tie-breaker of `(rank_score, first_seen_at, opportunity_id)`, snapshotted. */
  firstSeenAt: z.string().datetime(),
  /** The input version the entry was evaluated against. */
  opportunityRevision: intColumnPositiveSchema,
})
