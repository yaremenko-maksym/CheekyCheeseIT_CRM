import { describe, expect, it } from 'vitest'
import { selectModel, isModelUnavailable, type OpenRouterModel } from './model-registry'

const catalog: OpenRouterModel[] = [
  {
    id: 'cheap/ok',
    promptPriceUsdPerMTok: 0.2,
    completionPriceUsdPerMTok: 0,
    contextTokens: 32000,
  },
  {
    id: 'pricey/ok',
    promptPriceUsdPerMTok: 5,
    completionPriceUsdPerMTok: 0,
    contextTokens: 128000,
  },
  {
    id: 'cheap/tiny',
    promptPriceUsdPerMTok: 0.1,
    completionPriceUsdPerMTok: 0,
    contextTokens: 4000,
  },
]
const guard = { maxPromptPriceUsdPerMTok: 1, minContextTokens: 16000 }

describe('selectModel (guardrailed)', () => {
  it('picks the cheapest model passing BOTH guardrails', () =>
    expect(selectModel(catalog, guard)?.id).toBe('cheap/ok'))
  it('honours a preferred id when it qualifies', () =>
    expect(
      selectModel(catalog, { ...guard, preferredModelIds: ['pricey/ok', 'cheap/ok'] })?.id,
    ).toBe('cheap/ok'))
  it('prefers a qualifying preferred id over a cheaper qualifying model', () => {
    const c: OpenRouterModel[] = [
      {
        id: 'a/cheaper',
        promptPriceUsdPerMTok: 0.1,
        completionPriceUsdPerMTok: 0,
        contextTokens: 32000,
      },
      {
        id: 'b/preferred',
        promptPriceUsdPerMTok: 0.9,
        completionPriceUsdPerMTok: 0,
        contextTokens: 32000,
      },
    ]
    expect(selectModel(c, { ...guard, preferredModelIds: ['b/preferred'] })?.id).toBe('b/preferred')
  })
  it('counts the completion price: a cheap prompt with a dear completion is not the cheapest', () => {
    const c: OpenRouterModel[] = [
      {
        id: 'a/dear-output',
        promptPriceUsdPerMTok: 0.1,
        completionPriceUsdPerMTok: 5,
        contextTokens: 32000,
      },
      {
        id: 'b/cheap-overall',
        promptPriceUsdPerMTok: 0.2,
        completionPriceUsdPerMTok: 0.3,
        contextTokens: 32000,
      },
    ]
    expect(selectModel(c, guard)?.id).toBe('b/cheap-overall')
  })
  it('breaks price ties by lexicographic id', () => {
    const c: OpenRouterModel[] = [
      { id: 'z/m', promptPriceUsdPerMTok: 0.5, completionPriceUsdPerMTok: 0, contextTokens: 32000 },
      { id: 'a/m', promptPriceUsdPerMTok: 0.5, completionPriceUsdPerMTok: 0, contextTokens: 32000 },
    ]
    expect(selectModel(c, guard)?.id).toBe('a/m')
  })
  it('breaks the tie by id when the same total is split differently between prompt and completion', () => {
    // 0.1 + 0.4 is 0.5, but the catalogue's prices per token give 0.49999999999999994 for it.
    const model = (id: string, prompt: number, completion: number): OpenRouterModel => ({
      id,
      promptPriceUsdPerMTok: prompt * 1_000_000,
      completionPriceUsdPerMTok: completion * 1_000_000,
      contextTokens: 32000,
    })
    const c = [model('z/split', 1e-7, 4e-7), model('a/output-only', 0, 5e-7)]
    expect(selectModel(c, guard)?.id).toBe('a/output-only')
  })
  it('orders totals that really differ by price, however small the difference', () => {
    const c: OpenRouterModel[] = [
      {
        id: 'a/m',
        promptPriceUsdPerMTok: 0,
        completionPriceUsdPerMTok: 2e-6,
        contextTokens: 32000,
      },
      {
        id: 'z/m',
        promptPriceUsdPerMTok: 0,
        completionPriceUsdPerMTok: 1e-6,
        contextTokens: 32000,
      },
    ]
    expect(selectModel(c, guard)?.id).toBe('z/m')
  })
  it('the price ceiling limits the prompt price only', () => {
    const c: OpenRouterModel[] = [
      {
        id: 'a/dear-output',
        promptPriceUsdPerMTok: 1,
        completionPriceUsdPerMTok: 5,
        contextTokens: 32000,
      },
    ]
    expect(selectModel(c, guard)?.id).toBe('a/dear-output')
  })
  it('accepts boundary values (price == max, context == min)', () => {
    const c: OpenRouterModel[] = [
      {
        id: 'b/edge',
        promptPriceUsdPerMTok: 1,
        completionPriceUsdPerMTok: 0,
        contextTokens: 16000,
      },
    ]
    expect(selectModel(c, guard)?.id).toBe('b/edge')
  })
  it('NEVER selects a model over the price ceiling or under min context', () => {
    expect(
      selectModel(
        [
          {
            id: 'x/pricey',
            promptPriceUsdPerMTok: 9,
            completionPriceUsdPerMTok: 0,
            contextTokens: 200000,
          },
        ],
        guard,
      ),
    ).toBeNull()
    expect(
      selectModel(
        [
          {
            id: 'x/tiny',
            promptPriceUsdPerMTok: 0.01,
            completionPriceUsdPerMTok: 0,
            contextTokens: 2000,
          },
        ],
        guard,
      ),
    ).toBeNull()
  })
  it('never selects a failing preferred id', () =>
    expect(selectModel(catalog, { ...guard, preferredModelIds: ['pricey/ok'] })?.id).toBe(
      'cheap/ok',
    ))
  it('returns null for an empty catalog', () => expect(selectModel([], guard)).toBeNull())
})

describe('isModelUnavailable', () => {
  it('true on 404', () => expect(isModelUnavailable({ kind: 'transport', status: 404 })).toBe(true))
  it('true on 400 with a model-missing body', () =>
    expect(
      isModelUnavailable({
        kind: 'transport',
        status: 400,
        text: 'No endpoints found for model foo/bar',
      }),
    ).toBe(true))
  it('false on a plain 400 and on 503', () => {
    expect(isModelUnavailable({ kind: 'transport', status: 400, text: 'bad request' })).toBe(false)
    expect(isModelUnavailable({ kind: 'transport', status: 503 })).toBe(false)
  })
  it('false on a 400 that mentions model but not a missing marker', () =>
    expect(
      isModelUnavailable({ kind: 'transport', status: 400, text: 'model parameter malformed' }),
    ).toBe(false))
  it('false on a 400 with a marker but no model mention', () =>
    expect(isModelUnavailable({ kind: 'transport', status: 400, text: 'route not found' })).toBe(
      false,
    ))
  it('false when status is absent', () =>
    expect(isModelUnavailable({ kind: 'transport' })).toBe(false))
})

describe('isModelUnavailable bounded scan (LOW)', () => {
  it('ignores a marker that only appears far beyond the bounded slice', () => {
    const text = `model ${'x'.repeat(5000)} not found`
    expect(isModelUnavailable({ kind: 'transport', status: 400, text })).toBe(false)
  })
  it('still matches a marker within the slice', () => {
    expect(
      isModelUnavailable({ kind: 'transport', status: 400, text: 'model foo is not found' }),
    ).toBe(true)
  })
})
