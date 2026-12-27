import { z } from 'zod'
import { atsJobKey } from '../../identity/ats-job-key'
import {
  buildSourceObservation,
  type RawObservationFields,
  type SourceObservation,
} from '../../normalize/observation'
import { type Random, jitteredGapMs } from '../../scheduling/jitter'
import { extractJobPostings, type JsonLdJobPosting } from '../../structuring/json-ld'
import { xmlPort } from '../../xml/bounded-xml-port'
import { DEFAULT_XML_LIMITS } from '../../xml/xml-limits'
import type { XmlElementNode, XmlLimits } from '../../xml/xml-port'
import { findChildren } from '../../xml/xml-tree'
import { baseSourceConfigSchema } from '../api-json.provider'
import { type Sleep } from '../html/html-ports'
import {
  buildCollectionBatch,
  buildInvalidSample,
  buildRequestReport,
  type CollectionContext,
  type CollectionCounts,
  type CollectionErrorCode,
  type InvalidSample,
  type RequestReport,
  type StopReason,
  type ValidatedCheckpoint,
} from '../reporting-provider'
import { decodeXmlBody } from '../xml-source.provider'
import { RobotsPolicy } from '../../structuring/robots-policy'
import { jsonLdDates } from './listing-detail.collector'
import { createMeteredFetch, isHostFailure, type Failure } from './metered-fetch'
import {
  hasDeclaredSitemap,
  goesOnAfterFailure,
  isNotRobotsFile,
  MAX_REDIRECTED_DETAILS,
  ROBOTS_MAX_BYTES,
  ROBOTS_PRODUCT_TOKEN,
} from './robots-file'
import {
  siteIdentityKey,
  identityUrlOf,
  detailsToReadOf,
  detailQueue,
  countsTowardDrift,
  isDetailDrift,
  isHostDown,
} from './sitemap-choice'
import type { SitemapJob, SitemapResult, SitemapJsonLdSite } from './sitemap-choice'

export {
  siteIdentityKey,
  identityUrlOf,
  DRIFT_WINDOW_MS,
  hexIdCreatedAtMs,
  lastmodCreatedAtMs,
  detailsToReadOf,
  turningSelectionOf,
  detailQueue,
  countsTowardDrift,
  isDetailDrift,
  isHostDown,
  canonicalUrlOf,
  selectByCanonical,
} from './sitemap-choice'
export type { SitemapJob, SitemapResult, SitemapJsonLdSite } from './sitemap-choice'

/**
 * The sitemap + JSON-LD adapter (sources-12, generalised in sources-13): a job board that lists
 * every posting in a sitemap and describes each on its own page with one JSON-LD `JobPosting`.
 * Parsed deterministically; no model. Next Level Jobs, The Hub, JustJoin.it and Landing.jobs are
 * each one `SitemapJsonLdSite` on it; only what really differs between them is a field here.
 *
 * A DELTA SOURCE. A run reads the sitemap, asks the store which postings it already holds
 * (`ctx.heldIdentityKeys`), and fetches the detail page of at most `maxDetails` of the rest, in the
 * site's own newest-first order. A held posting is never re-fetched.
 *
 * COVERAGE. The sitemap is the inventory once every allowed part of it was read: a held posting it
 * lists is present although its page is not re-read, so such a run is FULL_INVENTORY and a posting
 * the sitemap no longer lists is closed (`presence.listingComplete`, backlog 470). Any other run is
 * PARTIAL.
 */

/** The most child sitemaps a sitemap index may name, each one request. */
export const MAX_SITEMAP_PARTS = 2

export interface SitemapJsonLdBounds {
  /** Detail pages fetched per run, at most. */
  readonly maxDetails: number
  /** The floor of the gap before every request after the first. */
  readonly minGapMs: number
}

export interface SitemapJsonLdDeps {
  readonly sleep: Sleep
  readonly random: Random
}

/**
 * The ONE ATS-hosted job every candidate apply link names, or null: none, a link that is not an
 * ATS-hosted job, or two distinct jobs. A wrong apply URL would merge two postings, so any doubt
 * answers null (dedup lost for that posting, never poisoned).
 */
export function oneAtsHostedJob(urls: Iterable<string>): string | null {
  const found = new Map<string, string>()
  for (const url of urls) {
    const key = atsJobKey(url)
    if (key === null || key.scope !== 'ATS_HOSTED') return null
    if (!found.has(key.key)) found.set(key.key, url)
  }
  return found.size === 1 ? [...found.values()][0]! : null
}

/** A site's config: its namespace and the base fields, no query, no window. */
export function sitemapConfigSchema(namespace: string, name: string) {
  return baseSourceConfigSchema
    .extend({ namespace: z.literal(namespace).default(namespace) })
    .strict()
    .refine((c) => c.query === null, { message: `${name} has no search parameter` })
    .refine((c) => c.window === null, { message: `${name} has no date window` })
}

interface SiteConfig {
  readonly namespace: string
  readonly configVersion: number
}

/** The default limits with another byte cap (and optionally parse budget and element cap). */
export function sitemapLimits(
  maxBytes: number,
  maxWallClockMs?: number,
  maxElements?: number,
): XmlLimits {
  return {
    ...DEFAULT_XML_LIMITS,
    maxBytes,
    ...(maxWallClockMs === undefined ? {} : { maxWallClockMs }),
    ...(maxElements === undefined ? {} : { maxElements }),
  }
}

type Decoded =
  | { readonly ok: true; readonly root: XmlElementNode; readonly fingerprint: string | undefined }
  | { readonly ok: false; readonly message: string }

/**
 * The sitemap decode, with its envelope fingerprint: the root and the names along it, with the record
 * elements (`url`, `sitemap`) skipped, so it moves when the root changes (`urlset` to `sitemapindex`),
 * not when the tags inside a record change.
 * The collector observes it for the first document of a run only (`collectSitemapJsonLd`); child sitemaps are not observed.
 */
export function decodeSitemap(site: SitemapJsonLdSite, bodyText: string): Decoded {
  const decoded = decodeXmlBody(bodyText, site.sitemapLimits, xmlPort, ['url', 'sitemap'])
  return decoded.ok
    ? { ok: true, root: decoded.value.root, fingerprint: decoded.fingerprint }
    : { ok: false, message: decoded.message }
}

function jobsOf(site: SitemapJsonLdSite, root: XmlElementNode): SitemapResult {
  if (root.localName !== 'urlset') return { ok: false, message: `root is <${root.localName}>` }
  const seen = new Set<string>()
  const jobs: SitemapJob[] = []
  for (const entry of findChildren(root, 'url')) {
    const loc = findChildren(entry, 'loc')[0]
    // Stryker disable next-line StringLiteral: any fallback fails jobUrl the same way; the missing-<loc> case is tested
    const url = loc?.text.trim() ?? ''
    const listedId = site.jobUrl.exec(url)?.[1]
    if (listedId === undefined) continue
    // The id is the identity: one spelling of it, whatever case the sitemap lists.
    const id = listedId.toLowerCase()
    if (seen.has(id)) continue
    seen.add(id)
    if (site.order === 'LASTMOD') {
      const raw = findChildren(entry, 'lastmod')[0]?.text.trim()
      // Stryker disable next-line ConditionalExpression: equivalent, Date.parse(undefined) is NaN too
      const ms = raw === undefined ? Number.NaN : Date.parse(raw)
      jobs.push({ id, url, lastmod: Number.isNaN(ms) ? null : ms })
    } else {
      jobs.push({ id, url })
    }
  }
  return { ok: true, jobs }
}

/** Every job URL of a `<urlset>` sitemap, once each, in document order. A non-job `<loc>` is skipped. */
export function parseSitemapOf(site: SitemapJsonLdSite, bodyText: string): SitemapResult {
  const decoded = decodeSitemap(site, bodyText)
  return decoded.ok ? jobsOf(site, decoded.root) : decoded
}

/**
 * The child sitemaps a `<sitemapindex>` names that the site allows, at most `MAX_SITEMAP_PARTS`:
 * the highest-numbered first when the pattern numbers them (group 1), else in index order.
 */
export function sitemapPartsOf(pattern: RegExp, root: XmlElementNode): string[] {
  return pickParts(allowedPartsOf(pattern, root))
}

/**
 * Each allowed part once, in index order, with its number (group 1; NaN when it is empty or
 * missing). A Map keeps the first position of a repeated URL and de-dups in linear time: an
 * index may list thousands of parts (SR4-H-1, PR #1498).
 */
function allowedPartsOf(pattern: RegExp, root: XmlElementNode): Map<string, number> {
  const parts = new Map<string, number>()
  for (const entry of findChildren(root, 'sitemap')) {
    // Stryker disable next-line StringLiteral: any fallback fails the pattern the same way
    const url = findChildren(entry, 'loc')[0]?.text.trim() ?? ''
    const match = pattern.exec(url)
    // An empty or missing group is no number (`Number('')` would be part 0).
    if (match !== null) parts.set(url, match[1] ? Number(match[1]) : NaN)
  }
  return parts
}

function pickParts(parts: Map<string, number>): string[] {
  // A part the pattern does not number, or a number past the safe range: no number to sort on,
  // so every part stays in index order.
  if (![...parts.values()].every(Number.isSafeInteger)) {
    return [...parts.keys()].slice(0, MAX_SITEMAP_PARTS)
  }
  return [...parts]
    .sort(([, a], [, b]) => b - a)
    .slice(0, MAX_SITEMAP_PARTS)
    .map(([url]) => url)
}

/** The page's JobPosting, mapped. */
export function mapSitePosting(
  site: SitemapJsonLdSite,
  posting: JsonLdJobPosting,
  job: SitemapJob,
  applyUrl: string | null,
): RawObservationFields {
  return {
    provider: site.type,
    adapterVersion: site.adapterVersion,
    namespace: site.namespace,
    nativeId: job.id,
    url: applyUrl ?? posting.url ?? job.url,
    title: posting.title,
    companyName: posting.hiringOrganization,
    location: posting.jobLocations.length > 0 ? posting.jobLocations.join('; ') : null,
    description: posting.description,
    descriptionKind: site.descriptionKind,
    remote: posting.jobLocationType === 'TELECOMMUTE' ? true : null,
    employmentType: posting.employmentType[0] ?? null,
    tags: posting.skills,
    applicationUrl: applyUrl,
    salary: posting.baseSalary,
    dates: jsonLdDates(posting),
  }
}

/** A sitemap read: its jobs, or (an index) the child sitemaps still to read. */
interface Listing {
  readonly ok: true
  readonly jobs: SitemapJob[]
  readonly parts: string[]
  /** The envelope fingerprint of the decoded document (`decodeSitemap`). */
  readonly fingerprint: string | undefined
  /** Every allowed child is in `parts`: none was cut by `MAX_SITEMAP_PARTS` (backlog 470). */
  readonly whole: boolean
}

/** A listing that failed; `fingerprint` is set when the document decoded but its content was refused. */
interface ListingFailure {
  readonly ok: false
  readonly message: string
  readonly fingerprint?: string | undefined
}

function readListing(
  site: SitemapJsonLdSite,
  bodyText: string,
  partPattern: RegExp | undefined,
): Listing | ListingFailure {
  const decoded = decodeSitemap(site, bodyText)
  if (!decoded.ok) return decoded
  if (partPattern !== undefined && decoded.root.localName === 'sitemapindex') {
    const allowed = allowedPartsOf(partPattern, decoded.root)
    const parts = pickParts(allowed)
    if (parts.length === 0)
      return {
        ok: false,
        message: 'the index names no allowed child sitemap',
        fingerprint: decoded.fingerprint,
      }
    return {
      ok: true,
      jobs: [],
      parts,
      fingerprint: decoded.fingerprint,
      whole: parts.length === allowed.size,
    }
  }
  const listed = jobsOf(site, decoded.root)
  return listed.ok
    ? { ok: true, jobs: listed.jobs, parts: [], fingerprint: decoded.fingerprint, whole: true }
    : { ...listed, fingerprint: decoded.fingerprint }
}

const emptyCounts = (): CollectionCounts => ({
  raw: 0,
  normalized: 0,
  invalid: 0,
  quarantined: 0,
  discarded: 0,
})

const scopeOf = (config: SiteConfig) => ({
  namespace: config.namespace,
  query: null,
  configVersion: config.configVersion,
  window: null,
})

/** One run of a site: the sitemap (and its parts), then the unseen details. */
export async function collectSitemapJsonLd(
  site: SitemapJsonLdSite,
  bounds: SitemapJsonLdBounds,
  deps: SitemapJsonLdDeps,
  config: SiteConfig,
  ctx: CollectionContext,
) {
  const scope = scopeOf(config)
  // Drawn once, first, before any gap: this run's turning offset (D-1).
  const turn = deps.random()
  const observations: SourceObservation[] = []
  const requests: RequestReport[] = []
  const samples: InvalidSample[] = []
  const counts = emptyCounts()
  let checkpoint: ValidatedCheckpoint | null = null
  let pagesCompleted = 0
  let stop: StopReason = 'PAGE_CAP'
  // Backlog 470: the listing is the inventory once it was read whole; set only then.
  // Stryker disable next-line BooleanLiteral: unobservable, every path that keeps this initial value ends on ERROR or CANCELLED (the meter budget covers every listing request, see listRequests), and deriveCoverage makes those PARTIAL first
  let listed: { held: string[]; whole: boolean } = { held: [], whole: false }

  const report = (
    at: number,
    url: string,
    status: number | null,
    startedAt: Date,
    cost: RequestReport['cost'],
    error: Failure | null,
    endedAt: Date = ctx.now(),
  ) =>
    requests.push(
      buildRequestReport(
        {
          attempt: 1,
          page: at,
          url,
          status,
          startedAt,
          endedAt,
          cost,
          error: error === null ? null : { code: error.code, message: error.message },
        },
        ctx.secrets,
      ),
    )
  // Stryker disable next-line ConditionalExpression: a backstop the run never reaches; a site without parts makes at most 1 + maxDetails requests whatever this adds
  const listRequests = 1 + (site.sitemapPart === undefined ? 0 : MAX_SITEMAP_PARTS)
  // robots.txt, every sitemap document, the detail cap.
  const metered = createMeteredFetch(ctx, 1 + listRequests + bounds.maxDetails, report)
  const finish = () =>
    buildCollectionBatch({
      observations,
      // Every run lists the sitemap and never resumes from a stored position. It ends on PAGE_CAP
      // or a failure; on PAGE_CAP with the listing read whole the listing is the inventory
      // (`presence.listingComplete`, backlog 470), otherwise its coverage is PARTIAL.
      // Stryker disable next-line BooleanLiteral: unobservable, see above (deriveCoverage)
      facts: {
        stop,
        pagesCompleted,
        counts,
        scope,
        resumed: false,
        presence: { held: listed.held, quarantined: [], notOpen: 0, listingComplete: listed.whole },
      },
      requests,
      checkpoint,
      invalidSamples: samples,
    })
  let page = 1

  // H-1 (task sources-16): robots.txt of the site's origin, read ONCE per run, before anything else,
  // and fail closed exactly as the listing collector does (a 3xx, a refusal, a 5xx, or a 200 that
  // is not a robots file end the run; an empty file or a 404 allows all). Reported at page 1, with
  // the sitemap, so no later page number moves.
  const origin = new URL(site.sitemapUrl).origin
  const robotsUrl = `${origin}/robots.txt`
  const robotsFetched = await metered(
    page,
    {
      url: robotsUrl,
      headers: { accept: 'text/plain' },
      maxBytes: ROBOTS_MAX_BYTES,
      followRedirects: false,
    },
    true,
  )
  if (!robotsFetched.ok) {
    stop = robotsFetched.stop
    return finish()
  }
  const notRobots =
    robotsFetched.status === 200 &&
    isNotRobotsFile(robotsFetched.bodyText, robotsFetched.headers['content-type'])
  report(
    page,
    robotsUrl,
    robotsFetched.status,
    robotsFetched.startedAt,
    robotsFetched.cost,
    notRobots
      ? {
          code: 'PARSE_DRIFT',
          message: 'robots: the body is not a robots.txt file',
          status: robotsFetched.status,
        }
      : null,
  )
  if (notRobots) {
    stop = 'ERROR'
    return finish()
  }

  // F2 (task sources-16): when the sitemap is read from a CDN via sitemapRequestUrl (Branch 1 authority),
  // assert that the robots.txt body already in hand explicitly declares it with a Sitemap: line.
  if (
    site.sitemapRequestUrl !== undefined &&
    !hasDeclaredSitemap(robotsFetched.bodyText, [
      site.sitemapUrl,
      site.sitemapRequestUrl(site.sitemapUrl),
    ])
  ) {
    report(page, site.sitemapUrl, null, ctx.now(), null, {
      code: 'ACCESS_POLICY',
      message: 'robots: sitemap not declared',
      status: null,
    })
    stop = 'ERROR'
    return finish()
  }

  const robots = new RobotsPolicy({
    productToken: ROBOTS_PRODUCT_TOKEN,
    fetchRobots: () =>
      Promise.resolve({
        status: robotsFetched.status,
        bodyText: robotsFetched.bodyText,
        headers: {},
        etag: null,
      }),
  })

  /**
   * Robots, then the gap, before every request after robots. Returns false when the run must stop (already reported).
   * Any non-ALLOWED verdict fails the run closed: another origin or an unhonourable crawl delay was never judged.
   */
  const beforeRequest = async (url: string): Promise<boolean> => {
    const check = await robots.check(url, { baseOrigin: origin })
    if (check.verdict !== 'ALLOWED') {
      report(page, url, null, ctx.now(), null, {
        code: 'ACCESS_POLICY',
        message: `robots: ${check.reason}`,
        status: null,
      })
      stop = 'ERROR'
      return false
    }
    const gapMs = Math.max(bounds.minGapMs, (check.crawlDelaySeconds ?? 0) * 1000)
    try {
      await deps.sleep(jitteredGapMs(gapMs, deps.random), ctx.signal)
    } catch {
      report(page, url, null, ctx.now(), null, {
        code: 'CANCELLED',
        message: 'the run was cancelled before this request',
        status: null,
      })
      stop = 'CANCELLED'
      return false
    }
    return true
  }

  /**
   * One sitemap document: fetched, decoded and read as a job list (or, given `partPattern`, as an index
   * of child sitemaps), with exactly ONE request report. null when the run must stop. `observe`: the
   * run's first document observes its envelope fingerprint whenever it decoded, even when its content
   * then stops the run; child sitemaps never observe (no resume in this collector).
   */
  const readSitemap = async (
    url: string,
    partPattern: RegExp | undefined,
    observe: boolean,
  ): Promise<Listing | null> => {
    if (!(await beforeRequest(url))) return null
    const requestUrl = site.sitemapRequestUrl?.(url) ?? url
    const listed = await metered(
      page,
      {
        url: requestUrl,
        headers: { accept: 'application/xml' },
        maxBytes: site.sitemapLimits.maxBytes,
        followRedirects: false,
      },
      false,
      true,
    )
    if (!listed.ok) {
      stop = listed.stop
      return null
    }
    // H-2: an unfollowed redirect on a sitemap is drift: the site moved it, and we never follow.
    const read: Listing | ListingFailure =
      listed.status >= 300
        ? { ok: false, message: `redirected (HTTP ${listed.status})` }
        : readListing(site, listed.bodyText, partPattern)
    report(
      page,
      requestUrl,
      listed.status,
      listed.startedAt,
      listed.cost,
      read.ok
        ? null
        : { code: 'PARSE_DRIFT', message: `sitemap: ${read.message}`, status: listed.status },
    )
    if (observe && read.fingerprint !== undefined) ctx.observeEnvelope?.(read.fingerprint)
    if (!read.ok) {
      stop = 'ERROR'
      return null
    }
    return read
  }

  const first = await readSitemap(site.sitemapUrl, site.sitemapPart, true)
  if (first === null) return finish()
  const jobs = first.jobs
  const seen = new Set<string>()
  for (const part of first.parts) {
    page += 1
    const listed = await readSitemap(part, undefined, false)
    if (listed === null) return finish()
    for (const j of listed.jobs) {
      if (seen.has(j.id)) continue
      seen.add(j.id)
      jobs.push(j)
    }
  }
  const sitemapUrl = site.sitemapUrl

  let held: ReadonlySet<string>
  try {
    held = (await ctx.heldIdentityKeys?.(jobs.map((j) => siteIdentityKey(site, j.id)))) ?? new Set()
  } catch (error) {
    report(page, sitemapUrl, null, ctx.now(), null, {
      code: 'PERSISTENCE',
      message: `the held postings could not be read: ${error instanceof Error ? error.message : 'the store failed'}`,
      status: null,
    })
    stop = 'ERROR'
    return finish()
  }

  const allowed: SitemapJob[] = []
  const disallowed: SitemapJob[] = []
  for (const job of jobs) {
    const check = await robots.check(job.url, { baseOrigin: origin })
    if (check.verdict !== 'ALLOWED') {
      if (check.reason === 'DISALLOWED_BY_ROBOTS') {
        if (!held.has(siteIdentityKey(site, job.id))) disallowed.push(job)
        continue
      }
      report(page, job.url, null, ctx.now(), null, {
        code: 'ACCESS_POLICY',
        message: `robots: ${check.reason}`,
        status: null,
      })
      stop = 'ERROR'
      return finish()
    }
    allowed.push(job)
  }

  if (disallowed.length > 0) {
    samples.push(
      buildInvalidSample(
        page,
        `robots: DISALLOWED_BY_ROBOTS (${disallowed.length} jobs)`,
        { url: disallowed[0]!.url },
        ctx.secrets,
      ),
    )
  }

  if (jobs.length > 0 && allowed.length === 0) {
    report(page, sitemapUrl, null, ctx.now(), null, {
      code: 'ACCESS_POLICY',
      message: 'robots: every job page disallowed',
      status: null,
    })
    stop = 'ERROR'
    return finish()
  }
  // Every sitemap document read and no allowed part cut: a held posting it lists is present, and
  // one it no longer lists is gone, however many detail pages the budget leaves unread. CR-M-2: only
  // with the held lookup; without it a held posting left unread would be absent from the run.
  listed = {
    held: jobs.map((j) => siteIdentityKey(site, j.id)).filter((key) => held.has(key)),
    whole: first.whole && ctx.heldIdentityKeys !== undefined,
  }

  // Bad pages that count toward drift: only those of postings created within DRIFT_WINDOW_MS.
  let recentInvalid = 0
  let redirects = 0
  let failed = 0
  let lastFailure: CollectionErrorCode | null = null
  // Stryker disable next-line ArrayDeclaration: a seeded string is no time, so `countsTowardDrift` never counts it.
  const failedCreatedAtMs: (number | null)[] = []
  const nowMs = ctx.now().getTime()
  const due = detailsToReadOf(site, allowed, held, bounds.maxDetails, turn)
  // Within the run's page bound: a full selection leaves no room for the extra read.
  const control =
    due.length < bounds.maxDetails
      ? allowed.find((j) => held.has(siteIdentityKey(site, j.id)))
      : undefined
  let controlAnswered = false
  const looksDown = () =>
    counts.raw === 0 && !controlAnswered && isHostDown(failedCreatedAtMs, nowMs)
  const nextJob = detailQueue(due, control, looksDown)
  for (let job = nextJob(); job !== undefined; job = nextJob()) {
    page += 1
    if (!(await beforeRequest(job.url))) break
    // A 404 or a 410 (gone, H-4) and an unfollowed 3xx (H-2) come back as answers.
    const fetched = await metered(
      page,
      { url: job.url, headers: { accept: 'text/html' }, followRedirects: false },
      true,
      true,
      true,
    )
    if (!fetched.ok) {
      // Already reported. One page the host cannot serve must not hide every page after it.
      if (isHostFailure(fetched) && goesOnAfterFailure(++failed, due)) {
        lastFailure = fetched.code
        failedCreatedAtMs.push(site.createdAtMs(job))
        continue
      }
      stop = fetched.stop
      break
    }
    failed = 0
    if (job === control) controlAnswered = true
    // H-5: exactly ONE request report per fetch, carrying the error the page ended with.
    const fetchedAt = ctx.now()
    const reportPage = (error: Failure | null) =>
      report(page, job.url, fetched.status, fetched.startedAt, fetched.cost, error, fetchedAt)
    // No page: the posting left between the sitemap and its page (404, 410), or a redirect whose
    // target is never requested. Nothing to record, and never drift; redirects in a row are a block.
    if (fetched.status >= 300) {
      // Stryker disable next-line EqualityOperator: only a 3xx, 404 or 410 reaches here (metered refuses every other status >= 400), so < 400 and <= 400 agree
      redirects = fetched.status < 400 ? redirects + 1 : 0
      if (redirects >= MAX_REDIRECTED_DETAILS) {
        reportPage({
          code: 'ACCESS_POLICY',
          message: `${redirects} job pages in a row answered with a redirect (HTTP ${fetched.status})`,
          status: fetched.status,
        })
        stop = 'ERROR'
        break
      }
      reportPage(null)
      continue
    }
    redirects = 0
    counts.raw += 1
    // Both sides by their normalised URL; the fetch above kept the sitemap's own spelling (D-4).
    const postings = extractJobPostings(fetched.bodyText, { now: ctx.now() }).postings.map((p) => ({
      ...p,
      url: p.url && identityUrlOf(site, p.url),
    }))
    const identityJob = { ...job, url: identityUrlOf(site, job.url) }
    const selected = site.select(postings, identityJob, fetched.bodyText, ctx.now())
    if (selected.kind !== 'match') {
      reportPage(null)
      counts.invalid += 1
      if (countsTowardDrift(site.createdAtMs(job), nowMs)) recentInvalid += 1
      samples.push(
        buildInvalidSample(page, `json-ld: ${selected.kind}`, { url: job.url }, ctx.secrets),
      )
      continue
    }
    const applyUrl = site.applyUrl?.(fetched.bodyText, identityJob) ?? null
    const built = buildSourceObservation(
      mapSitePosting(site, selected.posting, identityJob, applyUrl),
      {
        now: ctx.now(),
      },
    )
    if (!built.ok) {
      reportPage(null)
      counts.quarantined += 1
      samples.push(buildInvalidSample(page, built.reason, { url: job.url }, ctx.secrets))
      continue
    }
    const next: ValidatedCheckpoint = {
      configVersion: config.configVersion,
      policyVersion: ctx.policyVersion,
      adapterVersion: site.adapterVersion,
      position: { kind: 'RESTART', page },
      completedAt: ctx.now(),
    }
    try {
      await ctx.checkpoints.savePage({ observations: [built.observation], checkpoint: next })
    } catch (error) {
      counts.discarded += 1
      reportPage({
        code: 'PERSISTENCE',
        message: error instanceof Error ? error.message : 'the page could not be persisted',
        status: fetched.status,
      })
      stop = 'ERROR'
      break
    }
    reportPage(null)
    counts.normalized += 1
    observations.push(built.observation)
    checkpoint = next
    pagesCompleted += 1
    // Read whole, but no apply button: a renamed button stops ATS dedup silently (D-3).
    if (site.hasApplyButton?.(fetched.bodyText) === false) {
      samples.push(buildInvalidSample(page, 'apply-button: none', { url: job.url }, ctx.secrets))
    }
  }
  // Pages were stepped over and none was read: a host that is down, not a clean run. A 404 between
  // them is an answer, but no page read; any answer of the held page read again says the host is up.
  // A page read without a usable posting is the drift rule's.
  if (
    stop === 'PAGE_CAP' &&
    // Stryker disable next-line ConditionalExpression: only narrows the type; `isHostDown` is false without a failure.
    lastFailure !== null &&
    looksDown()
  ) {
    report(page, sitemapUrl, null, ctx.now(), null, {
      code: lastFailure,
      message: 'no job page could be read: the host failed to serve them',
      status: null,
    })
    stop = 'ERROR'
  }
  // Drift, not bad luck: most pages read had no usable posting. Fails the run so health sees it.
  // CR-L-1 (PR #1443), the choice: a bad page counts only while its posting is under a day old. A
  // page that keeps failing is never held, so it is read again every run; counted forever, a few of
  // them would fail every run once new postings are few. A real markup change breaks the new
  // postings too, and those are inside the window. A 404 never counts: it is an answer (the posting
  // left), not a page we could not read. Older bad pages still leave their invalid sample.
  if (stop === 'PAGE_CAP' && isDetailDrift(recentInvalid, counts.normalized)) {
    report(page, sitemapUrl, null, ctx.now(), null, {
      code: 'PARSE_DRIFT',
      message: `${recentInvalid} of ${counts.raw} job pages had no matching JSON-LD JobPosting`,
      status: null,
    })
    stop = 'ERROR'
  }
  return finish()
}
