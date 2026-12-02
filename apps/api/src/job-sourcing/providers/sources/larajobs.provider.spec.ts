import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fakeCollectionContext } from '../../../test/fake-collection-context'
import { collectFeedPages } from '../rss.provider'
import {
  LARAJOBS_FEED_URL,
  larajobsProvider,
  larajobsSpec,
  parseLaraJobsTitle,
} from './larajobs.provider'

/**
 * LaraJobs, through the base's public collect path. Expected values are written by hand from the trimmed
 * capture of 2026-12-02 (`__fixtures__/larajobs/rss.trimmed.xml`, provenance beside it). The case with
 * no separator in the title is SYNTHETIC.
 */

const FIXTURE = join(__dirname, '__fixtures__', 'larajobs', 'rss.trimmed.xml')
const NOW = new Date('2026-12-02T08:00:00Z')

const config = () => larajobsProvider.parseConfig({ namespace: 'larajobs', configVersion: 1 })

async function collect(bodyText: string) {
  const f = fakeCollectionContext({ responses: [{ bodyText }], now: NOW })
  return { batch: await collectFeedPages(larajobsSpec, config(), f.ctx), f }
}

describe('LARAJOBS_RSS collect on the trimmed /rss capture', () => {
  it('maps position and employer from the title of each posting', async () => {
    const { batch } = await collect(readFileSync(FIXTURE, 'utf8'))
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations.map((o) => [o.normalized.title, o.normalized.companyName])).toEqual([
      ['業務システムのPHP開発・改修エンジニア', '株式会社アビックシステム'],
      ['Desarrolladores PHP Laravel - Jornada Presencial', 'Abenis'],
      ['PHP & My SQL Developer', 'NEKSS Private Limited'],
    ])
  })

  it('maps link, guid and pubDate, and stores no boilerplate description', async () => {
    const { batch } = await collect(readFileSync(FIXTURE, 'utf8'))
    expect(
      batch.observations.map((o) => [
        o.sourcePostingUrl,
        o.identity.nativeId,
        o.normalized.publishedAt?.toISOString(),
      ]),
    ).toEqual([
      [
        'https://larajobs.com/jobs/php-7916',
        'larajobs:php-01m8tts8w7hnnb116104q3dm0d',
        '2026-12-02T07:34:00.000Z',
      ],
      [
        'https://larajobs.com/jobs/abenis-desarrolladores-php-laravel-jornada-presencial-7919',
        'larajobs:abenis-desarrolladores-php-laravel-jornada-presencial-01m8tts9g1jg2a2wza0dh01fyd',
        '2026-12-02T07:33:59.000Z',
      ],
      [
        'https://larajobs.com/jobs/nekss-private-limited-php-my-sql-developer-7915',
        'larajobs:nekss-private-limited-php-my-sql-developer-01m8tts8bvm120kshby8s4kkk3',
        '2026-12-02T07:33:57.000Z',
      ],
    ])
    expect(batch.observations.map((o) => o.normalized.descriptionMd)).toEqual(['', '', ''])
  })

  it('fetches /rss once: the next-page cursor is not followed', async () => {
    const { batch, f } = await collect(readFileSync(FIXTURE, 'utf8'))
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(LARAJOBS_FEED_URL).toBe('https://larajobs.com/rss')
    expect(f.sent.map((r) => r.url)).toEqual(['https://larajobs.com/rss'])
  })

  it('does not observe a posting whose title names no employer: no employer is made up', async () => {
    const { batch } = await collect(
      `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>LaraJobs</title><item><title>Laravel Developer</title><link>https://larajobs.com/jobs/x-1</link><guid isPermaLink="false">larajobs:x-1</guid><pubDate>Wed, 02 Dec 2026 07:34:00 +0000</pubDate></item></channel></rss>`,
    )
    expect(batch.observations).toHaveLength(0)
    expect(batch.counts.raw).toBe(1)
    expect(batch.counts.quarantined).toBe(1)
    expect(batch.counts.invalid).toBe(0)
  })
})

describe('parseLaraJobsTitle - "Position — Company"', () => {
  it('splits at the separator', () => {
    expect(parseLaraJobsTitle('Senior Laravel Developer — Acme Labs')).toEqual({
      title: 'Senior Laravel Developer',
      companyName: 'Acme Labs',
    })
  })

  it('returns the whole title and no company when there is no separator', () => {
    expect(parseLaraJobsTitle('  Senior Laravel Developer  ')).toEqual({
      title: 'Senior Laravel Developer',
      companyName: null,
    })
  })

  it('keeps a hyphen in the company and in the position: only " — " splits', () => {
    expect(parseLaraJobsTitle('Backend Dev - Remote — Hewlett-Packard Enterprise')).toEqual({
      title: 'Backend Dev - Remote',
      companyName: 'Hewlett-Packard Enterprise',
    })
  })

  it('does not split on a bare em dash without spaces', () => {
    expect(parseLaraJobsTitle('Dev—Ops Engineer')).toEqual({
      title: 'Dev—Ops Engineer',
      companyName: null,
    })
  })

  it('splits at the LAST separator', () => {
    expect(parseLaraJobsTitle('Lead — Platform — Acme')).toEqual({
      title: 'Lead — Platform',
      companyName: 'Acme',
    })
  })

  it('trims padding around both sides', () => {
    expect(parseLaraJobsTitle('  Dev   —   Acme  ')).toEqual({ title: 'Dev', companyName: 'Acme' })
  })

  it.each([
    ['empty company', 'Senior Developer — '],
    ['empty position', ' — Acme'],
    ['blank company', 'Senior Developer —    '],
  ])('returns the whole title and no company for an %s', (_name, raw) => {
    expect(parseLaraJobsTitle(raw)).toEqual({ title: raw.trim(), companyName: null })
  })

  it('keeps a non-empty position and company as text, whatever the words', () => {
    // Pins the empty-string guard: a non-empty side is never compared as empty.
    expect(parseLaraJobsTitle('Stryker was here! — Stryker was here!')).toEqual({
      title: 'Stryker was here!',
      companyName: 'Stryker was here!',
    })
  })

  it('maps an empty title to an empty title', () => {
    expect(parseLaraJobsTitle('')).toEqual({ title: '', companyName: null })
  })
})
