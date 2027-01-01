// Pure sitemap/robots.txt and route-list builders split out of prerender.mjs;
// prerender.mjs re-exports these for its tests and imports them for the build.
import { LOCALES, DEFAULT_LOCALE, SITE_ORIGIN } from './prerender-constants.mjs'

/** @param {string} locale @returns {string} `''` for `en`, `/uk` etc otherwise. */
function localePrefix(locale) {
  return locale === DEFAULT_LOCALE ? '' : `/${locale}`
}

/**
 * Mirrors `app/lib/api.ts` `fetchVacancyHreflangExcludes()` (plain-Node ESM
 * duplication, same rationale as SITE_ORIGIN/LOCALES above) — round-4
 * "final trim": the public API only reports `isFallback` for the ONE `?locale=`
 * a request asked about (server-side resolution, no `translations` field is
 * ever exposed publicly), so this reads each NON-default locale's OWN
 * PUBLISHED list (`perLocaleVacancies`, fetched once per locale in `main()`
 * below — same 5-request shape the browser-side helper uses) for this
 * slug's `isFallback` flag. A locale whose list fetch failed, or that
 * doesn't (yet) list this slug at all, is conservatively excluded — same
 * "safe default" as the client helper.
 *
 * @param {string} slug
 * @param {PerLocaleVacancies} perLocaleVacancies
 * @returns {string[]}
 */
function vacancyHreflangExcludes(slug, perLocaleVacancies = {}) {
  return LOCALES.filter((locale) => {
    if (locale === DEFAULT_LOCALE) return false
    const entry = perLocaleVacancies[locale]?.find((v) => v.slug === slug)
    return entry?.isFallback !== false
  })
}

/**
 * task-landing-i18n.md (plan §1/§4 A1/A8) — one home + careers-list + one
 * per-vacancy detail route PER LOCALE. Matches the 5 parallel route files
 * (`app/routes/index.tsx` (en) + `uk.tsx`/`ru.tsx`/`es.tsx`/`pt.tsx` and
 * their `.careers`/`.careers_.$slug` siblings) — `en` is unprefixed
 * (`/`, `careers/index.html`), every other locale is `/<locale>/...`
 * (`<locale>/index.html`, `<locale>/careers/index.html`, ...).
 *
 * @param {VacancyListItem[] | null} vacancies
 * @param {PerLocaleVacancies} perLocaleVacancies
 * @returns {PrerenderRoute[]}
 */
function buildRoutes(vacancies, perLocaleVacancies = {}) {
  // Matches app/routes/careers.tsx's own `vacancies.length > 0 ? buildItemListJsonLd(...) : undefined`
  // — an ItemList with zero items has nothing useful to tell a crawler.
  const hasVacancies = (vacancies?.length ?? 0) > 0
  /** @type {PrerenderRoute[]} */
  const routes = []
  for (const locale of LOCALES) {
    const prefix = localePrefix(locale)
    const filePrefix = locale === DEFAULT_LOCALE ? '' : `${locale}/`
    routes.push({
      url: prefix === '' ? '/' : prefix,
      file: `${filePrefix}index.html`,
      locale,
      // `path` — locale-agnostic, root-relative (task-landing-i18n.md
      // orchestrator finding #2): the SAME value every locale's own
      // `*-page-content.tsx` passes to `buildHreflangAlternates()` — lets
      // `assertCanonicalSelf`/`assertAlternatesMatch` below compute the
      // EXPECTED canonical/alternate set independently of what the capture
      // actually rendered, so a page-identity mix-up (careers rendering as
      // home, or vice versa) is caught by comparing against ground truth,
      // not by re-deriving expectations from the same (possibly wrong) HTML.
      path: '/',
      pageType: 'home',
      hreflangExcludes: [],
      requireJsonLd: 'organization+website',
    })
    routes.push({
      url: `${prefix}/careers`,
      file: `${filePrefix}careers/index.html`,
      locale,
      path: '/careers',
      pageType: 'careers',
      hreflangExcludes: [],
      requireJsonLd: hasVacancies ? 'item-list' : null,
    })
    for (const v of vacancies ?? []) {
      routes.push({
        url: `${prefix}/careers/${v.slug}`,
        file: `${filePrefix}careers/${v.slug}/index.html`,
        locale,
        path: `/careers/${v.slug}`,
        pageType: 'vacancy',
        hreflangExcludes: vacancyHreflangExcludes(v.slug, perLocaleVacancies),
        requireJsonLd: 'job-posting-breadcrumb',
      })
    }
  }
  return routes
}

// ---------------------------------------------------------------------------
// 3. robots.txt + sitemap.xml (task §2) — plain static files, no React page
//    exists for these, so they are generated directly here.
// ---------------------------------------------------------------------------
const AI_CRAWLERS = [
  'GPTBot',
  'ClaudeBot',
  'Claude-Web',
  'PerplexityBot',
  'Google-Extended',
  'CCBot',
  'Bytespider',
]

/** @returns {string} */
function buildRobotsTxt() {
  const lines = ['User-agent: *', 'Allow: /', '']
  for (const bot of AI_CRAWLERS) {
    lines.push(`User-agent: ${bot}`, 'Allow: /', '')
  }
  lines.push(`Sitemap: ${SITE_ORIGIN}/sitemap.xml`)
  return lines.join('\n') + '\n'
}

function xmlEscape(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** @param {string} locale @param {string} path - root-relative, e.g. `/careers/foo` (no trailing slash) @returns {string} absolute, trailing-slash-terminated URL. */
function localizedUrl(locale, path) {
  const prefix = localePrefix(locale)
  if (path === '/') return `${SITE_ORIGIN}${prefix === '' ? '/' : `${prefix}/`}`
  return `${SITE_ORIGIN}${prefix}${path}/`
}

/**
 * Ground-truth expected alternate hrefs for `path` (locale-agnostic,
 * root-relative) — one per locale not in `excludeLocales`, in `LOCALES`
 * order, PLUS `x-default` (the `en` URL) last. Shared by
 * `buildXhtmlAlternates()` below (sitemap) and `assertAlternatesMatch()`
 * above (page-identity verification) so both compute the exact same
 * expected set from the exact same inputs — see that function's doc.
 *
 * @param {string} path
 * @param {string[]} excludeLocales
 * @returns {string[]}
 */
function computeAlternateHrefs(path, excludeLocales) {
  const hrefs = LOCALES.filter((l) => !excludeLocales.includes(l)).map((l) => localizedUrl(l, path))
  hrefs.push(localizedUrl(DEFAULT_LOCALE, path))
  return hrefs
}

/**
 * task-landing-i18n.md (plan §4 A7) — every `<url>` carries an
 * `<xhtml:link rel="alternate">` per locale (excluding `excludeLocales`,
 * plan §3/A10) plus `x-default` -> the `en` URL, same reciprocal cluster
 * `app/lib/seo.ts` `buildHreflangAlternates()` builds for the live
 * `<head>` tags — kept in sync by construction (both iterate `LOCALES`).
 *
 * @param {string} path
 * @param {string[]} excludeLocales
 * @returns {string}
 */
function buildXhtmlAlternates(path, excludeLocales) {
  const links = LOCALES.filter((l) => !excludeLocales.includes(l)).map(
    (l) =>
      `    <xhtml:link rel="alternate" hreflang="${l}" href="${xmlEscape(localizedUrl(l, path))}" />`,
  )
  links.push(
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${xmlEscape(localizedUrl(DEFAULT_LOCALE, path))}" />`,
  )
  return links.join('\n')
}

/**
 * @param {VacancyListItem[] | null} vacancies
 * @param {string} buildTime
 * @param {PerLocaleVacancies} perLocaleVacancies
 * @returns {string}
 */
function buildSitemapXml(vacancies, buildTime, perLocaleVacancies = {}) {
  // Trailing-slash-terminated — matches app/lib/seo.ts canonicalUrl() /
  // router.tsx trailingSlash: 'always' (see that file's comment for why):
  // sitemap URLs should be the exact canonical/200 form, not one that 301s.
  /** @type {{ loc: string, lastmod: string, alternates: string }[]} */
  const urls = []
  for (const locale of LOCALES) {
    urls.push({
      loc: localizedUrl(locale, '/'),
      lastmod: buildTime,
      alternates: buildXhtmlAlternates('/', []),
    })
    urls.push({
      loc: localizedUrl(locale, '/careers'),
      lastmod: buildTime,
      alternates: buildXhtmlAlternates('/careers', []),
    })
    for (const v of vacancies ?? []) {
      const excludeLocales = vacancyHreflangExcludes(v.slug, perLocaleVacancies)
      const path = `/careers/${v.slug}`
      // GSC "duplicate, Google chose different canonical" fix: an untranslated
      // locale's page is a fallback duplicate of `en` whose canonical points
      // at `en` (see `isUntranslatedVacancyRoute`) — it is still prerendered
      // (crawlable 200) but NOT advertised. Superseded backlog #177, which
      // listed it as a self-canonical page.
      if (excludeLocales.includes(locale)) continue
      urls.push({
        loc: localizedUrl(locale, path),
        lastmod: v.publishedAt,
        alternates: buildXhtmlAlternates(path, excludeLocales),
      })
    }
  }
  const body = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${xmlEscape(u.loc)}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n${u.alternates}\n  </url>`,
    )
    .join('\n')
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n' +
    `${body}\n` +
    '</urlset>\n'
  )
}

export {
  localePrefix,
  vacancyHreflangExcludes,
  buildRoutes,
  buildRobotsTxt,
  xmlEscape,
  localizedUrl,
  computeAlternateHrefs,
  buildXhtmlAlternates,
  buildSitemapXml,
}
