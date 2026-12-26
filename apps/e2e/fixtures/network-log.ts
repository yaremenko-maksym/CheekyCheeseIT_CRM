/**
 * Network discipline probe for E2E (redesign v2 spec §4.6): records the API
 * calls a page makes and reports duplicates, waterfall depth and bytes.
 *
 *   const log = recordNetwork(page)
 *   await page.goto('/projects')
 *   await expect(page.getByTestId('projects-root')).toBeVisible()
 *   expectNoDuplicates(await log.stop())
 *
 * Only API calls count: a request whose URL path starts with `/api/`.
 * Two calls are the same when METHOD + URL (query parameters sorted) match,
 * so `?b=2&a=1` and `?a=1&b=2` are one key. Works in every browser project.
 */
import { expect, type Page, type Request } from '@playwright/test'

export interface NetworkSummary {
  requests: number
  /** METHOD + URL of every call, in the order they were made. */
  calls: string[]
  duplicates: { key: string; count: number }[]
  waterfallDepth: number
  bytes: number
  /** Calls whose response end time the browser did not report: they cannot start a chain, so `waterfallDepth` may undercount when this is > 0. */
  untimed: number
}

function keyOf(request: Request): string {
  const url = new URL(request.url())
  url.searchParams.sort()
  url.hash = ''
  return `${request.method()} ${url.toString()}`
}

/**
 * Computes the waterfall depth in O(n log n) using a sweep-line algorithm:
 * depth of a call = 1 + the deepest call whose response ended before (or at) it started.
 * Calls without a response end time (untimed) cannot start/continue a chain.
 */
export function computeWaterfallDepth(
  requests: { start: number; end?: number | undefined }[],
): number {
  if (requests.length === 0) return 0

  // Preserve original relative order as tie-breaker for identical start times
  const byStart = requests
    .map((r, origIndex) => ({
      start: r.start,
      end: r.end,
      origIndex,
      byStartIndex: 0,
      depth: 0,
    }))
    .sort((a, b) => a.start - b.start || a.origIndex - b.origIndex)

  byStart.forEach((r, i) => {
    r.byStartIndex = i
  })

  // Only calls with a defined response end time can be parents of subsequent calls
  const timed = byStart.filter((r): r is typeof r & { end: number } => r.end !== undefined)
  const byEnd = [...timed].sort((a, b) => a.end - b.end || a.byStartIndex - b.byStartIndex)

  let p = 0
  let maxCompletedDepth = 0
  let maxDepth = 0

  for (const r of byStart) {
    while (
      p < byEnd.length &&
      (byEnd[p]!.end < r.start ||
        (byEnd[p]!.end === r.start && byEnd[p]!.byStartIndex < r.byStartIndex))
    ) {
      if (byEnd[p]!.depth > maxCompletedDepth) {
        maxCompletedDepth = byEnd[p]!.depth
      }
      p++
    }

    const currentDepth = maxCompletedDepth + 1
    r.depth = currentDepth
    if (currentDepth > maxDepth) {
      maxDepth = currentDepth
    }
  }

  return maxDepth
}

/**
 * Start and end of each call on one clock, the page's own. `request.timing()` cannot
 * order two calls: in Chromium its end is late by the time the request waited before the
 * network took it, and each request has its own wall-clock base, so a call made right
 * after another one's response could look parallel to it.
 */
async function callSpans(
  page: Page,
  requests: Request[],
): Promise<{ start: number; end?: number | undefined }[]> {
  const urls = requests.filter((r) => r.redirectedFrom() === null).map((r) => r.url())
  const spans = await page.evaluate((recorded) => {
    const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
    const names = entries.map((e) => e.name)
    // Newest first: an equal call made before the recording started stays unmatched.
    return recorded
      .reverse()
      .map((url) => {
        const i = names.lastIndexOf(url)
        if (i === -1) return null
        names[i] = ''
        return { start: entries[i]!.startTime, end: entries[i]!.responseEnd }
      })
      .reverse()
  }, urls)
  return spans.map((span) => span ?? { start: 0 })
}

/**
 * Starts recording API calls on `page`. Call `stop()` only once the UI has
 * settled (assert the final state first): it makes one page round-trip so
 * pending `request` events arrive, detaches the listener, waits for every
 * recorded call to finish (a call that never ends hangs the test until its
 * timeout — do not use around long-polling) and summarises.
 * `bytes` is the decoded response body size (a redirect counts 0; the call it
 * leads to is recorded on its own); `waterfallDepth` is the longest chain of
 * calls where each one started after the previous one's response ended. It is
 * read from the Resource Timing of the document open at `stop()`: a redirected
 * call is one call there, and a call of an earlier document counts as `untimed`.
 */
export function recordNetwork(page: Page): { stop(): Promise<NetworkSummary> } {
  const requests: Request[] = []
  const onRequest = (request: Request): void => {
    if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request)
  }
  page.on('request', onRequest)
  // The default buffer keeps 250 entries; a dev-server page loads more modules than that.
  const buffer = page.addInitScript(() => performance.setResourceTimingBufferSize(10_000))

  return {
    async stop(): Promise<NetworkSummary> {
      await buffer
      await page.evaluate(() => 0) // flush `request` events still on the wire
      page.off('request', onRequest)

      const done = await Promise.all(
        requests.map(async (request) => {
          const response = await request.response()
          const failed = response === null || (await response.finished()) !== null
          return {
            key: keyOf(request),
            // 3xx has no body: `body()` throws "unavailable for redirect responses".
            bytes:
              failed || (response.status() >= 300 && response.status() < 400)
                ? 0
                : (await response.body()).length, // any other body error fails loudly
          }
        }),
      )

      const spans = await callSpans(page, requests)

      const counts = new Map<string, number>()
      for (const d of done) counts.set(d.key, (counts.get(d.key) ?? 0) + 1)
      const duplicates = [...counts]
        .filter(([, count]) => count > 1)
        .map(([key, count]) => ({ key, count }))

      return {
        requests: done.length,
        calls: done.map((d) => d.key),
        duplicates,
        waterfallDepth: computeWaterfallDepth(spans),
        bytes: done.reduce((sum, d) => sum + d.bytes, 0),
        untimed: spans.filter((s) => s.end === undefined).length,
      }
    },
  }
}

/** Fails the test when any API call was made more than once. */
export function expectNoDuplicates(s: NetworkSummary): void {
  expect(s.duplicates, 'duplicate API requests (METHOD + URL with sorted query)').toEqual([])
}

/** Fails the test when any API call was made, and names each one. */
export function expectNoRequests(s: NetworkSummary): void {
  expect(s.calls, 'API requests (METHOD + URL)').toEqual([])
}
