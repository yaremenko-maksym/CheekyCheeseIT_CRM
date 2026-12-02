/**
 * telemetry/main-thread-stall — pure detector for main-thread stalls.
 *
 * A heartbeat timer calls `tick(now)` every `HEARTBEAT_INTERVAL_MS`. When the
 * main thread is blocked, the timer fires late; a gap between two ticks of at
 * least `STALL_THRESHOLD_MS` is a stall. `reset()` drops the baseline so time
 * spent hidden / frozen (background tab, bfcache) is never counted as a stall.
 * A gap above `MAX_STALL_MS` is dropped too: no real jank lasts a minute, but
 * a sleeping laptop, a devtools pause or a suspended iOS picker does.
 * Kept free of timers and DOM so it is unit-testable with an injected clock —
 * `use-main-thread-stall.ts` is the DOM wiring.
 */

export const HEARTBEAT_INTERVAL_MS = 250
export const STALL_THRESHOLD_MS = 1000
export const MAX_STALL_MS = 60_000

export interface StallDetector {
  /** Returns the rounded gap in ms when it is within [threshold, MAX_STALL_MS], else `null`. */
  tick(nowMs: number): number | null
  reset(): void
}

export function createStallDetector(thresholdMs: number = STALL_THRESHOLD_MS): StallDetector {
  let lastMs: number | null = null
  return {
    tick(nowMs) {
      const prevMs = lastMs
      lastMs = nowMs
      if (prevMs === null) return null
      // Compare the raw gap; round only the reported value (999.6 ms is not a stall).
      const gapMs = nowMs - prevMs
      return gapMs >= thresholdMs && gapMs <= MAX_STALL_MS ? Math.round(gapMs) : null
    },
    reset() {
      lastMs = null
    },
  }
}
