/**
 * telemetry/use-main-thread-stall — reports main-thread stalls (gap between
 * heartbeats >= `STALL_THRESHOLD_MS`) as `main_thread_stall` events. The
 * baseline is reset while the page is hidden and on `pageshow`, so a
 * backgrounded or bfcache-restored tab never reports its sleep as a stall.
 */
import { useEffect } from 'react'
import { isTelemetryEnabled } from './config'
import { trackMainThreadStall } from './events'
import { createStallDetector, HEARTBEAT_INTERVAL_MS } from './main-thread-stall'
import { safeCall } from './safe-call'

export function useMainThreadStall(): void {
  useEffect(() => {
    if (!isTelemetryEnabled()) return

    const detector = createStallDetector()
    const reset = () => safeCall(detector.reset, 'use-main-thread-stall:reset')
    const onTick = () => {
      safeCall(() => {
        if (document.visibilityState === 'hidden') {
          detector.reset()
          return
        }
        const gapMs = detector.tick(performance.now())
        if (gapMs !== null) trackMainThreadStall(gapMs)
      }, 'use-main-thread-stall:tick')
    }

    let timer: ReturnType<typeof setInterval> | undefined
    safeCall(() => {
      timer = setInterval(onTick, HEARTBEAT_INTERVAL_MS)
      document.addEventListener('visibilitychange', reset)
      window.addEventListener('pageshow', reset)
    }, 'use-main-thread-stall:setup')

    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', reset)
      window.removeEventListener('pageshow', reset)
    }
  }, [])
}
