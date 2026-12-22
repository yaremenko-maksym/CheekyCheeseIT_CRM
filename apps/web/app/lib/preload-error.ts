// `vite:preloadError` handler (installed in app/client.tsx). The reload guard itself
// (throttle + cap) lives in ./preload-reload.
import {
  decidePreloadReload,
  PRELOAD_RELOAD_COUNT_KEY,
  PRELOAD_RELOAD_TS_KEY,
} from './preload-reload'

export interface PreloadErrorDeps {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  now: () => number
  reload: () => void
}

/** Reloads once per stale-chunk episode; never loops (throttle, cap, storage must work). */
export function handlePreloadError(event: Event, deps: PreloadErrorDeps): void {
  let state: { last: number; count: number }
  try {
    state = {
      last: Number(deps.storage.getItem(PRELOAD_RELOAD_TS_KEY) || '0'),
      count: Number(deps.storage.getItem(PRELOAD_RELOAD_COUNT_KEY) || '0'),
    }
  } catch {
    // No working guard storage (Safari private mode) → no auto-reload, or it could loop.
    return
  }

  const now = deps.now()
  const { shouldReload, nextCount } = decidePreloadReload(now, state)
  if (!shouldReload) return

  try {
    deps.storage.setItem(PRELOAD_RELOAD_COUNT_KEY, String(nextCount))
    deps.storage.setItem(PRELOAD_RELOAD_TS_KEY, String(now))
  } catch {
    return
  }

  event.preventDefault()
  deps.reload()
}
