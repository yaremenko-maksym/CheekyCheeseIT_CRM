import { useEffect, useRef, useState, type RefObject } from 'react'

/**
 * Renders the official Cloudflare Turnstile widget into `containerRef` and
 * exposes the resulting token (task-landing-redesign.md "Scope" item 6).
 *
 * The `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js">`
 * is injected lazily by THIS hook, not loaded eagerly from `index.html`
 * (task-landing-seo-prerender.md §3 "defer everything non-critical") — Turnstile
 * is only used by the two public forms (VacancyApplyForm on `/careers/:slug`,
 * ContactForm on the home page), so a global static tag cost every visitor a
 * ~24 KB script fetch + a widget-iframe round trip most of them never use.
 *
 * On `/careers/:slug` itself the form sits below the fold on mobile (single-
 * column layout, form renders after the full markdown body — see
 * `VacancyDetailContent`), so loading is further deferred with an
 * `IntersectionObserver` on `containerRef`: the script/widget only start
 * fetching once the form is close to entering the viewport (`rootMargin:
 * '200px'`, i.e. before the user actually scrolls to it — no visible pop-in),
 * instead of competing with the LCP-critical content for bandwidth/CPU on
 * mount. Falls back to loading immediately if `IntersectionObserver` isn't
 * available.
 *
 * Dev/CI default is Cloudflare's documented "always passes" test site key
 * (same convention as `apps/api` TurnstileService's dev dummy secret) — see
 * `apps/landing/.env.example`.
 */
interface TurnstileRenderOptions {
  sitekey: string
  theme?: 'light' | 'dark' | 'auto'
  callback?: (token: string) => void
  'expired-callback'?: () => void
  'error-callback'?: () => void
}

interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string
  reset: (widgetId?: string) => void
  remove: (widgetId?: string) => void
}

declare global {
  interface Window {
    turnstile?: TurnstileApi
  }
}

const DEV_DUMMY_SITE_KEY = '1x00000000000000000000AA'
const SITE_KEY = import.meta.env['VITE_TURNSTILE_SITE_KEY'] ?? DEV_DUMMY_SITE_KEY
const POLL_INTERVAL_MS = 100
const POLL_TIMEOUT_MS = 15_000
const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js'

/**
 * Idempotent — a route can mount/unmount a form (client-side nav back and
 * forth); only ever append the tag once. A tag that failed to load is removed,
 * so the next call asks for the script again.
 * No `integrity=` on purpose, matching the previous static `index.html` tag:
 * Cloudflare serves this from a rotating CDN and documents that it must NOT
 * be pinned via SRI (content changes without notice as CF updates challenge
 * logic) — https://developers.cloudflare.com/turnstile/troubleshooting/faqs/.
 */
function loadTurnstileScript(): void {
  if (document.querySelector(`script[src="${TURNSTILE_SCRIPT_SRC}"]`)) return
  const script = document.createElement('script')
  script.src = TURNSTILE_SCRIPT_SRC
  script.async = true
  script.defer = true
  script.onerror = () => script.remove()
  document.head.appendChild(script)
}

export interface UseTurnstileResult {
  /** Attach to the `<div>` the widget renders into. */
  containerRef: RefObject<HTMLDivElement>
  /** `null` until the widget completes (or after `reset()`/expiry). */
  token: string | null
  /**
   * Call after every failed submit: gets a new token (Turnstile tokens are
   * single-use), or asks for the script again when it never loaded.
   */
  reset: () => void
}

export function useTurnstile(): UseTurnstileResult {
  const containerRef = useRef<HTMLDivElement>(null)
  const widgetIdRef = useRef<string | null>(null)
  const startRef = useRef<() => void>(() => {})
  const [token, setToken] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    let pollTimer: ReturnType<typeof setInterval> | undefined
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined

    const render = () => {
      if (cancelled || !containerRef.current || !window.turnstile) return
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: SITE_KEY,
        theme: 'dark',
        callback: (t) => {
          if (!cancelled) setToken(t)
        },
        'expired-callback': () => {
          if (!cancelled) setToken(null)
        },
        'error-callback': () => {
          if (!cancelled) setToken(null)
        },
      })
    }

    const stopPolling = () => {
      clearInterval(pollTimer)
      clearTimeout(timeoutTimer)
    }

    const start = () => {
      if (widgetIdRef.current) return
      stopPolling()
      if (window.turnstile) {
        render()
        return
      }
      loadTurnstileScript()
      pollTimer = setInterval(() => {
        if (window.turnstile) {
          stopPolling()
          render()
        }
      }, POLL_INTERVAL_MS)
      timeoutTimer = setTimeout(stopPolling, POLL_TIMEOUT_MS)
    }
    startRef.current = start

    let observer: IntersectionObserver | undefined
    if (containerRef.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return
          observer?.disconnect()
          start()
        },
        { rootMargin: '200px' },
      )
      observer.observe(containerRef.current)
    } else {
      start()
    }

    return () => {
      cancelled = true
      observer?.disconnect()
      stopPolling()
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current)
      }
      widgetIdRef.current = null
    }
  }, [])

  const reset = () => {
    if (!widgetIdRef.current) {
      startRef.current()
      return
    }
    // No token: the widget is already getting one by itself (it refreshes an
    // expired token and retries after an error). A reset here would restart
    // the check on every click of an impatient visitor.
    if (!token) return
    setToken(null)
    window.turnstile?.reset(widgetIdRef.current)
  }

  return { containerRef, token, reset }
}
