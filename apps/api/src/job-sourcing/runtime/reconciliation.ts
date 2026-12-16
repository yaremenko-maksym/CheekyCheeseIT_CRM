import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { ROLE_CLASSIFIER_VERSION } from '../funnel/role-classifier'
import { dirtyConsumerOf, enqueueDirty } from '../ownership/dirty-work.store'
import type { SqlExecutor } from '../scheduling/host-state'
import {
  MATCH_RULE_VERSION,
  type SeniorVersions,
  loadRoster,
  opportunityInputsVersion,
  REPRESENTATIVE_EXPIRY_PASSED,
} from './recompute-inputs'

/**
 * Periodic full reconciliation of job matches (r5 Task 4.6 S4b).
 *
 * WHY. Until S5 ships producers for roster and exclusion changes (archive, team change, new
 * exclusion), only a new opportunity revision enqueues a recompute, so a stored match can outlive
 * the roster it was computed from (SR-M-2, PR #1177). This sweep is the repair: it finds
 * opportunities whose stored match versions differ from the live roster's (or that have no match
 * rows) and enqueues them as dirty work for the S4a worker.
 *
 * MAXIMUM STALENESS (SR-M-2, CR-M-1, SPEC-L-1). Not "one period": a tick sweeps at most
 * `RECONCILE_MAX_PAGES` x `RECONCILE_PAGE_SIZE` = 100,000 opportunities (the cursor carries the rest
 * to the next tick), so with P = `RECONCILE_PERIOD_HOURS` (6 h) a stale opportunity is enqueued
 * within P x ceil(N / 100,000) for N opportunities: one period when N <= 100,000. The drain is no
 * longer the bottleneck: besides the sweep tick's own capped drain (`RECONCILE_MAX_DRAIN_BATCHES` x
 * 200 = 2,000 rows), every collection run ends with a drain of up to `MATCH_DRAIN_BUDGET_MS`
 * (`requestDrain` in `job-match-reconciliation.cron.ts`), so enqueued rows are recomputed after the
 * next run ends, at the worker's throughput.
 * EXCEPTION BY DESIGN (CR-M-4, SR-M-3): an opportunity whose recompute fails every time never
 * converges. After `RECONCILE_MAX_FAILED_PERIODS` failed rows in its lineage the sweep stops
 * re-enqueueing it (see GIVING UP); it is retried only after its revision or the roster changes.
 * A reader of `job_opportunity_matches` must still check the live roster itself.
 *
 * SCOPE. Every opportunity, whatever its age or availability: no date window. That is a superset
 * of "active and claimed" (there is no claim table yet); a closed one recomputes to EXCLUDED.
 *
 * DEDUPLICATION AND RETRY (SR-M-1). `uq_job_dirty_work_entity_target` is not partial, so the reason
 * decides what a sweep may enqueue for an opportunity at its current revision:
 *   - a PENDING or CLAIMED MATCH-partition row -> skip (in flight; the drain or lease recovery owns it;
 *     an availability/detail row never recomputes matches, so it does not count — Task 4.6 S-P1);
 *   - a DONE row with the same base reason     -> skip (repaired for this exact roster and stored
 *     state; this is also why a verdict that legitimately has zero rows is enqueued once, not every
 *     sweep);
 *   - a FAILED/DEFERRED row with that reason   -> enqueue again under the base reason plus the
 *     period index, a fresh key each period, so a failure retries at most once per period;
 *   - otherwise                                -> enqueue under the base reason.
 *
 * GIVING UP (CR-M-4, SR-M-3). A FAILED row has already burned the store's attempts (5), and nothing
 * prunes `job_dirty_work`, so retrying a poisoned opportunity every period would add ~4 rows a day
 * for it for ever. Once the lineage holds `RECONCILE_MAX_FAILED_PERIODS` FAILED/DEFERRED rows the
 * sweep stops and reports the opportunity as gave-up. The cap resets by itself: a new revision is a
 * new `target_version`, and a roster or stored-state change is a new reason digest.
 *
 * UNEVALUATED (SR-M-1, SR-M-2). An opportunity whose `evaluated_revision` is not its current
 * revision, or whose `evaluated_inputs_version` is not the live `opportunityInputsVersion`, is stale
 * too, even when its rows are fresh, under its own `RECONCILE:EVAL:` lineage keyed on the live inputs
 * version: a DONE row from before the column existed, or from before a rule or studio exclusion
 * change, must not suppress it. So a zero-row opportunity is re-enqueued after such a change, and
 * an empty roster no longer hides a studio exclusion written outside the hooked services (SR-L-1).
 * This is also the backfill of the staged DDL (every existing row starts NULL) and the repair of a
 * revision bump whose producer row was lost. Only an
 * OPEN or UNKNOWN opportunity counts: a grant hides CLOSED / EXPIRED from availability alone, and a
 * reopen bumps the revision and enqueues its own recompute, so this shortens the backfill.
 *
 * The cron also runs `recoverExpiredDirty` first, so a crashed worker's expired lease becomes
 * PENDING (or FAILED, then retried as above) instead of staying CLAIMED for good.
 *
 * ROLES NOT YET KNOWN AT EVALUATION (SPEC-M-1, SR-M-1). Role classification is a second writer on
 * the opportunity: the AI pass answers minutes or hours after the evaluation that hid the vacancy
 * from everyone (`ROLE_PENDING` / `ROLE_UNCLEAR` / `ROLE_OUT_OF_SCOPE`), and it writes the roles without bumping the
 * revision. Its own dirty row is the normal path; when that row dies (5 attempts, FAILED) nothing
 * else notices, because the stored rows are at the live versions — an opportunity-subject exclusion
 * writes one EXCLUDED row per roster senior, so `isStale` is false. Two disjuncts close it, both
 * bounded to OPEN / UNKNOWN:
 *   - `role_classifier_version` is not the live `ROLE_CLASSIFIER_VERSION` — a classifier bump
 *     otherwise re-derives nothing at all, since the worker's backfill only runs on a recompute;
 *   - the stored evaluation hid the vacancy for unknown roles (verdict EXCLUDED, a match row whose
 *     evidence carries `ROLE_PENDING` / `ROLE_UNCLEAR`) while `role_status` is now known — neither
 *     PENDING / UNCLEAR nor OUT_OF_SCOPE, which the scope gate set and which stays hidden by design.
 * Both are self-terminating: the recompute re-derives the roles and rewrites the record, so the
 * next sweep sees the live version and an evaluation that no longer blames the roles. The lineage
 * carries a `ROLE:` digest of the live role fingerprint, because the roster and the stored rows are
 * unchanged by a role write: without it a DONE row from an earlier sweep would suppress the repair.
 * An opportunity with no match rows at all (empty roster) is already stale by `isStale`.
 *
 * KNOWN GAP: a senior who JOINS the roster is not detected for an opportunity that already has
 * rows for other seniors (no row to mismatch). Detecting it needs the roster-size comparison S5's
 * team-change producer will give; until then such an opportunity is repaired at its next revision.
 */

/** MP-05: the initial page size, easy to change. */
export const RECONCILE_PAGE_SIZE = 200
/** The sweep period in hours: the SR-M-2 staleness bound (the cron expression derives from it). */
export const RECONCILE_PERIOD_HOURS = 6
/** Pages one call may scan; the rest resumes from the returned cursor (bounded tick). */
export const RECONCILE_MAX_PAGES = 500

/**
 * Failed rows in one lineage after which the sweep stops retrying. Each row is already 5 store
 * attempts; one transient outage costs one or two rows, so three consecutive failed periods (18 h)
 * is a persistent fault, and the cost of a poisoned opportunity is bounded at 3 rows (15 attempts).
 */
export const RECONCILE_MAX_FAILED_PERIODS = 3
/** Ids of given-up opportunities one report lists (counts are exact; the list is for the log). */
export const RECONCILE_GAVE_UP_IDS_MAX = 20

/** Dirty rows the cron's drain may process per tick: batches x `DIRTY_BATCH_DEFAULT` (200). */
export const RECONCILE_MAX_DRAIN_BATCHES = 10

const NIL_UUID = '00000000-0000-0000-0000-000000000000'
const PERIOD_MS = RECONCILE_PERIOD_HOURS * 3_600_000

interface DirtyRow {
  readonly status: string
  readonly reason: string
}

/** The period index of `nowMs`: a fresh dirty-row key for each period (base 36, bounded length). */
export const periodBucket = (nowMs: number): string => Math.floor(nowMs / PERIOD_MS).toString(36)

/**
 * A PENDING/CLAIMED row of the MATCH partition (Task 4.6 S-P1): only a match row will redo this
 * opportunity's matches, so an in-flight availability or detail row must not suppress the repair.
 */
const matchInFlight = (dirty: readonly DirtyRow[]): boolean =>
  dirty.some(
    (d) =>
      (d.status === 'PENDING' || d.status === 'CLAIMED') && dirtyConsumerOf(d.reason) === 'MATCH',
  )

/**
 * The reason to enqueue under, or `null` to skip (see DEDUPLICATION AND RETRY above).
 * `dirty` holds the opportunity's dirty rows at its current revision.
 */
export function enqueueReason(
  dirty: readonly DirtyRow[],
  baseReason: string,
  nowMs: number,
): string | null {
  if (matchInFlight(dirty)) return null
  // `base` and `base:<period>` rows are one lineage: a DONE anywhere in it ends the retrying.
  const same = dirty.filter((d) => d.reason === baseReason || d.reason.startsWith(`${baseReason}:`))
  if (same.some((d) => d.status === 'DONE')) return null
  if (same.length === 0) return baseReason
  if (hasGivenUp(dirty, baseReason)) return null
  return `${baseReason}:${periodBucket(nowMs)}`
}

/** True when the lineage holds the cap of FAILED/DEFERRED rows and no row is in flight or DONE. */
export function hasGivenUp(dirty: readonly DirtyRow[], baseReason: string): boolean {
  const lineage = dirty.filter(
    (d) => d.reason === baseReason || d.reason.startsWith(`${baseReason}:`),
  )
  if (matchInFlight(dirty)) return false
  if (lineage.some((d) => d.status === 'DONE')) return false
  // Nothing in flight and nothing DONE: every lineage row left is FAILED or DEFERRED.
  return lineage.length >= RECONCILE_MAX_FAILED_PERIODS
}

function parseDirty(raw: unknown): DirtyRow[] {
  return (raw as unknown[]).map((d: unknown) => {
    if (!Array.isArray(d) || d.length !== 2) throw new TypeError()
    return { status: String(d[0]), reason: String(d[1]) }
  })
}

interface StoredMatch {
  readonly seniorId: string
  readonly profile: string
  readonly exclusion: string
  readonly rule: string
}

export interface ReconcileOptions {
  readonly pageSize?: number
  readonly maxPages?: number
  /** Resume after this opportunity id (the previous report's `cursor`). */
  readonly cursor?: string | null
  /** Sweep only these opportunities (a scoped run; tests use it so they touch nothing else). */
  readonly onlyIds?: readonly string[]
  /** The clock, for the retry period index; tests pass a fixed one. */
  readonly now?: () => number
}

export interface ReconcileReport {
  readonly scanned: number
  readonly stale: number
  readonly enqueued: number
  /** Opportunities whose comparison failed on their own data; the sweep went on. */
  readonly failed: number
  /** Stale opportunities not enqueued: already in flight or already repaired (see DEDUPLICATION). */
  readonly skipped: number
  /** Stale opportunities the sweep gave up on (cap reached); a subset of `skipped`. */
  readonly gaveUp: number
  /** Up to `RECONCILE_GAVE_UP_IDS_MAX` of their ids, for the log. */
  readonly gaveUpIds: readonly string[]
  readonly pages: number
  /** `null`: the sweep reached the end. Otherwise pass it back to resume. */
  readonly cursor: string | null
}

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)

function parseMatches(raw: unknown): StoredMatch[] {
  // `.map` on a non-array throws a TypeError: the caller counts it as this opportunity's failure.
  return (raw as unknown[]).map((m: unknown) => {
    if (!Array.isArray(m) || m.length !== 4) throw new TypeError()
    const [seniorId, profile, exclusion, rule] = m.map(String)
    return {
      seniorId: seniorId as string,
      profile: profile as string,
      exclusion: exclusion as string,
      rule: rule as string,
    }
  })
}

/** Stale: no rows, or any row of a senior the roster no longer has, or with other versions. */
export function isStale(
  matches: readonly StoredMatch[],
  live: ReadonlyMap<string, SeniorVersions>,
): boolean {
  if (matches.length === 0) return true
  return matches.some((m) => {
    const v = live.get(m.seniorId)
    return (
      v === undefined ||
      v.profile !== m.profile ||
      v.exclusion !== m.exclusion ||
      m.rule !== MATCH_RULE_VERSION
    )
  })
}

/**
 * The dirty reason: live roster digest + the stored fingerprint (see IDEMPOTENCE above). With
 * `liveInputs` (the opportunity is unevaluated) it is the `RECONCILE:EVAL:` lineage, keyed also on
 * the live `opportunityInputsVersion`, so a rule or exclusion change starts a new lineage.
 * With `liveRoles` (the roles moved under a stored evaluation — see ROLES NOT YET KNOWN AT
 * EVALUATION) it gains a `ROLE:` term on the live role fingerprint, the only part of the key a role
 * write changes. Both terms are fixed-width digests, so the reason stays well inside the store's
 * 100-character limit.
 */
export function reconcileReason(
  live: ReadonlyMap<string, SeniorVersions>,
  matches: readonly StoredMatch[],
  liveInputs: string | null = null,
  liveRoles: string | null = null,
): string {
  const roster = digest([...live].map(([id, v]) => `${id}|${v.profile}|${v.exclusion}`).sort())
  const stored = digest(
    matches.map((m) => `${m.seniorId}|${m.profile}|${m.exclusion}|${m.rule}`).sort(),
  )
  const lineage = liveInputs === null ? '' : `EVAL:${digest(liveInputs)}:`
  const roles = liveRoles === null ? '' : `ROLE:${digest(liveRoles)}:`
  return `RECONCILE:${lineage}${roles}${roster}:${stored}`
}

/**
 * Scan pages by id from `cursor`, enqueue each stale opportunity at its current revision.
 * A comparison failure on one opportunity is counted and skipped; any database error propagates
 * and aborts the sweep (the next tick retries; enqueueing is idempotent).
 */
export async function reconcileOnce(
  db: SqlExecutor,
  options: ReconcileOptions = {},
): Promise<ReconcileReport> {
  const pageSize = options.pageSize ?? RECONCILE_PAGE_SIZE
  const maxPages = options.maxPages ?? RECONCILE_MAX_PAGES
  // Stryker disable next-line StringLiteral: the message text only; the throw itself is asserted.
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new RangeError('pageSize must be >= 1')
  const roster = await loadRoster(db)
  const live = roster.versions
  const inputs = opportunityInputsVersion(roster.exclusions)
  let cursor = options.cursor ?? NIL_UUID
  let scanned = 0
  let stale = 0
  let enqueued = 0
  let failed = 0
  let skipped = 0
  let gaveUp = 0
  const gaveUpIds: string[] = []
  let pages = 0
  const now = options.now ?? Date.now
  const only =
    options.onlyIds === undefined
      ? sql``
      : sql`AND o.id IN (SELECT jsonb_array_elements_text(${JSON.stringify(options.onlyIds)}::jsonb)::uuid)`
  while (pages < maxPages) {
    const { rows } = await db.execute(
      sql`SELECT o.id, o.revision,
                 ((o.evaluated_revision IS DISTINCT FROM o.revision
                   OR o.evaluated_inputs_version IS DISTINCT FROM ${inputs})
                  AND o.availability IN ('OPEN', 'UNKNOWN')) AS unevaluated,
                 -- Backlog 350: an OPEN verdict whose posting expiry has since passed is unevaluated.
                 (o.evaluation_verdict = 'OPEN' AND o.evaluated_revision = o.revision
                  AND o.availability IN ('OPEN', 'UNKNOWN')
                  AND ${REPRESENTATIVE_EXPIRY_PASSED}) AS expiry_passed,
                 ((o.role_classifier_version IS DISTINCT FROM ${ROLE_CLASSIFIER_VERSION}
                   OR (o.evaluation_verdict = 'EXCLUDED'
                       AND o.role_status IS DISTINCT FROM 'PENDING'
                       AND o.role_status IS DISTINCT FROM 'UNCLEAR'
                       AND o.role_status IS DISTINCT FROM 'OUT_OF_SCOPE'
                       AND EXISTS (SELECT 1 FROM job_opportunity_matches r
                                    WHERE r.opportunity_id = o.id
                                      -- Silent mode: evidence of an unexpected shape is not an error.
                                      AND jsonb_path_exists(r.evidence,
                                            'strict $.reasons[*].code ? (@ == "ROLE_PENDING" || @ == "ROLE_UNCLEAR")',
                                            '{}', true))))
                  AND o.availability IN ('OPEN', 'UNKNOWN')) AS role_stale,
                 COALESCE(o.role_status, '') || '|' || COALESCE(o.role_classifier_version, '')
                   || '|' || array_to_string(o.technical_roles, ',') AS role_key,
                 COALESCE((SELECT jsonb_agg(jsonb_build_array(m.senior_id, m.senior_profile_version,
                                                              m.exclusion_version, m.rule_version))
                             FROM job_opportunity_matches m WHERE m.opportunity_id = o.id), '[]'::jsonb) AS matches,
                 COALESCE((SELECT jsonb_agg(jsonb_build_array(w.status::text, w.reason))
                             FROM job_dirty_work w
                            WHERE w.entity_kind = 'OPPORTUNITY' AND w.entity_id = o.id
                              AND w.target_version = o.revision), '[]'::jsonb) AS dirty
            FROM job_opportunities o
           -- A manual card is never match-evaluated (r5 Phase 6, SR-M-1).
           WHERE o.manual_team_id IS NULL AND o.id > ${cursor}::uuid ${only} ORDER BY o.id LIMIT ${pageSize}`,
    )
    pages += 1
    for (const row of rows) {
      scanned += 1
      let verdict: { reason: string | null; gaveUp: boolean } | null = null
      try {
        const matches = parseMatches(row['matches'])
        // Backlog 350: its own lineage, so a DONE evaluation at these inputs cannot swallow it.
        const expiryPassed = row['expiry_passed'] === true
        const unevaluated = row['unevaluated'] === true || expiryPassed
        const roleStale = row['role_stale'] === true
        if (unevaluated || roleStale || isStale(matches, live)) {
          const dirty = parseDirty(row['dirty'])
          const base = reconcileReason(
            live,
            matches,
            unevaluated ? (expiryPassed ? `${inputs}|EXPIRY_PASSED` : inputs) : null,
            roleStale ? String(row['role_key']) : null,
          )
          verdict = { reason: enqueueReason(dirty, base, now()), gaveUp: hasGivenUp(dirty, base) }
        }
      } catch {
        failed += 1
        continue
      }
      if (verdict === null) continue
      stale += 1
      const reason = verdict.reason
      if (reason === null) {
        skipped += 1
        if (verdict.gaveUp) {
          gaveUp += 1
          if (gaveUpIds.length < RECONCILE_GAVE_UP_IDS_MAX) gaveUpIds.push(String(row['id']))
        }
        continue
      }
      try {
        const { inserted } = await enqueueDirty(
          db,
          'OPPORTUNITY',
          String(row['id']),
          Number(row['revision']),
          reason,
        )
        if (inserted) enqueued += 1
      } catch (err) {
        // Input validation of this opportunity's own values; a database error is not a RangeError.
        if (!(err instanceof RangeError)) throw err
        failed += 1
      }
    }
    if (rows.length < pageSize)
      return { scanned, stale, enqueued, failed, skipped, gaveUp, gaveUpIds, pages, cursor: null }
    cursor = String((rows[rows.length - 1] as Record<string, unknown>)['id'])
  }
  return { scanned, stale, enqueued, failed, skipped, gaveUp, gaveUpIds, pages, cursor }
}
