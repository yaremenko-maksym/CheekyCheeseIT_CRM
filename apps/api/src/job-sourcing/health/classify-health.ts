/**
 * Source-fetch-strategy U4 — the state classifier (section 10's precedence table).
 *
 * Pure. The detectors (`detectors.ts`) produce the reasons; this turns the reasons plus a few
 * source facts into the single `{ state, reasonCode }` the pass compares against the latest
 * event. `SCHEMA_DRIFT` is a reason within `DEGRADED`, never its own state.
 */
import type { HealthReason, HealthStateFacts, HealthVerdict } from './types'

/**
 * Which reasons point at which state, in the order the reason is reported when several of a
 * group fired. `ACCESS_CHANGED` enriches a `FAILING`/`CAPPED` state (a 401/403/451 run fails),
 * so it is not in a state group of its own.
 */
const EMPTY_REASONS: readonly HealthReason[] = ['EMPTY_RESPONSE', 'BOARD_GONE']
const DEGRADED_REASONS: readonly HealthReason[] = [
  // The alerting DEGRADED reasons come first (health-alert-policy.ts DEGRADED_ALERT_REASONS):
  // SCHEMA_DRIFT (section 11), then PAYLOAD_GROWTH (sources-10). A slow or throttled run that is
  // also near the byte cap must report PAYLOAD_GROWTH, or the alert is lost.
  'SCHEMA_DRIFT',
  'PAYLOAD_GROWTH',
  'THROTTLED',
  'SLOW',
  'VOLUME_DROP',
  'DEADLINE_NEAR',
]
/**
 * The reasons that enrich a failing (`FAILING` / `CAPPED`) state, in report order. `BOARD_GONE`
 * (backlog 342b) is here because a list 410 FAILS its run: without it a gone source would read as an
 * anonymous failure while due selection has stopped scheduling it.
 */
const FAILURE_REASONS: readonly HealthReason[] = ['ACCESS_CHANGED', 'BOARD_GONE']
const SILENT_REASONS: readonly HealthReason[] = ['NO_NEW_ITEMS', 'STALE_FEED']

/**
 * The state of a source and the dominant reason for it, by the precedence of section 10:
 * `BLOCKED > CAPPED > PAUSED > FAILING > EMPTY > DEGRADED > SILENT > HEALTHY`.
 */
export function classifyHealth(facts: HealthStateFacts): HealthVerdict {
  const firstOf = (group: readonly HealthReason[]): HealthReason | null =>
    group.find((reason) => facts.reasons.includes(reason)) ?? null

  // A source is BLOCKED when its admin state is not ACTIVE, or when a policy / passed deadline /
  // missing evidence blocks it. No detector reason carries this; the reason stays null.
  if (facts.adminState !== 'ACTIVE' || facts.blocked) {
    return { state: 'BLOCKED', reasonCode: null }
  }
  if (facts.atFailureCap) {
    return { state: 'CAPPED', reasonCode: firstOf(FAILURE_REASONS) }
  }
  if (facts.hostPaused) {
    return { state: 'PAUSED', reasonCode: firstOf(['THROTTLED']) }
  }
  if (facts.consecutiveFailures > 0) {
    return { state: 'FAILING', reasonCode: firstOf(FAILURE_REASONS) }
  }
  const empty = firstOf(EMPTY_REASONS)
  if (empty) return { state: 'EMPTY', reasonCode: empty }
  const degraded = firstOf(DEGRADED_REASONS)
  if (degraded) return { state: 'DEGRADED', reasonCode: degraded }
  const silent = firstOf(SILENT_REASONS)
  if (silent) return { state: 'SILENT', reasonCode: silent }
  return { state: 'HEALTHY', reasonCode: null }
}
