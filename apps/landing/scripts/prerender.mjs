#!/usr/bin/env node
/**
 * apps/landing/scripts/prerender.mjs — task-landing-seo-prerender.md.
 *
 * Post-`vite build` static-prerender step for the landing SPA
 * (`build:prerender` = `vite build && node scripts/prerender.mjs`).
 *
 * WHY a headless-browser snapshot (not a Node-side SSR render): the landing
 * is a plain client-only Vite SPA (no TanStack Start / server entry point,
 * see `app/lib/use-document-head.ts` module doc), so there is no
 * `renderToString()` path. Instead this script:
 *
 *   1. Serves the already-built `dist/` via Vite's own `preview()` server
 *      (real static file serving + `/api` proxy, identical to `pnpm start`).
 *   2. Drives a real headless Chromium (Playwright) to each route, letting
 *      the SPA mount + fetch + render exactly as a user's browser would.
 *   3. Captures the fully-settled DOM (`page.content()`) and writes it as
 *      the route's static `index.html` — same `<script>`/`<link>` tags the
 *      browser already loaded, so the client `createRoot()` render on top of
 *      it is a same-markup re-render, not a hydration mismatch (task §1).
 *
 * AI/search crawlers that do not execute JS (GPTBot, ClaudeBot,
 * PerplexityBot, ...) get the exact same DOM a real visitor sees, because it
 * genuinely *was* that DOM at the moment of capture — not a re-derived
 * approximation.
 */
import { preview } from 'vite'
import { chromium } from 'playwright'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { SITE_ORIGIN, LOCALES, DEFAULT_LOCALE } from './prerender-constants.mjs'
import {
  vacancyHreflangExcludes,
  buildRoutes,
  buildRobotsTxt,
  computeAlternateHrefs,
  buildSitemapXml,
} from './prerender-sitemap.mjs'
import {
  extractJsonLd,
  parseSitemapClusters,
  assertRobotsMeta,
  assertHtmlLang,
  assertJsonLd,
  routeCanonicalUrl,
  assertCanonicalSelf,
  assertAlternatesMatch,
  assertNoHomeJsonLdLeak,
  assertNotFoundDoesNotImpersonateHome,
  assertSitemapMatchesDist,
  assertEveryIndexableRouteInSitemap,
  assertSitemapHreflangClusters,
} from './prerender-checks.mjs'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')

const API_ORIGIN = process.env['PRERENDER_API_ORIGIN'] ?? SITE_ORIGIN
const PORT = Number(process.env['PRERENDER_PORT'] ?? 4173)
function warn(message) {
  // `::warning::` — native GHA annotation, matches the convention already
  // used elsewhere in this repo's CI-facing scripts.
  console.log(`::warning::prerender: ${message}`)
}

// ---------------------------------------------------------------------------
// 0. Rate-limit awareness — 2026-07-31 prod outage RCA: apps/api's global
//    ThrottlerModule (apps/api/src/app.module.ts, THROTTLER_TTL_MS/
//    THROTTLER_LIMIT, default 100 req / 60_000 ms) caps EVERY `/api/...`
//    request, including this script's own Node-side fetches below AND every
//    captured route's client-side loader fetches — PublicVacanciesController
//    carries no per-route @Throttle() override, so it sits entirely under
//    that global bucket (deliberately — see task instructions: the FIX is
//    the consumer, never THROTTLER_LIMIT or a @SkipThrottle()).
//
//    A single `/careers/:slug` capture alone fires SIX requests client-side
//    (app/lib/api.ts: fetchVacancy + fetchVacancies + one fetchVacancies per
//    NON_DEFAULT_LOCALES entry inside fetchVacancyHreflangExcludes — see that
//    file's module doc) — with LOCALES.length (5) locales × N vacancies, the
//    real request count is `5*2 + 5*6*N` (home+careers, then N vacancy pages
//    per locale) PLUS the 5 Node-side fetchAllLocaleVacancies() calls below,
//    all normally issued within the same ~17s unthrottled run — i.e. the same
//    60s window. At just 3 PUBLISHED vacancies (15 vacancy routes) that is
//    105 requests, comfortably over the limit — this is exactly what broke
//    prod on 2026-07-31 (confirmed via 6× "429" in the failed build's log).
//
//    Two defenses, both keyed off REAL observed request timestamps (not a
//    fixed guess that would silently stop being enough as vacancies grow):
//
//      1. `apiRateLimiter` — a sliding-window token-bucket that PACES route
//         captures: before navigating to a route, wait until issuing its
//         estimated request count would stay within RATE_LIMIT_BUDGET for
//         the current window. Self-adjusting to any number of vacancies —
//         more routes just means more waiting, never a 429 (AC3).
//      2. Explicit 429 DETECTION + BACKOFF in captureRoute() — belt-and-
//         suspenders in case the pacing margin is ever exceeded (clock
//         drift, a future extra fetch call, RATE_LIMIT_BUDGET misconfigured
//         too high, ...): a `page.on('response')` listener tags any capture
//         attempt that actually observed a 429, and the retry loop reports
//         that explicitly (AC1 — instead of the misleading downstream "empty
//         ItemList" this script used to surface, which is what actually cost
//         the build-log investigation time on 2026-07-31) and waits out a
//         FULL throttler window before retrying (AC2), instead of retrying
//         inside the very same window it just got throttled in.
// ---------------------------------------------------------------------------

/** Sliding-window length — mirrors THROTTLER_TTL_MS's prod default (apps/api/src/config/env.ts). Override when reproducing a 429 against a deliberately-shrunk local THROTTLER_TTL_MS (see the "0. Rate-limit awareness" doc above). */
const RATE_LIMIT_WINDOW_MS = Number(process.env['PRERENDER_RATE_LIMIT_WINDOW_MS'] ?? 60_000)
/** Requests this script will allow itself per RATE_LIMIT_WINDOW_MS — deliberately under THROTTLER_LIMIT's prod default (100) so normal build-time variance never brushes the real ceiling. */
const RATE_LIMIT_BUDGET = Number(process.env['PRERENDER_RATE_LIMIT_BUDGET'] ?? 60)
/** How long to wait after an ACTUALLY OBSERVED 429 before retrying — long enough to guarantee the throttler's window has rolled over (mirrors THROTTLER_TTL_MS's prod default), not a same-window instant retry. Configurable so a local repro against a deliberately-shrunk THROTTLER_TTL_MS doesn't have to wait a real 60s per retry. */
const RATE_LIMIT_BACKOFF_MS = Number(process.env['PRERENDER_RATE_LIMIT_BACKOFF_MS'] ?? 61_000)

/** @returns {Promise<void>} */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * A real-request-timestamp-backed sliding-window rate limiter — `record()`
 * is called by every ACTUAL request this run sends to the API (Node-side
 * fetches below + every captured page's client-side fetches, wired up in
 * `preparePage()`); `waitForBudget(weight)` blocks the caller until issuing
 * `weight` more requests would stay within `budget` for the window ending
 * now. Deliberately a factory (not module-level mutable state used directly)
 * so unit tests can inject a fake clock/sleep instead of waiting on real
 * timers — see app/__tests__/prerender-rate-limit.spec.ts.
 *
 * @param {{ windowMs: number, budget: number, sleepFn?: (ms: number) => Promise<void>, warnFn?: (message: string) => void, nowFn?: () => number }} opts
 */
function createRateLimiter({ windowMs, budget, sleepFn = sleep, warnFn = warn, nowFn = Date.now }) {
  /** @type {number[]} epoch-ms timestamps of every request recorded so far, oldest first. */
  const timestamps = []

  /** @param {number} now */
  function pruneOlderThanWindow(now) {
    // `<=` (not `<`): a request exactly `windowMs` old has fully aged out of
    // a sliding window — excluding it here (rather than on its NEXT check,
    // one extra 250ms-floor wait later) matches `waitMs`'s own
    // `oldest + windowMs - now` computation, which already targets exactly
    // this boundary as "free again".
    const cutoff = now - windowMs
    while (timestamps.length > 0 && timestamps[0] <= cutoff) timestamps.shift()
  }

  return {
    /** Call once per REAL request actually sent to the API. */
    record() {
      timestamps.push(nowFn())
    },
    /**
     * Blocks (looping on real waits) until sending `weight` more requests
     * keeps the window's total at or under `budget`.
     *
     * @param {number} weight
     * @returns {Promise<void>}
     */
    async waitForBudget(weight) {
      for (;;) {
        const now = nowFn()
        pruneOlderThanWindow(now)
        if (timestamps.length + weight <= budget) return
        const oldest = /** @type {number} */ (timestamps[0])
        const waitMs = Math.max(oldest + windowMs - now, 250)
        warnFn(
          `pacing: ${timestamps.length} request(s) already sent in the last ${windowMs}ms ` +
            `(budget ${budget}) — waiting ${Math.ceil(waitMs / 1000)}s before the next route, ` +
            'to stay clear of the API global rate limit',
        )
        await sleepFn(waitMs)
      }
    },
  }
}

const apiRateLimiter = createRateLimiter({
  windowMs: RATE_LIMIT_WINDOW_MS,
  budget: RATE_LIMIT_BUDGET,
})

/**
 * Estimated request count a route's client-side loaders will fire — mirrors
 * app/lib/api.ts's actual call shape per `pageType` (see that file's module
 * doc): `vacancy` routes fire fetchVacancy + fetchVacancies + one
 * fetchVacancies per NON_DEFAULT_LOCALES entry (fetchVacancyHreflangExcludes);
 * `home`/`careers` fire one fetchVacancies each; the 404 marker (`route ===
 * null`) fetches nothing. Only used to decide whether there is headroom
 * BEFORE navigating (`apiRateLimiter.waitForBudget`) — the REAL count is
 * whatever `preparePage()`'s request listener actually observes, so any
 * drift between this estimate and reality self-corrects on the very next
 * route rather than compounding.
 *
 * @param {PrerenderRoute | null} route
 * @returns {number}
 */
function estimateRequestWeight(route) {
  if (!route) return 0
  if (route.pageType === 'vacancy') return 2 + (LOCALES.length - 1)
  return 1
}

// ---------------------------------------------------------------------------
// 1. Fetch the PUBLISHED vacancy list, once per locale (drives which
//    /careers/:slug pages get prerendered + sitemap entries + hreflang
//    exclusions — round-4 "final trim", see `vacancyHreflangExcludes()` above
//    for why one request per locale, not one total). Failure on any single
//    locale is non-fatal — the task explicitly requires the build not to
//    fail when the API is unreachable; the live SPA still fetches this
//    client-side for real visitors.
// ---------------------------------------------------------------------------
/** @param {string} locale @returns {Promise<VacancyListItem[] | null>} `null` means that locale's list fetch failed. */
async function fetchVacanciesForLocale(locale) {
  const localeQuery = locale === DEFAULT_LOCALE ? '' : `?locale=${locale}`
  try {
    const res = await fetch(`${API_ORIGIN}/api/public/vacancies${localeQuery}`)
    apiRateLimiter.record()
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const data = await res.json()
    if (!Array.isArray(data)) throw new Error('response is not an array')
    return data
  } catch (err) {
    warn(
      `could not fetch vacancies (locale=${locale}) from ${API_ORIGIN}/api/public/vacancies (${err.message}) — ` +
        'building without per-slug vacancy pages for this locale; the live SPA still fetches them client-side.',
    )
    return null
  }
}

/**
 * Fetches all 5 locales' PUBLISHED lists in parallel — the `en` list drives
 * WHICH vacancies exist (canonical slug set, same status filter regardless
 * of locale); every locale's own list feeds `vacancyHreflangExcludes()`.
 *
 * @returns {Promise<PerLocaleVacancies>}
 */
async function fetchAllLocaleVacancies() {
  const entries = await Promise.all(
    LOCALES.map(
      async (locale) =>
        /** @type {[string, VacancyListItem[] | null]} */ ([
          locale,
          await fetchVacanciesForLocale(locale),
        ]),
    ),
  )
  const perLocale = Object.fromEntries(entries)

  // ── Incident 2026-07-31: silent loss of SEO ────────────────────────────
  //
  // Tolerating a failed fetch is deliberate (see the comment at
  // `fetchVacanciesForLocale`): a failure of ONE locale must not fail the build.
  // But when ALL locales fail, it does not mean "there are no vacancies", it means
  // "the API is down", and the difference is fundamental:
  //
  //   `[]`   → no vacancies are published. A normal situation: the careers page is
  //            empty, `requireJsonLd` = null, no assertion is needed.
  //   `null` → the fetch failed. This used to go down THE SAME branch as `[]`:
  //            `hasVacancies` = false → the `item-list` assertion was not enabled →
  //            the build was green → a landing WITHOUT JobPosting/ItemList and
  //            without a single vacancy page went to production. Silently.
  //
  // That is exactly what happened: a deploy was built during a production incident,
  // while `/api/public/vacancies` returned 500, and it published the careers pages
  // without the markup. The build was green, so nobody would have noticed.
  //
  // Now "no locale answered" is a hard error. The escape hatch is left on purpose: if
  // the API is down AND a fix must ship urgently, the landing must not block the deploy
  // (otherwise we get "to fix the API, fix the API first"). For that case there is
  // `PRERENDER_ALLOW_NO_API=1`, and the degradation becomes an explicit human decision
  // instead of a quiet side effect.
  const verdict = apiReachabilityVerdict(perLocale, {
    locales: LOCALES,
    allowNoApi: process.env['PRERENDER_ALLOW_NO_API'] === '1',
    apiOrigin: API_ORIGIN,
  })
  if (verdict.fatal) throw new Error(verdict.message)
  if (verdict.message) warn(verdict.message)

  return perLocale
}

/**
 * The pure "continue or fail" decision, moved out of `fetchAllLocaleVacancies` so that
 * it can be tested (that function itself does network I/O).
 *
 * @param {PerLocaleVacancies} perLocale
 * @param {{ locales: readonly string[], allowNoApi: boolean, apiOrigin: string }} opts
 * @returns {{ fatal: boolean, message: string | null }}
 */
function apiReachabilityVerdict(perLocale, { locales, allowNoApi, apiOrigin }) {
  const failed = locales.filter((l) => perLocale[l] === null)
  if (failed.length !== locales.length) return { fatal: false, message: null }

  const detail =
    `could not fetch the vacancies for ANY of the ${locales.length} locales ` +
    `(${apiOrigin}/api/public/vacancies) — a sign that the API is unreachable, not that there are no vacancies`

  if (allowNoApi) {
    return {
      fatal: false,
      message: `${detail}; PRERENDER_ALLOW_NO_API=1 — continuing WITHOUT the careers SEO markup, a deliberate choice.`,
    }
  }
  return {
    fatal: true,
    message:
      `prerender: ${detail}. The landing would ship to prod WITHOUT the careers SEO markup and without ` +
      `the vacancy pages. Fix the API and rebuild. If the deploy is needed right now ` +
      `(for example, it contains the API fix itself), set PRERENDER_ALLOW_NO_API=1: then ` +
      `the degradation is a deliberate decision, not a silent side effect.`,
  }
}

/**
 * `waitForSelector('footer', {state:'visible'})` alone is NOT a sufficient
 * readiness signal: every route renders a `<footer>`, including BOTH
 * not-found states (root `notFoundComponent` and the vacancy-slug
 * `NotFoundState`) — the DOM committing (footer visible) and React's
 * PASSIVE effects for that same render actually finishing (title/canonical/
 * robots/JSON-LD — all set inside `useDocumentHead`'s `useEffect`) are two
 * separate moments. A real CI run captured this exact race: `/` (which
 * requires index,follow + Organization/WebSite JSON-LD) was written to
 * `dist/index.html` with valid JSON-LD from a real render (so
 * `assertJsonLd` below did NOT catch it) alongside `notFoundComponent`'s
 * "Page not found" body text and a `noindex, nofollow` robots meta — i.e.
 * `page.content()` was called in the gap between two renders' committed DOM
 * and settled effects. This gate alone turned out to be insufficient on its
 * own (the identical symptom recurred on the very next CI run after adding
 * it) — kept as a first-line wait, but `captureRoute()` below now also
 * validates the ALREADY-CAPTURED html string and retries with a brand-new
 * page if it does not match, instead of trusting this wait alone.
 *
 * **`expectedCanonical` param — task-landing-remove-page-transitions.md
 * fix-round-1 (code-review BLOCK) — closes a STALE-DOM race, a DIFFERENT
 * failure mode than the settled-vs-committed one above.** `captureRoute()`
 * writes each route's captured HTML straight to `dist/<route>/index.html`
 * as soon as it's captured, and this SAME `vite preview` server serves
 * `dist/` as static files with an SPA fallback for any path that doesn't
 * (yet) have its own file on disk — so a LATER route's very first
 * navigation can be served an EARLIER route's already-written, fully-
 * rendered HTML as its initial document (`/` is captured first and written
 * to `dist/index.html`; `/careers`'s `page.goto()` a moment later, before
 * `dist/careers/index.html` exists, gets that same now-stale
 * `dist/index.html` — Home's markup — as its SPA fallback). Whichever page
 * actually committed first already has a REAL `<footer>` and a REAL (if
 * WRONG for this capture) robots meta that can satisfy the two waits above
 * without ever being the route under capture at all. This is exactly what
 * broke when `app/client.tsx` stopped mounting `<Outlet/>` synchronously
 * (mount is now deferred to AFTER `router.load()` resolves, to fix a
 * separate empty-frame bug — see that file's module doc): the stale Home
 * markup sat in `#root` untouched long enough for THIS gate to pass
 * against IT, before the real `/careers` render ever committed —
 * `page.content()` captured Home while `captureRoute()` thought it was
 * capturing `/careers`, and `assertCanonicalSelf` (the post-capture check)
 * caught the mismatch. Checking `<link rel="canonical">` against the EXACT
 * URL this capture is FOR (same ground-truth `localizedUrl()` computation
 * `assertCanonicalSelf` uses, passed in by the caller) closes this race at
 * the READINESS-GATE level, generically — "some page rendered" is no
 * longer enough to satisfy this wait; it has to be genuinely THIS page,
 * regardless of what timing changes land in `client.tsx`/`__root.tsx` in
 * the future.
 *
 * @param {import('playwright').Page} page
 * @param {boolean} expectNoindex
 * @param {string} expectedCanonical - the exact `<link rel="canonical" href>` this capture must observe before it is considered settled (see doc above).
 * @returns {Promise<void>}
 */
async function waitForDocumentHeadSettled(page, expectNoindex, expectedCanonical) {
  await page.waitForSelector('footer', { state: 'visible' })
  await page.waitForFunction(
    ({ expectNoindex, expectedCanonical }) => {
      const meta = document.querySelector('meta[name="robots"]')
      if (!meta) return false
      const isNoindex = (meta.getAttribute('content') ?? '').includes('noindex')
      if (isNoindex !== expectNoindex) return false
      const canonical = document.querySelector('link[rel="canonical"]')?.getAttribute('href')
      return canonical === expectedCanonical
    },
    { expectNoindex, expectedCanonical },
    { timeout: 10_000 },
  )
}

/**
 * Same document-request interceptor + reduced-motion emulation every
 * captured page needs (see the inline comments at the two call sites this
 * replaces for the full rationale) — factored out so `captureRoute()` can
 * apply it fresh to EVERY retry's brand-new `page`, not just once.
 *
 * @param {import('playwright').Page} page
 * @returns {Promise<void>}
 */
async function preparePage(page) {
  // Ground truth for `apiRateLimiter` — records EVERY real request this page
  // sends to the (proxied, same-origin) `/api/...` path, so pacing decisions
  // (`estimateRequestWeight`) are checked against what actually happened, not
  // just the estimate. Deliberately a `request` (not `response`) listener —
  // the limiter must react to requests being ISSUED, not to how they resolve
  // (a request that gets a 429 still consumed a slot in the server's window).
  page.on('request', (request) => {
    if (request.url().includes('/api/')) apiRateLimiter.record()
  })
  // `dist/index.html` (the SPA's one build-time HTML template) carries a
  // FIXED `<link rel="modulepreload">` list computed from Vite's static
  // analysis of the client entry graph — it includes `/`'s own dependencies
  // (e.g. vendor-motion for the home-only Reveal effect) regardless of
  // which route actually gets served through it. Stripping the stale hints
  // here lets the browser's normal module loader — and Vite's own runtime
  // `__vitePreload` helper for whatever a route's `Route.lazy()` chunk
  // *actually* dynamically imports — populate `<head>` with only what that
  // specific route needs (confirmed via Lighthouse: vendor-motion showing
  // up on `/careers/:slug` network waterfalls despite no framer-motion
  // import left on that route otherwise).
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue()
    const response = await route.fetch()
    const body = (await response.text()).replace(/<link rel="modulepreload"[^>]*>\s*/g, '')
    return route.fulfill({ response, body })
  })
  // Freezes the terminal typewriter + Reveal scroll-in animations in their
  // final, fully-visible state (both already gate on framer-motion's
  // useReducedMotion() — see terminal.tsx / routes/index.tsx) so the
  // snapshot never lands on a half-typed / opacity:0 frame (task §1
  // "Prerender guard"). Same technique
  // apps/e2e/tests/landing/responsive.spec.ts uses for the identical class
  // of problem.
  await page.emulateMedia({ reducedMotion: 'reduce' })
}

const MAX_CAPTURE_ATTEMPTS = 3

/**
 * Renders one route to its final static HTML, on a FRESH `browser.newPage()`
 * every attempt — never a page reused across routes or retries, so no
 * capture can possibly inherit ANY state (DOM, in-flight navigation,
 * pending effect) left over by a previous one. Validates the result
 * (`assertRobotsMeta` + `assertJsonLd`) before trusting it; on failure,
 * closes that page outright and tries again on a brand-new one, up to
 * `MAX_CAPTURE_ATTEMPTS` times, only throwing once every attempt has failed
 * (see `waitForDocumentHeadSettled`'s doc for the CI-only symptom this
 * defends against).
 *
 * @param {import('playwright').Browser} browser
 * @param {string} baseUrl
 * @param {string} url - path to navigate to, e.g. `/careers` or the 404 marker
 * @param {boolean} expectNoindex
 * @param {PrerenderRoute | null} route - null for the 404 marker capture (no JSON-LD requirement)
 * @returns {Promise<string>}
 */
async function captureRoute(browser, baseUrl, url, expectNoindex, route) {
  const label = route?.url ?? url
  // route.locale is undefined for the 404-marker capture (route === null) —
  // `useDocumentHead`'s own `htmlLang` default is `en` (DEFAULT_LOCALE), so
  // that's the correct expectation there too (task-landing-i18n.md, A5).
  const expectedLang = route?.locale ?? DEFAULT_LOCALE
  // Ground truth for `waitForDocumentHeadSettled`'s stale-DOM identity check
  // (see that function's doc) — the SAME `localizedUrl()` computation
  // `assertCanonicalSelf` uses post-capture below, so both checks can never
  // disagree with each other. The 404 marker (`route === null`) has no
  // `PrerenderRoute` to derive this from — `routes/__root.tsx`'s
  // `NotFoundPage` hardcodes `canonicalUrl('/404')`, mirrored literally here
  // (plain Node ESM, same duplication rationale as `SITE_ORIGIN` above).
  const expectedCanonical = route ? routeCanonicalUrl(route) : `${SITE_ORIGIN}/404/`
  /** @type {unknown} */
  let lastError
  for (let attempt = 1; attempt <= MAX_CAPTURE_ATTEMPTS; attempt++) {
    // PACING (AC3) — waits, if needed, until this route's estimated request
    // count fits the current sliding window's budget. Checked on every
    // attempt (not just the first) so a retry after a real backoff sleep
    // re-validates the window instead of assuming it's still clear.
    await apiRateLimiter.waitForBudget(estimateRequestWeight(route))
    const page = await browser.newPage()
    // URLs that returned HTTP 429 during THIS attempt, RESTRICTED to `/api/`
    // — belt-and-suspenders 429 DETECTION (AC1): the actual thrown error
    // below is almost always a downstream symptom (e.g. "expected a
    // non-empty ItemList JSON-LD", since app/lib/api.ts's fetchVacancies()
    // swallows non-2xx into `[]` rather than throwing) — this listener is
    // what lets the catch block report the REAL cause instead of that
    // misleading symptom. The `/api/` filter matters: this page also loads
    // fonts/analytics/the Cloudflare Turnstile widget, none of which are
    // apps/api's ThrottlerModule — a 429 on one of THOSE is unrelated to
    // rate limiting, a full-window backoff wouldn't fix it, and reporting it
    // as "throttled by apps/api's global ThrottlerModule" would itself be
    // the exact misleading-diagnosis failure mode this PR exists to remove.
    // Same filter `preparePage()`'s own request-tracking listener uses.
    /** @type {string[]} */
    const rateLimitedUrls = []
    page.on('response', (response) => {
      if (response.status() === 429 && response.url().includes('/api/')) {
        rateLimitedUrls.push(response.url())
      }
    })
    try {
      await preparePage(page)
      await page.goto(`${baseUrl}${url}`)
      await waitForDocumentHeadSettled(page, expectNoindex, expectedCanonical)
      const html = await page.content()
      assertRobotsMeta(html, expectNoindex, label)
      assertHtmlLang(html, expectedLang, label)
      if (route) {
        assertJsonLd(html, route)
        assertCanonicalSelf(html, route)
        assertAlternatesMatch(html, route)
        assertNoHomeJsonLdLeak(html, route)
      }
      if (rateLimitedUrls.length > 0) {
        // Every assertion above passed, but at least one `/api/` request
        // during THIS SAME page load was still rate-limited — the
        // assertions do not cover every field a 429 can silently degrade.
        // Concretely: `home`'s `requireJsonLd` is 'organization+website',
        // which says nothing about vacancy content, so a 429'd
        // `fetchVacancies('en')` there would otherwise ship a "green"
        // capture with an empty/stale Careers-teaser section — the exact
        // silent-regression shape this PR exists to close, just on the one
        // route whose own assertions happen not to catch it (`careers` and
        // `vacancy` routes already fail loud here via `assertJsonLd`/
        // `assertAlternatesMatch` — see their own doc comments). Rather
        // than special-case just `home`, treat ANY capture that observed a
        // 429 as untrustworthy uniformly (thrown here, caught by the SAME
        // branch below as a genuine failure) — simpler than guessing which
        // future page types' assertions do or don't fully cover their data,
        // and the cost is bounded (MAX_CAPTURE_ATTEMPTS, real backoff).
        throw new Error(
          `prerender: capture for ${label} passed all assertions but observed HTTP 429 on ` +
            `${rateLimitedUrls.length} request(s) during the same page load (e.g. ` +
            `${rateLimitedUrls[0]}) — discarding it rather than risking silently rate-limit-degraded data.`,
        )
      }
      return html
    } catch (err) {
      if (rateLimitedUrls.length > 0) {
        // BACKOFF (AC2) — a same-window instant retry (the `else` branch
        // below) is guaranteed to hit the SAME throttler window again; only
        // waiting out a full window actually gives the next attempt a
        // realistic chance to succeed.
        lastError = rateLimitError(label, rateLimitedUrls, err)
        warn(
          `capture attempt ${attempt}/${MAX_CAPTURE_ATTEMPTS} for ${label} hit HTTP 429 rate ` +
            `limiting on ${rateLimitedUrls.length} request(s) (e.g. ${rateLimitedUrls[0]}) — waiting ` +
            `${Math.ceil(RATE_LIMIT_BACKOFF_MS / 1000)}s (a full throttler window) before retrying`,
        )
        await sleep(RATE_LIMIT_BACKOFF_MS)
      } else {
        lastError = err
        warn(
          `capture attempt ${attempt}/${MAX_CAPTURE_ATTEMPTS} for ${label} failed ` +
            `(${err instanceof Error ? err.message : String(err)}) — retrying with a fresh page`,
        )
      }
    } finally {
      await page.close()
    }
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(
    `prerender: could not capture a valid ${label} after ${MAX_CAPTURE_ATTEMPTS} attempts: ${reason}`,
  )
}

/**
 * Builds the explicit, headline "you got rate limited" error AC1 requires —
 * replaces the misleading downstream symptom (e.g. "expected a non-empty
 * ItemList JSON-LD") a 429'd request would otherwise surface as, while still
 * keeping that symptom visible for context.
 *
 * @param {string} label
 * @param {string[]} rateLimitedUrls
 * @param {unknown} downstreamErr
 * @returns {Error}
 */
function rateLimitError(label, rateLimitedUrls, downstreamErr) {
  const downstreamMessage =
    downstreamErr instanceof Error ? downstreamErr.message : String(downstreamErr)
  return new Error(
    `prerender: rate limited (HTTP 429) while capturing ${label} — ${rateLimitedUrls.length} ` +
      `request(s) were throttled by apps/api's global ThrottlerModule (e.g. ${rateLimitedUrls[0]}). ` +
      `This is NOT a real failure of this route — downstream symptom was: ${downstreamMessage}`,
  )
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  if (!existsSync(path.join(DIST, 'index.html'))) {
    throw new Error(`prerender: ${DIST}/index.html not found — run "vite build" first`)
  }

  // task-landing-i18n.md round-4 "final trim" — one PUBLISHED-list fetch per
  // locale (5 total), not 1: the public API only reports `isFallback` for
  // the ONE `?locale=` a request asked about, so building an accurate
  // hreflang-exclusion map (`vacancyHreflangExcludes()`) needs every
  // locale's own list. `en`'s list drives WHICH vacancies exist (same
  // PUBLISHED-status filter regardless of locale).
  const perLocaleVacancies = await fetchAllLocaleVacancies()
  const vacancies = perLocaleVacancies[DEFAULT_LOCALE]
  const routes = buildRoutes(vacancies, perLocaleVacancies)

  // Feeds vite.config.ts's `preview.proxy['/api'].target` (same
  // VITE_PROXY_API_TARGET override pattern as apps/web) so the SPA's
  // client-side loaders resolve real vacancy data while every route is
  // rendered headlessly, not just the Node-side fetch above.
  process.env['VITE_PROXY_API_TARGET'] = API_ORIGIN

  // `browser`/`server` are declared here (not `const` inside the try) and
  // guarded with `?.` in `finally` — PR #398 review HIGH: the previous
  // version awaited `preview()` and `chromium.launch()` OUTSIDE any
  // try/finally, so a failure in either (e.g. `chromium.launch()` throwing
  // because CI never installed browser binaries) skipped the `finally` that
  // closes the already-listening preview server. That open HTTP handle kept
  // the event loop alive — `process.exitCode = 1` in the top-level `.catch()`
  // below is only a *hint*, not a `process.exit()`, so the process never
  // actually terminated; it hung until the CI job's own 10-minute timeout
  // force-killed it (~9m40s of pure hang after the error). Browser is
  // launched FIRST, deliberately: if a browser-binary problem is the failure
  // (the actual CI root cause), the preview server never even starts, so
  // there is nothing to clean up.
  let browser
  let server
  try {
    browser = await chromium.launch()
    server = await preview({
      root: ROOT,
      configFile: path.join(ROOT, 'vite.config.ts'),
      preview: { port: PORT, strictPort: true, host: '127.0.0.1' },
    })
    const baseUrl = `http://127.0.0.1:${PORT}`

    // NOTE: deliberately NOT `waitUntil: 'networkidle'` — the vacancy detail
    // page embeds the live Cloudflare Turnstile widget (VacancyApplyForm),
    // which keeps its own background connections going and can make
    // "no network activity for 500ms" never true, timing out the snapshot.
    // `waitForDocumentHeadSettled` (not just `<footer>` — see its own doc)
    // is the real readiness gate here, not the network. Each route gets its
    // own fresh `page` via `captureRoute()` — see that function's doc for
    // why (a CI-only capture-race this defends against).
    for (const route of routes) {
      const html = await captureRoute(browser, baseUrl, route.url, false, route)

      const outPath = path.join(DIST, route.file)
      await mkdir(path.dirname(outPath), { recursive: true })
      await writeFile(outPath, html, 'utf8')
      console.log(`prerender: wrote ${path.relative(DIST, outPath)}`)
    }

    // 404.html — a path guaranteed to match no route triggers the root
    // `notFoundComponent` (see routes/__root.tsx), which sets `noindex`.
    const notFoundHtml = await captureRoute(
      browser,
      baseUrl,
      '/__prerender-404-marker__',
      true,
      null,
    )
    await writeFile(path.join(DIST, '404.html'), notFoundHtml, 'utf8')
    console.log('prerender: wrote 404.html')

    // AC1 (task-soft-404-and-noindex.md) — belt-and-suspenders alongside
    // the nginx-level routing fix (nginx/conf.d/landing.conf): the 404
    // document itself must never be able to pass as home. Re-reads BOTH
    // sides off disk (review round 1: the first version re-read only
    // `homeHtml`, comparing it against the in-memory `notFoundHtml`
    // variable from `captureRoute()` above — an asymmetry that, however
    // harmless today, made the gate's whole justification ("checks what
    // would actually ship") only half true; the value of reading from disk
    // is exactly that it does not trust an in-memory value some future
    // refactor could let drift from what actually got written) — this
    // checks the exact bytes a client would actually receive for BOTH
    // documents, not values that merely flowed through this function's own
    // closure.
    const [writtenNotFoundHtml, homeHtml] = await Promise.all([
      readFile(path.join(DIST, '404.html'), 'utf8'),
      readFile(path.join(DIST, 'index.html'), 'utf8'),
    ])
    assertNotFoundDoesNotImpersonateHome(writtenNotFoundHtml, homeHtml)
  } finally {
    // Guarded with `?.`/truthiness checks on purpose — this must run (and
    // succeed) no matter which of `chromium.launch()` / `preview()` / the
    // render loop threw, including the case where `browser` was never
    // assigned at all (launch itself failed).
    await browser?.close()
    const httpServer = server?.httpServer
    if (httpServer) {
      await new Promise((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve(undefined)))
      })
    }
  }

  const buildTime = new Date().toISOString()
  const sitemapXml = buildSitemapXml(vacancies, buildTime, perLocaleVacancies)
  await writeFile(path.join(DIST, 'robots.txt'), buildRobotsTxt(), 'utf8')
  await writeFile(path.join(DIST, 'sitemap.xml'), sitemapXml, 'utf8')
  console.log('prerender: wrote robots.txt, sitemap.xml')

  // AC3/AC4 (task-soft-404-and-noindex.md) — independent post-build gate,
  // re-reading the files that were ACTUALLY written above rather than
  // trusting the generation step that just ran. See
  // `assertSitemapMatchesDist`'s own doc for what this catches and why.
  assertSitemapMatchesDist(sitemapXml, (relPath) => {
    try {
      return readFileSync(path.join(DIST, relPath), 'utf8')
    } catch {
      return null
    }
  })
  console.log(
    'prerender: sitemap.xml verified against dist/ — every advertised URL exists, is indexable, ' +
      'and carries its own canonical (AC3/AC4).',
  )

  // task-sitemap-missing-vacancy-locales.md (backlog #177) AC4 "first
  // half" — the gate `assertSitemapMatchesDist` above was missing (see its
  // own doc): every route captured to dist/ as indexable must ALSO be in
  // sitemap.xml, not just the reverse.
  assertEveryIndexableRouteInSitemap(routes, sitemapXml)
  console.log(
    'prerender: every indexable captured route is present in sitemap.xml — no orphaned page ' +
      '(task-sitemap-missing-vacancy-locales.md AC4).',
  )

  // task-sitemap-hreflang-clusters.md AC3/AC4 — runs on EVERY prerender
  // build (dev + CI's `Build landing (prerender)` step, ci.yml, which
  // already seeds a non-empty, partially-translated vacancy set beforehand
  // — "Seed landing vacancy fixtures") right alongside the existing
  // INDEX-4 gate above, so no separate workflow wiring is needed.
  assertSitemapHreflangClusters(sitemapXml)
  console.log(
    'prerender: sitemap.xml hreflang clusters verified — every address belongs to a reciprocal ' +
      'cluster with a consistent x-default (task-sitemap-hreflang-clusters.md AC3).',
  )

  // Sanity echo — lets a CI log reader see at a glance whether vacancy pages
  // were actually produced this run (0 is a valid, non-failing outcome).
  // `routes.length` = (2 + N vacancies) * LOCALES.length (task-landing-i18n.md).
  const vacancyPageCount = (vacancies?.length ?? 0) * LOCALES.length
  console.log(
    `prerender: done — ${routes.length} route(s) across ${LOCALES.length} locales, ${vacancyPageCount} vacancy page(s) prerendered (API ${vacancies === null ? 'unreachable' : 'reachable, ' + vacancies.length + ' PUBLISHED'}).`,
  )
}

// Only run the full build pipeline when executed directly (`node
// scripts/prerender.mjs`) — NOT when imported, so
// app/__tests__/prerender-seo.spec.ts can import the pure helpers below
// (buildRobotsTxt/buildSitemapXml/...) without booting a browser + preview
// server as a side effect of the import itself.
if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .catch((err) => {
      console.error(err)
      process.exitCode = 1
    })
    .finally(() => {
      // Defense-in-depth (PR #398 review HIGH): `main()`'s own try/finally
      // now always closes the browser + preview server on every failure
      // path, so this should be a no-op in practice — but `process.exitCode`
      // alone only *hints* an exit code once the event loop naturally
      // drains; it does not force termination. If some future change (or an
      // untested Playwright/Vite edge case) leaves ANY handle open, this
      // guarantees the process still exits instead of hanging until a CI
      // job's timeout-minutes kills it (the actual failure mode that caused
      // the ~10-minute hang this fixes).
      process.exit(process.exitCode ?? 0)
    })
}

// Re-exported for app/__tests__/prerender-seo.spec.ts (plain Node module —
// Vitest can import .mjs directly, no build step needed).
export {
  buildRobotsTxt,
  buildSitemapXml,
  buildRoutes,
  extractJsonLd,
  assertJsonLd,
  assertRobotsMeta,
  assertHtmlLang,
  assertCanonicalSelf,
  routeCanonicalUrl,
  assertAlternatesMatch,
  assertNoHomeJsonLdLeak,
  assertNotFoundDoesNotImpersonateHome,
  assertSitemapMatchesDist,
  assertEveryIndexableRouteInSitemap,
  assertSitemapHreflangClusters,
  parseSitemapClusters,
  computeAlternateHrefs,
  vacancyHreflangExcludes,
  LOCALES,
  DEFAULT_LOCALE,
  SITE_ORIGIN,
  createRateLimiter,
  estimateRequestWeight,
  rateLimitError,
  apiReachabilityVerdict,
}
