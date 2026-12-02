/**
 * telemetry/main-thread-stall — pure detector for main-thread stalls.
 *
 * A heartbeat timer calls `tick(now)` every `HEARTBEAT_INTERVAL_MS`. When the
 * main thread is blocked, the timer fires late; a gap between two ticks of at
 * least `STALL_THRESHOLD_MS` is a stall. `reset()` drops the baseline so time
 * spent hidden / frozen (background tab, bfcache) is never counted as a stall.
 * Kept free of timers and DOM so it is unit-testable with an injected clock —
 * `use-main-thread-stall.ts` is the DOM wiring.
 */

export const HEARTBEAT_INTERVAL_MS = 250
export const STALL_THRESHOLD_MS = 1000

export interface StallDetector {
  /** Returns the rounded gap in ms when it reaches the threshold, else `null`. */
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
      const gapMs = Math.round(nowMs - prevMs)
      return gapMs >= thresholdMs ? gapMs : null
    },
    reset() {
      lastMs = null
    },
  }
}
