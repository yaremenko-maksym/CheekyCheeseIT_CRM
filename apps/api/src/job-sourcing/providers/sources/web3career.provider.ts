import { z } from 'zod'
import { ORIGINAL_LIMITS } from '../../normalize/observation'
import { QUOTA_PROVIDER_ENV_KEY, type QuotaCredential } from '../../quota-credentials'
import {
  type ApiJsonSourceSpec,
  baseSourceConfigSchema,
  collectJsonPages,
  definePagedProvider,
} from '../api-json.provider'
import type { ReportingJobSourceProvider, Validated } from '../reporting-provider'
import {
  boundedString,
  dateRaw,
  optionalHtmlString,
  optionalString,
  optionalStringArray,
  optionalUrlString,
  positiveSafeInt,
  slugString,
  urlString,
} from './as'
import { isNonItTitle } from './non-it-title'
import { type MeterOption, requireApiKey, resolveMeter, withSecrets } from './quota-provider'

/**
 * Web3.career (`GET https://web3.career/api/v1`), the Web3 job board's Jobs API.
 *
 * STATUS: KEY-GATED, VERIFIED against the controlled authenticated smoke of 2026-11-29 from the
 * production server (`__fixtures__/web3career/api-v1-smoke.json`): the mixed root array, a numeric
 * `id`, and the real field names `date` (RFC 2822) and `is_remote`; the documented `postedAt`,
 * `remote` and `url` are absent. See `WEB3CAREER_SOURCE_STATUS`.
 *
 * - AUTH is the `token` query parameter. The token is percent-encoded and appended LAST, and the
 *   report states its own `token=[REDACTED]` form, so the reported URL never carries it whoever
 *   registered what.
 * - ONE REQUEST A RUN. `limit` (1-100) is the API's only paging control: there is no cursor, page
 *   or offset, so a run reads the latest `limit` jobs and `nextCursor` is always `null`.
 * - THE ROOT IS A MIXED ARRAY: metadata strings first, the jobs as the first element that is itself
 *   an array. The documentation warns that the root may hold job objects directly and that the
 *   shape is not stable, so both forms are read; a root with neither is PARSE_DRIFT.
 * - TERMS: every job must link back through its `apply_url`, unmodified. It is carried as the
 *   application URL exactly as received (`url.href` keeps the query string).
 * - METERED like Reed: one request is one REQUEST against `web3career:api-main`, which the seed
 *   delta creates with an A1 default cap; the API publishes no limit (only a 429 answer).
 */

export const WEB3CAREER_SOURCE_STATUS = {
  blocked: false,
  permission: 'KEY_REQUIRED',
  reason:
    'runs only with the Web3.career token (WEB3CAREER_API_TOKEN); the controlled authenticated smoke of 2026-11-29 from the production server verified the field names (date, is_remote) and the date format (status 200); the terms require a followed link back through apply_url',
} as const

export const WEB3CAREER_ADAPTER_VERSION = 'web3career-2'
export const WEB3CAREER_NAMESPACE = 'web3career'
const ENDPOINT = 'https://web3.career/api/v1'
/** The documented range of `limit`. */
export const WEB3CAREER_MAX_LIMIT = 100
/** The API has no paging, so one page is the whole run. */
export const WEB3CAREER_MAX_PAGES_CEILING = 1
export const WEB3CAREER_SLUG_MAX_CHARS = 64
const NATIVE_ID_MAX_CHARS = 200

const configSchema = baseSourceConfigSchema
  .extend({
    namespace: z.literal(WEB3CAREER_NAMESPACE).default(WEB3CAREER_NAMESPACE),
    limit: z.number().int().min(1).max(WEB3CAREER_MAX_LIMIT).default(WEB3CAREER_MAX_LIMIT),
    tag: slugString(WEB3CAREER_SLUG_MAX_CHARS).optional(),
    country: slugString(WEB3CAREER_SLUG_MAX_CHARS).optional(),
    remote: z.literal(true).optional(),
  })
  .strict()
  .refine((c) => c.query === null, {
    message: 'Web3.career filters live in tag / country / remote',
  })
  .refine((c) => c.window === null, { message: 'Web3.career has no date window' })
type Config = z.infer<typeof configSchema>

const itemSchema = z.object({
  // Documented as a string; a number is read as its decimal text.
  id: z.union([z.string().min(1).max(NATIVE_ID_MAX_CHARS), positiveSafeInt()]),
  title: boundedString(ORIGINAL_LIMITS.title),
  company: boundedString(ORIGINAL_LIMITS.companyName),
  location: optionalString(ORIGINAL_LIMITS.location),
  is_remote: z
    .boolean()
    .nullish()
    .transform((v) => v ?? null),
  description: optionalHtmlString(ORIGINAL_LIMITS.description),
  tags: optionalStringArray(ORIGINAL_LIMITS.tags, ORIGINAL_LIMITS.tag),
  apply_url: urlString(),
  url: optionalUrlString(),
  // RFC 2822 in the capture (`Sat, 28 Nov 2026 08:30:42 +0000`); `date_epoch` repeats it in seconds.
  date: dateRaw(),
})
type Item = z.infer<typeof itemSchema>

const isRecord = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The jobs of a root array: the first nested array, else the root's own objects. `null` when the
 * root holds neither (and is not empty), which the envelope refuses as drift.
 */
export function web3CareerJobs(root: readonly unknown[]): readonly unknown[] | null {
  const nested = root.find((el): el is unknown[] => Array.isArray(el))
  if (nested !== undefined) return nested
  const objects = root.filter(isRecord)
  return objects.length > 0 || root.length === 0 ? objects : null
}

/** The root stays OPAQUE per job, so one bad job is isolated instead of failing the run. */
const envelopeSchema = z.array(z.unknown()).refine((root) => web3CareerJobs(root) !== null, {
  message: 'the Web3.career root holds neither a job array nor job objects',
})
type Envelope = z.infer<typeof envelopeSchema>

/** The one definition of identity, used by the spec's `nativeIdOf` AND by the mapping. */
const web3CareerNativeId = (item: Item): string => String(item.id)

/** The request URL without the token: every filter, in a fixed order. */
export function web3CareerQueryUrl(config: Config): URL {
  const url = new URL(ENDPOINT)
  url.searchParams.set('limit', String(config.limit))
  url.searchParams.set('show_description', 'true')
  if (config.tag !== undefined) url.searchParams.set('tag', config.tag)
  if (config.country !== undefined) url.searchParams.set('country', config.country)
  if (config.remote === true) url.searchParams.set('remote', 'true')
  return url
}

function makeSpec(token: string, meter: MeterOption): ApiJsonSourceSpec<Config, Envelope, Item> {
  return {
    type: 'WEB3CAREER_API',
    adapterVersion: WEB3CAREER_ADAPTER_VERSION,
    configSchema,
    envelopeSchema,
    itemSchema,
    meter,
    pageRequest: (c) => {
      const base = web3CareerQueryUrl(c).href
      return {
        reportUrl: `${base}&token=[REDACTED]`,
        request: {
          url: `${base}&token=${encodeURIComponent(token)}`,
          headers: { accept: 'application/json' },
        },
      }
    },
    // Stryker disable next-line ArrayDeclaration: unreachable - the envelope refine already refused every root for which web3CareerJobs is null.
    extractItems: (envelope) => web3CareerJobs(envelope) ?? [],
    // A NON_IT title (the funnel's verdict) is not a software role: skipped before validation.
    skipItem: (element) =>
      typeof element === 'object' &&
      element !== null &&
      'title' in element &&
      isNonItTitle(element.title),
    nextCursor: () => null,
    nativeIdOf: web3CareerNativeId,
    mapItem: (item, c) => ({
      namespace: c.namespace,
      nativeId: web3CareerNativeId(item),
      url: item.url ?? item.apply_url,
      title: item.title,
      companyName: item.company,
      location: item.location,
      description: item.description,
      // Stryker disable next-line StringLiteral: equivalent - the normalizer reads every kind other than 'text' as HTML (normalize/observation.ts).
      descriptionKind: 'html',
      remote: item.is_remote,
      tags: [...new Set(item.tags)],
      // The terms: link back through `apply_url`, never modified.
      applicationUrl: item.apply_url,
      dates: [{ raw: item.date, contract: 'RFC_2822', semantics: 'PUBLISHED' }],
    }),
    scopeOf: (c) => ({
      namespace: c.namespace,
      query: JSON.stringify({ tag: c.tag, country: c.country, remote: c.remote }),
      configVersion: c.configVersion,
      window: null,
    }),
  }
}

export interface Web3CareerOptions {
  credential: QuotaCredential
  /** How Web3.career bills this account. Default: one request is one REQUEST. */
  meter?: MeterOption
}

export function createWeb3CareerProvider(
  options: Web3CareerOptions,
): ReportingJobSourceProvider<Validated<Config>> {
  const meter = resolveMeter(options.meter)
  return definePagedProvider({ type: 'WEB3CAREER_API', configSchema }, (config, ctx) => {
    // Before the reservation and before any network call: a source without a token costs nothing.
    const token = requireApiKey(
      'WEB3CAREER_API',
      QUOTA_PROVIDER_ENV_KEY.web3career,
      options.credential,
    )
    return collectJsonPages(
      {
        ...makeSpec(token, meter),
        limits: { maxPages: WEB3CAREER_MAX_PAGES_CEILING, maxItemsPerPage: config.limit },
      },
      config,
      // The raw token only: the redactor derives the percent-encoded wire form itself.
      withSecrets(ctx, [token]),
    )
  })
}
