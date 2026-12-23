/** Reads the source list for the settings page. `JobSourcingService` authorizes the caller first. */

import { sql } from 'drizzle-orm'
import {
  type JobMeterUnit,
  type JobMeterWindow,
  type JobSourceDto,
  type JobSourceMeterDto,
  budgetState,
  jobHealthStateSchema,
  resolveBudget,
} from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { jobSources } from '../database/schema'
import { latestHealthTransitions } from './health/latest-transitions'
import { budgetStateOf } from './job-sourcing.collector'
import { inheritedCheckpoint } from './ownership/job-run-ledger'
import { sourceDeadlines } from './runtime/production-catalog'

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

/** Every source with its budget and operational facts; `listSources` has authorized the caller. */
export async function readSourceList(db: DatabaseService, now: Date): Promise<JobSourceDto[]> {
  // Backlog 421: a stable order (the ADMIN source page's), so a toggled source keeps its place.
  const rows = await db.db.select().from(jobSources).orderBy(jobSources.type, jobSources.id)
  if (rows.length === 0) return []
  const facts = await sourceOperationalFacts(db)
  // The same latest-TRANSITION read the ADMIN source page uses, so both show one state.
  const health = await latestHealthTransitions(
    db.db,
    rows.map((r) => r.id),
  )
  return rows.map((row) => {
    const budget = resolveBudget(budgetStateOf(row), now)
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
async function sourceOperationalFacts(db: DatabaseService): Promise<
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
  const { rows } = await db.db.execute(sql`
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
