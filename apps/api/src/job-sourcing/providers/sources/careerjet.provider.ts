import { createHash } from 'node:crypto'
import { z } from 'zod'
import { DEFAULT_USER_AGENT } from '../../http/bounded-fetch'
import { encodeIdentityTuple } from '../../normalize/identity-key'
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
  OWN_REFERER,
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
 * Careerjet (`GET https://search.api.careerjet.net/v4/query`), the aggregator's publisher search
 * API as documented on careerjet.com/partners/api (read 2026-11-29).
 *
 * STATUS: KEY-GATED. It runs only with the publisher key and the server egress IP. The fixture is one
 * authenticated capture from the production server (2026-12-26, `__fixtures__/careerjet`); what
 * follows as "observed" comes from that one response. Only `locale_code=en_GB` was observed, not
 * `de_DE` or `pl_PL`.
 *
 * - AUTH is HTTP Basic with the publisher key as the USERNAME and an empty password, as Reed does:
 *   `base64("<key>:")`. The key is CAREERJET_AFFID.
 * - `user_ip` and `user_agent` are REQUIRED: "the IP address / user agent string of the user whose
 *   action(s) triggered the API call". A scheduled run is triggered by this server, so both are the
 *   server's own: the user agent is the transport's `DEFAULT_USER_AGENT`, never a browser string
 *   (NO_EVASION), and the IP is CAREERJET_USER_IP, the server's public egress address, configured
 *   because the code cannot know it. Never guessed, never looked up through a third-party echo.
 * - `Referer` is REQUIRED ("the page from which the API call was triggered"): the fixed
 *   `OWN_REFERER`, the CRM's own origin (NO_EVASION); the JSON header allowlist admits referer
 *   with exactly that value. The transport drops it on a cross-host hop.
 * - PAGING is `page` (1 to 10) with `page_size` (1 to 100). Observed: 20 jobs for `page_size=5`, so
 *   a page shorter than the requested size does not end the walk. It ends on an empty page or at the
 *   reported `pages`. `maxPages` (ceiling: the documented page 10) bounds one run; a run stopped by
 *   it is PAGE_CAP, PARTIAL. No cursor is kept: `sort=date` lists shift, so every run starts at page 1.
 * - IDENTITY: a job carries no id, and its `url` is `jobviewtrack.com/v2/<opaque token>`, probably
 *   issued per search (one capture cannot show it). The id is `careerjetNativeId`.
 * - A `type: "LOCATIONS"` answer (an ambiguous location) is not a job list: it is PARSE_DRIFT, so a
 *   seeded config that triggers it is visible, never an empty success.
 * - `date` is observed as `Fri, 25 Dec 2026 07:46:45 GMT`; the documentation writes it without the
 *   space after the comma. Both are RFC 2822 to the normalizer.
 * - `description` is observed as a short fragment around the matched keyword, with `<b>` tags.
 * - NON_IT titles (the funnel's verdict) are skipped before validation: a search on a
 *   broad keyword also finds sales roles.
 */

export const CAREERJET_SOURCE_STATUS = {
  blocked: false,
  permission: 'KEY_REQUIRED',
  reason:
    'runs only with the Careerjet publisher key and the server egress IP (CAREERJET_AFFID, CAREERJET_USER_IP); the payload was observed in one authenticated capture from the production server on 2026-12-26 (locale en_GB only; de_DE and pl_PL were not observed)',
} as const

export const CAREERJET_ADAPTER_VERSION = 'careerjet-2'
export const CAREERJET_NAMESPACE = 'careerjet'
const ENDPOINT = 'https://search.api.careerjet.net/v4/query'
/** The documented range of `page_size`. */
export const CAREERJET_MAX_PAGE_SIZE = 100
/** The documented `page` maximum, which one run may walk whole. */
export const CAREERJET_MAX_PAGES_CEILING = 10
export const CAREERJET_TEXT_MAX_CHARS = 100
const LOCALE_CODE = /^[a-z]{2}_[A-Z]{2}$/

const configSchema = baseSourceConfigSchema
  .extend({
    namespace: z.literal(CAREERJET_NAMESPACE).default(CAREERJET_NAMESPACE),
    keywords: z.string().min(1).max(CAREERJET_TEXT_MAX_CHARS),
    location: z.string().min(1).max(CAREERJET_TEXT_MAX_CHARS).optional(),
    localeCode: z.string().regex(LOCALE_CODE),
    pageSize: z.number().int().min(1).max(CAREERJET_MAX_PAGE_SIZE).default(CAREERJET_MAX_PAGE_SIZE),
    maxPages: z.number().int().min(1).max(CAREERJET_MAX_PAGES_CEILING).default(1),
  })
  .strict()
  .refine((c) => c.query === null, {
    message: 'Careerjet search text lives in keywords / location',
  })
  .refine((c) => c.window === null, { message: 'Careerjet has no date window' })
type Config = z.infer<typeof configSchema>

const itemSchema = z.object({
  title: boundedString(ORIGINAL_LIMITS.title),
  company: optionalString(ORIGINAL_LIMITS.companyName),
  locations: optionalString(ORIGINAL_LIMITS.location),
  description: optionalString(ORIGINAL_LIMITS.description),
  date: dateRaw(),
  url: urlString(),
})
type Item = z.infer<typeof itemSchema>

/** `jobs` stays OPAQUE so one bad posting is isolated instead of failing the page. */
const envelopeSchema = z.object({
  type: z.literal('JOBS'),
  jobs: z.array(z.unknown()),
  pages: z.number().int().min(0).nullish(),
})
type Envelope = z.infer<typeof envelopeSchema>

/**
 * The posting's id (the payload has none, and the url token is probably new on each search). One
 * employer posting one title in the same places is one vacancy, so the date stays out: one capture
 * cannot show that it never moves. No company, no id: the store gate quarantines such a posting
 * (MISSING_COMPANY). The description is a keyword fragment: never part of it.
 */
function careerjetNativeId(item: Item): string | null {
  const [title, company, locations] = [item.title, item.company, item.locations].map((value) =>
    String(value ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim(),
  )
  if (company === '') return null
  return createHash('sha256')
    .update(encodeIdentityTuple([title, company, locations]))
    .digest('hex')
}

/** `Authorization: Basic <base64("<key>:")>` - the key is the username, the password is empty. */
export function careerjetBasicAuth(apiKey: string): string {
  return `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}`
}

function makeSpec(
  apiKey: string,
  userIp: string,
  config: Config,
  meter: MeterOption,
): ApiJsonSourceSpec<Config, Envelope, Item> {
  return {
    type: 'CAREERJET_API',
    adapterVersion: CAREERJET_ADAPTER_VERSION,
    configSchema,
    envelopeSchema,
    itemSchema,
    meter,
    restartsEveryRun: true,
    pageRequest: (c, at) => {
      const url = new URL(ENDPOINT)
      url.searchParams.set('keywords', c.keywords)
      if (c.location !== undefined) url.searchParams.set('location', c.location)
      url.searchParams.set('locale_code', c.localeCode)
      url.searchParams.set('sort', 'date')
      url.searchParams.set('page', String(at.page))
      url.searchParams.set('page_size', String(c.pageSize))
      url.searchParams.set('user_ip', userIp)
      url.searchParams.set('user_agent', DEFAULT_USER_AGENT)
      return {
        request: {
          url: url.href,
          headers: {
            accept: 'application/json',
            authorization: careerjetBasicAuth(apiKey),
            // The v4 docs REQUIRE a Referer naming the calling page: our own CRM, never a spoof.
            referer: OWN_REFERER,
          },
        },
      }
    },
    extractItems: (envelope) => envelope.jobs,
    skipItem: (element) =>
      typeof element === 'object' &&
      element !== null &&
      'title' in element &&
      isNonItTitle(element.title),
    // Past page 10 this still names a next page when the source has one: `maxPages` then stops the
    // run as PAGE_CAP, and that page is never asked.
    nextCursor: (envelope, at) =>
      envelope.jobs.length === 0 || (envelope.pages != null && at.page >= envelope.pages)
        ? null
        : `after:${at.page}`,
    // No id in the payload: one is derived from the posting.
    nativeIdOf: careerjetNativeId,
    mapItem: (item, c) => ({
      namespace: c.namespace,
      nativeId: careerjetNativeId(item),
      url: item.url,
      title: item.title,
      companyName: item.company,
      location: item.locations,
      description: item.description,
      // `applicationUrl` is hashed and the url token is probably new on each search: the link is
      // stored as the posting url only, which is not hashed.
      applicationUrl: null,
      dates: [{ raw: item.date, contract: 'RFC_2822', semantics: 'PUBLISHED' }],
    }),
    scopeOf: (c) => ({
      namespace: c.namespace,
      query: JSON.stringify({
        keywords: c.keywords,
        location: c.location,
        localeCode: c.localeCode,
      }),
      configVersion: c.configVersion,
      window: null,
    }),
  }
}

export interface CareerjetOptions {
  /** `apiKey` is CAREERJET_AFFID, `companion` is CAREERJET_USER_IP. */
  credential: QuotaCredential
  /** How Careerjet bills this account. Default: one request is one REQUEST. */
  meter?: MeterOption
}

export function createCareerjetProvider(
  options: CareerjetOptions,
): ReportingJobSourceProvider<Validated<Config>> {
  const meter = resolveMeter(options.meter)
  return definePagedProvider({ type: 'CAREERJET_API', configSchema }, (config, ctx) => {
    // Before the reservation and before any network call: a source without its pair costs nothing.
    const userIp = requireCompanion(
      'CAREERJET_API',
      QUOTA_PROVIDER_COMPANION_ENV_KEY.careerjet,
      options.credential,
    )
    const apiKey = requireApiKey(
      'CAREERJET_API',
      QUOTA_PROVIDER_ENV_KEY.careerjet,
      options.credential,
    )
    return collectJsonPages(
      {
        ...makeSpec(apiKey, userIp, config, meter),
        // Not `pageSize`: the one capture got 20 jobs for `page_size=5`.
        limits: { maxPages: config.maxPages, maxItemsPerPage: CAREERJET_MAX_PAGE_SIZE },
      },
      config,
      // The key AND the `key:` form it travels in (base64 of the two differ), and the egress IP.
      withSecrets(ctx, [apiKey, `${apiKey}:`, userIp]),
    )
  })
}
