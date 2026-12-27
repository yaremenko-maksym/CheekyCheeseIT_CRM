/**
 * Source-fetch-strategy U4 — the pure detectors (section 10's detector table).
 *
 * One function per row of the table. Each is pure over a `HealthSnapshot` (a source's 14-day
 * run window, newest first, plus its manifest facts) and returns the reasons it fires, or
 * `[]`. The pass assembles the snapshot from the database; nothing here touches it.
 *
 * All thresholds live in `HEALTH_THRESHOLDS` below — the one place section 10 says they live,
 * so they are tunable without a migration.
 *
 * `outcome` matters (CR-M-1): a FAILED or CANCELLED run is not an empty answer, is not a board
 * going quiet, and must not deflate the volume baseline. "Received volume" and "a clean empty
 * answer" are read from runs that actually fetched (`SUCCEEDED` / `PARTIAL`), never from failures.
 */
import { fingerprintAlgorithm } from '../providers/envelope-fingerprint'
import type { HealthReason, HealthSnapshot, RunFact } from './types'

/** The tunable thresholds (section 10, "confidence MED"). One module, no migration to change. */
export const HEALTH_THRESHOLDS = {
  /** Volume drop: 24 h `received` below this fraction of the same-weekday 14-day median. */
  volumeDropRatio: 0.3,
  /** …given at least this many distinct days of history. */
  volumeDropMinHistoryDays: 7,
  /** Silence: no new items for this multiple of the median gap between new items. */
  silenceGapMultiple: 4,
  /** Empty answer: `received = 0` (not a 304) on this many consecutive runs. */
  emptyResponseRuns: 2,
  /** Format drift: `invalid / received` above this fraction. */
  formatDriftInvalidRatio: 0.1,
  /** Slow / payload growth: duration or bytes over this multiple of the 14-day median. */
  slowdownGrowthMultiple: 3,
  /** Deadline: a policy deadline nearer than this is `DEADLINE_NEAR` (30 days). */
  deadlineNearMs: 30 * 24 * 60 * 60 * 1000,
  /**
   * Near-cap: a page at or above this fraction of the declared cap. 75% (sources payload headroom,
   * 2026-12-12): the only `PAYLOAD_GROWTH` that alerts an ADMIN (`alertStateOf`). Was 80%, shared
   * with the per-page log line (`NEAR_CAP_WARNING_RATIO`), which keeps 80%.
   */
  nearCapRatio: 0.75,
} as const

const DAY_MS = 24 * 60 * 60 * 1000

/** The median of a non-empty list, or null when there is nothing to take it of. Exported for test. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!
}

/** A run's duration, or null while it is unfinished. Exported for test. */
export function durationMs(run: RunFact): number | null {
  return run.endedAt === null ? null : run.endedAt.getTime() - run.startedAt.getTime()
}

/** Finished runs only, newest first — the base of every detector but the deadline one. Exported for test. */
export function answered(s: HealthSnapshot): RunFact[] {
  return s.runs.filter((r) => r.endedAt !== null)
}

/** Runs that actually fetched data: a clean or partial success. Failures never count as volume. Exported for test. */
export function fetched(runs: readonly RunFact[]): RunFact[] {
  return runs.filter((r) => r.outcome === 'SUCCEEDED' || r.outcome === 'PARTIAL')
}

/** A clean complete fetch — the only run that can be a genuine "empty answer". */
function isSuccess(run: RunFact): boolean {
  return run.outcome === 'SUCCEEDED'
}

/** A `304 Not Modified` run: a clean no-change answer, never an empty one (AC 4). */
export function isNotModified(run: RunFact): boolean {
  return run.lastHttpStatus === 304
}

/**
 * `received` per 24-hour window counted back from `now`, keyed by its age in days (0 = the last
 * 24 h). Never a calendar day: the last 24 h of an early Monday are a Sunday, so they are compared
 * with the same hours a week ago, not with a whole Monday.
 */
export function receivedPerDay(runs: readonly RunFact[], now: Date): Map<number, number> {
  const perDay = new Map<number, number>()
  for (const run of runs) {
    const day = Math.floor((now.getTime() - run.startedAt.getTime()) / DAY_MS)
    perDay.set(day, (perDay.get(day) ?? 0) + run.received)
  }
  return perDay
}

/** The median of the windows whole weeks before the last 24 h, or null without one. */
export function sameWeekdayBaseline(perDay: ReadonlyMap<number, number>): number | null {
  return median(
    [...perDay].filter(([day]) => day > 0 && day % 7 === 0).map(([, received]) => received),
  )
}

/**
 * Volume drop — `received` over 24 h below 30% of the 14-day median for the same weekday,
 * given at least 7 distinct days of history. Only fetched runs count: a failed run brings back
 * nothing and must not deflate the baseline (CR-M-1).
 */
export function detectVolumeDrop(s: HealthSnapshot): readonly HealthReason[] {
  const allRuns = fetched(answered(s))
  // U6b: a 304 read nothing because nothing changed. It is no volume, and must not drag the baseline.
  const runs = allRuns.filter((r) => !isNotModified(r))
  const perDay = receivedPerDay(runs, s.now)
  if (perDay.size < HEALTH_THRESHOLDS.volumeDropMinHistoryDays) return []

  const baseline = sameWeekdayBaseline(perDay)
  // Stryker disable next-line ConditionalExpression: only the "never return" direction is equivalent — a null baseline then reaches `received24h < 0.3 * null` which is `< 0`, false for a non-negative sum, so it yields [] anyway (the guard is a type-checker narrowing). The `===`→`!==` EqualityOperator and the 30% comparison stay live and are pinned by the no-baseline and 29/30 tests.
  if (baseline === null) return []

  const recent = allRuns.filter((r) => s.now.getTime() - r.startedAt.getTime() < DAY_MS)
  // A window that only heard "not modified" is an unchanged source, not a quiet one.
  if (recent.length > 0 && recent.every(isNotModified)) return []
  const received24h = recent.reduce((sum, r) => sum + r.received, 0)
  return received24h < HEALTH_THRESHOLDS.volumeDropRatio * baseline ? ['VOLUME_DROP'] : []
}

/**
 * Silence — no `created` for 4× the source's median gap between new items, while `received`
 * is still above 0 (the feed answers, but nothing in it is new).
 */
export function detectSilence(s: HealthSnapshot): readonly HealthReason[] {
  const runs = answered(s)
  const withCreated = runs.filter((r) => r.created > 0)
  // Stryker disable next-line ConditionalExpression: with fewer than two new-item runs the gap list below is empty and the `medianGap <= 0` guard returns [] regardless, so skipping this early return changes nothing; it is kept because `withCreated[0]` later assumes a run. The `< 2` boundary is pinned by the one-run and two-run tests.
  if (withCreated.length < 2) return []
  // newest first; the gap between each consecutive pair of new-item runs.
  const gaps = withCreated
    .slice(1)
    .map((r, i) => withCreated[i]!.startedAt.getTime() - r.startedAt.getTime())
  // `withCreated.length >= 2` guarantees at least one gap, so the median is a number.
  const medianGap = median(gaps)!
  if (medianGap <= 0) return []
  const sinceLastNew = s.now.getTime() - withCreated[0]!.startedAt.getTime()
  const stillReceiving = fetched(runs).some((r) => r.received > 0)
  return sinceLastNew > HEALTH_THRESHOLDS.silenceGapMultiple * medianGap && stillReceiving
    ? ['NO_NEW_ITEMS']
    : []
}

/**
 * Empty answer — a clean fetch (`SUCCEEDED`) that returned `received = 0` (not a 304) on the two
 * most recent such runs, of a source whose 14-day median is above 0. A FAILED run is not an empty
 * answer, so only successes are read (CR-M-1); a 304 is filtered out (AC 4).
 */
export function detectEmptyResponse(s: HealthSnapshot): readonly HealthReason[] {
  const base = answered(s).filter((r) => isSuccess(r) && !isNotModified(r))
  // Stryker disable next-line ConditionalExpression,EqualityOperator: EMPTY_RESPONSE needs a 14-day median above 0, i.e. at least one non-empty success beyond the two empties, so firing always has base.length >= 3 — this length-2 boundary never decides. It bounds `.slice(0, 2)` meaningfully.
  if (base.length < HEALTH_THRESHOLDS.emptyResponseRuns) return []
  const recentAllEmpty = base
    .slice(0, HEALTH_THRESHOLDS.emptyResponseRuns)
    .every((r) => r.received === 0)
  // `base` is non-empty here (the guard above), so the median is a number.
  const baseline = median(base.map((r) => r.received))!
  return recentAllEmpty && baseline > 0 ? ['EMPTY_RESPONSE'] : []
}

/**
 * Format drift — an ending `PARSE_DRIFT`, `invalid / received` above 10%, or a changed
 * `envelope_fingerprint` between the two most recent runs that carried one made by the SAME
 * algorithm as the latest (`fingerprintAlgorithm`): the first top-level JSON fingerprint after the
 * legacy every-depth ones (and an XML fingerprint is never compared with a JSON one) is not a change,
 * so a deploy raises no burst. Read off the latest
 * answered run (a failed parse is itself drift, so no outcome filter here).
 */
export function detectFormatDrift(s: HealthSnapshot): readonly HealthReason[] {
  const runs = answered(s)
  const latest = runs[0]
  if (latest === undefined) return []
  const parseDrift = latest.errorCode === 'PARSE_DRIFT'
  const invalidUp =
    latest.received > 0 &&
    latest.invalid / latest.received > HEALTH_THRESHOLDS.formatDriftInvalidRatio
  const stored = runs.flatMap((r) =>
    r.envelopeFingerprint === null ? [] : [r.envelopeFingerprint],
  )
  const algorithm = stored[0] === undefined ? undefined : fingerprintAlgorithm(stored[0])
  const fingerprints = stored.filter((f) => fingerprintAlgorithm(f) === algorithm)
  const fingerprintChanged = fingerprints.length >= 2 && fingerprints[0] !== fingerprints[1]
  return parseDrift || invalidUp || fingerprintChanged ? ['SCHEMA_DRIFT'] : []
}

/**
 * Access change — the latest answered status is 401 / 403 / 451 (`ACCESS_CHANGED`) or 429
 * (`THROTTLED`; a 429 also pauses the host elsewhere).
 */
export function detectAccessChange(s: HealthSnapshot): readonly HealthReason[] {
  const latest = answered(s).find((r) => r.lastHttpStatus !== null)
  const status = latest?.lastHttpStatus
  if (status === 401 || status === 403 || status === 451) return ['ACCESS_CHANGED']
  if (status === 429) return ['THROTTLED']
  return []
}

/**
 * A run's average page, `bytes_read / request_count` (`bytes_read` is a run TOTAL). No request
 * (null / 0) or no bytes read counts as an average of 0, which never reaches a cap.
 * shortcut: average page, upgrade with a max_page_bytes column (backlog). Never a false positive
 * (an average is at most the largest page), but one large page among small ones is missed here;
 * the per-page `logger.warn` in `collectPages` is the exact signal.
 */
export function avgPageBytes(run: RunFact): number {
  return run.requestCount ? (run.bytesRead ?? 0) / run.requestCount : 0
}

/**
 * Is the latest answered run near its declared PER-PAGE cap: average page (`bytes_read /
 * request_count`) >= `nearCapRatio` of `declaredCapBytes`. For a one-request source (GermanTechJobs)
 * the average page is the run's `bytes_read`. `false` without a declared cap or a non-304 run. The pass
 * passes it to `alertStateOf` as `StateRef.nearCap`: only near-cap growth alerts.
 */
export function isNearCap(s: HealthSnapshot): boolean {
  // A 304 carries 0 bytes: reading it would flip the state on every 200 -> 304 -> 200 cycle and
  // re-alert, so the latest real answer decides (as the other detectors skip a 304).
  const latest = answered(s).find((r) => !isNotModified(r))
  return (
    latest !== undefined &&
    s.declaredCapBytes != null &&
    avgPageBytes(latest) >= HEALTH_THRESHOLDS.nearCapRatio * s.declaredCapBytes
  )
}

/**
 * Slowdown and payload growth — the latest run's duration (`SLOW`) or `bytes_read`
 * (`PAYLOAD_GROWTH`) over 3× the 14-day median, or the latest run near its declared PER-PAGE cap
 * (`isNearCap`, 75%). `bytes_read` is a run TOTAL, so it is never compared with a page cap. Growth
 * over the median alone is recorded but does not alert (`alertStateOf`).
 */
export function detectSlowdownGrowth(s: HealthSnapshot): readonly HealthReason[] {
  const runs = answered(s)
  const latest = runs[0]
  // Stryker disable next-line ConditionalExpression: equivalent — with no runs the medians below are null, both baseline checks are false, and `latest` is only read when a median exists, so the function returns [] whether this early return runs or not. It is a type-checker narrowing for `latest`.
  if (latest === undefined) return []
  const reasons: HealthReason[] = []
  const dur = (r: RunFact): number => r.endedAt!.getTime() - r.startedAt.getTime()

  // A 304 answers in milliseconds: it is neither the baseline for a full answer nor SLOW itself.
  const medianDuration = median(
    runs
      .filter((r) => !isNotModified(r))
      .map(dur)
      .filter((d) => d > 0),
  )
  if (
    !isNotModified(latest) &&
    // Stryker disable next-line ConditionalExpression: redundant guard — a null median means no run had a positive duration, so dur(latest) <= 0 and the threshold check below is already false. Verified: mutating `medianDuration !== null` to `true` passes all 77 health tests. (The `=> false` direction stays killed by the SLOW-fires test; Stryker cannot scope a single direction, so this inherently covers the true/false pair.)
    medianDuration !== null &&
    dur(latest) > HEALTH_THRESHOLDS.slowdownGrowthMultiple * medianDuration
  ) {
    reasons.push('SLOW')
  }

  // Stryker disable next-line ConditionalExpression: the `b !== null` guard is redundant with `> 0` (a null is never `> 0`) and exists only to narrow the type to `number`; forcing it true keeps the same set. Verified: mutating `b !== null` to `true` passes all 77 health tests. This directive also covers the ConditionalExpression form of `> 0`, whose positivity stays pinned by the live EqualityOperator mutant and the zero-byte-runs test.
  const positiveBytes = runs.map((r) => r.bytesRead).filter((b): b is number => b !== null && b > 0)
  const medianBytes = median(positiveBytes)
  const medianOver =
    // Stryker disable next-line ConditionalExpression,LogicalOperator: redundant guard — a null median means no positive byte reading anywhere (latest included), so the threshold check is already false; and swapping this first `&&` for `||` cannot differ, because `medianBytes !== null` and `latest.bytesRead !== null` are never true-apart when the threshold is reachable (a positive latest.bytesRead is itself in the median). Verified: mutating to `true` and to `(medianBytes !== null || latest.bytesRead !== null) && …` both pass all 77 health tests.
    medianBytes !== null &&
    // Stryker disable next-line ConditionalExpression: redundant — when medianBytes is non-null but latest.bytesRead is null, the threshold check is already false (`null > positive` is false). Verified: mutating `latest.bytesRead !== null` to `true` passes all 77 health tests. The second `&&` (LogicalOperator) is left live — it is observable and killed.
    latest.bytesRead !== null &&
    latest.bytesRead > HEALTH_THRESHOLDS.slowdownGrowthMultiple * medianBytes
  if (medianOver || isNearCap(s)) {
    reasons.push('PAYLOAD_GROWTH')
  }
  return reasons
}

/**
 * Stale answer — the freshest `newest_item_published_at` we have seen is older than the
 * provider's own delay allows.
 */
export function detectStaleFeed(s: HealthSnapshot): readonly HealthReason[] {
  if (s.freshnessMaxAgeMs === null) return []
  const seen = answered(s)
    .map((r) => r.newestItemPublishedAt)
    .filter((d): d is Date => d !== null)
  if (seen.length === 0) return []
  // The freshest item across every run — `Math.max` over the instants, so there is no comparison
  // operator to leave half-tested (`seen` is non-empty).
  const newest = Math.max(...seen.map((d) => d.getTime()))
  return s.now.getTime() - newest > s.freshnessMaxAgeMs ? ['STALE_FEED'] : []
}

/**
 * Board gone — an employer board answers 404, or a clean fetch returns zero jobs, now, after
 * having had some. A FAILED latest run (a transient error) is not a board going quiet (CR-M-1).
 *
 * Backlog 342b: a latest run that ended `UPSTREAM_GONE` (its list answered 410) is the source gone
 * by the provider's own word. It fires for ANY source and with no history, because due selection
 * skips that source until an ADMIN reset, and a skipped source must not be invisible in health.
 */
export function detectBoardGone(s: HealthSnapshot): readonly HealthReason[] {
  const runs = answered(s)
  const latest = runs[0]
  if (latest === undefined) return []
  if (latest.errorCode === 'UPSTREAM_GONE') return ['BOARD_GONE']
  if (!s.isEmployerBoard) return []
  const goneNow =
    latest.lastHttpStatus === 404 ||
    (isSuccess(latest) && !isNotModified(latest) && latest.received === 0)
  const hadSome = fetched(runs.slice(1)).some((r) => r.received > 0)
  return goneNow && hadSome ? ['BOARD_GONE'] : []
}

/**
 * Deadline — a policy deadline less than 30 days away (but not yet passed; a passed deadline
 * is a BLOCKED cause the pass computes, not a detector reason).
 */
export function detectDeadlineNear(s: HealthSnapshot): readonly HealthReason[] {
  if (s.policyDeadline === null) return []
  const remaining = s.policyDeadline.getTime() - s.now.getTime()
  return remaining > 0 && remaining < HEALTH_THRESHOLDS.deadlineNearMs ? ['DEADLINE_NEAR'] : []
}

/** Every detector of section 10, in table order. */
const DETECTORS: readonly ((s: HealthSnapshot) => readonly HealthReason[])[] = [
  detectVolumeDrop,
  detectSilence,
  detectEmptyResponse,
  detectFormatDrift,
  detectAccessChange,
  detectSlowdownGrowth,
  detectStaleFeed,
  detectBoardGone,
  detectDeadlineNear,
]

/** Run every detector over the snapshot and return the distinct reasons that fired. */
export function runDetectors(s: HealthSnapshot): HealthReason[] {
  const fired = new Set<HealthReason>()
  for (const detector of DETECTORS) for (const reason of detector(s)) fired.add(reason)
  return [...fired]
}
