import type { FetchLike } from '@crm/inference'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cloudflareCheck, jevCheck, openRouterCheck, pickFreeModel } from './ai-checks'

// Every transport is stubbed: the production clients run, no provider is called.
const reply = (status: number, body: unknown): Awaited<ReturnType<FetchLike>> => ({
  status,
  body: null,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
})

describe('pickFreeModel (fail closed: never a paid model)', () => {
  const ctx = 200_000
  it('picks a :free model', () => {
    expect(
      pickFreeModel([
        { id: 'vendor/paid', promptPriceUsdPerMTok: 0.1, contextTokens: ctx },
        { id: 'vendor/model:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
      ]),
    ).toBe('vendor/model:free')
  })

  it('a zero-priced model without the :free suffix is not picked', () => {
    expect(
      pickFreeModel([{ id: 'vendor/zero', promptPriceUsdPerMTok: 0, contextTokens: ctx }]),
    ).toBe(null)
  })

  it('a :free id with a non-zero price is not picked', () => {
    expect(
      pickFreeModel([{ id: 'vendor/odd:free', promptPriceUsdPerMTok: 1, contextTokens: ctx }]),
    ).toBe(null)
  })
})

describe('openRouterCheck', () => {
  const catalog = {
    data: [
      { id: 'vendor/paid', context_length: 200_000, pricing: { prompt: '0.000001' } },
      { id: 'vendor/model:free', context_length: 200_000, pricing: { prompt: '0' } },
    ],
  }
  const chat = (content: string) => ({ choices: [{ message: { content } }] })
  const record = { title: 'Senior TypeScript Engineer', uncertainty: 0.1 }

  it('a valid extraction from a free model is ok, and the chat call names that free model', async () => {
    const bodies: string[] = []
    const fetchImpl: FetchLike = async (url, init) => {
      if (url.includes('/models')) return reply(200, catalog)
      bodies.push(init?.body ?? '')
      return reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [record] })))
    }
    const result = await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })
    expect(result).toEqual({ outcome: 'ok', count: 1 })
    expect(bodies).toHaveLength(1)
    expect(JSON.parse(bodies[0]!).model).toBe('vendor/model:free')
  })

  it('no free model in the catalog: empty, and no chat call is made', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(200, { data: [catalog.data[0]] }))
    expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
      outcome: 'failed',
      failure: 'empty',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('a schema-valid reply with no records is ok: the answer is counted, not its items', async () => {
    const fetchImpl: FetchLike = async (url) =>
      url.includes('/models')
        ? reply(200, catalog)
        : reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [] })))
    expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
      outcome: 'ok',
      count: 1,
    })
  })

  it('a reply the production schema rejects twice is schema_mismatch, in 2 chat calls', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) =>
      url.includes('/models') ? reply(200, catalog) : reply(200, chat('{"records":"nope"}')),
    )
    expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
      outcome: 'failed',
      failure: 'schema_mismatch',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('a rate-limited catalog read is rate_limited', async () => {
    const fetchImpl: FetchLike = async () => reply(429, {})
    expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
      outcome: 'failed',
      failure: 'rate_limited',
    })
  })
})

describe('jevCheck', () => {
  it('an answer to the production vacancy question is ok', async () => {
    const fetchImpl: FetchLike = async () =>
      reply(200, {
        model: 'jev-latest',
        answers: { vacancy: { type: 'noul', noul: 0.95 } },
        usage: { input_tokens: 10, output_tokens: 2 },
      })
    expect(await jevCheck({ fetchImpl }).run({ JEV_API_KEY: 'fake' })).toEqual({
      outcome: 'ok',
      count: 1,
    })
  })

  it.each([
    // The production client reports a broken envelope as PROVIDER_ERROR, a wrong answer as INVALID_OUTPUT.
    ['a reply outside the envelope', [], 'provider_error'],
    ['an answer of another kind', { vacancy: { type: 'score', score: 1 } }, 'schema_mismatch'],
  ])('%s is %s', async (_, answers, failure) => {
    const fetchImpl: FetchLike = async () => reply(200, { model: 'jev', answers })
    expect(await jevCheck({ fetchImpl }).run({ JEV_API_KEY: 'fake' })).toEqual({
      outcome: 'failed',
      failure,
    })
  })
})

describe('cloudflareCheck', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    ['two skills', ['TypeScript', 'PostgreSQL']],
    ['no skills', []],
  ])(
    'a structured resume with %s is ok: the answer is counted, not its items',
    async (_, skills) => {
      const content = { summary: 's', skills, experience: [] }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({ success: true, result: { response: JSON.stringify(content) } }),
        })),
      )
      const env = { CLOUDFLARE_ACCOUNT_ID: 'fake-account', CLOUDFLARE_AI_TOKEN: 'fake-token' }
      expect(await cloudflareCheck().run(env)).toEqual({ outcome: 'ok', count: 1 })
    },
  )

  it('a 5xx is provider_error, after the production client tried its second model', async () => {
    const fetchStub = vi.fn(async () => ({ ok: false, status: 503, text: async () => '{}' }))
    vi.stubGlobal('fetch', fetchStub)
    const env = { CLOUDFLARE_ACCOUNT_ID: 'fake-account', CLOUDFLARE_AI_TOKEN: 'fake-token' }
    expect(await cloudflareCheck().run(env)).toEqual({
      outcome: 'failed',
      failure: 'provider_error',
    })
    expect(fetchStub).toHaveBeenCalledTimes(2)
  })
})
