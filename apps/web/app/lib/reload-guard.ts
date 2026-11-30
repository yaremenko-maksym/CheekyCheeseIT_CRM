/**
 * Reload holds (plan Task 0.6 contract). Module state, readable outside React: `client.tsx` defers
 * the service-worker reload while any hold is live. A dirty form, an upload (also while compressing
 * or between requests) or a mutation each take one; an axios write in flight is still covered by
 * `pendingWriteCount` there.
 */
export type ReloadHoldReason = 'dirty-form' | 'upload' | 'mutation'

// One symbol per hold; its description keeps the reason inspectable in a debugger.
const holds = new Set<symbol>()

/** Takes one hold; the returned release is idempotent. */
export function holdReload(reason: ReloadHoldReason): () => void {
  const hold = Symbol(reason)
  holds.add(hold)
  return () => {
    holds.delete(hold)
  }
}

export function isReloadHeld(): boolean {
  return holds.size > 0
}
