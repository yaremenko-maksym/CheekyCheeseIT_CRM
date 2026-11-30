import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { createRouter } from './router'
import {
  decidePreloadReload,
  PRELOAD_RELOAD_COUNT_KEY,
  PRELOAD_RELOAD_RESET_MS,
  PRELOAD_RELOAD_TS_KEY,
} from './lib/preload-reload'
import {
  isRealNavigation,
  type NavigationEventLike,
  pollForUpdates,
  shouldReloadOnControllerChange,
  subscribeReloadReleased,
} from './lib/sw-reload'
import { aDialogIsOpen } from './hooks/use-any-dialog-open'
import { pendingWriteCount } from './lib/axios'
import { isReloadHeld } from './lib/reload-guard'
import { queryClient } from './lib/query-client'
import { activateLocale, readPreLoginLocale } from './lib/i18n'
import { stashPrefillFromLocation } from './lib/external-prefill'

// Service Worker регистрируется плагином vite-plugin-pwa автоматически
// через injectRegister: 'script' — плагин генерирует registerSW.js и
// подключает его через <script src="/registerSW.js"> в index.html.
// CSP-safe: проходит `script-src 'self'` без нужды в inline-скрипте или nonce.
// SW активен только в production (devOptions.enabled: false в vite.config.ts).

// После редеплоя новый SW активируется и чистит старый precache.
// Открытая вкладка с устаревшим shell-ом пытается загрузить удалённые lazy-чанки
// → `vite:preloadError`. Обработчик перезагружает страницу (index.html no-cache →
// свежий shell → новые чанки). Логика guard'а (throttle + cap) — в ./lib/preload-reload
// (покрыта unit-тестами); здесь — обвязка вокруг sessionStorage / window.
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event: Event) => {
    let state: { last: number; count: number }
    try {
      state = {
        last: Number(sessionStorage.getItem(PRELOAD_RELOAD_TS_KEY) || '0'),
        count: Number(sessionStorage.getItem(PRELOAD_RELOAD_COUNT_KEY) || '0'),
      }
    } catch {
      // sessionStorage недоступен (напр. Safari private mode) — без рабочего
      // guard'а авто-reload пропускаем, чтобы не уйти в бесконечный цикл.
      return
    }

    const now = Date.now()
    const { shouldReload, nextCount } = decidePreloadReload(now, state)
    if (!shouldReload) return

    try {
      sessionStorage.setItem(PRELOAD_RELOAD_COUNT_KEY, String(nextCount))
      sessionStorage.setItem(PRELOAD_RELOAD_TS_KEY, String(now))
    } catch {
      // не смогли записать guard-состояние — не перезагружаемся (иначе цикл).
      return
    }

    event.preventDefault()
    window.location.reload()
  })
}

// Deferred reload of open tabs on redeploy (a new SW takes control).
//
// VitePWA (autoUpdate + skipWaiting + clientsClaim) installs the new SW in the
// background, but an open tab keeps running the old JS bundle from memory.
//   1. controllerchange: the new SW became the controller. Mark the reload as
//      pending (only if a controller existed at load). While the tab is visible
//      do NOT reload (otherwise the page reloads 2-3 s after opening and mid-use).
//   2. The reload runs once the tab is hidden: immediately if it is already
//      hidden when the event fires, otherwise on the next visibilitychange to hidden.
//   3. registration.update() every 60 s: idle tabs would not learn of a redeploy otherwise;
//      each tick also re-runs flushPendingReload (busy may have cleared while hidden).
//   4. A resolved router navigation is a safe point even while visible; the release of
//      the last reload hold re-checks too. Nothing reloads while busy (see `busy` below).
// Stale lazy chunks are still caught by vite:preloadError (see above).
// The guard logic lives in ./lib/sw-reload (covered by unit tests).
// Set by the SW block below; the router (created later) calls it on every resolved navigation.
let flushReloadOnNavigation: ((event?: NavigationEventLike) => void) | undefined
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    const hadControllerAtLoad = navigator.serviceWorker.controller !== null
    let alreadyReloading = false
    let pendingReload = false

    const flushPendingReload = (navigating = false) => {
      if (!pendingReload) return
      if (
        shouldReloadOnControllerChange({
          hadControllerAtLoad,
          alreadyReloading,
          pageVisible: document.visibilityState === 'visible',
          // aDialogIsOpen matches data-state="open" only, so a dialog mid-exit
          // or a hidden force-mounted one does not keep the page "busy" forever.
          busy:
            isReloadHeld() ||
            queryClient.isMutating() > 0 ||
            pendingWriteCount() > 0 ||
            aDialogIsOpen(),
          navigating,
        })
      ) {
        alreadyReloading = true
        window.location.reload()
      }
    }

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      pendingReload = true
      flushPendingReload()
    })
    document.addEventListener('visibilitychange', () => flushPendingReload())
    subscribeReloadReleased(() => flushPendingReload(false))
    flushReloadOnNavigation = (event) => {
      if (isRealNavigation(event)) flushPendingReload(true)
    }

    // Периодический poll чтобы idle-вкладки замечали редеплой.
    navigator.serviceWorker.ready
      .then((registration) => {
        // The tick also re-runs the deferred reload: a write that settles (or a
        // dialog that closes) while the tab is already hidden fires no event.
        pollForUpdates(registration, () => flushPendingReload())
      })
      .catch(() => {
        // serviceWorker.ready отклоняется только при аномальных состояниях браузера.
      })
  } catch {
    // Safari private mode и некоторые браузеры выбрасывают SecurityError при
    // обращении к serviceWorker — молча пропускаем, чтобы не ломать загрузку.
  }
}

// A bookmarklet hand-off (`#external=…`) is stashed before the router reads the URL, so it
// survives the Google login round-trip; the hash is dropped from the address bar and history.
if (typeof window !== 'undefined') {
  try {
    if (stashPrefillFromLocation(window.location)) {
      history.replaceState(null, '', window.location.pathname + window.location.search)
    }
  } catch {
    // The dialog then opens empty; never block the app boot.
  }
}

const router = createRouter()
if (flushReloadOnNavigation) router.subscribe('onResolved', flushReloadOnNavigation)

// Activate the pre-login locale (cookie → navigator.language → uk) BEFORE
// the first render — `<I18nProvider>` (routes/__root.tsx) reads whatever is
// already active on the shared `i18n` instance, and every `<Trans>`/`t()`
// call below the root would otherwise render with an unloaded catalog on
// first paint. The authenticated session's own `locale` (once `/auth/me`
// resolves) can then override this via the effect in `context/auth.tsx`.
//
// Wrapped in an IIFE rather than a top-level `await`: Vite's default build
// target ('modules' — es2020 baseline, see vite.config.ts) does not
// guarantee top-level-await support, while an async IIFE compiles down
// without it. The guard-reset code below does not depend on the root having
// mounted (it only clears sessionStorage keys after its own timeout), so it
// is left outside the IIFE and keeps running immediately.
void (async () => {
  await activateLocale(readPreLoginLocale())
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  )
})()

// Успешный маунт: гасим guard через PRELOAD_RELOAD_RESET_MS «тишины». Если страница
// прожила этот интервал без нового vite:preloadError — деплой подхватился, эпизод
// закрыт, и будущий редеплой снова восстановится. Сброс ОТЛОЖЕН намеренно:
// синхронный сброс обнулял бы счётчик на каждом заходе и вернул бы бесконечный цикл
// на реально битом деплое (ошибка прилетает раньше таймера → cap копится и тормозит).
if (typeof window !== 'undefined') {
  window.setTimeout(() => {
    try {
      sessionStorage.removeItem(PRELOAD_RELOAD_COUNT_KEY)
      sessionStorage.removeItem(PRELOAD_RELOAD_TS_KEY)
    } catch {
      // sessionStorage недоступен — гасить нечего.
    }
  }, PRELOAD_RELOAD_RESET_MS)
}
