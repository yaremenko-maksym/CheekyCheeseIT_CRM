// Pure captured-HTML and sitemap verification checks split out of prerender.mjs;
// prerender.mjs re-exports these for its tests and imports them for the build.
import { DEFAULT_LOCALE, SITE_ORIGIN } from './prerender-constants.mjs'
import { localizedUrl, computeAlternateHrefs } from './prerender-sitemap.mjs'

// ---------------------------------------------------------------------------
// 2. JSON-LD structural validation (task §2 "validate the structure against
//    schema.org") — a belt-and-suspenders runtime check on top of the unit
//    tests in app/__tests__/seo.spec.ts: parse the *actual* captured HTML's
//    <script type="application/ld+json"> and assert the required fields are
//    really there. Catches a real regression (e.g. useDocumentHead silently
//    broken) at build time instead of shipping bad structured data.
// ---------------------------------------------------------------------------
/**
 * @param {string} html
 * @returns {unknown}
 */
function extractJsonLd(html) {
  // Matched by `id="seo-json-ld"` (stable, see use-document-head.ts
  // JSON_LD_ELEMENT_ID) rather than by attribute order — the DOM serializer
  // emits attributes in `setAttribute()` call order (`id` before `type`),
  // which a naive `<script type="...">`-first regex would miss.
  const match = html.match(/<script id="seo-json-ld"[^>]*>([\s\S]*?)<\/script>/)
  if (!match) return null
  return JSON.parse(match[1])
}

/**
 * Belt-and-suspenders check on the ALREADY-SERIALIZED html string (the
 * exact bytes about to be written to disk / handed to Lighthouse) — not the
 * live DOM `waitForDocumentHeadSettled` polled a moment earlier. See that
 * function's doc for why a pre-capture wait alone was not enough.
 *
 * @param {string} html
 * @param {boolean} expectNoindex
 * @param {string} label
 * @returns {void}
 */
function assertRobotsMeta(html, expectNoindex, label) {
  const match = html.match(/<meta name="robots" content="([^"]*)"/)
  const isNoindex = (match?.[1] ?? '').includes('noindex')
  if (isNoindex !== expectNoindex) {
    throw new Error(
      `prerender: captured robots meta for ${label} does not match expected noindex=${expectNoindex} ` +
        `(got ${match ? `"${match[1]}"` : 'no <meta name="robots"> tag at all'})`,
    )
  }
}

/**
 * task-landing-i18n.md (plan §4 A5) — `<html lang>` must match the route's
 * locale in the CAPTURED static file, same belt-and-suspenders pattern as
 * `assertRobotsMeta` (checks the already-serialized HTML string, not the
 * live DOM `useDocumentHead`'s effect wrote a moment earlier).
 *
 * @param {string} html
 * @param {string} expectedLang
 * @param {string} label
 * @returns {void}
 */
function assertHtmlLang(html, expectedLang, label) {
  const match = html.match(/<html[^>]*\blang="([^"]*)"/)
  if (match?.[1] !== expectedLang) {
    throw new Error(
      `prerender: captured <html lang> for ${label} is "${match?.[1] ?? '(missing)'}", expected "${expectedLang}"`,
    )
  }
}

/**
 * @param {string} html
 * @param {PrerenderRoute} route
 * @returns {void}
 */
function assertJsonLd(html, route) {
  if (route.requireJsonLd === null) return
  const data = extractJsonLd(html)

  if (route.requireJsonLd === 'organization+website') {
    if (!Array.isArray(data) || data.length !== 2) {
      throw new Error(`prerender: expected an Organization+WebSite JSON-LD array on ${route.url}`)
    }
    const types = data.map((entry) => entry['@type'])
    if (!types.includes('Organization') || !types.includes('WebSite')) {
      throw new Error(`prerender: JSON-LD on ${route.url} is missing Organization/WebSite`)
    }
    return
  }

  if (route.requireJsonLd === 'item-list') {
    if (
      !data ||
      data['@type'] !== 'ItemList' ||
      !Array.isArray(data.itemListElement) ||
      data.itemListElement.length === 0
    ) {
      throw new Error(`prerender: expected a non-empty ItemList JSON-LD on ${route.url}`)
    }
    return
  }

  if (route.requireJsonLd === 'job-posting-breadcrumb') {
    // 3, not 2 — task-vacancy-i18n-jobposting C6 / round-4 "final trim" added a
    // THIRD entry (FAQPage) to VacancyDetailContent's `useDocumentHead`
    // `jsonLd` array (see components/marketing/pages/vacancy-detail-page-
    // content.tsx). This assertion originally shipped BEFORE that change and
    // was never updated — with a real seeded vacancy (any non-zero-vacancy
    // build) it failed 100% of the time, which CI's Lighthouse job never
    // exercised because it always built against 0 PUBLISHED vacancies. Found
    // by locally seeding a scratch DB with real published vacancies and
    // running `build:prerender` end-to-end (round-4, hreflang-exclusion
    // verification pass).
    if (!Array.isArray(data) || data.length !== 3) {
      throw new Error(
        `prerender: expected a JobPosting+BreadcrumbList+FAQPage JSON-LD array on ${route.url}`,
      )
    }
    const jobPosting = data.find((entry) => entry['@type'] === 'JobPosting')
    const breadcrumb = data.find((entry) => entry['@type'] === 'BreadcrumbList')
    const faq = data.find((entry) => entry['@type'] === 'FAQPage')
    if (!jobPosting) throw new Error(`prerender: missing JobPosting JSON-LD on ${route.url}`)
    if (!breadcrumb) throw new Error(`prerender: missing BreadcrumbList JSON-LD on ${route.url}`)
    if (!faq) throw new Error(`prerender: missing FAQPage JSON-LD on ${route.url}`)
    if (!Array.isArray(faq.mainEntity) || faq.mainEntity.length < 3) {
      throw new Error(
        `prerender: FAQPage on ${route.url} must have at least 3 questions (plan §4 C6 "3-5 questions")`,
      )
    }
    for (const entry of faq.mainEntity) {
      if (entry['@type'] !== 'Question' || !entry.name || !entry.acceptedAnswer?.text) {
        throw new Error(`prerender: FAQPage on ${route.url} has a malformed Question entry`)
      }
    }

    // jobLocationType is OPTIONAL now (only set for remote roles, see
    // app/lib/seo.ts parseRemoteLocation) — but Google flags TELECOMMUTE
    // without applicantLocationRequirements as a Search Console error, so
    // when it IS present the pairing is still mandatory.
    if (jobPosting.jobLocationType !== undefined) {
      if (
        jobPosting.jobLocationType !== 'TELECOMMUTE' ||
        !jobPosting.applicantLocationRequirements
      ) {
        throw new Error(
          `prerender: JobPosting on ${route.url} must pair jobLocationType=TELECOMMUTE with ` +
            'applicantLocationRequirements (Google Jobs requirement for remote roles)',
        )
      }
    }
    if (!jobPosting.title || !jobPosting.datePosted || !jobPosting.hiringOrganization?.name) {
      throw new Error(`prerender: JobPosting on ${route.url} is missing a required field`)
    }
    if (!jobPosting.validThrough) {
      throw new Error(`prerender: JobPosting on ${route.url} is missing validThrough`)
    }
    if (jobPosting.directApply !== true) {
      throw new Error(`prerender: JobPosting on ${route.url} must set directApply: true`)
    }
    // Full HTML description, not a truncated snippet (owner decision
    // 2026-07-24) — 20 chars is a low floor just to catch "empty/missing",
    // not a real length policy.
    if (!jobPosting.description || jobPosting.description.length < 20) {
      throw new Error(`prerender: JobPosting on ${route.url} description looks too short/missing`)
    }

    if (!Array.isArray(breadcrumb.itemListElement) || breadcrumb.itemListElement.length !== 3) {
      throw new Error(
        `prerender: BreadcrumbList on ${route.url} must have exactly 3 items (Home -> Careers -> title)`,
      )
    }
  }
}

// ---------------------------------------------------------------------------
// 2b. Page-identity verification (task-landing-i18n.md orchestrator finding,
//     PR #421 issuecomment-5080204989) — a TanStack Router file-nesting bug
//     (`ru.tsx` swallowing `ru.careers.tsx` as a child route) made
//     `/ru/careers/` etc. render the LOCALE HOME page while still returning
//     200 with a plausible `lang="ru"` and, when 0 vacancies were seeded,
//     NO JSON-LD requirement at all (`requireJsonLd: null`) — every existing
//     assertion above (`assertRobotsMeta`/`assertHtmlLang`/`assertJsonLd`)
//     only checks that a correct-SHAPED tag is present, never that the
//     rendered CONTENT actually belongs to the URL under test, so all three
//     passed on the broken build. This is documented as the THIRD
//     recurrence of this exact bug class in the project (presence-check !=
//     identity-check). The two functions below close that gap by computing
//     the EXPECTED canonical/alternate URLs independently from `route.path`/
//     `route.locale`/`route.hreflangExcludes` (ground truth, set once in
//     `buildRoutes()`) and comparing them against what the capture actually
//     produced — a page-identity mix-up fails immediately regardless of
//     locale, vacancy-seeding state, or copy differences between page types.
// ---------------------------------------------------------------------------

/**
 * A vacancy-detail page in a locale the vacancy is NOT translated into
 * (`route.locale` is in its own `hreflangExcludes`) serves the default-locale
 * fallback content: a duplicate of the default-locale page. Its canonical
 * points at the default-locale URL (matches the hreflang x-default) and it is
 * left out of sitemap.xml, so Google consolidates instead of reporting
 * "duplicate, Google chose different canonical". Home / careers-list and
 * translated vacancies are fully localized and unaffected.
 *
 * @param {Pick<PrerenderRoute, 'pageType' | 'locale' | 'hreflangExcludes'>} route
 * @returns {boolean}
 */
function isUntranslatedVacancyRoute(route) {
  return (
    route.pageType === 'vacancy' &&
    route.locale !== undefined &&
    route.hreflangExcludes.includes(route.locale)
  )
}

/**
 * Single source of truth for the canonical URL a captured route must carry:
 * used by the in-flight capture wait (`captureRoute`) and `assertCanonicalSelf`
 * so they cannot drift.
 *
 * @param {PrerenderRoute} route
 * @returns {string}
 */
function routeCanonicalUrl(route) {
  const locale = isUntranslatedVacancyRoute(route)
    ? DEFAULT_LOCALE
    : (route.locale ?? DEFAULT_LOCALE)
  return localizedUrl(locale, route.path)
}

/**
 * @param {string} html
 * @param {PrerenderRoute} route
 * @returns {void}
 */
function assertCanonicalSelf(html, route) {
  // Untranslated-locale vacancy pages canonical to the default-locale URL
  // (see `isUntranslatedVacancyRoute`), every other route is self-canonical.
  const expected = routeCanonicalUrl(route)
  const match = html.match(/<link rel="canonical" href="([^"]*)"/)
  const actual = match?.[1]
  if (actual !== expected) {
    throw new Error(
      `prerender: canonical for ${route.url} is "${actual ?? '(missing)'}", expected "${expected}" ` +
        '— page-identity check failed (the WRONG route almost certainly rendered here; ' +
        'see task-landing-i18n.md orchestrator finding).',
    )
  }
}

/**
 * @param {string} html
 * @param {PrerenderRoute} route
 * @returns {void}
 */
function assertAlternatesMatch(html, route) {
  const expected = new Set(computeAlternateHrefs(route.path, route.hreflangExcludes))
  const actual = new Set(
    [...html.matchAll(/<link rel="alternate" hreflang="[^"]*" href="([^"]*)"/g)].map((m) => m[1]),
  )
  const missing = [...expected].filter((href) => !actual.has(href))
  const extra = [...actual].filter((href) => !expected.has(href))
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `prerender: alternate hrefs for ${route.url} do not match the expected set — ` +
        `missing: [${missing.join(', ')}], unexpected: [${extra.join(', ')}] ` +
        '(alternates must point at the SAME page type on every other locale, never at a locale root; ' +
        'see task-landing-i18n.md orchestrator finding).',
    )
  }
}

/**
 * Second, independent page-identity signal (belt-and-suspenders alongside
 * `assertCanonicalSelf`, and — unlike `assertJsonLd` above — one that does
 * NOT no-op when `route.requireJsonLd === null`): Organization/WebSite
 * JSON-LD is emitted EXCLUSIVELY by `home-page-content.tsx` (see
 * `assertJsonLd`'s `'organization+website'` branch above, the only route
 * type it applies to). Its presence on a captured non-home route is
 * unambiguous proof the home component rendered there instead — this is
 * precisely the check that would have caught the original bug even on a
 * zero-vacancy build (`requireJsonLd: null` for `/ru/careers/` there, so
 * `assertJsonLd` alone skipped validation entirely).
 *
 * @param {string} html
 * @param {PrerenderRoute} route
 * @returns {void}
 */
function assertNoHomeJsonLdLeak(html, route) {
  if (route.pageType === 'home') return
  const data = extractJsonLd(html)
  if (data === null) return
  const types = Array.isArray(data) ? data.map((entry) => entry?.['@type']) : [data?.['@type']]
  if (types.includes('Organization') || types.includes('WebSite')) {
    throw new Error(
      `prerender: ${route.url} (pageType=${route.pageType}) carries Organization/WebSite JSON-LD, ` +
        'which only ever belongs on the home page — the wrong route rendered here ' +
        '(see task-landing-i18n.md orchestrator finding).',
    )
  }
}

// ---------------------------------------------------------------------------
// 2c. task-soft-404-and-noindex.md — build-time regression gate for the
//     "soft 404" defect (Google Search Console, 2026-08-16: "Indexing
//     forbidden by noindex tag"). The bug was never in the `noindex` tag
//     itself — it was that the STATIC (pre-hydration) response for a
//     nonexistent address answered `200` with the HOME page's own markup,
//     which only turned into the honest `noindex` 404 AFTER the SPA
//     hydrated. `curl` (no JS) only ever saw the first, misleading half —
//     which is why the first pass at this investigation found nothing (see
//     this task's own PM brief). The real fix is the HTTP status code
//     (nginx/conf.d/landing.conf, `@locale_fallback`'s `try_files ... =404`
//     + `error_page 404 /404.html`) — these two functions are the two
//     independent, build-time-checkable HALVES of that contract (AC4:
//     "check both halves separately"), re-derived from the
//     ACTUALLY WRITTEN dist/ output (not from `buildRoutes()`'s in-memory
//     route list) so a future change that lets generation drift from the
//     written artifacts still gets caught.
// ---------------------------------------------------------------------------

/**
 * AC1 half — the static 404 document must not present itself as the home
 * page: distinct `<title>` AND a canonical that is neither missing nor
 * equal to home's own. Complements the nginx-level routing fix (which
 * stops home's OWN static file from ever being served AT a nonexistent
 * URL) by pinning that the FALLBACK document itself — `dist/404.html`,
 * served for exactly that case — could never masquerade as home even if
 * some future refactor of `routes/__root.tsx`'s `notFoundComponent`
 * accidentally reused home's copy.
 *
 * Two checks, not three (review round 1: a third "notFoundCanonical !==
 * homeHtml's canonical" check used to sit after this one — dead code,
 * unreachable in practice and uncovered, because the canonical check
 * below already pins `notFoundCanonical` to the EXACT literal string
 * `${SITE_ORIGIN}/404/`; a real home page's canonical is never that
 * string, so "not equal to home's canonical" was already a guaranteed
 * consequence of the exact-match check, never an independent condition —
 * removed rather than given a contrived test for a branch that could only
 * ever fire if home's OWN canonical generation broke in a way this
 * function has no business detecting).
 *
 * @param {string} notFoundHtml
 * @param {string} homeHtml
 * @returns {void}
 */
function assertNotFoundDoesNotImpersonateHome(notFoundHtml, homeHtml) {
  const titleOf = (html) => html.match(/<title>([^<]*)<\/title>/)?.[1]
  const canonicalOf = (html) => html.match(/<link rel="canonical" href="([^"]*)"/)?.[1]
  const notFoundTitle = titleOf(notFoundHtml)
  const homeTitle = titleOf(homeHtml)
  if (!notFoundTitle || notFoundTitle === homeTitle) {
    throw new Error(
      `prerender: 404.html's <title> ("${notFoundTitle ?? '(missing)'}") must be present and must ` +
        `not equal the home page's ("${homeTitle ?? '(missing)'}") — a nonexistent address must never ` +
        'present itself as the home page (task-soft-404-and-noindex.md AC1).',
    )
  }
  const expectedNotFoundCanonical = `${SITE_ORIGIN}/404/`
  const notFoundCanonical = canonicalOf(notFoundHtml)
  if (notFoundCanonical !== expectedNotFoundCanonical) {
    throw new Error(
      `prerender: 404.html canonical is "${notFoundCanonical ?? '(missing)'}", expected ` +
        `"${expectedNotFoundCanonical}" (task-soft-404-and-noindex.md AC1).`,
    )
  }
}

/**
 * AC3/AC4 half — every URL sitemap.xml advertises must (a) have a REAL
 * backing file under `dist/` (a `<loc>` with no file behind it is exactly
 * the "dead address in the sitemap" AC4 tests for — a crawler following it would
 * 404, same as the "Excluded by 'noindex' tag" mechanism this task fixes,
 * just discovered via the sitemap instead of a stray external link), and
 * (b) that file's ALREADY-CAPTURED (fully hydrated, see this script's
 * module doc) content is indexable (`assertRobotsMeta`, `expectNoindex:
 * false`) and self-canonical. Runs over the WHOLE sitemap (AC3: "over the
 * whole sitemap, not over a sample") because it iterates every `<loc>` the just-
 * written sitemap.xml string actually contains, not a hardcoded sample.
 *
 * Deliberately independent of `buildRoutes()`/`captureRoute()`'s OWN
 * per-route assertions (which already run during generation, against the
 * in-memory `routes` array): this function re-derives its expectations
 * from the WRITTEN sitemap.xml and reads the WRITTEN dist files via
 * `readFileFn` — a future change that lets sitemap generation and route
 * capture drift apart (a hand-added `<url>`, a write that silently failed,
 * ...) is still caught here even though it would not be caught by
 * `captureRoute()`'s in-flight checks alone.
 *
 * @param {string} sitemapXml
 * @param {(relPath: string) => string | null} readFileFn - returns a dist-
 *   relative file's content, or `null` if it does not exist. Injectable so
 *   unit tests (prerender-seo.spec.ts) can run this against an in-memory
 *   fixture instead of the real filesystem — see that spec for both
 *   mutation directions AC4 asks for (noindex introduced/removed; a dead
 *   sitemap entry added/removed).
 * @returns {void}
 */
function assertSitemapMatchesDist(sitemapXml, readFileFn) {
  const locs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
  if (locs.length === 0) {
    throw new Error(
      'prerender: sitemap.xml has zero <loc> entries — nothing for this gate to verify ' +
        '(task-soft-404-and-noindex.md AC3/AC4).',
    )
  }
  for (const loc of locs) {
    if (!loc.startsWith(SITE_ORIGIN)) {
      throw new Error(`prerender: sitemap <loc>${loc}</loc> is not under ${SITE_ORIGIN}.`)
    }
    const urlPath = loc.slice(SITE_ORIGIN.length) // '/', '/careers/', '/uk/careers/foo/', ...
    const trimmed = urlPath.replace(/^\/+|\/+$/g, '')
    const file = trimmed === '' ? 'index.html' : `${trimmed}/index.html`
    const html = readFileFn(file)
    if (html === null) {
      throw new Error(
        `prerender: sitemap.xml advertises ${loc} but dist/${file} does not exist — a dead ` +
          'sitemap entry a crawler would 404 on (task-soft-404-and-noindex.md AC4, "a dead address ' +
          'in the sitemap").',
      )
    }
    assertRobotsMeta(html, false, loc)
    const canonical = html.match(/<link rel="canonical" href="([^"]*)"/)?.[1]
    if (canonical !== loc) {
      throw new Error(
        `prerender: dist/${file} (sitemap URL ${loc}) has canonical "${canonical ?? '(missing)'}", ` +
          `expected "${loc}" — a sitemap entry must carry its own canonical ` +
          '(task-soft-404-and-noindex.md AC3).',
      )
    }
  }
}

/**
 * task-sitemap-missing-vacancy-locales.md (backlog #177) AC4 "first half" —
 * the INVERSE of `assertSitemapMatchesDist` above. That function only ever
 * checked sitemap → dist ("every advertised `<loc>` has a real, indexable
 * file behind it") — it has nothing to say about a `<loc>` that should
 * exist but is simply ABSENT, because an absent entry has, by definition,
 * nothing in `sitemapXml` to iterate over. That is exactly the shape of
 * backlog #177: `buildSitemapXml` silently dropped 6 live, indexable,
 * self-canonical, internally-linked vacancy pages, and nothing caught it —
 * `assertSitemapMatchesDist` had nothing to complain about (the 14
 * addresses it DID see were all individually fine), and
 * `assertSitemapHreflangClusters` only inspects clusters that already made
 * it into the XML.
 *
 * This walks the OTHER direction: every route this build actually
 * captured to `dist/` with `expectNoindex: false` (every entry in
 * `routes` — see `main()`'s `captureRoute(browser, baseUrl, route.url,
 * false, route)` call; no route in this array is ever noindex) must have
 * a matching `<loc>` in the just-written sitemap.xml.
 *
 * @param {PrerenderRoute[]} routes
 * @param {string} sitemapXml
 * @returns {void}
 */
function assertEveryIndexableRouteInSitemap(routes, sitemapXml) {
  const locs = new Set([...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]))
  const missing = routes
    .filter((route) => !isUntranslatedVacancyRoute(route))
    .map((route) => localizedUrl(route.locale ?? DEFAULT_LOCALE, route.path))
    .filter((expected) => !locs.has(expected))
  if (missing.length > 0) {
    throw new Error(
      `prerender: ${missing.length} indexable route(s) were captured to dist/ (index, follow, ` +
        `self-canonical) but ${missing.length === 1 ? 'is' : 'are'} missing from sitemap.xml: ` +
        `${missing.join(', ')} — a page every OTHER signal says "please index this" must also be ` +
        'advertised in the sitemap (task-sitemap-missing-vacancy-locales.md AC4).',
    )
  }
}

// ---------------------------------------------------------------------------
// 4. task-sitemap-hreflang-clusters.md (backlog #39, Search Console
//    "Discovered - currently not indexed", 2026-08-08) — every address
//    sitemap.xml advertises must belong to a REAL, reciprocal hreflang
//    cluster: it must declare itself, every locale it points at as an
//    alternate must itself be a <loc> IN this sitemap whose OWN cluster
//    points straight back, and x-default must resolve to the same address
//    (the `en` member) everywhere in the cluster. `assertSitemapMatchesDist`
//    above (task-soft-404-and-noindex.md AC3/AC4, "INDEX-4") checks a
//    DIFFERENT thing — that every ADVERTISED address is reachable/indexable
//    — never that the hreflang graph it advertises is internally
//    consistent; a dangling or one-directional hreflang link passes INDEX-4
//    outright (see this task's own instructions: "by its design it will not
//    catch this"). This is the gate that closes that gap.
// ---------------------------------------------------------------------------

/**
 * @typedef {{ hreflang: string, href: string }} SitemapAlternate
 */

/**
 * @param {string} sitemapXml
 * @returns {Map<string, SitemapAlternate[]>} `<loc>` -> its own `<xhtml:link
 *   rel="alternate">` entries, in document order.
 */
function parseSitemapClusters(sitemapXml) {
  const byLoc = new Map()
  for (const match of sitemapXml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const block = match[1]
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1]
    if (!loc) continue
    const alternates = [...block.matchAll(/hreflang="([^"]+)"\s+href="([^"]+)"/g)].map(
      ([, hreflang, href]) => ({ hreflang, href }),
    )
    byLoc.set(loc, alternates)
  }
  return byLoc
}

/**
 * Every `<url>` block's hreflang cluster must (AC2):
 *   1. Declare ITSELF — a self-referencing alternate whose `href` equals
 *      this block's own `<loc>` (otherwise nothing in the sitemap can ever
 *      reciprocate it — see the AC1 root-cause comment on `buildSitemapXml`
 *      above).
 *   2. Carry an `x-default` entry pointing at the SAME address as the
 *      cluster's own `en` entry (every cluster's default is always `en` —
 *      `DEFAULT_LOCALE`) — UNLESS the cluster is a deliberate SINGLETON (its
 *      only member is itself, see `buildSelfOnlyXhtmlAlternate` — task-
 *      sitemap-missing-vacancy-locales.md backlog #177): such a cluster
 *      claims no relationship to any other locale at all (SEO-equivalent to
 *      carrying no hreflang annotation), so there is no `en` to compare
 *      against — checking `alternates.length > 1` distinguishes this
 *      legitimate shape from the "orphan with a broken/missing en" case
 *      (still caught below whenever the cluster claims 2+ members).
 *   3. Be RECIPROCAL — every alternate href it declares must itself be a
 *      `<loc>` present in this same sitemap, and THAT `<loc>`'s own cluster
 *      must declare an alternate pointing straight back at this block's
 *      `<loc>` (A links to B ⇒ B links to A, plan §1). Trivially
 *      true for a singleton (its one alternate IS itself).
 *
 * @param {string} sitemapXml
 * @returns {void}
 */
function assertSitemapHreflangClusters(sitemapXml) {
  const byLoc = parseSitemapClusters(sitemapXml)
  if (byLoc.size === 0) {
    throw new Error(
      'prerender: sitemap.xml has zero <url> entries — nothing for the hreflang-cluster gate ' +
        'to verify (task-sitemap-hreflang-clusters.md AC3).',
    )
  }
  for (const [loc, alternates] of byLoc) {
    const selfEntry = alternates.find((a) => a.href === loc)
    if (!selfEntry) {
      throw new Error(
        `prerender: sitemap ${loc} does not appear in its own hreflang cluster — every address ` +
          'sitemap.xml advertises must declare itself as one of its own alternates, otherwise no ' +
          'other page in the cluster can reciprocate it (task-sitemap-hreflang-clusters.md AC2).',
      )
    }
    const isSelfOnlySingleton = alternates.length === 1
    const enEntry = alternates.find((a) => a.hreflang === DEFAULT_LOCALE)
    const defaultEntry = alternates.find((a) => a.hreflang === 'x-default')
    if (!isSelfOnlySingleton && (!defaultEntry || !enEntry || defaultEntry.href !== enEntry.href)) {
      throw new Error(
        `prerender: sitemap ${loc}'s x-default href ("${defaultEntry?.href ?? '(missing)'}") does ` +
          `not match its own en href ("${enEntry?.href ?? '(missing)'}") — x-default must resolve ` +
          'to the SAME address as en across the whole cluster (task-sitemap-hreflang-clusters.md AC2).',
      )
    }
    for (const alt of alternates) {
      const targetAlternates = byLoc.get(alt.href)
      if (!targetAlternates) {
        throw new Error(
          `prerender: sitemap ${loc} declares hreflang="${alt.hreflang}" href="${alt.href}", but ` +
            `${alt.href} is not itself a <loc> in sitemap.xml — a dangling cluster member ` +
            '(task-sitemap-hreflang-clusters.md AC2).',
        )
      }
      if (!targetAlternates.some((a) => a.href === loc)) {
        throw new Error(
          `prerender: sitemap ${loc} declares ${alt.href} as an alternate, but ${alt.href}'s own ` +
            `cluster does not declare ${loc} back — hreflang clusters must be reciprocal ` +
            '(task-sitemap-hreflang-clusters.md AC2, plan-landing-i18n-seo.md §1 "reciprocity").',
        )
      }
    }
  }
}

export {
  extractJsonLd,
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
  parseSitemapClusters,
  assertSitemapHreflangClusters,
}
