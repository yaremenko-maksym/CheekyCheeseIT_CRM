import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fakeCollectionContext } from '../../test/fake-collection-context'
import { observePage } from './api-json.observe'
import type { PagedSourceSpec } from './api-json.types'
import type { SourceConfigFields } from './reporting-provider'

/** Direct tests of the page observation; the whole loop is covered in `api-json.provider.spec.ts`. */

const itemSchema = z.object({ id: z.string(), url: z.string(), title: z.string() })
type Item = z.infer<typeof itemSchema>
type Envelope = { items: unknown[]; next: string | null }
type Spec = PagedSourceSpec<SourceConfigFields, Envelope, Item>

const CONFIG: SourceConfigFields = { configVersion: 1, namespace: 'test' }
const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  url: `https://jobs.example.com/${id}`,
  title: 'Backend Engineer',
  ...over,
})

const SPEC: Spec = {
  type: 'ARBEITNOW_API',
  adapterVersion: 'test-1',
  decodeEnvelope: () => {
    throw new Error('not used here')
  },
  itemSchema,
  pageRequest: () => {
    throw new Error('not used here')
  },
  extractItems: (envelope) => envelope.items,
  nextCursor: (envelope) => envelope.next,
  // No native id for identity, so identity falls back to the URL and two ids can collide on it.
  mapItem: ({ url, title }) => ({
    namespace: 'test',
    nativeId: null,
    url,
    title,
    companyName: 'Acme',
  }),
  nativeIdOf: ({ id }) => id,
  scopeOf: () => {
    throw new Error('not used here')
  },
  limits: { maxPages: 5, maxItemsPerPage: 10 },
}

async function observe(
  items: unknown[],
  over: Partial<Spec> = {},
  pageOf: Parameters<typeof observePage>[5] = new Map(),
) {
  const samples: string[] = []
  const presence = { quarantined: [] as string[], notOpen: 0 }
  const spec = { ...SPEC, ...over }
  const { ctx } = fakeCollectionContext({ now: new Date('2026-11-01T10:00:00Z'), responses: [] })
  const result = await observePage(
    spec,
    CONFIG,
    ctx,
    { items, next: 'p2' },
    { page: 1, cursor: null, window: null },
    pageOf,
    presence,
    (page, reason) => samples.push(`${page} ${reason}`),
    spec.limits,
  )
  return { result, samples, presence }
}

describe('observePage', () => {
  it('returns the page`s observations, its own counts and the next cursor', async () => {
    const { result, samples } = await observe([item('a'), item('b')])
    expect(result).toMatchObject({
      ok: true,
      nextCursor: 'p2',
      counts: { raw: 2, normalized: 2, invalid: 0, quarantined: 0 },
      storeRefused: 0,
    })
    expect(result.ok && result.observations).toHaveLength(2)
    expect(samples).toEqual([])
  })

  it('isolates an item the schema refuses and samples it', async () => {
    const { result, samples } = await observe([item('a'), { id: 1 }])
    expect(result).toMatchObject({
      ok: true,
      counts: { raw: 2, normalized: 1, invalid: 1, quarantined: 0 },
    })
    expect(samples).toEqual([expect.stringMatching(/^1 ITEM_SCHEMA: /)])
  })

  it('refuses a page over the item cap before it reads one item', async () => {
    const { result } = await observe([item('a'), item('b')], {
      limits: { maxPages: 5, maxItemsPerPage: 1 },
    })
    expect(result).toEqual({
      ok: false,
      counts: { raw: 0, normalized: 0, invalid: 0, quarantined: 0 },
      failure: { code: 'PAYLOAD_TOO_LARGE', message: 'page carried 2 items, over the 1 cap' },
    })
  })

  it('fails the page when two native ids collapse to one identity key', async () => {
    const url = 'https://jobs.example.com/same'
    const { result } = await observe([item('a', { url }), item('b', { url })])
    expect(result).toEqual({
      ok: false,
      counts: { raw: 2, normalized: 1, invalid: 1, quarantined: 0 },
      failure: {
        code: 'ADAPTER_INVARIANT',
        message: 'adapter invariant: native ids a and b collapsed to one identity key',
      },
    })
  })

  it('quarantines both colliding entries instead when the source allows it', async () => {
    const url = 'https://jobs.example.com/same'
    const { result, samples } = await observe([item('a', { url }), item('b', { url }), item('c')], {
      entryQuarantine: { causeOf: () => null, maxRatio: 0.9 },
    })
    expect(result).toMatchObject({
      ok: true,
      counts: { raw: 3, normalized: 1, invalid: 0, quarantined: 2 },
      entryCauses: new Map([['IDENTITY_COLLISION', 2]]),
    })
    expect(samples).toEqual(['1 QUARANTINED: IDENTITY_COLLISION'])
  })

  const QUARANTINE: Partial<Spec> = { entryQuarantine: { causeOf: () => null, maxRatio: 0.9 } }
  const titlesOf = (result: Awaited<ReturnType<typeof observe>>['result']) =>
    result.ok ? result.observations.map((o) => o.normalized.title) : null

  it('removes only the colliding entry and keeps the order of the rest', async () => {
    const url = 'https://jobs.example.com/same'
    const { result } = await observe(
      [
        item('a', { title: 'A' }),
        item('b', { title: 'B', url }),
        item('c', { title: 'C' }),
        item('d', { title: 'D', url }),
        item('e', { title: 'E' }),
        item('f', { title: 'F', url }),
      ],
      QUARANTINE,
    )
    expect(titlesOf(result)).toEqual(['A', 'C', 'E'])
    expect(result).toMatchObject({ counts: { raw: 6, normalized: 3, quarantined: 3 } })
  })

  it.each([
    ['an entry without a native id', 'none'],
    ['a repeat of the first id', 'b'],
  ])('quarantines every entry of the colliding key, with %s first', async (_case, first) => {
    const url = 'https://jobs.example.com/same'
    const { result } = await observe(
      [
        item(first, { title: 'A', url }),
        item('b', { title: 'B', url }),
        item('x', { title: 'X' }),
        item('c', { title: 'C', url }),
      ],
      { ...QUARANTINE, nativeIdOf: ({ id }) => (id === 'none' ? null : id) },
    )
    expect(titlesOf(result)).toEqual(['X'])
    expect(result).toMatchObject({
      counts: { raw: 4, normalized: 1, invalid: 0, quarantined: 3 },
      entryCauses: new Map([['IDENTITY_COLLISION', 3]]),
    })
  })

  it('keeps every repeat of one id: a repeat is not a collision', async () => {
    const url = 'https://jobs.example.com/same'
    const { result } = await observe(
      [item('b', { title: 'A', url }), item('b', { title: 'B', url })],
      QUARANTINE,
    )
    expect(titlesOf(result)).toEqual(['A', 'B'])
  })

  it('removes nothing from this page when the other entry was on an earlier page', async () => {
    const url = 'https://jobs.example.com/same'
    const seen: Parameters<typeof observePage>[5] = new Map()
    await observe([item('a', { url })], QUARANTINE, seen)
    const { result } = await observe(
      [item('x', { title: 'X' }), item('b', { url })],
      QUARANTINE,
      seen,
    )
    expect(titlesOf(result)).toEqual(['X'])
    expect(result).toMatchObject({ counts: { raw: 2, normalized: 1, quarantined: 1 } })
  })

  it('accepts a page whose quarantined share is exactly the allowed ratio', async () => {
    const { result } = await observe([item('a'), item('b')], {
      entryQuarantine: { causeOf: ({ id }) => (id === 'a' ? 'BAD' : null), maxRatio: 0.5 },
    })
    expect(result).toMatchObject({
      ok: true,
      counts: { raw: 2, normalized: 1, invalid: 0, quarantined: 1 },
    })
  })

  it('counts an item that is not an open vacancy as not open, without an identity', async () => {
    const { result, presence } = await observe([item('a')], {
      mapItem: ({ url, title }) => ({
        namespace: 'test',
        nativeId: null,
        url,
        title,
        companyName: 'Acme',
        notOpenVacancy: true,
      }),
    })
    expect(result).toMatchObject({ ok: true, counts: { raw: 1, normalized: 0, quarantined: 1 } })
    expect(presence).toEqual({ quarantined: [], notOpen: 1 })
  })
})
