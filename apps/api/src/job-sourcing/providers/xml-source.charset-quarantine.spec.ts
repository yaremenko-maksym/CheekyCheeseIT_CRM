import { Logger } from '@nestjs/common'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { fakeCollectionContext, type FakeResponse } from '../../test/fake-collection-context'
import { baseSourceConfigSchema } from './api-json.provider'
import type { CollectionContext, FetchedBytes } from './reporting-provider'
import { collectFeedPages, type RssSourceSpec } from './rss.provider'
import { MAX_QUARANTINED_ENTRY_RATIO } from './xml-source.provider'

/**
 * Backlog 295 (the feed fetch hands BYTES plus the declared charset to the XML decoder; no BOM is
 * injected) and backlog 298 (owner decision 2026-12-15: quarantine the offending entry, refuse the
 * page only above `MAX_QUARANTINED_ENTRY_RATIO`).
 */

const configSchema = baseSourceConfigSchema.extend({})
type Config = z.infer<typeof configSchema>
const config = (): Config => configSchema.parse({ namespace: 'board', configVersion: 1 })
const NOW = new Date('2026-10-20T10:00:00Z')

const spec: RssSourceSpec<Config> = {
  type: 'WWR_RSS',
  adapterVersion: 'charset-test-1',
  configSchema,
  inventory: { kind: 'COMPLETE' },
  feedRequest: () => ({ url: 'https://feeds.example/jobs.rss' }),
  mapEntry: (entry, cfg) => ({
    namespace: cfg.namespace,
    url: entry.link,
    title: entry.title,
    companyName: entry.authors[0] ?? 'Unknown employer',
    description: entry.summary,
    descriptionKind: 'html',
    dates: [...entry.dates],
  }),
}

const rss = (encoding: string, items: string) =>
  `<?xml version="1.0" encoding="${encoding}"?><rss version="2.0"><channel><title>Jobs</title>${items}</channel></rss>`
const item = (guid: string, link: string, title = `Engineer ${guid}`) =>
  `<item><title>${title}</title><link>${link}</link><guid isPermaLink="false">${guid}</guid><author>Acme</author></item>`
const items = (n: number, title?: (i: number) => string) =>
  Array.from({ length: n }, (_, i) =>
    item(`g-${i}`, `https://example.com/j/${i}`, title?.(i) ?? `Engineer ${i}`),
  ).join('')

/** windows-1251: ASCII as-is, `А`..`я` at 0xC0..0xFF. Enough for the titles below. */
function cp1251(text: string): Uint8Array {
  return Uint8Array.from([...text], (ch) => {
    const code = ch.charCodeAt(0)
    if (code < 0x80) return code
    if (code >= 0x410 && code <= 0x44f) return code - 0x410 + 0xc0
    throw new Error(`not in the test's cp1251 table: ${ch}`)
  })
}

/** A context whose transport serves BYTES, as production's does. */
function bytesContext(
  answers: Array<{ bytes: Uint8Array; contentType?: string | null } | { status: 304 }>,
  base = fakeCollectionContext({ responses: [], now: NOW }),
): { ctx: CollectionContext; cache: typeof base.cache } {
  let at = 0
  const fetchBytes = async (): Promise<FetchedBytes> => {
    const answer = answers[at++]
    if (answer === undefined) throw new Error('no fake answer')
    if ('status' in answer) {
      return { status: 304, bytes: new Uint8Array(0), contentType: null, headers: {}, etag: null }
    }
    return {
      status: 200,
      bytes: answer.bytes,
      contentType: answer.contentType ?? null,
      headers: {},
      etag: '"v1"',
    }
  }
  return { ctx: { ...base.ctx, fetchBytes }, cache: base.cache }
}

const textRun = (bodyText: string) => {
  const responses: FakeResponse[] = [{ bodyText }]
  return collectFeedPages(spec, config(), fakeCollectionContext({ responses, now: NOW }).ctx)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('backlog 295 — the feed fetch hands bytes and a charset to the XML decoder', () => {
  it('a UTF-16 feed (BOM) declaring utf-16 collects', async () => {
    const text = rss(
      'utf-16',
      items(2, (i) => `Інженер ${i}`),
    )
    const bytes = new Uint8Array([0xff, 0xfe, ...Buffer.from(text, 'utf16le')])
    const batch = await collectFeedPages(spec, config(), bytesContext([{ bytes }]).ctx)

    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations.map((o) => o.originalFields.title.value)).toEqual([
      'Інженер 0',
      'Інженер 1',
    ])
  })

  it('a UTF-16 feed with no BOM, declared by its Content-Type, collects', async () => {
    const text = rss('utf-16', items(1))
    const bytes = new Uint8Array(Buffer.from(text, 'utf16le'))
    const batch = await collectFeedPages(
      spec,
      config(),
      bytesContext([{ bytes, contentType: 'application/rss+xml; charset=utf-16le' }]).ctx,
    )

    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations).toHaveLength(1)
  })

  it('a windows-1251 feed collects with correct Cyrillic (declaration only)', async () => {
    const bytes = cp1251(
      rss(
        'windows-1251',
        items(2, (i) => `Программист ${i}`),
      ),
    )
    const batch = await collectFeedPages(spec, config(), bytesContext([{ bytes }]).ctx)

    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations.map((o) => o.originalFields.title.value)).toEqual([
      'Программист 0',
      'Программист 1',
    ])
    expect(batch.counts.quarantined).toBe(0)
  })

  it('a windows-1251 body is decoded by its Content-Type charset when it has no declaration', async () => {
    const text = rss(
      'windows-1251',
      items(1, () => 'Разработчик'),
    ).replace(' encoding="windows-1251"', '')
    const batch = await collectFeedPages(
      spec,
      config(),
      bytesContext([{ bytes: cp1251(text), contentType: 'text/xml; charset=windows-1251' }]).ctx,
    )

    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations.map((o) => o.originalFields.title.value)).toEqual(['Разработчик'])
  })

  it('a 304 replays the decoded windows-1251 feed, Cyrillic intact', async () => {
    const bytes = cp1251(
      rss(
        'windows-1251',
        items(1, () => 'Тестировщик'),
      ),
    )
    const first = bytesContext([{ bytes }])
    expect((await collectFeedPages(spec, config(), first.ctx)).outcome).toBe('SUCCEEDED')

    const replay = bytesContext(
      [{ status: 304 }],
      fakeCollectionContext({
        responses: [],
        now: NOW,
        cacheSeed: Object.fromEntries(first.cache),
      }),
    )
    const batch = await collectFeedPages(spec, config(), replay.ctx)

    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations.map((o) => o.originalFields.title.value)).toEqual(['Тестировщик'])
  })

  it('bytes invalid in every candidate encoding are refused as drift, never stored as U+FFFD', async () => {
    const bytes = new Uint8Array([...new TextEncoder().encode(rss('utf-8', items(1))), 0xff, 0xfe])
    // Trailing invalid UTF-8 after the root, declared utf-8: the fatal decoder refuses it.
    const batch = await collectFeedPages(spec, config(), bytesContext([{ bytes }]).ctx)

    expect(batch.outcome).toBe('FAILED')
    expect(batch.observations).toEqual([])
    expect(batch.requests.at(-1)?.error?.code).toBe('PARSE_DRIFT')
    expect(batch.requests.at(-1)?.error?.message).toMatch(/^UNDECODABLE: /)
  })
})

describe('backlog 298 — quarantine the offending entry, refuse the page only above the ratio', () => {
  const FFFD = '&#xFFFD;'

  it('the ratio is the owner decision, 0.2', () => {
    expect(MAX_QUARANTINED_ENTRY_RATIO).toBe(0.2)
  })

  it('shape 1 at exactly the ratio: the U+FFFD entry is quarantined, the rest kept', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const batch = await textRun(
      rss(
        'windows-1251',
        items(5, (i) => (i === 2 ? `Broken ${FFFD}` : `Engineer ${i}`)),
      ),
    )

    expect(batch.outcome).not.toBe('FAILED')
    expect(batch.observations.map((o) => o.identity.nativeId)).toEqual(['g-0', 'g-1', 'g-3', 'g-4'])
    expect(batch.counts).toMatchObject({ raw: 5, normalized: 4, quarantined: 1 })
    const logged = warn.mock.calls.filter(
      ([m]) => (m as { event?: string }).event === 'feed_entry_quarantined',
    )
    expect(logged).toEqual([
      [
        {
          event: 'feed_entry_quarantined',
          source: 'WWR_RSS',
          cause: 'REPLACEMENT_CHARACTER_UNDER_NON_UTF8_DECLARATION',
          count: 1,
        },
      ],
    ])
  })

  it('shape 1 above the ratio refuses the page as drift', async () => {
    const batch = await textRun(
      rss(
        'windows-1251',
        items(5, (i) => (i < 2 ? `Broken ${FFFD}` : `Engineer ${i}`)),
      ),
    )

    expect(batch.outcome).toBe('FAILED')
    expect(batch.observations).toEqual([])
    expect(batch.requests.at(-1)?.error).toEqual({
      code: 'PARSE_DRIFT',
      message: '2 of 5 entries quarantined, over the 0.2 ratio',
    })
  })

  it('shape 1 needs a non-UTF-8 declaration: U+FFFD in a utf-8 feed is content', async () => {
    const batch = await textRun(
      rss(
        'utf-8',
        items(5, () => `Title ${FFFD}`),
      ),
    )

    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts.quarantined).toBe(0)
  })

  const long = (tag: string) => tag.repeat(300)
  const colliding = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      item(long(String.fromCharCode(97 + i)), 'https://example.com/j/same'),
    ).join('')

  it('shape 2 at exactly the ratio: both colliding entries are quarantined, the rest kept', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const batch = await textRun(rss('utf-8', colliding(2) + items(8)))

    expect(batch.outcome).not.toBe('FAILED')
    expect(batch.observations).toHaveLength(8)
    expect(
      batch.observations.every((o) => o.sourcePostingUrl !== 'https://example.com/j/same'),
    ).toBe(true)
    expect(batch.counts).toMatchObject({ raw: 10, normalized: 8, quarantined: 2 })
    const logged = warn.mock.calls.filter(
      ([m]) => (m as { event?: string }).event === 'feed_entry_quarantined',
    )
    expect(logged).toEqual([
      [
        {
          event: 'feed_entry_quarantined',
          source: 'WWR_RSS',
          cause: 'IDENTITY_COLLISION',
          count: 2,
        },
      ],
    ])
  })

  it('shape 2 above the ratio refuses the page as an adapter invariant', async () => {
    const batch = await textRun(rss('utf-8', colliding(3) + items(7)))

    expect(batch.outcome).toBe('FAILED')
    expect(batch.observations).toEqual([])
    expect(batch.requests.at(-1)?.error?.code).toBe('ADAPTER_INVARIANT')
    expect(batch.requests.at(-1)?.error?.message).toMatch(/^adapter invariant: native ids a{20}/)
  })
})
