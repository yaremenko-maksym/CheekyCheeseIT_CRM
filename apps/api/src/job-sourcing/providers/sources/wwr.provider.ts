import { z } from 'zod'
import { baseSourceConfigSchema } from '../api-json.provider'
import { defineRssProvider, type RssSourceSpec } from '../rss.provider'

/**
 * We Work Remotely (weworkremotely.com) vacancies, from its public RSS feeds through the shared
 * `RssProvider` base. Measurements, captures and the permission verdict:
 * `__fixtures__/wwr/*.provenance.json` (2026-10-23).
 *
 * FEEDS. The all-jobs feed (`/remote-jobs.rss`) and the category feeds
 * (`/categories/<slug>.rss`). The category is a closed enum of the four feeds that were fetched and
 * found live. A slug that does not exist is not a 404: the site answers 403 with a Cloudflare "Just a
 * moment..." interstitial (captured as `unknown-category.challenge-403.html.txt`), so a guessed slug would
 * cost a challenge against our own address. The legacy `remote-programming-jobs.rss` is left out: it
 * answered 200 with 25 items, no `expires_at` and nothing newer than 2026-10-05 while its siblings had
 * items from the day of the fetch.
 *
 * A CHALLENGE IS A STOP. The honest client does not solve it, retry around it or change identity (the
 * base sets the user agent and strips browser client hints). A 403 is classified ACCESS_POLICY by the
 * loop; a challenge served with 200 is not well-formed XML and is PARSE_DRIFT. Either ends the run
 * after exactly one request.
 *
 * EMPLOYER. WWR titles are `Company: Position`. The employer is read from that prefix and from nowhere
 * else; a title without it keeps the whole string as the title and names no employer (the observation
 * builder then quarantines the item - an employer is never made up). The split is at the FIRST colon,
 * because 2 of 179 distinct real titles carry a second colon and in both it sits inside the position
 * (`Yooli: FULL TIME: Software Engineer ...`). No real title had a colon inside the company name, so a
 * company that contains one would be mis-split; there is no signal in the feed to tell the two apart
 * (the link slug is derived from the whole title, so it cannot arbitrate).
 *
 * WHAT THE SHARED READER DOES NOT EXPOSE - AND IS THEREFORE UNDONE. `region`, `country`, `state`, `type`,
 * `skills` and `expires_at` are plain child elements of every item that `FeedEntry` has no slot for, so
 * location, employment type, skills and expiry are NOT mapped. The plan's Task 3.6 checklist lists
 * enrichment; it shipped undone because it needs a change to the shared feed reader, which this task does
 * not own. That is a gap in this task's deliverable, not a design choice. Owner:
 * the backlog entry "A posting whose employer is withheld at the source has nowhere to live" in `.claude/tasks/BACKLOG-followups.md` (numbered 309 when written; the title is the address; second requirement: the shared feed reader
 * exposes no namespaced extension elements; working draft: the untracked task-3.8 file); the entry names
 * these fields. `remote` is not set either: the board is remote-only by its name, but that is the
 * board's claim about itself and not a field of the item.
 *
 * INVENTORY: RECENT, 24 hours. The all-jobs feed is not the board and not a time window: it is the 10
 * newest items of each of 10 categories (95 items because Back-End has 7 and Front-End 8). Hence
 * "everything published in the last N hours is in it" holds for N up to the age gap of the busiest
 * saturated category: measured, the 10th-newest item of "All Other Remote" was 57.4 h older than the
 * feed's newest item, and all 8 items of the three category feeds fetched that were published in the
 * last 24 h were present in all-jobs. The category feeds were each a superset of the all-jobs items of
 * their category (10/10, 10/10, 7/7, 8/8), so the same floor holds for them. 24 h is under half the
 * measured 57.4 h. One capture on one Friday evening; re-measure before widening. `pubDate` is not a
 * posting date for a renewed listing (one item carried 2023-02-07 with `expires_at` 2026-11-18); it is
 * still the date the feed publishes, and is mapped as PUBLISHED.
 */

/**
 * The measured bound the declared window must stay under: the 10th-newest item of the busiest saturated
 * category ("All Other Remote") was 57.4 h older than the all-jobs feed's newest item. Above this age
 * "everything published in the last N hours is in the feed" is no longer known to hold.
 *
 * DERIVATION, AND ITS LIMIT (2026-10-23). The only input is that single recorded figure, 57.4 h, read
 * off one capture of the all-jobs feed (95 items) taken on 2026-10-23 at about 19:58 UTC; the operation
 * is unit conversion only, 57.4 h x 3 600 000 ms/h = 206 640 000 ms. The underlying timestamps (the
 * newest all-jobs pubDate and the 10th-newest pubDate of that category) are NOT in the repository: the
 * raw capture was not retained, and the committed `all-jobs.trimmed.xml` holds 6 of the 95 items. So
 * this number cannot be re-derived from the repository; it is a recorded claim about a measurement.
 * Re-measure from a fresh all-jobs capture (and keep it) before relying on it or widening the window.
 */
export const WWR_MEASURED_SATURATION_GAP_MS = 57.4 * 60 * 60 * 1000

export const WWR_CATEGORIES = [
  'remote-back-end-programming-jobs',
  'remote-front-end-programming-jobs',
  'remote-full-stack-programming-jobs',
  'remote-devops-sysadmin-jobs',
] as const

const ALL_JOBS_URL = 'https://weworkremotely.com/remote-jobs.rss'
const categoryUrl = (slug: string): string => `https://weworkremotely.com/categories/${slug}.rss`
/** Declared window: under half of `WWR_MEASURED_SATURATION_GAP_MS`. */
export const WWR_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000

/**
 * Split `Company: Position` at the first colon. Anything that does not yield a non-empty company AND a
 * non-empty position is returned whole, as the title, with no company.
 */
export function parseWwrTitle(raw: string): { companyName: string | null; title: string } {
  const whole = raw.trim()
  const colon = whole.indexOf(':')
  if (colon === -1) return { companyName: null, title: whole }
  const companyName = whole.slice(0, colon).trim()
  const title = whole.slice(colon + 1).trim()
  if (companyName === '' || title === '') return { companyName: null, title: whole }
  return { companyName, title }
}

export const WWR_NAMESPACE = 'wwr'

const configSchema = baseSourceConfigSchema
  .omit({ query: true, window: true })
  .extend({
    namespace: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.literal(WWR_NAMESPACE).default(WWR_NAMESPACE),
    ),
    category: z.enum(WWR_CATEGORIES).optional(),
  })
  .strict()
  .transform((config) => ({
    ...config,
    query: config.category ?? null,
    window: null,
  }))

type WwrConfig = z.output<typeof configSchema>

/**
 * 4 MiB, twice the 2 MiB default: the all-jobs feed (at most 10 items of each of 10 categories)
 * outgrew 2 MiB on prod on 2026-11-17 (`PAYLOAD_TOO_LARGE`). Measured on 2026-11-19: all-jobs feed is
 * 889,287 bytes (~0.85 MiB, 95 items; devops feed is 244,614 bytes, 24 items). 4 MiB provides ~4.7x
 * headroom over today's 889 KB feed and ~1.74x headroom over the 2.3 MB peak seen in prod on 2026-11-17.
 * Parse cost is bounded by the count-based pre-scan (`xml/prescan.ts`, ceilings in `xml/xml-limits.ts`),
 * where the 250 ms default wall-clock limit allows up to 25,000 items (far above the ~95 feed items).
 * Network fetch uses `WWR_TIMEOUT_MS` (below), not the 15 s transport default.
 */
export const WWR_MAX_FEED_BYTES = 4 * 1024 * 1024

/**
 * Per-request timeout: the 15 s transport default aborted the first request on prod (2026-11-27 and 2026-11-28),
 * and the 30 s value that followed still aborted the 06:00 UTC run most days (2026-12-02 probes: category feeds take
 * ~28 s, sometimes more on a cold cache). 60 s is the transport ceiling (`TIMEOUT_MS_CEILING`), as for Jobicy.
 */
export const WWR_TIMEOUT_MS = 60_000

export const wwrSpec: RssSourceSpec<WwrConfig> = {
  type: 'WWR_RSS',
  adapterVersion: 'wwr-1',
  configSchema,
  inventory: { kind: 'RECENT', windowMs: WWR_RECENT_WINDOW_MS },
  limits: { maxBytes: WWR_MAX_FEED_BYTES },
  feedRequest: (config) => ({
    url: config.category === undefined ? ALL_JOBS_URL : categoryUrl(config.category),
    timeoutMs: WWR_TIMEOUT_MS,
  }),
  mapEntry: (entry, config) => {
    const { companyName, title } = parseWwrTitle(entry.title ?? '')
    return {
      namespace: config.namespace,
      url: entry.link,
      title,
      companyName,
      description: entry.content ?? entry.summary,
      descriptionKind: 'html',
      tags: [...entry.categories],
      dates: [...entry.dates],
    }
  },
}

export const wwrProvider = defineRssProvider(wwrSpec)
