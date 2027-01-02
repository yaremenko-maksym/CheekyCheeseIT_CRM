// `vite:preloadError` handler (installed in app/client.tsx). The reload guard itself
// (throttle + cap) lives in ./preload-reload.
import {
  decidePreloadReload,
  PRELOAD_RELOAD_COUNT_KEY,
  PRELOAD_RELOAD_TS_KEY,
} from './preload-reload'

// Chrome / Firefox / Safari wording of a failed dynamic import, plus Vite's own CSS preload error.
const CHUNK_LOAD_FAILURE =
  /^(Unhandled rejection: )?(Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS)/

/** A page chunk that did not load (offline, or a deploy removed it). */
export function isChunkLoadFailure(error: unknown): boolean {
  return error instanceof Error && CHUNK_LOAD_FAILURE.test(error.message)
}

const RELOAD_PENDING_MS = 10_000
let reloadPendingUntil = 0

/**
 * The import error that a stale-chunk reload started a moment ago is about to wipe out.
 * Telemetry skips exactly this; every other error, in that window or outside it, is reported.
 */
export function isStaleChunkReloadNoise(message: string, now: number = Date.now()): boolean {
  return now < reloadPendingUntil && CHUNK_LOAD_FAILURE.test(message)
}

export interface PreloadErrorDeps {
  /** A getter, not the object: reading `window.sessionStorage` throws SecurityError when blocked. */
  getStorage: () => Pick<Storage, 'getItem' | 'setItem'>
  now: () => number
  reload: () => void
}

/** NaN compares false against the throttle and the cap, which would switch both off; read it as 0. */
function readGuardNumber(storage: Pick<Storage, 'getItem'>, key: string): number {
  const value = Number(storage.getItem(key))
  return Number.isFinite(value) ? value : 0
}

/** Reloads once per stale-chunk episode; never loops (throttle, cap, storage must work). */
export function handlePreloadError(deps: PreloadErrorDeps): void {
  let storage: Pick<Storage, 'getItem' | 'setItem'>
  let state: { last: number; count: number }
  try {
    storage = deps.getStorage()
    state = {
      last: readGuardNumber(storage, PRELOAD_RELOAD_TS_KEY),
      count: readGuardNumber(storage, PRELOAD_RELOAD_COUNT_KEY),
    }
  } catch {
    // No working guard storage (Safari private mode) → no auto-reload, or it could loop.
    return
  }

  const now = deps.now()
  const { shouldReload, nextCount } = decidePreloadReload(now, state)
  if (!shouldReload) return

  try {
    storage.setItem(PRELOAD_RELOAD_COUNT_KEY, String(nextCount))
    storage.setItem(PRELOAD_RELOAD_TS_KEY, String(now))
  } catch {
    return
  }

  // No preventDefault(): it makes Vite's preload helper resolve the import to `undefined`, and
  // every lazy caller then crashes on that (the router: "Cannot read properties of undefined
  // (reading 'component')"). Left alone, the import rejects with its real error.
  reloadPendingUntil = now + RELOAD_PENDING_MS
  deps.reload()
}

/** The `vite:preloadError` listener of the app (installed in client.tsx). */
export function reloadOnPreloadError(): void {
  // Offline every chunk fails, a hovered link's too. A reload would only lose the open page.
  if (!navigator.onLine) return
  handlePreloadError({
    getStorage: () => sessionStorage,
    now: Date.now,
    reload: () => window.location.reload(),
  })
}
