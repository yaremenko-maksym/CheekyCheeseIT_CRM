import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fakeCollectionContext } from '../../test/fake-collection-context'
import {
  type ApiJsonSourceSpec,
  baseSourceConfigSchema,
  collectJsonPages,
} from './api-json.provider'

/** `restartsEveryRun`: a capped source that keeps no cursor, so every run starts at page 1. */
type Config = z.infer<typeof baseSourceConfigSchema>
type Envelope = { items: unknown[] }

const spec = (restartsEveryRun?: boolean): ApiJsonSourceSpec<Config, Envelope, { id: string }> => ({
  type: 'REMOTIVE_API',
  adapterVersion: 'restart-spec-1',
  ...(restartsEveryRun !== undefined && { restartsEveryRun }),
  configSchema: baseSourceConfigSchema,
  envelopeSchema: z.object({ items: z.array(z.unknown()) }),
  itemSchema: z.object({ id: z.string() }),
  limits: { maxPages: 2 },
  pageRequest: (_config, at) => ({ request: { url: `https://example.test/?page=${at.page}` } }),
  extractItems: (envelope) => envelope.items,
  nextCursor: (_envelope, at) => `page:${at.page + 1}`,
  nativeIdOf: (item) => item.id,
  mapItem: (item) => ({
    namespace: 'restart',
    nativeId: item.id,
    url: `https://example.test/${item.id}`,
    title: 'Backend Developer',
    companyName: 'Example',
  }),
  scopeOf: (config) => ({
    namespace: 'restart',
    query: 'developer',
    configVersion: config.configVersion,
    window: null,
  }),
})

async function twoRuns(restartsEveryRun?: boolean) {
  const config = baseSourceConfigSchema.parse({ configVersion: 1 })
  const responses = [1, 2].map((n) => ({ bodyText: JSON.stringify({ items: [{ id: `${n}` }] }) }))
  const first = fakeCollectionContext({ responses })
  await collectJsonPages(spec(restartsEveryRun), config, first.ctx)
  const second = fakeCollectionContext({ responses, stored: first.saved.at(-1) ?? null })
  const batch = await collectJsonPages(spec(restartsEveryRun), config, second.ctx)
  return { first, second, batch }
}

describe('restartsEveryRun', () => {
  it('stores no cursor: the next run asks page 1 again and is not a resume', async () => {
    const { first, second, batch } = await twoRuns(true)
    expect(first.saved.map((c) => c.position)).toEqual([
      { kind: 'RESTART', page: 1 },
      { kind: 'RESTART', page: 2 },
    ])
    expect(second.sent.map((r) => r.url)).toEqual(first.sent.map((r) => r.url))
    expect(batch.requests.at(-1)?.error?.code).toBe('PAGE_CAP')
  })

  it('without it a capped run resumes where it stopped', async () => {
    const { first, second } = await twoRuns()
    expect(first.saved.at(-1)?.position).toEqual({ kind: 'CURSOR', page: 2, cursor: 'page:3' })
    expect(second.sent[0]?.url).toBe('https://example.test/?page=3')
  })
})
