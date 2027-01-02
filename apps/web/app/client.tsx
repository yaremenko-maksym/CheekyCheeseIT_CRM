import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { RouterProvider } from '@tanstack/react-router'
import { createRouter } from './router'
import { reloadOnPreloadError } from './lib/preload-error'
import {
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

// vite-plugin-pwa registers the Service Worker automatically through
// injectRegister: 'script': the plugin generates registerSW.js and loads it with
// <script src="/registerSW.js"> in index.html.
// CSP-safe: passes `script-src 'self'` without an inline script or a nonce.
// The SW is active in production only (devOptions.enabled: false in vite.config.ts).

// After a redeploy the new SW activates and cleans the old precache.
// An open tab with a stale shell tries to load deleted lazy chunks
// → `vite:preloadError`. The handler reloads the page (index.html no-cache →
// fresh shell → new chunks). The guard logic (throttle + cap) is in ./lib/preload-reload
// (covered by unit tests); this is the wiring around sessionStorage / window.
if (typeof window !== 'undefined') {
  // The event is deliberately not cancelled: see ./lib/preload-error.
  window.addEventListener('vite:preloadError', reloadOnPreloadError)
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

    // Periodic poll so that idle tabs notice a redeploy.
    navigator.serviceWorker.ready
      .then((registration) => {
        // The tick also re-runs the deferred reload: a write that settles (or a
        // dialog that closes) while the tab is already hidden fires no event.
        pollForUpdates(registration, () => flushPendingReload())
      })
      .catch(() => {
        // serviceWorker.ready rejects only in abnormal browser states.
      })
  } catch {
    // Safari private mode and some browsers throw SecurityError on access to
    // serviceWorker: skip silently so the app still loads.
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

// Successful mount: clear the guard after PRELOAD_RELOAD_RESET_MS of quiet. If the page
// lived that long without a new vite:preloadError, the deploy was picked up, the episode is
// closed, and a future redeploy recovers again. The reset is DELAYED on purpose: a
// synchronous one would zero the counter on every load and bring back the endless loop
// on a really broken deploy (the error arrives before the timer → the cap fills up and stops it).
if (typeof window !== 'undefined') {
  window.setTimeout(() => {
    try {
      sessionStorage.removeItem(PRELOAD_RELOAD_COUNT_KEY)
      sessionStorage.removeItem(PRELOAD_RELOAD_TS_KEY)
    } catch {
      // sessionStorage is unavailable: nothing to clear.
    }
  }, PRELOAD_RELOAD_RESET_MS)
}
