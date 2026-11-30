import { onReloadReleased } from './reload-guard'

/**
 * Deferred page reload on Service Worker change (controllerchange).
 *
 * After a redeploy VitePWA (autoUpdate + skipWaiting + clientsClaim) activates
 * the new SW in the background, but an open tab keeps running the old bundle from
 * memory. This module holds the pure reload-decision function, exported for unit
 * testing separately from the DOM glue in client.tsx.
 *
 * The reload is deferred while the tab is visible: ~6 deploys a day plus a stale
 * precache shell caused a reload 2-3 s after opening and mid-use on phones.
 * The reload runs once the tab goes to the background (visibilityState === 'hidden').
 */

export interface SWReloadOptions {
  /** true if an active controller already existed when the page loaded. */
  hadControllerAtLoad: boolean
  /** true if a reload has already been initiated (guards against double fire). */
  alreadyReloading: boolean
  /** true if the tab is currently visible; a reload must not interrupt use. */
  pageVisible: boolean
  /**
   * true while the user is busy: a reload hold (dirty form, upload, mutation),
   * a mutation or a write request in flight, or an open dialog. The iOS photo
   * picker / camera hides the page; reloading then would wipe the form the
   * user is filling (task-ios-file-input-freeze).
   */
  busy: boolean
  /** true when called from a resolved router navigation: a safe point even while visible. */
  navigating: boolean
}

/**
 * Decides whether the page may be reloaded now (after `controllerchange`).
 *
 * Rules:
 *   - No controller at page start: this is the first SW install (not an update),
 *     no reload needed.
 *   - A reload is already in progress: do not duplicate it.
 *   - The user is busy: defer to a later hide, navigation or release.
 *   - The page is visible and this is not a navigation: do not reload (defer
 *     until the tab is hidden or the user navigates).
 *   - Otherwise: reload.
 *
 * Pure (deterministic) function without side effects; DOM / window live in client.tsx.
 */
export function shouldReloadOnControllerChange({
  hadControllerAtLoad,
  alreadyReloading,
  pageVisible,
  busy,
  navigating,
}: SWReloadOptions): boolean {
  return hadControllerAtLoad && !alreadyReloading && !busy && (!pageVisible || navigating)
}

export interface NavigationEventLike {
  fromLocation?: unknown
  hrefChanged?: boolean
}

/**
 * Returns true only when a router onResolved event represents a real navigation:
 * it must have a prior location (`fromLocation`) and `hrefChanged` must be true.
 * Initial route resolution and same-URL invalidations return false.
 */
export function isRealNavigation(event?: NavigationEventLike): boolean {
  return Boolean(event?.fromLocation && event.hrefChanged)
}

/**
 * Subscribes to reload release notifications and queues the callback in a
 * microtask so it reads the hold count after any replacement effect (such as
 * React StrictMode remount or a reason change with active remaining true)
 * re-holds. Unsubscribing marks the subscription inactive so a pending
 * microtask does not notify after disposal.
 */
export function subscribeReloadReleased(
  onRelease: () => void,
  subscribe: typeof onReloadReleased = onReloadReleased,
): () => void {
  let active = true
  const unsubscribe = subscribe(() => {
    queueMicrotask(() => {
      if (active) {
        onRelease()
      }
    })
  })
  return () => {
    active = false
    unsubscribe()
  }
}

/**
 * Polls for a redeploy every `intervalMs` and re-checks a deferred reload on
 * each tick. `controllerchange` / `visibilitychange` alone miss the case where
 * the write settles or the dialog closes while the tab is already hidden — no
 * event fires after that, so the tick is what finally reloads it.
 */
export function pollForUpdates(
  registration: Pick<ServiceWorkerRegistration, 'update'>,
  onTick: () => void,
  intervalMs = 60_000,
): ReturnType<typeof setInterval> {
  return setInterval(() => {
    registration.update().catch(() => {
      // update() can fail offline — ignore it.
    })
    onTick()
  }, intervalMs)
}
