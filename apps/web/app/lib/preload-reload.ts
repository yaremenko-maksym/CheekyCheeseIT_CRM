// Guard for the automatic reload on `vite:preloadError` (see app/client.tsx).
//
// After a redeploy an open tab with a stale shell tries to load deleted lazy
// chunks → `vite:preloadError`. Reloading the page picks up the fresh shell. To
// avoid looping on a REALLY broken deploy (the chunk is missing, not just stale),
// the decision to reload is bounded on two axes:
//   • a time throttle: at most one reload per THROTTLE_MS;
//   • a count cap: at most MAX reloads per episode.
// The pure function lives here so unit tests cover the logic; the wiring around
// sessionStorage / window lives in client.tsx.

export const PRELOAD_RELOAD_TS_KEY = 'vite-preload-reload-ts'
export const PRELOAD_RELOAD_COUNT_KEY = 'vite-preload-reload-count'

/** At most one reload per ~10 seconds. */
export const PRELOAD_RELOAD_THROTTLE_MS = 10_000
/** Maximum reloads per episode: the backstop against a really broken deploy. */
export const PRELOAD_RELOAD_MAX = 3
/**
 * Quiet period after a successful mount, after which the guard is cleared (the
 * episode is closed, a future redeploy recovers afresh). Deliberately longer than
 * THROTTLE_MS×MAX, so that on a broken deploy the cap fills up and stops the loop
 * BEFORE the reset.
 */
export const PRELOAD_RELOAD_RESET_MS = 60_000

export interface PreloadReloadState {
  /** ms-epoch of the last reload (0: no reloads yet). */
  last: number
  /** Number of reloads in the current episode. */
  count: number
}

export interface PreloadReloadDecision {
  /** Whether the page must be reloaded. */
  shouldReload: boolean
  /** Counter value to store if we reload. */
  nextCount: number
}

export interface PreloadReloadOptions {
  throttleMs?: number
  max?: number
}

/**
 * Decides whether to reload on `vite:preloadError` from the current guard state.
 * Pure (deterministic in `now` + `state`), no side effects.
 */
export function decidePreloadReload(
  now: number,
  state: PreloadReloadState,
  options: PreloadReloadOptions = {},
): PreloadReloadDecision {
  const throttleMs = options.throttleMs ?? PRELOAD_RELOAD_THROTTLE_MS
  const max = options.max ?? PRELOAD_RELOAD_MAX

  // throttle: suppress reloads that come too often (absorbs a burst of several
  // simultaneous preload errors on one load, and prevents a tight loop).
  if (now - state.last < throttleMs) {
    return { shouldReload: false, nextCount: state.count }
  }
  // cap: on a really broken deploy give up after MAX reloads and show the error
  // state instead of an endless loop.
  if (state.count >= max) {
    return { shouldReload: false, nextCount: state.count }
  }
  return { shouldReload: true, nextCount: state.count + 1 }
}
