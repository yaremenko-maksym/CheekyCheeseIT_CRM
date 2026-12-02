/**
 * telemetry/use-main-thread-stall — reports main-thread stalls (gap between
 * heartbeats >= `STALL_THRESHOLD_MS`) as `main_thread_stall` events. The
 * baseline is reset while the page is hidden, on `pageshow` and on Page
 * Lifecycle `freeze` / `resume`, so a backgrounded, frozen or bfcache-restored
 * tab never reports its sleep as a stall. At most `MAX_STALL_REPORTS` per mount
 * (the provider mounts once per page load), so a janking tab cannot flood
 * `telemetry_events` or eat the telemetry rate limit.
 */
import { useEffect } from 'react'
import { isTelemetryEnabled } from './config'
import { trackMainThreadStall } from './events'
import { createStallDetector, HEARTBEAT_INTERVAL_MS } from './main-thread-stall'
import { safeCall } from './safe-call'

export const MAX_STALL_REPORTS = 20

// Stryker disable next-line ArrayDeclaration: a constant non-empty deps array never changes either, so mount-once behaviour is identical
const NO_DEPS: readonly unknown[] = []

export function useMainThreadStall(): void {
  useEffect(() => {
    if (!isTelemetryEnabled()) return

    const detector = createStallDetector()
    let reported = 0
    // Stryker disable next-line StringLiteral: log tag only; detector.reset never throws, so the label is never read
    const reset = () => safeCall(detector.reset, 'use-main-thread-stall:reset')
    const onTick = () => {
      safeCall(() => {
        if (document.visibilityState === 'hidden') {
          detector.reset()
          return
        }
        const gapMs = detector.tick(performance.now())
        if (gapMs === null) return
        // Count and cap before tracking: a throwing tracker must not keep the cap from engaging.
        reported += 1
        if (reported >= MAX_STALL_REPORTS) clearInterval(timer)
        trackMainThreadStall(gapMs)
      }, 'use-main-thread-stall:tick')
    }

    let timer: ReturnType<typeof setInterval> | undefined
    safeCall(() => {
      timer = setInterval(onTick, HEARTBEAT_INTERVAL_MS)
      document.addEventListener('visibilitychange', reset)
      window.addEventListener('pageshow', reset)
      document.addEventListener('freeze', reset)
      document.addEventListener('resume', reset)
    }, 'use-main-thread-stall:setup')

    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', reset)
      window.removeEventListener('pageshow', reset)
      document.removeEventListener('freeze', reset)
      document.removeEventListener('resume', reset)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- NO_DEPS is a module constant: the effect is mount-only by design
  }, NO_DEPS)
}
