import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lazyRouteComponent } from '@tanstack/react-router'
import {
  handlePreloadError,
  isChunkLoadFailure,
  reloadOnPreloadError,
  type PreloadErrorDeps,
} from './preload-error'
import {
  PRELOAD_RELOAD_COUNT_KEY,
  PRELOAD_RELOAD_MAX,
  PRELOAD_RELOAD_TS_KEY,
} from './preload-reload'

// What Vite's `__vitePreload` does around every dynamic import in a production build
// (vite/src/node/plugins/importAnalysisBuild.ts): a failed import dispatches a cancelable
// `vite:preloadError` and rethrows only when nobody called preventDefault().
// The helper resolves `undefined` after a cancelled event while its caller is typed as `T`.
function viteDynamicImport<T>(baseModule: () => Promise<T>): Promise<T> {
  return baseModule().catch((err: unknown) => {
    const event = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(event)
    if (!event.defaultPrevented) throw err
    return undefined as T
  })
}

const STALE_CHUNK = () =>
  Promise.reject(new Error('Unable to preload CSS for /assets/team-old.css'))

function makeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  }
}

describe('vite:preloadError handler', () => {
  let reload: ReturnType<typeof vi.fn<() => void>>
  let listener: (e: Event) => void

  function install(deps: Partial<PreloadErrorDeps> = {}) {
    listener = () =>
      handlePreloadError({
        getStorage: () => makeStorage(),
        now: () => 1_000_000,
        reload,
        ...deps,
      })
    window.addEventListener('vite:preloadError', listener)
  }

  beforeEach(() => {
    reload = vi.fn<() => void>()
  })
  afterEach(() => window.removeEventListener('vite:preloadError', listener))

  it('a stale route chunk reloads once and surfaces the import error, never an undefined module', async () => {
    install()
    // The route code the router plugin generates: lazyRouteComponent(() => import('./x?tsr-split=component'), 'component')
    const Lazy = lazyRouteComponent(() => viteDynamicImport(STALE_CHUNK), 'component' as never)
    await (Lazy as unknown as { preload: () => Promise<void> }).preload()

    // Old code: preventDefault() made the import resolve undefined, so the router threw
    // "Cannot read properties of undefined (reading 'component')" (telemetry #241 / #200).
    expect(() => (Lazy as unknown as (p: object) => unknown)({})).toThrow(
      'Unable to preload CSS for /assets/team-old.css',
    )
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload at the cap, so a genuinely broken deploy cannot loop', async () => {
    install({
      getStorage: () => makeStorage({ [PRELOAD_RELOAD_COUNT_KEY]: String(PRELOAD_RELOAD_MAX) }),
    })
    await expect(viteDynamicImport(STALE_CHUNK)).rejects.toThrow('Unable to preload CSS')
    expect(reload).not.toHaveBeenCalled()
  })

  it.each(['NaN', 'abc'])(
    'a guard value of "%s" does not disable the throttle and the cap',
    (garbage) => {
      const storage = makeStorage({
        'vite-preload-reload-ts': garbage,
        'vite-preload-reload-count': garbage,
      })
      let now = 1_000_000
      for (let i = 0; i < 8; i++) {
        handlePreloadError({ getStorage: () => storage, now: () => now, reload })
        now += 60_000 // past the throttle every time: only the cap can stop it
      }
      expect(reload.mock.calls.length).toBeLessThanOrEqual(PRELOAD_RELOAD_MAX)
      expect(Number.isFinite(Number(storage.getItem(PRELOAD_RELOAD_COUNT_KEY)))).toBe(true)
    },
  )

  it('neither reloads nor throws when reading window.sessionStorage itself throws', () => {
    const reloadSpy = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      reload: reloadSpy,
    } as unknown as Location)
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    })
    try {
      expect(() => reloadOnPreloadError()).not.toThrow()
      expect(reloadSpy).not.toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('reloadOnPreloadError reloads through the real sessionStorage, clock and location.reload', () => {
    const reloadSpy = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      reload: reloadSpy,
    } as unknown as Location)
    sessionStorage.clear()
    try {
      reloadOnPreloadError()
      expect(reloadSpy).toHaveBeenCalledTimes(1)
      expect(sessionStorage.getItem(PRELOAD_RELOAD_COUNT_KEY)).toBe('1')
      // a real ms-epoch, not NaN or 0
      expect(Number(sessionStorage.getItem(PRELOAD_RELOAD_TS_KEY))).toBeGreaterThan(
        1_700_000_000_000,
      )
    } finally {
      vi.restoreAllMocks()
      sessionStorage.clear()
    }
  })

  it('does not reload offline: the chunk is not stale, and a reload would lose the open page', () => {
    const reloadSpy = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      reload: reloadSpy,
    } as unknown as Location)
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    sessionStorage.clear()
    try {
      reloadOnPreloadError()
      expect(reloadSpy).not.toHaveBeenCalled()
      // An offline failure does not use up the guard: a stale chunk after it still reloads.
      expect(sessionStorage.getItem(PRELOAD_RELOAD_COUNT_KEY)).toBeNull()
      online.mockReturnValue(true)
      reloadOnPreloadError()
      expect(reloadSpy).toHaveBeenCalledTimes(1)
    } finally {
      vi.restoreAllMocks()
      sessionStorage.clear()
    }
  })

  it('does not reload when the guard storage is unusable', async () => {
    install({
      getStorage: () => ({
        getItem: () => {
          throw new Error('SecurityError')
        },
        setItem: () => undefined,
      }),
    })
    await expect(viteDynamicImport(STALE_CHUNK)).rejects.toThrow('Unable to preload CSS')
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not reload when the guard cannot be written, or a blocked write would loop forever', async () => {
    install({
      getStorage: () => ({
        getItem: () => null,
        setItem: () => {
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
        },
      }),
    })
    await expect(viteDynamicImport(STALE_CHUNK)).rejects.toThrow('Unable to preload CSS')
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('isChunkLoadFailure', () => {
  it.each([
    ['a failed import', new TypeError('Failed to fetch dynamically imported module: /a.js'), true],
    ['a failed style', new Error('Unable to preload CSS for /a.css'), true],
    ['another error', new Error('boom'), false],
    [
      'the words inside another text',
      new Error('x Failed to fetch dynamically imported module'),
      false,
    ],
    ['a thrown text', 'Failed to fetch dynamically imported module', false],
  ])('%s', (_name, error, expected) => {
    expect(isChunkLoadFailure(error)).toBe(expected)
  })
})
