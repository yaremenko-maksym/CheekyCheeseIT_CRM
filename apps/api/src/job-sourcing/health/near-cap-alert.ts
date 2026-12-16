import type { LedgerCatalogEntry } from '../ownership/ledger-catalog'
import { answered, isNearCap, isNotModified } from './detectors'
import type { HealthSnapshot } from './types'

/**
 * One cadence of a source, in ms: the longest gap its fetch profile allows between two routine runs
 * (the interval, the off-window interval, the provider floor). `null` for an entry the catalog does
 * not hold or a source with no profile: no cadence is known, so no run is judged stale by it.
 */
export function cadenceMsOf(
  entry: Pick<LedgerCatalogEntry, 'fetchProfile' | 'floorHours'> | undefined,
): number | null {
  const profile = entry?.fetchProfile
  if (profile == null) return null
  const minutes = Math.max(
    profile.intervalMinutes,
    profile.offIntervalMinutes ?? 0,
    entry!.floorHours * 60,
  )
  return minutes * 60_000
}

/**
 * The near-cap fact the ADMIN alert reads (`StateRef.nearCap`): `isNearCap`, but only while the run
 * it reads is no older than one cadence (#1638). After a long 304 streak the newest non-304 run can
 * be days old; its size says nothing about the source today, so it no longer raises an alert.
 */
export function isAlertingNearCap(s: HealthSnapshot, cadenceMs: number | null): boolean {
  if (!isNearCap(s)) return false
  if (cadenceMs === null) return true
  // isNearCap was true, so a non-304 answered run exists; it is the same one isNearCap read.
  const latest = answered(s).find((r) => !isNotModified(r))!
  return s.now.getTime() - latest.startedAt.getTime() <= cadenceMs
}
