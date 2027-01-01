/** The pauses every page-reading provider keeps between two requests to one site. */

/** The politeness floor between two requests to one origin, whatever robots.txt says. */
export const MIN_HOST_GAP_MS = 3_000

/** The gap one origin is owed: the 3 s floor, or a larger Crawl-delay (seconds) when one is set. */
export function hostGapMs(crawlDelaySeconds: number | null): number {
  return Math.max(MIN_HOST_GAP_MS, (crawlDelaySeconds ?? 0) * 1_000)
}

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>

export const realSleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal === undefined) {
      setTimeout(resolve, ms)
      return
    }
    signal.throwIfAborted()
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    // The listener goes when the wait ends: one run signal outlives many waits.
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort)
  })
