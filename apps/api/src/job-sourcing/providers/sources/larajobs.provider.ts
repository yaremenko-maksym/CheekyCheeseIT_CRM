import { decodeXmlEntities } from '../../rss'
import {
  extractJobPostings,
  type IdentitySelection,
  type JsonLdFieldIssue,
  type JsonLdJobPosting,
  selectByIdentity,
} from '../../structuring/json-ld'
import { definePagedProvider } from '../api-json.provider'
import { MIN_HOST_GAP_MS, realSleep } from '../html/html-ports'
import {
  canonicalUrlOf,
  collectSitemapJsonLd,
  sitemapConfigSchema,
  type SitemapJob,
  type SitemapJsonLdBounds,
  type SitemapJsonLdDeps,
  type SitemapJsonLdSite,
  sitemapLimits,
} from './sitemap-jsonld'

/**
 * LaraJobs (a Laravel job board) on the sitemap + JSON-LD adapter (task sources-larajobs-sitemap).
 * Laravel-only by construction, so no IT filter is applied.
 *
 * WHY NOT RSS. The 2026-12 redesign removed every feed: `/rss` (used since 2026-12-02) answers 404
 * from 2026-12-09, as do `/feed`, `/rss.xml`, `/feed.xml` and `/jobs.rss`. `/api/jobs` returns 5
 * items whatever the parameters. The enum value `LARAJOBS_RSS` and the manifest id stay (no DDL).
 *
 * SURFACE. `https://larajobs.com/sitemap.xml` is a sitemap index; only `sitemaps/jobs/<n>.xml` are
 * read (two parts, 1000 + 841 `<loc>` on 2026-12-12). A job page is `/jobs/<slug>-<id>`; the id is a
 * decimal that rises with creation (1841 of 1841 unique), so it is the native id and the order
 * (`NUMERIC_ID`). `<lastmod>` is not the order: an edit moves it (337 inversions against the id).
 * robots.txt (2026-12-12) disallows only `/?`, `/*-jobs?`, `/*-jobs/*?` and `/index.php`, and
 * declares the sitemap.
 *
 * TWO PAGE KINDS. Most pages carry one JSON-LD `JobPosting` whose `url` is the sitemap URL (31 of 42
 * sampled 2026-12-12). The rest are live postings with only a `BreadcrumbList`. For those, and only
 * for LaraJobs, `larajobsVisiblePosting` reads the visible fields (title, company, location, posted
 * and expiry dates, work mode, employment type, skills, description). This is a per-source reader,
 * not the deferred generic fallback parser. A page with neither is skipped and counted (invalid).
 *
 * APPLY. The page's apply button is LaraJobs' own `/jobs/<slug>-<ulid>/apply` redirect (or an
 * in-page `#apply-choices` menu), never the employer's URL, so it is not followed and no
 * application URL is mapped; the posting URL is the LaraJobs page.
 *
 * PERMISSION. Accepted risk under `LARAJOBS_OWNER_DECISION` (2026-12-02), carried to this surface as
 * an A1 decision (rollback = one PR): public job pages the site lists in its own sitemap and that
 * robots.txt allows. Not a new owner approval.
 */

export const LARAJOBS_ADAPTER_VERSION = 'larajobs-3'
export const LARAJOBS_HOST = 'larajobs.com'
/** One global board: the namespace is a constant, because an empty one is refused by identity. */
export const LARAJOBS_NAMESPACE = 'larajobs'
export const LARAJOBS_ENDPOINT_VARIANT = 'jobs-sitemap'

/** One index and two job sitemaps plus 25 detail pages (~40 KB each) per run. */
export const LARAJOBS_BOUNDS: SitemapJsonLdBounds = {
  maxDetails: 25,
  minGapMs: MIN_HOST_GAP_MS,
}

/** The visible-field budget: a page larger than any capture by far is not read by the fallback. */
const MAX_VISIBLE_PAGE_CHARS = 1024 * 1024
const DESCRIPTION_OPEN = '<div class="job-description">'
const ASIDE_OPEN = '<aside class="detail-aside"'

/** A bounded slice between two markers after `from`, or null. Linear: two `indexOf` calls. */
function between(html: string, open: string, close: string, from = 0): string | null {
  const start = html.indexOf(open, from)
  if (start === -1) return null
  const end = html.indexOf(close, start + open.length)
  return end === -1 ? null : html.slice(start + open.length, end)
}

/** A visible field is short; a longer fragment means the markup is not the expected one. */
const MAX_FIELD_CHARS = 4000

/**
 * Markup removed, entities decoded, whitespace collapsed; empty or over-long is null. The length cap
 * keeps the tag strip linear in practice (unclosed `<` runs cannot grow past it).
 */
function textOf(fragment: string | null): string | null {
  if (fragment === null || fragment.length > MAX_FIELD_CHARS) return null
  const text = decodeXmlEntities(fragment.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
  return text === '' ? null : text
}

/** Every `<tag ...>text</tag>` of `kind` inside `fragment`, as text. */
function tagTexts(fragment: string | null, kind: 'span' | 'a'): string[] {
  // Stryker disable next-line ConditionalExpression: equivalent, re.exec(null) reads the string 'null', which neither tag pattern matches, so the result is the same empty list
  if (fragment === null) return []
  const out: string[] = []
  const re =
    kind === 'span'
      ? /<span class="tag">([^<]{1,200})<\/span>/g
      : /<a class="tag"[^>]{0,500}>([^<]{1,200})<\/a>/g
  for (let m = re.exec(fragment); m !== null; m = re.exec(fragment)) {
    const t = textOf(m[1]!)
    if (t !== null) out.push(t)
  }
  return out
}

/** The facts list (`<dt>Label</dt><dd>Value</dd>`) as label -> text. */
function factsOf(dl: string | null): Map<string, string> {
  const facts = new Map<string, string>()
  // Stryker disable next-line ConditionalExpression: equivalent, re.exec(null) reads the string 'null', which the facts pattern never matches, so the map stays empty either way
  if (dl === null) return facts
  const re = /<dt>([^<]{1,100})<\/dt><dd>([\s\S]{0,2000}?)<\/dd>/g
  for (let m = re.exec(dl); m !== null; m = re.exec(dl)) {
    const value = textOf(m[2]!.replace(/<!--[\s\S]*?-->/g, ''))
    if (value !== null) facts.set(m[1]!.trim(), value)
  }
  return facts
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]

/**
 * `November 18, 2026` (optionally followed by ` (UTC)`) as the bare ISO date `2026-11-18`, the shape
 * the JSON-LD pages carry; null for anything else, an impossible calendar date included. A month table, not `Date.parse` (zone-dependent).
 */
export function larajobsVisibleDate(raw: string | undefined): string | null {
  // Stryker disable next-line StringLiteral: equivalent, any placeholder for an absent raw fails the anchored date pattern exactly as the empty string does
  const m = /^([A-Za-z]{3,9}) (\d{1,2}), (\d{4})(?: \(UTC\))?$/.exec(raw ?? '')
  if (m === null) return null
  const month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1
  const year = Number(m[3])
  const day = Number(m[2])
  // An impossible calendar day (`November 32`, `February 29, 2026`) reads as absent, not rolled over.
  const at = new Date(Date.UTC(year, month - 1, day))
  // Stryker disable next-line ConditionalExpression,LogicalOperator: equivalent, the clauses imply each other (month 0 always gives a month mismatch; a 1-2 digit day rolls the month exactly when it changes the date), so dropping or AND-ing one never changes the result
  if (month === 0 || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null
  return `${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** The hero's employment tags, in the schema.org spelling the JSON-LD pages use. */
const EMPLOYMENT: Record<string, string> = {
  'Full-time': 'FULL_TIME',
  'Part-time': 'PART_TIME',
  Contract: 'CONTRACTOR',
  Temporary: 'TEMPORARY',
  Internship: 'INTERN',
  Freelance: 'CONTRACTOR',
}

/**
 * The page's visible posting, built as a schema.org `JobPosting` object and normalised by the same
 * JSON-LD reader the primary path uses (clipping, dates, issues). Null unless the page's canonical
 * link IS the job's URL and both a title and a description are present: a 200 that is not this
 * job's page is never read as one.
 */
export function larajobsVisiblePosting(
  html: string,
  job: SitemapJob,
  now: Date,
): JsonLdJobPosting | null {
  if (html.length > MAX_VISIBLE_PAGE_CHARS || canonicalUrlOf(html) !== job.url) return null
  // The employer's description is the only free markup on the page, so every site field is read
  // outside it: the hero before it starts, the facts aside after it ends. The aside is the LAST
  // one (the site's comes after the description), and the description ends at the last bottom
  // block before that aside, so no literal inside the description can move either boundary
  // while the site's own aside is present. shortcut: a template without that aside would let an
  // aside injected into the description pass as the facts; add a template marker check if it drops.
  // Both are bounded by the page's last `</main>` and the aside by its own `</aside>`: the live
  // page carries a footer and scripts after `</main>`, which are never read as the aside.
  const mainAt = html.indexOf('<main id="main"')
  const mainEnd = html.lastIndexOf('</main>')
  // Stryker disable next-line ConditionalExpression,UnaryOperator: equivalent, with mainAt -1 the hero is html.slice(-1, descAt), which is empty, so the title is null and the page is never read either way
  const descAt = mainAt === -1 ? -1 : html.indexOf(DESCRIPTION_OPEN, mainAt)
  if (descAt === -1) return null
  const asideAt = html.lastIndexOf(ASIDE_OPEN, mainEnd)
  // Stryker disable next-line ConditionalExpression,EqualityOperator,UnaryOperator: equivalent, an aside before the description makes descEnd (lastIndexOf from asideAt) fall below descAt, so the descEnd check returns null anyway; two distinct markers never share an index
  const asideEnd = asideAt < descAt ? -1 : html.indexOf('</aside>', asideAt)
  // Stryker disable next-line EqualityOperator: equivalent, the closing aside and closing main markers are different literals and can never start at the same index
  if (asideEnd === -1 || asideEnd > mainEnd) return null
  const descEnd = html.lastIndexOf('<div class="detail-bottom">', asideAt)
  // Stryker disable next-line EqualityOperator: equivalent, the bottom block and description markers are different literals and can never start at the same index
  if (descEnd < descAt) return null
  const hero = html.slice(mainAt, descAt)
  const aside = html.slice(asideAt, asideEnd)
  const title = textOf(between(hero, '<h1>', '</h1>'))
  // The description's own closing `</div>` sits right before the bottom block.
  const description = html
    .slice(descAt + DESCRIPTION_OPEN.length, descEnd)
    .replace(/<\/div>\s*$/, '')
    .trim()
  if (title === null || !description) return null
  const heroTags = tagTexts(between(hero, '<div class="detail-tags">', '</div>'), 'span')
  // The `Salary` fact is free text (`₹30–65 / yr`, `Not specified`) with no currency code or unit
  // the salary parser takes, so it is not mapped; the JSON-LD pages carry the structured amount.
  const facts = factsOf(between(aside, '<dl>', '</dl>'))
  const skillsAt = aside.indexOf('<span class="filter-label">Skills</span>')
  const skills =
    skillsAt === -1
      ? []
      : // Stryker disable next-line StringLiteral: equivalent, tagTexts picks the span pattern only for 'span', so any other kind (the empty string included) selects the same anchor pattern
        tagTexts(between(aside, '<div class="detail-tags">', '</div>', skillsAt), 'a')
  const onlyRemote =
    heroTags.includes('Remote') && !heroTags.includes('On-site') && !heroTags.includes('Hybrid')
  const posted = larajobsVisibleDate(facts.get('Originally posted'))
  const expires = larajobsVisibleDate(facts.get('Listing expires'))
  const location = facts.get('Location')
  const node = {
    // Stryker disable next-line StringLiteral: equivalent, the JSON-LD reader never reads @context (isJobPosting checks @type only, and @context is not a raw field)
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    url: job.url,
    title,
    hiringOrganization: textOf(between(hero, '<p class="detail-company">', '</p>')),
    description,
    ...(location === undefined ? {} : { jobLocation: [{ address: location }] }),
    ...(onlyRemote ? { jobLocationType: 'TELECOMMUTE' } : {}),
    employmentType: heroTags.flatMap((t) => EMPLOYMENT[t] ?? []),
    skills,
    ...(posted === null ? {} : { datePosted: posted }),
    ...(expires === null ? {} : { validThrough: `${expires}T00:00:00+00:00` }),
  }
  // `<` escaped so no field can close the script element it is read from.
  const script = `<script type="application/ld+json">${JSON.stringify(node).replace(/</g, '\\u003c')}</script>`
  const posting = extractJobPostings(script, { now }).postings[0]
  if (posting === undefined) return null
  const drift = markerDrift(hero, aside, heroTags.length, skills.length, skillsAt)
  // Stryker disable next-line ConditionalExpression: the `false` variant is equivalent (with no drift the spread builds an equal posting, no caller compares identity); the `true` variant (drift dropped) is caught by the #1636 marker-drift specs
  return drift.length === 0 ? posting : { ...posting, issues: [...posting.issues, ...drift] }
}

/** The facts the fallback maps, by their visible label, and the field each one fills. */
const MAPPED_FACTS: readonly (readonly [string, string])[] = [
  ['Location', 'jobLocation'],
  ['Originally posted', 'datePosted'],
  ['Listing expires', 'validThrough'],
]

/**
 * #1636: the exact-literal markers (`<span class="tag">`, `<a class="tag"`, `</dt><dd>` adjacency)
 * read nothing on a markup variation. A field whose container is there but whose marker did not
 * match is reported as `FIELD_INVALID`, the reader's own "present but unreadable", not dropped.
 */
function markerDrift(
  hero: string,
  aside: string,
  heroTagCount: number,
  skillCount: number,
  skillsAt: number,
): JsonLdFieldIssue[] {
  const issues: JsonLdFieldIssue[] = []
  const heroTags = between(hero, '<div class="detail-tags">', '</div>')
  if (heroTagCount === 0 && heroTags !== null && heroTags.trim() !== '') {
    issues.push({ field: 'employmentType', code: 'FIELD_INVALID' })
  }
  const skillTags =
    skillsAt === -1 ? null : between(aside, '<div class="detail-tags">', '</div>', skillsAt)
  if (skillCount === 0 && skillTags !== null && skillTags.trim() !== '') {
    issues.push({ field: 'skills', code: 'FIELD_INVALID' })
  }
  // A `<dl>` with attributes is not found as `<dl>`, so its labels are looked for in the whole aside.
  const dl = between(aside, '<dl>', '</dl>')
  for (const [label, field] of MAPPED_FACTS) {
    // The label is on the page (any `<dt>` attributes or spacing), yet not in the shape `factsOf` reads.
    const shown = new RegExp(`<dt[^>]{0,200}>\\s*${label}\\s*</dt>`).test(dl ?? aside)
    if (shown && (dl === null || !dl.includes(`<dt>${label}</dt><dd>`))) {
      issues.push({ field, code: 'FIELD_INVALID' })
    }
  }
  return issues
}

/** The JSON-LD posting whose `url` is this job's; on a page without one, the visible posting. */
export function larajobsSelect(
  postings: JsonLdJobPosting[],
  job: SitemapJob,
  html: string,
  now: Date,
): IdentitySelection {
  const selected = selectByIdentity(postings, { url: job.url })
  // Stryker disable next-line ConditionalExpression: equivalent, selectByIdentity returns kind none for an empty postings list, so the postings length alone decides the branch
  if (selected.kind !== 'none' || postings.length > 0) return selected
  const visible = larajobsVisiblePosting(html, job, now)
  return visible === null ? { kind: 'none' } : { kind: 'match', posting: visible }
}

export const LARAJOBS_SITE: SitemapJsonLdSite = {
  type: 'LARAJOBS_RSS',
  adapterVersion: LARAJOBS_ADAPTER_VERSION,
  namespace: LARAJOBS_NAMESPACE,
  sitemapUrl: `https://${LARAJOBS_HOST}/sitemap.xml`,
  // jobs/1.xml was 141 KB with 1000 <loc> on 2026-12-12; ~7x headroom.
  sitemapLimits: sitemapLimits(1024 * 1024),
  jobUrl: /^https:\/\/larajobs\.com\/jobs\/(?:[a-z0-9-]{1,300}-)?(\d{1,12})$/,
  sitemapPart: /^https:\/\/larajobs\.com\/sitemaps\/jobs\/(\d{1,6})\.xml$/,
  order: 'NUMERIC_ID',
  descriptionKind: 'html',
  // Unknown: the id carries no time and `<lastmod>` moves on edits; every bad page counts.
  createdAtMs: () => null,
  select: larajobsSelect,
}

const configSchema = sitemapConfigSchema(LARAJOBS_NAMESPACE, 'LaraJobs')

export function createLaraJobsProvider(
  bounds: SitemapJsonLdBounds = LARAJOBS_BOUNDS,
  deps: SitemapJsonLdDeps = { sleep: realSleep, random: Math.random },
) {
  // Stryker disable next-line StringLiteral,ObjectLiteral: manifest.drift.spec.ts reads this literal from the source text; instrumenting it hides the type from that scan, and the registry specs pin the type
  return definePagedProvider({ type: 'LARAJOBS_RSS', configSchema }, (config, ctx) =>
    collectSitemapJsonLd(LARAJOBS_SITE, bounds, deps, config, ctx),
  )
}

export const larajobsProvider = createLaraJobsProvider()

/** The one host this adapter's requests may reach; a transport is pinned to it. */
export const larajobsAllowedHosts = (): readonly string[] => [LARAJOBS_HOST]
