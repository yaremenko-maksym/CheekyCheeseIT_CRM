/**
 * Reload holds (plan Task 0.6 contract). Module state, readable outside React: `client.tsx` defers
 * the service-worker reload while any hold is live. A dirty form, an upload (also while compressing
 * or between requests) or a mutation each take one; an axios write in flight is still covered by
 * `pendingWriteCount` there.
 */
export type ReloadHoldReason = 'dirty-form' | 'upload' | 'mutation'

// One symbol per hold; its description keeps the reason inspectable in a debugger.
const holds = new Set<symbol>()
const releasedListeners = new Set<() => void>()

/** Takes one hold; the returned release is idempotent. */
export function holdReload(reason: ReloadHoldReason): () => void {
  const hold = Symbol(reason)
  holds.add(hold)
  return () => {
    // Only the release that actually drops the last hold notifies: a repeated release is a no-op.
    if (holds.delete(hold) && holds.size === 0) {
      const snapshot = Array.from(releasedListeners)
      for (const cb of snapshot) {
        if (!releasedListeners.has(cb)) continue
        try {
          cb()
        } catch (error) {
          reportError(error)
        }
      }
    }
  }
}

export function isReloadHeld(): boolean {
  return holds.size > 0
}

/** Calls `cb` each time the last live hold is released; returns the unsubscribe. */
export function onReloadReleased(cb: () => void): () => void {
  releasedListeners.add(cb)
  return () => {
    releasedListeners.delete(cb)
  }
}
