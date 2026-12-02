import { z } from 'zod'
import { baseSourceConfigSchema } from '../api-json.provider'
import { defineRssProvider, type RssSourceSpec } from '../rss.provider'

/**
 * LaraJobs (`https://larajobs.com/rss`), a Laravel job board, through the shared `RssProvider` base.
 * Laravel-only by construction, so no IT filter is applied. The old `/feed` answers 404 since
 * 2026-12-02; `/rss` replaced it with a different item shape.
 *
 * PERMISSION. The terms (https://larajobs.com/terms-of-service, version 2026-11-05) limit RSS to
 * "personal, non-commercial job-search use only", and robots.txt now reads `Disallow: /`. The
 * permission is therefore PROHIBITED, lifted only by `LARAJOBS_OWNER_DECISION` (accepted risk,
 * 2026-12-02), NOT resolved.
 *
 * EMPLOYER. `/rss` has no `job:company` element: the title is `Position — Company` (space, U+2014,
 * space). `parseLaraJobsTitle` splits it at the LAST separator. A title without one names no
 * employer, and none is made up.
 *
 * DESCRIPTION. Every item's `<description>` is the same notice ("Source: indeed.com. Originally
 * posted … Personal use only; no redistribution."), never job text, so no description is mapped.
 *
 * IDENTITY. The `<guid isPermaLink="false">` is `larajobs:<slug>-<ulid>`, so every posting seen on
 * `/feed` (guid = job URL) gets a new identity once.
 *
 * DATES. `pubDate` is present. PAGING. Only the first page is read: the next-page cursor sits in a
 * channel `atom:link`, which `FeedDocument` does not expose. Measured 2026-12-02: the first page holds
 * 50 items spanning about 5 hours. INVENTORY: RECENT, 14 days, declared: the window bounds expiry of
 * a posting no longer seen, not what one page shows.
 */

export const LARAJOBS_FEED_URL = 'https://larajobs.com/rss'
/** One global feed: the namespace is a constant, because an empty one is refused by identity. */
export const LARAJOBS_NAMESPACE = 'larajobs'
/** Declared window (see the header). */
export const LARAJOBS_RECENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
const TITLE_SEPARATOR = ' — '

/**
 * Split `Position — Company` at the LAST ` — `. A title without the separator is returned whole, with no
 * company. Both sides of a found separator are non-empty: `whole` is trimmed, so the separator's leading
 * space is never at index 0 and its trailing space never ends the string.
 */
export function parseLaraJobsTitle(raw: string): { companyName: string | null; title: string } {
  const whole = raw.trim()
  const at = whole.lastIndexOf(TITLE_SEPARATOR)
  if (at === -1) return { companyName: null, title: whole }
  const title = whole.slice(0, at).trim()
  const companyName = whole.slice(at + TITLE_SEPARATOR.length).trim()
  return { companyName, title }
}

const configSchema = baseSourceConfigSchema
  .omit({ query: true, window: true })
  .extend({
    namespace: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.literal(LARAJOBS_NAMESPACE).default(LARAJOBS_NAMESPACE),
    ),
  })
  .strict()
  .transform((config) => ({ ...config, query: null, window: null }))

type LaraJobsConfig = z.output<typeof configSchema>

export const larajobsSpec: RssSourceSpec<LaraJobsConfig> = {
  type: 'LARAJOBS_RSS',
  adapterVersion: 'larajobs-2',
  configSchema,
  inventory: { kind: 'RECENT', windowMs: LARAJOBS_RECENT_WINDOW_MS },
  feedRequest: () => ({ url: LARAJOBS_FEED_URL }),
  mapEntry: (entry, config) => {
    const { companyName, title } = parseLaraJobsTitle(entry.title ?? '')
    return {
      namespace: config.namespace,
      url: entry.link,
      title,
      companyName,
      description: null,
      descriptionKind: 'html',
      tags: [...entry.categories],
      dates: [...entry.dates],
    }
  },
}

export const larajobsProvider = defineRssProvider(larajobsSpec)
