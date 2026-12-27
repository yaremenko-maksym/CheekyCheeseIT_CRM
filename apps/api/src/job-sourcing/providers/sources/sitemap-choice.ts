import type { JobSourceType } from '@crm/shared'
import { buildIdentity } from '../../normalize/identity-key'
import { type IdentitySelection, type JsonLdJobPosting } from '../../structuring/json-ld'
import type { XmlLimits } from '../../xml/xml-port'

/** What a sitemap site declares, which of its jobs a run reads in detail, and how a job keeps its identity. */

export interface SitemapJob {
  readonly id: string
  readonly url: string
  /** Epoch ms of `<lastmod>`, read only for a site ordered by it (`null`: absent or unparseable). */
  readonly lastmod?: number | null
}

export type SitemapResult =
  | { readonly ok: true; readonly jobs: SitemapJob[] }
  | { readonly ok: false; readonly message: string }

export interface SitemapJsonLdSite {
  readonly type: JobSourceType
  readonly adapterVersion: string
  readonly namespace: string
  readonly sitemapUrl: string
  /**
   * The URL a sitemap document is requested at, for a site that serves its sitemaps from another
   * host behind a redirect (JustJoin.it, to its CDN): no redirect is followed (task sources-16,
   * H-2), so the canonical target is requested itself. robots.txt and the part pattern still judge
   * the site's own form. Absent: the listed URL is the request.
   */
  readonly sitemapRequestUrl?: (listed: string) => string
  /** The sitemap's limits: its byte cap and, for a large one, a wider parse budget. */
  readonly sitemapLimits: XmlLimits
  /** A job page URL; group 1 is its native id. Any other `<loc>` is skipped. */
  readonly jobUrl: RegExp
  /**
   * `ID`: the id sorts by creation (descending, as text). `NUMERIC_ID`: a decimal id that rises
   * with creation, compared as a number (descending). `LASTMOD`: by `<lastmod>`, newest first.
   */
  readonly order: 'ID' | 'NUMERIC_ID' | 'LASTMOD'
  /**
   * The child sitemaps a `<sitemapindex>` may name. Absent: an index is drift. Group 1, when the
   * pattern has one, is the part's number: the highest parts are read first (a Yoast index numbers
   * its parts oldest first, so the newest postings sit in the last part).
   */
  readonly sitemapPart?: RegExp
  readonly descriptionKind: 'html' | 'text'
  /**
   * When the posting was created, as far as the sitemap says (null: unknown). A bad page counts
   * toward drift only while its posting is younger than `DRIFT_WINDOW_MS` (CR-L-1, PR #1443).
   */
  readonly createdAtMs: (job: SitemapJob) => number | null
  /**
   * The page's posting for this job (the JSON-LD rarely carries the same key on every site). `now`
   * is the run's clock (`ctx.now()`), for a site that normalises a posting of its own.
   */
  readonly select: (
    postings: JsonLdJobPosting[],
    job: SitemapJob,
    html: string,
    now: Date,
  ) => IdentitySelection
  /**
   * The employer's original posting the page links for THIS job, when the site has one (dedup);
   * else null. `job` carries the identity URL and the lower-cased id.
   */
  readonly applyUrl?: (html: string, job: SitemapJob) => string | null
  /**
   * Whether the page carries the site's apply button, for a site that always has one (D-3, PR
   * #1443). A posting read whole without it leaves an `apply-button: none` sample: a renamed button
   * would otherwise stop ATS dedup silently. Absent: the site has no such notion, no sample.
   */
  readonly hasApplyButton?: (html: string) => boolean
}

/** The identity key a record of this posting is stored under (the same encoder the store uses). */
export function siteIdentityKey(
  site: Pick<SitemapJsonLdSite, 'type' | 'namespace'>,
  id: string,
): string {
  const built = buildIdentity({
    provider: site.type,
    namespace: site.namespace,
    nativeId: id,
    url: null,
  })
  // A sitemap id always builds; an id with no identity (the empty one) throws, and a spec pins it.
  if (!built.ok) throw new Error(`no identity for ${id}: ${built.reason}`)
  return built.identity.identityKey
}

/**
 * One indices-enabled copy of each site's `jobUrl`, compiled once (`d` only if the pattern lacks
 * it). `g` and `y` are dropped: the copy is shared across calls, and either flag would carry
 * `lastIndex` from one URL to the next.
 */
const indexedJobUrl = new WeakMap<SitemapJsonLdSite, RegExp>()

function indexedJobUrlOf(site: SitemapJsonLdSite): RegExp {
  const cached = indexedJobUrl.get(site)
  // Stryker disable next-line ConditionalExpression: the `false` variant is equivalent (the memo only saves a RegExp compile; the same span comes back); the `true` variant returns undefined on the first call and is killed by the identityUrlOf tests in sitemap-wave3.spec.ts (the 'identityUrlOf' describe)
  if (cached !== undefined) return cached
  const stateless = site.jobUrl.flags.replace(/[gy]/g, '')
  const flags = stateless.includes('d') ? stateless : `${stateless}d`
  const compiled = new RegExp(site.jobUrl.source, flags)
  indexedJobUrl.set(site, compiled)
  return compiled
}

/**
 * The URL a posting is matched by: the id part spelled as `jobsOf` keys it, lower-cased (D-4, PR
 * #1443). A URL that is not a job page is returned as is. The fetch keeps the sitemap's spelling.
 */
export function identityUrlOf(site: SitemapJsonLdSite, url: string): string {
  // The id's position comes from the capture indices: it is the URL's tail for some sites and a
  // mid-URL segment for others (ReactJobs `/<id>-<slug>`), so slicing by the id's length is wrong.
  // Stryker disable next-line OptionalChaining: the `?.` after `indices` is equivalent (indices is always set under the d flag this module adds); the `?.` after `exec(url)` is not, and is killed in sitemap-sites.spec.ts by the `identityUrlOf(NEXTLEVELJOBS_SITE, 'https://nextleveljobs.eu/companies/a')` assertion of the test "the identity URL lower-cases the id; an upper-case trio loc is listed by its lower-case id (D-4, S-4)" (a non-job URL returns as is, so exec gives null)
  const span = indexedJobUrlOf(site).exec(url)?.indices?.[1]
  if (span === undefined) return url
  const [start, end] = span
  return `${url.slice(0, start)}${url.slice(start, end).toLowerCase()}${url.slice(end)}`
}

const byLastmod = (a: SitemapJob, b: SitemapJob) =>
  (b.lastmod ?? Number.NEGATIVE_INFINITY) - (a.lastmod ?? Number.NEGATIVE_INFINITY)

/** Each site order as a comparator, newest first. */
const ORDERS: Record<SitemapJsonLdSite['order'], (a: SitemapJob, b: SitemapJob) => number> = {
  ID: (a, b) => b.id.localeCompare(a.id),
  // `ID` would put 999 above 1000: a decimal id is compared as a number.
  NUMERIC_ID: (a, b) => Number(b.id) - Number(a.id),
  LASTMOD: byLastmod,
}

const HOUR_MS = 3_600_000
/** One detail slot in this many turns through the unseen jobs below the newest (CR-L-1). */
const TURNING_SHARE = 5
/** A bad page counts toward drift only while its posting is younger than this (CR-L-1). */
export const DRIFT_WINDOW_MS = 24 * HOUR_MS

/** A 24-hex id that starts with Unix seconds (a MongoDB ObjectId): its first 8 digits. */
export const hexIdCreatedAtMs = (job: SitemapJob): number => parseInt(job.id.slice(0, 8), 16) * 1000

/**
 * A site whose ids carry no time: the `<lastmod>`. It is the last change, not the creation, so a
 * page edited today counts as new; the error is toward reporting drift, never toward hiding it.
 */
export const lastmodCreatedAtMs = (job: SitemapJob): number | null => job.lastmod ?? null

/**
 * The jobs not held yet to read this run, at most `max`: the newest first in the site's order,
 * plus one slot in `TURNING_SHARE` for the unseen jobs below them, taken at an offset the run draws
 * (`turn`, in [0, 1)). A wall-clock offset aliased with the 2 h / 6 h schedule and never reached
 * some jobs (D-1, PR #1443).
 *
 * Why the turning slots (CR-L-1, PR #1443): a page that keeps failing (a 404, or a 200 without its
 * JSON-LD) is never held, so it is unseen again on the next run. Newest first alone lets enough
 * such jobs at the top fill every slot of every run, and nothing below them would ever be read.
 *
 * shortcut: the adapter keeps no record of which jobs failed before, so it cannot skip them; the
 * turning slots only guarantee the rest is still reached. Upgrade to a per-id failure ledger if
 * stuck jobs ever crowd out the newest slots.
 */
export function detailsToReadOf(
  site: SitemapJsonLdSite,
  jobs: readonly SitemapJob[],
  heldKeys: ReadonlySet<string>,
  max: number,
  turn: number,
): SitemapJob[] {
  const unseen = jobs.filter((j) => !heldKeys.has(siteIdentityKey(site, j.id)))
  // The site's comparator from `ORDERS`. Lowercase hex ids (`ID`): collation order is code-point
  // order, and `localeCompare` is used rather than a ternary, whose mutants V8's insertion sort
  // cannot tell apart (a 0 for "less" sorts the same as a 1). A tie (`LASTMOD`) keeps document
  // order (the sort is stable).
  return turningSelectionOf(unseen.sort(ORDERS[site.order]), max, turn)
}

/**
 * At most `max` of `sorted` (newest first): the head, plus one slot in `TURNING_SHARE` taken from
 * the rest at the run's offset `turn` (in [0, 1)). Shared by every detail loop (S1, PR #1445).
 */
export function turningSelectionOf<J>(sorted: readonly J[], max: number, turn: number): J[] {
  const turning = Math.floor(max / TURNING_SHARE)
  const below = sorted.slice(max - turning)
  const start = Math.floor(turn * below.length)
  return [
    ...sorted.slice(0, max - turning),
    ...Array.from(
      { length: Math.min(turning, below.length) },
      (_, i) => below[(start + i) % below.length]!,
    ),
  ]
}

/**
 * Whether a bad page of a posting created at `createdAtMs` counts toward drift: only while the
 * posting is under `DRIFT_WINDOW_MS` old. Unknown age counts; a future-dated one (negative age) is
 * not recent, not inside the window.
 */
export function countsTowardDrift(createdAtMs: number | null, nowMs: number): boolean {
  const ageMs = createdAtMs === null ? 0 : nowMs - createdAtMs
  return ageMs >= 0 && ageMs < DRIFT_WINDOW_MS
}

/** Drift, not bad luck: most pages read were bad and recent, and at least three of them. */
export const isDetailDrift = (recentInvalid: number, normalized: number): boolean =>
  recentInvalid > normalized && recentInvalid >= 3

/**
 * Whether the postings whose page the host failed to serve mean a host that is down, when the run
 * read no page at all. A page that fails for good is never held, so it is due again on every run: an
 * old posting never counts, or a quiet source would reach its failure cap over one dead page. One
 * known to be recent is enough; of unknown age (a site without dates) it takes three, as for drift.
 */
export function isHostDown(failedCreatedAtMs: readonly (number | null)[], nowMs: number): boolean {
  const counted = failedCreatedAtMs.filter((at) => countsTowardDrift(at, nowMs))
  return counted.length >= 3 || counted.some((at) => at !== null)
}

/**
 * The next page to read. When the run would end as a host that is down, one held posting is read
 * again first: a quiet source has nothing else due, and one new page that the host cannot serve
 * would otherwise fail every run of its first day.
 */
export function detailQueue<J>(
  due: J[],
  held: J | undefined,
  looksDown: () => boolean,
): () => J | undefined {
  let control = held
  return () => {
    const next = due.shift()
    if (next !== undefined || !looksDown()) return next
    const last = control
    control = undefined
    return last
  }
}

const CANONICAL_REL = /\brel="canonical"/
const HREF = /\bhref="([^"]{1,2000})"/

/**
 * The page's `<link rel="canonical">` href, or null. A linear scan (SR2-M-1, PR #1445): a regex
 * spanning `<link\b[^>]*` was quadratic on a page of unclosed `<link ` (2 MiB of untrusted NFJ
 * page). Each `<link` is read up to its `>` once; a `<link` inside that span shares the same `>`,
 * so its tag is a suffix of the one already tested and the scan resumes after the `>`.
 */
export function canonicalUrlOf(html: string): string | null {
  // A fresh literal per call: its `lastIndex` is this scan's cursor.
  const open = /<link\b/g
  for (let m = open.exec(html); m !== null; m = open.exec(html)) {
    const end = html.indexOf('>', m.index)
    if (end === -1) return null
    const tag = html.slice(m.index, end + 1)
    if (CANONICAL_REL.test(tag)) return HREF.exec(tag)?.[1] ?? null
    // The `>` itself cannot open a `<link`: resuming on it reads nothing twice.
    open.lastIndex = end
  }
  return null
}

/**
 * For a page whose JSON-LD names neither an identifier nor a url (JustJoin.it): the page's one
 * posting, only when the page's canonical link IS the sitemap URL. Two postings: ambiguous.
 */
export function selectByCanonical(
  postings: JsonLdJobPosting[],
  job: SitemapJob,
  html: string,
): IdentitySelection {
  const first = postings[0]
  if (first === undefined || canonicalUrlOf(html) !== job.url) return { kind: 'none' }
  if (postings.length > 1) return { kind: 'ambiguous', count: postings.length }
  return { kind: 'match', posting: first }
}
