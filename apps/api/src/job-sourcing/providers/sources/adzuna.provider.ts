import { z } from 'zod'
import { ORIGINAL_LIMITS } from '../../normalize/observation'
import {
  QUOTA_PROVIDER_COMPANION_ENV_KEY,
  QUOTA_PROVIDER_ENV_KEY,
  type QuotaCredential,
} from '../../quota-credentials'
import {
  type ApiJsonSourceSpec,
  baseSourceConfigSchema,
  collectJsonPages,
  definePagedProvider,
} from '../api-json.provider'
import type { ReportingJobSourceProvider, Validated } from '../reporting-provider'
import { boundedString, dateRaw, optionalString, urlString } from './as'
import { isNonItTitle } from './non-it-title'
import {
  type MeterOption,
  requireApiKey,
  requireCompanion,
  resolveMeter,
  withSecrets,
} from './quota-provider'

/**
 * Adzuna (`GET https://api.adzuna.com/v1/api/jobs/{country}/search/{page}`), the aggregator's
 * documented search API (developer.adzuna.com, read 2026-11-29).
 *
 * STATUS: KEY-GATED, payload VERIFIED by the controlled authenticated smoke of 2026-11-29 from the
 * production server (`__fixtures__/adzuna/search-smoke.json`: a numeric-string `id`, an https
 * `redirect_url`, ISO-8601 `created` with `Z`, `count` present). HELD BLOCKED by
 * `ADZUNA_SOURCE_STATUS`: the terms page read the same day limits a commercial organisation to a
 * 14-day trial and then requires a licence agreement, which is an open owner decision.
 *
 * - AUTH is two query parameters, `app_id` and `app_key` (ADZUNA_APP_ID / ADZUNA_APP_KEY), the only
 *   documented way. Every `FetchRequest.url` is therefore a credential, as with Jooble: both values
 *   are registered on the ctx the loop gets, so the loop redacts them (in every encoding) before it
 *   truncates any report field. Nothing here logs, traces or throws the URL.
 * - `app_id` IS PUBLIC, `app_key` IS SECRET. The documented `redirect_url` carries
 *   `utm_source=<8 hex>`, which looks like the app id: Adzuna puts its attribution id into every
 *   link it hands out, and its terms may require that attribution. So the link is stored as given,
 *   `utm_source` and all. The app id stays registered for redaction in reports anyway. `app_key`
 *   never appears in a link or any stored field; the spec pins both facts.
 * - LINKS: the documented `redirect_url` is `http://`. A link on an exact Adzuna site host is
 *   upgraded to https (`adzunaLink`); any other host keeps the stored-link rule (https only).
 * - COUNTRY is in the path. Ukraine is not covered; the manifest seeds pl, de and gb (assumption,
 *   recorded in the PR). `category=it-jobs` is the IT category tag the documented results carry.
 * - PAGING is the 1-based page in the path with `results_per_page`. The walk ends on a short page,
 *   when `count` is reached, or at `maxPages` (ceiling `ADZUNA_MAX_PAGES_CEILING`).
 * - UNVERIFIED: the `results_per_page` maximum (50 here is a fence, not a belief), whether `id` is a
 *   string or a number (both are read), and that `count` is present; it is optional.
 * - `created` is ISO-8601 with a zone in the documented example; a zoneless one is MISSING_ZONE.
 * - NON_IT titles (the funnel's verdict) are skipped before validation, as in GermanTechJobs: an IT
 *   category still lists sales and recruiting roles.
 */

export const ADZUNA_SOURCE_STATUS = {
  blocked: true,
  permission: 'KEY_REQUIRED',
  reason:
    'the controlled authenticated smoke of 2026-11-29 from the production server verified the field names and the date format (status 200), but the terms read the same day permit a commercial organisation a 14 day trial and then require a licence agreement; held blocked until the owner decides (runs only with ADZUNA_APP_ID, ADZUNA_APP_KEY)',
} as const

export const ADZUNA_ADAPTER_VERSION = 'adzuna-1'
export const ADZUNA_NAMESPACE = 'adzuna'
const ENDPOINT = 'https://api.adzuna.com/v1/api/jobs'
export const ADZUNA_MAX_RESULTS_PER_PAGE = 50
export const ADZUNA_MAX_PAGES_CEILING = 5
export const ADZUNA_TEXT_MAX_CHARS = 100
export const ADZUNA_IT_CATEGORY = 'it-jobs'
/** The country codes of Adzuna's search API. */
export const ADZUNA_COUNTRIES = [
  'at',
  'au',
  'be',
  'br',
  'ca',
  'ch',
  'de',
  'es',
  'fr',
  'gb',
  'in',
  'it',
  'mx',
  'nl',
  'nz',
  'pl',
  'sg',
  'us',
  'za',
] as const

const configSchema = baseSourceConfigSchema
  .extend({
    namespace: z.literal(ADZUNA_NAMESPACE).default(ADZUNA_NAMESPACE),
    country: z.enum(ADZUNA_COUNTRIES),
    what: z.string().min(1).max(ADZUNA_TEXT_MAX_CHARS).optional(),
    category: z.literal(ADZUNA_IT_CATEGORY).default(ADZUNA_IT_CATEGORY),
    maxDaysOld: z.number().int().min(1).max(90).optional(),
    resultsPerPage: z
      .number()
      .int()
      .min(1)
      .max(ADZUNA_MAX_RESULTS_PER_PAGE)
      .default(ADZUNA_MAX_RESULTS_PER_PAGE),
    maxPages: z.number().int().min(1).max(ADZUNA_MAX_PAGES_CEILING).default(1),
  })
  .strict()
  .refine((c) => c.query === null, { message: 'Adzuna search text lives in what / category' })
  .refine((c) => c.window === null, { message: 'Adzuna has no date window; use maxDaysOld' })
type Config = z.infer<typeof configSchema>

/**
 * Adzuna's own site domains, bare and `www.`, one per search country (the national site each country
 * code maps to; not every one is confirmed against a real link). An EXACT list: a suffix match would
 * also upgrade `evil-adzuna.com`.
 */
const ADZUNA_SITE_DOMAINS = [
  'adzuna.at',
  'adzuna.com.au',
  'adzuna.be',
  'adzuna.com.br',
  'adzuna.ca',
  'adzuna.ch',
  'adzuna.de',
  'adzuna.es',
  'adzuna.fr',
  'adzuna.co.uk',
  'adzuna.in',
  'adzuna.it',
  'adzuna.com.mx',
  'adzuna.nl',
  'adzuna.co.nz',
  'adzuna.pl',
  'adzuna.sg',
  'adzuna.com',
  'adzuna.co.za',
]
const ADZUNA_LINK_HOSTS = new Set(ADZUNA_SITE_DOMAINS.flatMap((d) => [d, `www.${d}`]))

/**
 * The documented `redirect_url` is `http://`, and a stored link must be https. Only a link on an
 * Adzuna host is upgraded; any other link is returned untouched and meets the usual rule.
 */
export function adzunaLink(raw: string): string {
  if (!URL.canParse(raw)) return raw
  const url = new URL(raw)
  if (url.protocol !== 'http:' || !ADZUNA_LINK_HOSTS.has(url.hostname)) return raw
  url.protocol = 'https:'
  return url.href
}

const named = (max: number) => z.object({ display_name: optionalString(max) }).nullish()

const itemSchema = z.object({
  id: z.union([z.string().min(1).max(100), z.number().int().min(1)]),
  title: boundedString(ORIGINAL_LIMITS.title),
  company: named(ORIGINAL_LIMITS.companyName),
  location: named(ORIGINAL_LIMITS.location),
  description: optionalString(ORIGINAL_LIMITS.description),
  created: dateRaw(),
  redirect_url: urlString(),
})
type Item = z.infer<typeof itemSchema>

/** `results` stays OPAQUE so one bad posting is isolated instead of failing the page. */
const envelopeSchema = z.object({
  results: z.array(z.unknown()),
  count: z.number().int().min(0).nullish(),
})
type Envelope = z.infer<typeof envelopeSchema>

/** The one definition of identity, used by the spec's `nativeIdOf` AND by the mapping. */
const adzunaNativeId = (item: Item): string => String(item.id)

function makeSpec(
  appId: string,
  appKey: string,
  config: Config,
  meter: MeterOption,
): ApiJsonSourceSpec<Config, Envelope, Item> {
  return {
    type: 'ADZUNA_API',
    adapterVersion: ADZUNA_ADAPTER_VERSION,
    configSchema,
    envelopeSchema,
    itemSchema,
    meter,
    pageRequest: (c, at) => {
      const url = new URL(`${ENDPOINT}/${c.country}/search/${at.page}`)
      url.searchParams.set('app_id', appId)
      url.searchParams.set('app_key', appKey)
      url.searchParams.set('results_per_page', String(c.resultsPerPage))
      if (c.what !== undefined) url.searchParams.set('what', c.what)
      url.searchParams.set('category', c.category)
      if (c.maxDaysOld !== undefined) url.searchParams.set('max_days_old', String(c.maxDaysOld))
      url.searchParams.set('sort_by', 'date')
      url.searchParams.set('content-type', 'application/json')
      return { request: { url: url.href, headers: { accept: 'application/json' } } }
    },
    extractItems: (envelope) => envelope.results,
    skipItem: (element) =>
      typeof element === 'object' &&
      element !== null &&
      'title' in element &&
      isNonItTitle(element.title),
    nextCursor: (envelope, at) => {
      if (envelope.results.length < config.resultsPerPage) return null
      const seen = (at.page - 1) * config.resultsPerPage + envelope.results.length
      const total = envelope.count
      if (total != null && seen >= total) return null
      return `page:${at.page + 1}`
    },
    nativeIdOf: adzunaNativeId,
    mapItem: (item, c) => ({
      namespace: c.namespace,
      nativeId: adzunaNativeId(item),
      url: adzunaLink(item.redirect_url),
      title: item.title,
      companyName: item.company?.display_name ?? null,
      location: item.location?.display_name ?? null,
      description: item.description,
      applicationUrl: adzunaLink(item.redirect_url),
      dates: [{ raw: item.created, contract: 'ISO_ZONED', semantics: 'PUBLISHED' }],
    }),
    scopeOf: (c) => ({
      namespace: c.namespace,
      query: JSON.stringify({
        country: c.country,
        what: c.what,
        category: c.category,
        maxDaysOld: c.maxDaysOld,
      }),
      configVersion: c.configVersion,
      window: null,
    }),
  }
}

export interface AdzunaOptions {
  /** `apiKey` is ADZUNA_APP_KEY, `companion` is ADZUNA_APP_ID. */
  credential: QuotaCredential
  /** How Adzuna bills this account. Default: one request is one REQUEST. */
  meter?: MeterOption
}

export function createAdzunaProvider(
  options: AdzunaOptions,
): ReportingJobSourceProvider<Validated<Config>> {
  const meter = resolveMeter(options.meter)
  return definePagedProvider({ type: 'ADZUNA_API', configSchema }, (config, ctx) => {
    // Before the reservation and before any network call: a source without its pair costs nothing.
    const appId = requireCompanion(
      'ADZUNA_API',
      QUOTA_PROVIDER_COMPANION_ENV_KEY.adzuna,
      options.credential,
    )
    const appKey = requireApiKey('ADZUNA_API', QUOTA_PROVIDER_ENV_KEY.adzuna, options.credential)
    return collectJsonPages(
      {
        ...makeSpec(appId, appKey, config, meter),
        limits: { maxPages: config.maxPages, maxItemsPerPage: config.resultsPerPage },
      },
      config,
      withSecrets(ctx, [appKey, appId]),
    )
  })
}
