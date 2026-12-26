// Shared prerender constants (copies of app/lib/seo.ts and app/i18n/locale.ts);
// imported by prerender.mjs and its sibling split modules, and re-exported by prerender.mjs.

// Copy of app/lib/seo.ts SITE_ORIGIN (the source of truth). This is a plain
// Node ESM script outside the Vite/TS build graph, so it cannot import it;
// `prerender-seo.spec.ts` fails if the two differ.
export const SITE_ORIGIN = 'https://cheekycheese.tech'

// Copy of app/i18n/locale.ts LOCALES/DEFAULT_LOCALE (the source of truth) —
// same duplication rationale as SITE_ORIGIN above (plain Node ESM script,
// cannot import a `.ts` module with `as const`/type syntax without a build
// step); `prerender-seo.spec.ts` fails if they differ.
// task-landing-i18n.md — owner scope-change 2026-07-25: 5 locales.
//
// NOT JUST a route list any more (2026-07-31 rate-limit fix) —
// `estimateRequestWeight()` below derives a vacancy route's expected request
// count from `LOCALES.length` (mirroring NON_DEFAULT_LOCALES.length in
// app/lib/api.ts's fetchVacancyHreflangExcludes()). A 6th locale added here
// without a matching change on the app side would UNDER-count that weight,
// silently thinning the rate-limit pacing's safety margin — currently ~40
// requests of slack (RATE_LIMIT_BUDGET 60 vs a real 6-per-vacancy-route
// count), so one added locale does not bite today. `prerender-seo.spec.ts`
// keeps this array equal to the app's LOCALES, so the two cannot drift.
/**
 * @typedef {{ slug: string, publishedAt: string, isFallback: boolean }} VacancyListItem
 * @typedef {Record<string, VacancyListItem[] | null>} PerLocaleVacancies - keyed by locale, mirrors `app/lib/api.ts` `fetchVacancyHreflangExcludes()`'s own per-locale-list source (`null` = that locale's list fetch failed).
 * @typedef {{ url: string, file: string, locale?: string, path: string, pageType: 'home' | 'careers' | 'vacancy', hreflangExcludes: string[], requireJsonLd: 'organization+website' | 'item-list' | 'job-posting-breadcrumb' | null }} PrerenderRoute
 */

export const LOCALES = ['en', 'uk', 'ru', 'es', 'pt']
export const DEFAULT_LOCALE = 'en'
