/**
 * Explicit reload holds. A long client job (an upload that is still compressing, a queue between
 * requests) holds the deferred service-worker reload in `client.tsx`; an axios write in flight
 * already does through `pendingWriteCount`, which cannot see work before or between requests.
 */
let holds = 0

/** Takes one hold; the returned release is idempotent. */
export function holdReload(): () => void {
  holds++
  let released = false
  return () => {
    if (released) return
    released = true
    holds--
  }
}

export function isReloadHeld(): boolean {
  return holds > 0
}
