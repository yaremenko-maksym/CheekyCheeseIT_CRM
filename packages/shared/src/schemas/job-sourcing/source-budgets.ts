import { z } from 'zod'
import {
  jobErrorCodeSchema,
  jobMeterUnitSchema,
  jobSourceAdminStateSchema,
  jobSourceMeterSchema,
  jobSourceReadinessSchema,
} from './collection-machinery'
import {
  jobSourceBudgetWindowSchema,
  jobSourceTriggerModeSchema,
  jobSourceTypeSchema,
} from './enums'
import { jobCollectionFailureSchema, jobCollectionResultSchema } from './postings'

// ---------------------------------------------------------------------------
// Source budgets (task-vacancy-matching §4/§5)
// ---------------------------------------------------------------------------

/**
 * A source's request budget, as the UI sees it.
 *
 * The remaining allowance is shown the same way the model's daily quota is
 * (ResumeStatusPanel): a number plus WHEN it comes back. A collector that has
 * stopped must never look like a collector that found nothing.
 */
/**
 * What the budget IS, decided server-side — code review MED-4.
 *
 * The UI used to infer this from `limit === null || window === null`, and that
 * inference read a MISCONFIGURED source (a limit with no window, or a limit the
 * arithmetic refuses to believe) as "без лимита запросов" — i.e. it displayed a
 * collector that is refusing everything as one with no restriction at all. A
 * limiter that has received nonsense must present as STRICTER, never weaker, so
 * the distinction is now stated by the server rather than guessed by the client.
 *
 *   UNLIMITED      — no cap published for this source (DOU's feed)
 *   ACTIVE         — cap configured, requests still available
 *   EXHAUSTED      — cap configured, spent for this window (comes back at reset)
 *   MISCONFIGURED  — cap present but unusable (no window, or a value the
 *                    arithmetic will not trust). Collection is REFUSED, and this
 *                    needs a human, not a wait.
 */
export const jobSourceBudgetStateSchema = z.enum([
  'UNLIMITED',
  'ACTIVE',
  'EXHAUSTED',
  'MISCONFIGURED',
])

export const jobSourceBudgetSchema = z.object({
  state: jobSourceBudgetStateSchema,
  /**
   * Requests permitted per window. `null` = no published limit (DOU's feed).
   *
   * `.nonnegative()`, NOT `.positive()`: a broken limit resolves to 0 remaining
   * — the deliberately strictest reading — and `.positive()` rejected exactly
   * that value, turning a misconfigured source into a 400 on the whole
   * `/sources` response instead of a visible warning on one row.
   */
  limit: z.number().int().nonnegative().nullable(),
  window: jobSourceBudgetWindowSchema.nullable(),
  /** Requests already spent in the CURRENT window. */
  used: z.number().int().nonnegative(),
  /**
   * Requests left in the current window. `null` when unlimited — deliberately
   * not `Infinity`, which does not survive JSON.
   */
  remaining: z.number().int().nonnegative().nullable(),
  /** ISO instant at which `used` resets to 0. `null` when unlimited. */
  resetsAt: z.string().datetime().nullable(),
})

/**
 * The eight health states (ADR section 10; source-fetch-strategy U7). Declared HERE (r5 Task 6.5)
 * so `jobSourceSchema` below can carry the current state: job-source-admin.ts imports this module,
 * so the reverse import would be circular. The vocabulary mirrors `HEALTH_STATE_VALUES` in
 * apps/api/src/database/schema/job-health.ts (held to it by job-source-health-schema.spec.ts).
 */
export const jobHealthStateSchema = z.enum([
  'BLOCKED',
  'CAPPED',
  'PAUSED',
  'FAILING',
  'EMPTY',
  'DEGRADED',
  'SILENT',
  'HEALTHY',
])

export const jobSourceSchema = z.object({
  id: z.string().uuid(),
  type: jobSourceTypeSchema,
  enabled: z.boolean(),
  triggerMode: jobSourceTriggerModeSchema,
  lastCollectedAt: z.string().datetime().nullable(),
  // `minIntervalHours` was removed in U7 (source fetch strategy): U1b stopped it from driving
  // cadence, leaving a stale field no reader used. The cadence now appears on the ADMIN source page
  // as `jobSourceProfileSummarySchema` (job-source-admin.ts). The `min_interval_hours` COLUMN stays
  // until U9 drops it on the owner's separate word.
  disabledReason: z.string().max(500).nullable(),
  budget: jobSourceBudgetSchema,

  // r5 Task 6.5 — ADDITIVE operational facts, every one optional so an older server's answer and
  // an older client's fixture (`SourceBudgetPanel`) still parse. Read off existing columns only:
  // `enabled`, the admin state and readiness are three separate states (pause ≠ disable, A1k).
  // `z.lazy`: these schemas are declared in `./collection-machinery` (further down the module before
  // the split, where a `const` read here at module init would be in its temporal dead zone); the
  // lazy reads them at parse time.
  readiness: z.lazy(() => jobSourceReadinessSchema).optional(),
  readinessReason: z.string().max(500).nullable().optional(),
  adminState: z.lazy(() => jobSourceAdminStateSchema).optional(),
  lastAttemptAt: z.string().datetime().nullable().optional(),
  lastSuccessAt: z.string().datetime().nullable().optional(),
  /** Last attempt that returned at least one record (a SUCCEEDED attempt may return none). */
  lastNonemptyAt: z.string().datetime().nullable().optional(),
  nextAttemptAt: z.string().datetime().nullable().optional(),
  cooldownUntil: z.string().datetime().nullable().optional(),
  consecutiveFailures: z.number().int().nonnegative().optional(),
  lastErrorCode: z
    .lazy(() => jobErrorCodeSchema)
    .nullable()
    .optional(),
  /** The host's ban pause while it is in force (`job_source_hosts`), else null. */
  hostPausedUntil: z.string().datetime().nullable().optional(),
  hostPauseReason: z
    .lazy(() => jobErrorCodeSchema)
    .nullable()
    .optional(),
  /** The unit of the account meter the source bills against; null without a meter. */
  costUnit: z
    .lazy(() => jobMeterUnitSchema)
    .nullable()
    .optional(),
  /** True when the next run would resume from a stored checkpoint ("Crash resume"). */
  resumeCheckpoint: z.boolean().optional(),
  /** The current health state (the latest TRANSITION's `to_state`); null when none recorded. */
  healthState: jobHealthStateSchema.nullable().optional(),
  /**
   * Task 7.5 — the source's account meter, read-only, for the ADMIN quota bar. `null` = the source
   * bills against no meter. Lazy for the same reason as the fields above.
   */
  meter: z
    .lazy(() => jobSourceMeterSchema)
    .nullable()
    .optional(),
  /**
   * Task 7.5 (AC4) — the instant the source's policy lapses (`POLICY_EXPIRES`) and the instant it
   * starts to need authorization (`AUTH_REQUIRED_FROM`), from the production catalog; null = none.
   * ADMIN-only like the rest of this list.
   */
  policyUntil: z.string().datetime().nullable().optional(),
  authUntil: z.string().datetime().nullable().optional(),
})

export const jobSourceListSchema = z.object({
  items: z.array(jobSourceSchema),
})

/**
 * ADR 2026-11-03 §H.8: what the sourcing views tell their reader, derived from the model health
 * flags. A closed enum, so a further notice is a new value, never a new field. It carries no
 * provider name, count or time, so nothing RBAC-relevant reaches the HR view through it.
 */
export const SOURCING_NOTICE_VALUES = ['AI_LIMITS_EXHAUSTED'] as const
export const sourcingNoticeSchema = z.enum(SOURCING_NOTICE_VALUES).nullable()

export const jobCollectionRunSchema = z.object({
  results: z.array(jobCollectionResultSchema),
  failures: z.array(jobCollectionFailureSchema),
  /** Set when the run's model stage stopped on limits; the deterministic stages still ran (H.8). */
  sourcingNotice: sourcingNoticeSchema,
})
