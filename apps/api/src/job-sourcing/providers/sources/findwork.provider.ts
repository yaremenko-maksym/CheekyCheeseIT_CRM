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
  positiveSafeInt,
  urlString,
} from './as'
import { isNonItTitle } from './non-it-title'
import { type MeterOption, requireApiKey, resolveMeter, withSecrets } from './quota-provider'

/**
 * Findwork (`GET https://findwork.dev/api/jobs/`), a developer job aggregator's API.
 *
 * STATUS: KEY-GATED, VERIFIED against the controlled authenticated smoke of 2026-11-29 from the
 * production server (`__fixtures__/findwork/jobs-smoke.json`): the field names read below, a
 * string `id`, an ISO-8601 `date_posted` with `Z`, and a `next` that is `?page=2` on the same
 * endpoint. The official documentation is behind a sign-in. See `FINDWORK_SOURCE_STATUS`.
 *
 * - AUTH is the header `Authorization: Token <token>`. The token never enters the URL.
 * - PAGING: the envelope is `{count, next, previous, results}`. `next` is an absolute URL chosen by
 *   the provider, so it is read ONLY as "there is another page" and never requested: the adapter
 *   builds `?page=<n>` on its own endpoint itself. The walk ends on a null `next`, an empty page, or
 *   `maxPages`. The smoke's `next` (`?page=2&remote=true&search=developer`) confirms `page`.
 * - METERED like Reed: one request is one REQUEST against `findwork:api-main`, which the seed delta
 *   creates with an A1 default cap; no limit is published where we can read it.
 */

export const FINDWORK_SOURCE_STATUS = {
  blocked: false,
  permission: 'KEY_REQUIRED',
  reason:
    'runs only with the Findwork token (FINDWORK_API_TOKEN); the controlled authenticated smoke of 2026-11-29 from the production server verified the field names, a string id and the date format (status 200); the developer page is behind a sign-in and states no public terms',
} as const

export const FINDWORK_ADAPTER_VERSION = 'findwork-1'
export const FINDWORK_NAMESPACE = 'findwork'
const ENDPOINT = 'https://findwork.dev/api/jobs/'
export const FINDWORK_MAX_PAGES_CEILING = 5
/** A fence, not the page size (which is unpublished): a page over it is refused. */
export const FINDWORK_MAX_ITEMS_PER_PAGE = 100
export const FINDWORK_TEXT_MAX_CHARS = 100
const NATIVE_ID_MAX_CHARS = 200

const configSchema = baseSourceConfigSchema
  .extend({
    namespace: z.literal(FINDWORK_NAMESPACE).default(FINDWORK_NAMESPACE),
    search: z.string().min(1).max(FINDWORK_TEXT_MAX_CHARS).optional(),
    location: z.string().min(1).max(FINDWORK_TEXT_MAX_CHARS).optional(),
    remote: z.literal(true).optional(),
    maxPages: z.number().int().min(1).max(FINDWORK_MAX_PAGES_CEILING).default(1),
  })
  .strict()
  .refine((c) => c.query === null, { message: 'Findwork search text lives in search / location' })
  .refine((c) => c.window === null, { message: 'Findwork has no date window' })
type Config = z.infer<typeof configSchema>

const itemSchema = z.object({
  // A string in the smoke capture (`Mr2AxEM`); the third-party clients read a number, kept too.
  id: z.union([positiveSafeInt(), z.string().min(1).max(NATIVE_ID_MAX_CHARS)]),
  role: boundedString(ORIGINAL_LIMITS.title),
  company_name: boundedString(ORIGINAL_LIMITS.companyName),
  location: optionalString(ORIGINAL_LIMITS.location),
  remote: z
    .boolean()
    .nullish()
    .transform((v) => v ?? null),
  employment_type: optionalString(ORIGINAL_LIMITS.tag),
  url: urlString(),
  text: optionalHtmlString(ORIGINAL_LIMITS.description),
  date_posted: dateRaw(),
  keywords: optionalStringArray(ORIGINAL_LIMITS.tags, ORIGINAL_LIMITS.tag),
})
type Item = z.infer<typeof itemSchema>

/** `results` stays OPAQUE so one bad job is isolated instead of failing the page. */
const envelopeSchema = z.object({
  results: z.array(z.unknown()),
  next: z.string().nullish(),
})
type Envelope = z.infer<typeof envelopeSchema>

/** The one definition of identity, used by the spec's `nativeIdOf` AND by the mapping. */
const findworkNativeId = (item: Item): string => String(item.id)

function makeSpec(token: string, meter: MeterOption): ApiJsonSourceSpec<Config, Envelope, Item> {
  return {
    type: 'FINDWORK_API',
    adapterVersion: FINDWORK_ADAPTER_VERSION,
    configSchema,
    envelopeSchema,
    itemSchema,
    meter,
    pageRequest: (c, at) => {
      // Always our own endpoint: the provider's `next` link is never the request target.
      const url = new URL(ENDPOINT)
      if (c.search !== undefined) url.searchParams.set('search', c.search)
      if (c.location !== undefined) url.searchParams.set('location', c.location)
      if (c.remote === true) url.searchParams.set('remote', 'true')
      url.searchParams.set('page', String(at.page))
      return {
        request: {
          url: url.href,
          headers: { accept: 'application/json', authorization: `Token ${token}` },
        },
      }
    },
    extractItems: (envelope) => envelope.results,
    // A NON_IT title (the funnel's verdict) is not a software role: skipped before validation.
    skipItem: (element) =>
      typeof element === 'object' &&
      element !== null &&
      'role' in element &&
      isNonItTitle(element.role),
    nextCursor: (envelope, at) =>
      envelope.next != null && envelope.results.length > 0 ? `page:${at.page + 1}` : null,
    nativeIdOf: findworkNativeId,
    mapItem: (item, c) => ({
      namespace: c.namespace,
      nativeId: findworkNativeId(item),
      url: item.url,
      title: item.role,
      companyName: item.company_name,
      location: item.location,
      description: item.text,
      // Stryker disable next-line StringLiteral: equivalent - the normalizer reads every kind other than 'text' as HTML (normalize/observation.ts).
      descriptionKind: 'html',
      remote: item.remote,
      employmentType: item.employment_type,
      tags: [...new Set(item.keywords)],
      applicationUrl: item.url,
      dates: [{ raw: item.date_posted, contract: 'ISO_ZONED', semantics: 'PUBLISHED' }],
    }),
    scopeOf: (c) => ({
      namespace: c.namespace,
      query: JSON.stringify({ search: c.search, location: c.location, remote: c.remote }),
      configVersion: c.configVersion,
      window: null,
    }),
  }
}

export interface FindworkOptions {
  credential: QuotaCredential
  /** How Findwork bills this account. Default: one request is one REQUEST. */
  meter?: MeterOption
}

export function createFindworkProvider(
  options: FindworkOptions,
): ReportingJobSourceProvider<Validated<Config>> {
  const meter = resolveMeter(options.meter)
  return definePagedProvider({ type: 'FINDWORK_API', configSchema }, (config, ctx) => {
    // Before the reservation and before any network call: a source without a token costs nothing.
    const token = requireApiKey('FINDWORK_API', QUOTA_PROVIDER_ENV_KEY.findwork, options.credential)
    return collectJsonPages(
      {
        ...makeSpec(token, meter),
        limits: { maxPages: config.maxPages, maxItemsPerPage: FINDWORK_MAX_ITEMS_PER_PAGE },
      },
      config,
      withSecrets(ctx, [token]),
    )
  })
}
