import { z } from 'zod'
import { ORIGINAL_LIMITS } from '../../normalize/observation'
import {
  type ApiJsonSourceSpec,
  baseSourceConfigSchema,
  collectJsonPages,
  definePagedProvider,
  type PageTarget,
} from '../api-json.provider'
import {
  boundedString,
  optionalStringArray,
  dateRaw,
  optionalString,
  positiveSafeInt,
  salaryAmount,
  salaryWord,
  slugString,
  urlString,
} from './as'
import { periodIn, salaryOf } from '../../normalize/salary'

/**
 * Jobicy (`https://jobicy.com/api/jobs`), the public list endpoint with CURSOR pagination.
 *
 * - SCOPE: the public feed carries only the last 7 days, with a 3-hour publication delay, so the
 *   scope is the WINDOW `[now - 7d, now - 3h]` and a run never claims FULL_INVENTORY. The window is
 *   reported, not sent: the API takes no date parameters. `overlapMs` is 0 because a restart must
 *   not claim a window older than the API can serve.
 * - CURSOR LIFETIME: a cursor is valid for 24 h from the FIRST request of a traversal; after that
 *   the provider answers HTTP 400. A capped run stores its cursor, and the next run resumes from
 *   it, so a daily schedule would wedge on a stale cursor forever. The cursor we hand the loop is
 *   therefore `v1.<traversal start>.<provider cursor>`: past 23 h (one hour of margin) or when
 *   the cursor is not ours, the provider cursor is dropped and the walk starts again from the
 *   first page. The traversal start is read from the attempt's window, not from a wall clock, so
 *   the behaviour is a function of the inputs.
 * - LINKS: `url` is the Jobicy listing and, per the terms, the destination of every Apply, so it is
 *   both the source posting URL and the application URL.
 * - METERED STATUS CALLS (`/api/jobs/status`, lifecycle) are NOT made here. The named owner is
 *   Task 4.6 ("status refreshes bounded/metered/resumable").
 */

export const JOBICY_ADAPTER_VERSION = 'jobicy-2'
export const JOBICY_NAMESPACE = 'jobicy'
const ENDPOINT = 'https://jobicy.com/api/jobs'
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
export const JOBICY_FEED_DAYS = 7
export const JOBICY_PUBLICATION_DELAY_MS = 3 * HOUR_MS
/** Documented cursor lifetime is 24 h; one hour of margin. */
export const JOBICY_CURSOR_TRUSTED_MS = 23 * HOUR_MS
export const JOBICY_MAX_COUNT = 200
export const JOBICY_MAX_PAGES_CEILING = 10
/**
 * Per-request timeout: a ~690 KB page aborted at the 15 s transport default on prod (2026-11-23,
 * 15.8 s). 30 s still aborted twice (2026-11-25, 31 s; 2026-11-28, 30 s), so the 60 s transport
 * ceiling; 10 pages x 60 s stays inside the 60 min run deadline.
 */
export const JOBICY_TIMEOUT_MS = 60_000

const configSchema = baseSourceConfigSchema
  .extend({
    namespace: z.literal(JOBICY_NAMESPACE).default(JOBICY_NAMESPACE),
    count: z.number().int().min(1).max(JOBICY_MAX_COUNT).default(100),
    maxPages: z.number().int().min(1).max(JOBICY_MAX_PAGES_CEILING).default(5),
    industry: slugString(50).optional(),
    geo: slugString(50).optional(),
    tag: z.string().min(1).max(100).optional(),
  })
  .strict()
  .refine((c) => c.query === null, { message: 'Jobicy filters live in industry / geo / tag' })
  .refine((c) => c.window === null, { message: 'Jobicy has no date parameters' })
type Config = z.infer<typeof configSchema>

const itemSchema = z.object({
  id: positiveSafeInt(),
  url: urlString(),
  jobTitle: boundedString(ORIGINAL_LIMITS.title),
  /** Documented as possibly empty: an empty one is quarantined by the observation builder. */
  companyName: boundedString(ORIGINAL_LIMITS.companyName),
  jobIndustry: optionalStringArray(ORIGINAL_LIMITS.tags, ORIGINAL_LIMITS.tag),
  jobType: optionalStringArray(20, 50),
  jobGeo: optionalString(ORIGINAL_LIMITS.location),
  jobLevel: optionalString(100),
  jobDescription: optionalString(ORIGINAL_LIMITS.description),
  salaryMin: salaryAmount(),
  salaryMax: salaryAmount(),
  salaryCurrency: salaryWord(),
  salaryPeriod: salaryWord(),
  pubDate: dateRaw(),
})
type Item = z.infer<typeof itemSchema>

/** `yearly` and `hourly` are observed in the captures; `monthly` is the same family's spelling. */
const jobicyPeriod = periodIn({ yearly: 'YEAR', monthly: 'MONTH', hourly: 'HOUR' })

/** The structured salary (sources-17), or `null`. */
export const jobicySalaryOf = (item: Item) =>
  salaryOf(item.salaryMin, item.salaryMax, item.salaryCurrency, jobicyPeriod(item.salaryPeriod))

/** `jobs` stays OPAQUE so one bad job is isolated. `success: false` on a 200 is drift. */
const envelopeSchema = z.object({
  jobs: z.array(z.unknown()),
  nextCursor: z.string().min(1).nullish(),
  success: z.literal(true).optional(),
})
type Envelope = z.infer<typeof envelopeSchema>

// ---------------------------------------------------------------------------
// The cursor we own
// ---------------------------------------------------------------------------

/** The attempt's clock, as the window's upper edge. Offsets from `now` cancel in every age. */
function clockOf(at: PageTarget): number {
  if (at.window === null) throw new Error('Jobicy requires a window on every page target')
  return at.window.to.getTime()
}

function packCursor(startedAtMs: number, providerCursor: string): string {
  return `v1.${startedAtMs}.${providerCursor}`
}

function unpackCursor(
  cursor: string | null,
): { startedAtMs: number; providerCursor: string } | null {
  // Optional chaining makes "no cursor yet" a non-match without a separate null branch.
  const m = cursor?.match(/^v1\.(\d+)\.(.+)/s)
  return m ? { startedAtMs: Number(m[1]), providerCursor: String(m[2]) } : null
}

/** The provider cursor to send (or none) and when this traversal started. */
function traversalOf(at: PageTarget): { startedAtMs: number; providerCursor: string | null } {
  const clock = clockOf(at)
  const stored = unpackCursor(at.cursor)
  if (
    stored !== null &&
    clock >= stored.startedAtMs &&
    clock - stored.startedAtMs < JOBICY_CURSOR_TRUSTED_MS
  ) {
    return stored
  }
  return { startedAtMs: clock, providerCursor: null }
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

/** `Belgium,  Germany,  UK` -> `Belgium, Germany, UK`. Nothing left is '', which the normalizer cleans to null. */
function geoText(raw: string | null): string {
  return (raw ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .join(', ')
}

/** The provider returns `Any` when no level is specified. */
function levelHint(raw: string | null): string | null {
  const level = raw?.trim() ?? ''
  // An empty level is cleaned to null by the normalizer.
  return level === 'Any' ? null : level
}

function scopeQuery(config: Config): string | null {
  const filters = {
    ...(config.geo !== undefined && { geo: config.geo }),
    ...(config.industry !== undefined && { industry: config.industry }),
    ...(config.tag !== undefined && { tag: config.tag }),
  }
  return Object.keys(filters).length === 0 ? null : JSON.stringify(filters)
}

export const jobicySpec: ApiJsonSourceSpec<Config, Envelope, Item> = {
  type: 'JOBICY_API',
  adapterVersion: JOBICY_ADAPTER_VERSION,
  configSchema,
  envelopeSchema,
  itemSchema,
  pageRequest: (config, at) => {
    const url = new URL(ENDPOINT)
    url.searchParams.set('count', String(config.count))
    if (config.geo !== undefined) url.searchParams.set('geo', config.geo)
    if (config.industry !== undefined) url.searchParams.set('industry', config.industry)
    if (config.tag !== undefined) url.searchParams.set('tag', config.tag)
    const { providerCursor } = traversalOf(at)
    if (providerCursor !== null) url.searchParams.set('cursor', providerCursor)
    return {
      request: {
        url: url.href,
        headers: { accept: 'application/json' },
        timeoutMs: JOBICY_TIMEOUT_MS,
      },
    }
  },
  extractItems: (envelope) => envelope.jobs,
  nextCursor: (envelope, at) =>
    envelope.nextCursor == null
      ? null
      : packCursor(traversalOf(at).startedAtMs, envelope.nextCursor),
  nativeIdOf: (item) => String(item.id),
  mapItem: (item, config) => {
    return {
      namespace: config.namespace,
      nativeId: String(item.id),
      url: item.url,
      title: item.jobTitle,
      companyName: item.companyName,
      location: geoText(item.jobGeo),
      description: item.jobDescription,
      remote: true,
      // An empty join is cleaned to null by the normalizer.
      employmentType: item.jobType.join(', '),
      seniorityHint: levelHint(item.jobLevel),
      tags: item.jobIndustry,
      applicationUrl: item.url,
      // A null raw date is skipped by the date policy, so no presence check is needed here.
      dates: [{ raw: item.pubDate, contract: 'ISO_ZONED', semantics: 'PUBLISHED' }],
      salary: jobicySalaryOf(item),
    }
  },
  scopeOf: (config, now) => ({
    namespace: config.namespace,
    query: scopeQuery(config),
    configVersion: config.configVersion,
    window: {
      from: new Date(now.getTime() - JOBICY_FEED_DAYS * DAY_MS),
      to: new Date(now.getTime() - JOBICY_PUBLICATION_DELAY_MS),
    },
  }),
  overlapMs: 0,
}

export const jobicyProvider = definePagedProvider(jobicySpec, (config, ctx) =>
  collectJsonPages(
    { ...jobicySpec, limits: { maxPages: config.maxPages, maxItemsPerPage: config.count } },
    config,
    ctx,
  ),
)
