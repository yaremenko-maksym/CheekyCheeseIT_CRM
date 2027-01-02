/**
 * Source-fetch-strategy U4 — the manifest/provider facts the detector pass feeds the three
 * detectors that are not pure run-history (BOARD_GONE, STALE_FEED, DEADLINE_NEAR).
 *
 * Derived from the source `type` and a small tunable table of provider facts (section 10 and the
 * ADR research file), kept in code — no schema column — so they are tunable without a migration,
 * like `HEALTH_THRESHOLDS`. Wiring these is what makes those three detectors live in production
 * (CR-M-4 / SPEC-M-1); a `type` with no entry simply yields null (the detector stays quiet), which
 * is conservative rather than wrong.
 */
import type { JobSourceType } from '@crm/shared'
import { DEFAULT_MAX_BYTES } from '../http/bounded-fetch'
import { ARBEITNOW_MAX_BYTES } from '../providers/sources/arbeitnow.provider'
import { ASHBY_LIMITS } from '../providers/sources/ashby.provider'
import { DICE_LISTING_MAX_BYTES } from '../providers/sources/dice.provider'
import { GERMANTECHJOBS_MAX_BYTES } from '../providers/sources/germantechjobs.provider'
import { GREENHOUSE_LIMITS } from '../providers/sources/greenhouse.provider'
import { HN_MAX_BYTES } from '../providers/sources/hn-hiring.provider'
import { JOBSPRESSO_SITE } from '../providers/sources/jobspresso.provider'
import { JUSTJOIN_SITE } from '../providers/sources/justjoin.provider'
import { LANDINGJOBS_SITE } from '../providers/sources/landingjobs.provider'
import { LARAJOBS_SITE } from '../providers/sources/larajobs.provider'
import { LEVER_LIMITS } from '../providers/sources/lever.provider'
import { NEXTLEVELJOBS_SITE } from '../providers/sources/nextleveljobs.provider'
import { NOFLUFF_LISTING_MAX_BYTES } from '../providers/sources/nofluff.provider'
import { REACTJOBS_SITE } from '../providers/sources/reactjobs.provider'
import { RECRUITEE_LIMITS } from '../providers/sources/recruitee.provider'
import { RELOCATEME_SITE } from '../providers/sources/relocateme.provider'
import { REMOTEFIRSTJOBS_SITE } from '../providers/sources/remotefirstjobs.provider'
import { REMOTEIO_SITE } from '../providers/sources/remoteio.provider'
import type { SitemapJsonLdSite } from '../providers/sources/sitemap-jsonld'
import { SOLIDJOBS_MAX_FEED_BYTES } from '../providers/sources/solidjobs.provider'
import { THEHUB_SITE } from '../providers/sources/thehub.provider'
import { WORKABLE_LIMITS } from '../providers/sources/workable.provider'
import { WWR_MAX_FEED_BYTES } from '../providers/sources/wwr.provider'

const HOUR_MS = 60 * 60 * 1000

/**
 * The provider's own freshness allowance — how old the newest item may be before the feed is
 * STALE. ADR section 10: Remotive 24 h, Jobicy 3 h. Providers not listed here declare no allowance
 * (STALE_FEED cannot fire for them until one is added).
 */
const FRESHNESS_MAX_AGE_MS: Partial<Record<JobSourceType, number>> = {
  REMOTIVE_API: 24 * HOUR_MS,
  JOBICY_API: 3 * HOUR_MS,
}

export function freshnessMaxAgeMsFor(type: JobSourceType): number | null {
  return FRESHNESS_MAX_AGE_MS[type] ?? null
}

const DAY_MS = 24 * HOUR_MS

/**
 * The WINDOW expiry allowance (backlog 470): how long a record may go unseen by its source's WINDOW
 * runs before it is EXPIRED (never CLOSED; reversible on re-listing). Kept apart from the STALE_FEED
 * allowance above on purpose: that one is a health alert about the NEWEST item, and filling it for
 * every type would raise STALE_FEED on every board that posts rarely.
 *
 * Sized from each type's fetch profile (`manifest.definitions.ts`): 3 × the longest gap the
 * profile can leave between two attempts, never under 72 h. Hourly, 6-hourly and daily profiles get
 * 72 h; Arbeitnow (working hours, nothing outside them: a 72 h weekend gap upper bound) gets 9 days;
 * the Monday-only types get 21 days. `provider-facts.spec.ts` re-derives the bound from the built
 * manifest, so a slower profile without a wider window fails there.
 */
const DEFAULT_EXPIRY_WINDOW_MS = 3 * DAY_MS
const EXPIRY_WINDOW_MS: Partial<Record<JobSourceType, number>> = {
  ARBEITNOW_API: 9 * DAY_MS,
  JOOBLE_API: 21 * DAY_MS,
  THEIRSTACK_API: 21 * DAY_MS,
}

export function expiryWindowMsFor(type: JobSourceType): number {
  return EXPIRY_WINDOW_MS[type] ?? DEFAULT_EXPIRY_WINDOW_MS
}

/**
 * CR-M-3: how far back a WINDOW type's feed reaches. A posting published (or first seen) before a
 * run's start minus this was outside what the run could list, so its absence is no expiry miss;
 * the age limit (`retention.ts`) removes it instead. A type not listed has no known depth: unlimited.
 *
 * TheirStack: `posted_at_max_age_days`, 7 by default (`theirstack.provider.ts`). shortcut: a source
 * configured below 7 days is not read here; per-config depth if one ever is.
 *
 * Arbeitnow: the whole public feed is a rolling 7 days (2026-12-27: 21 pages, none published
 * earlier), however many pages a run reads.
 */
export const FEED_DEPTH_MS: Partial<Record<JobSourceType, number>> = {
  ARBEITNOW_API: 7 * DAY_MS,
  THEIRSTACK_API: 7 * DAY_MS,
}

export function feedDepthMsFor(type: JobSourceType): number | undefined {
  return FEED_DEPTH_MS[type]
}

/**
 * Types whose WINDOW run can never expire a posting: the feed forgets a posting (its depth) before
 * the posting has been unseen long enough to count as gone (the expiry window). A WINDOW run of
 * such a source is therefore no closure proof (`store/opportunity-purge.ts`, owner 2026-12-27).
 */
export function typesThatNeverExpire(depths: Partial<Record<JobSourceType, number>>) {
  return (Object.entries(depths) as [JobSourceType, number][])
    .filter(([type, depthMs]) => depthMs <= expiryWindowMsFor(type))
    .map(([type]) => type)
}

export const WINDOW_NEVER_EXPIRES_TYPES = typesThatNeverExpire(FEED_DEPTH_MS)

/**
 * A provider's known policy deadline after which it may stop serving us (ADR section 10: Recruitee
 * 2027-02-10). `DEADLINE_NEAR` fires within 30 days of it. A `type` with no known deadline yields
 * null.
 */
const POLICY_DEADLINE_ISO: Partial<Record<JobSourceType, string>> = {
  RECRUITEE_ATS: '2027-02-10T00:00:00.000Z',
}

export function policyDeadlineFor(type: JobSourceType): Date | null {
  const iso = POLICY_DEADLINE_ISO[type]
  return iso === undefined ? null : new Date(iso)
}

/** A sitemap site's largest page cap: its sitemap's, or the transport default its detail pages get. */
export function sitemapSiteCap(site: Pick<SitemapJsonLdSite, 'sitemapLimits'>): number {
  return Math.max(site.sitemapLimits.maxBytes, DEFAULT_MAX_BYTES)
}

/**
 * The effective per-request byte cap of each source: the cap its page (feed, listing, sitemap)
 * request declares to the transport, else the transport default (`DEFAULT_MAX_BYTES`, 2 MiB).
 * Every value is the adapter's own constant, never a second literal; a type without an entry fails
 * typecheck (a total `Record`), and `reporting-wiring.spec.ts` pins each value to what the spied
 * request actually declares.
 *
 * Read by `isNearCap`: a run whose average page reaches 75% of this cap is the only
 * `PAYLOAD_GROWTH` that alerts an ADMIN, before the cap fails the run with `PAYLOAD_TOO_LARGE`.
 * A source with more than one request kind (robots.txt, listing or sitemap, detail pages) is held
 * to its LARGEST page cap: the robots cap (500 KiB) would alert on succeeding sources. Its average
 * page includes the small requests, so the warning there is late, never false.
 * shortcut: average page, not the largest page; record a per-run max page if a source ever fails
 * `PAYLOAD_TOO_LARGE` without the warning first.
 */
const DECLARED_BYTE_CAPS: Readonly<Record<JobSourceType, number>> = {
  // The legacy contract (not the reporting transport): the transport default.
  DOU_RSS: DEFAULT_MAX_BYTES,
  // The cap the Arbeitnow request declares, not the shared ceiling it happens to equal today.
  ARBEITNOW_API: ARBEITNOW_MAX_BYTES,
  GERMANTECHJOBS_API: GERMANTECHJOBS_MAX_BYTES,
  HN_HIRING: HN_MAX_BYTES,
  ASHBY_ATS: ASHBY_LIMITS.maxBytes,
  GREENHOUSE_ATS: GREENHOUSE_LIMITS.maxBytes,
  LEVER_ATS: LEVER_LIMITS.maxBytes,
  RECRUITEE_ATS: RECRUITEE_LIMITS.maxBytes,
  WORKABLE_ATS: WORKABLE_LIMITS.maxBytes,
  SMARTRECRUITERS_ATS: DEFAULT_MAX_BYTES,
  PERSONIO_ATS: DEFAULT_MAX_BYTES,
  WWR_RSS: WWR_MAX_FEED_BYTES,
  SOLIDJOBS_RSS: SOLIDJOBS_MAX_FEED_BYTES,
  DJINNI_RSS: DEFAULT_MAX_BYTES,
  EUREMOTEJOBS_RSS: DEFAULT_MAX_BYTES,
  PYTHONORG_RSS: DEFAULT_MAX_BYTES,
  BERLINSTARTUPJOBS_RSS: DEFAULT_MAX_BYTES,
  HELLOWORLD_RSS: DEFAULT_MAX_BYTES,
  LARAJOBS_RSS: sitemapSiteCap(LARAJOBS_SITE),
  // Robots-first sources: the largest page cap, not the 500 KiB robots.txt request.
  DICE_HTML: DICE_LISTING_MAX_BYTES,
  NOFLUFF_HTML: NOFLUFF_LISTING_MAX_BYTES,
  JUSTJOIN_HTML: sitemapSiteCap(JUSTJOIN_SITE),
  LANDINGJOBS_HTML: sitemapSiteCap(LANDINGJOBS_SITE),
  NEXTLEVELJOBS_HTML: sitemapSiteCap(NEXTLEVELJOBS_SITE),
  THEHUB_HTML: sitemapSiteCap(THEHUB_SITE),
  RELOCATEME_HTML: sitemapSiteCap(RELOCATEME_SITE),
  REACTJOBS_HTML: sitemapSiteCap(REACTJOBS_SITE),
  REMOTEIO_HTML: sitemapSiteCap(REMOTEIO_SITE),
  REMOTEFIRSTJOBS_HTML: sitemapSiteCap(REMOTEFIRSTJOBS_SITE),
  JOBSPRESSO_HTML: sitemapSiteCap(JOBSPRESSO_SITE),
  // Not wired (no adapter runs it): the transport default.
  WTTJ_HTML: DEFAULT_MAX_BYTES,
  REMOTEOK_API: DEFAULT_MAX_BYTES,
  REMOTIVE_API: DEFAULT_MAX_BYTES,
  HIMALAYAS_API: DEFAULT_MAX_BYTES,
  JOBICY_API: DEFAULT_MAX_BYTES,
  WORKINGNOMADS_API: DEFAULT_MAX_BYTES,
  JOBGETHER_API: DEFAULT_MAX_BYTES,
  JOOBLE_API: DEFAULT_MAX_BYTES,
  JSEARCH_API: DEFAULT_MAX_BYTES,
  THEIRSTACK_API: DEFAULT_MAX_BYTES,
  REED_API: DEFAULT_MAX_BYTES,
  FOURDAYWEEK_API: DEFAULT_MAX_BYTES,
  JOBTECH_API: DEFAULT_MAX_BYTES,
  WEB3CAREER_API: DEFAULT_MAX_BYTES,
  FINDWORK_API: DEFAULT_MAX_BYTES,
  ADZUNA_API: DEFAULT_MAX_BYTES,
  CAREERJET_API: DEFAULT_MAX_BYTES,
}

export function declaredCapBytesFor(type: JobSourceType): number {
  return DECLARED_BYTE_CAPS[type]
}
