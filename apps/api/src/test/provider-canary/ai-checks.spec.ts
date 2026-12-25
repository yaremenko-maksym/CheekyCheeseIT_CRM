import type { FetchLike } from '@crm/inference'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cloudflareCheck, jevCheck, openRouterCheck, pickFreeModels } from './ai-checks'
import { stepLines } from './canary-result'

// Every transport is stubbed: the production clients run, no provider is called.
type Reply = Awaited<ReturnType<FetchLike>>
type Init = Parameters<FetchLike>[1]
/** The answer to the endpoint list read; it gets the request's init, so it can honour the abort signal. */
type ZdrRead = (init: Init) => Reply | Promise<Reply>
const reply = (status: number, body: unknown): Reply => ({
  status,
  body: null,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
})

const ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr'
const KEY = 'sk-or-v1-should-never-print'
const NONE: ReadonlySet<string> = new Set()
const emptyList = (): Reply => reply(200, { data: [] })

/** The endpoint list read answers `zdr` (an empty list by default); every other call goes to `fetchImpl`. */
const withZdr =
  (fetchImpl: FetchLike, zdr: Reply | Promise<Reply> = emptyList()): FetchLike =>
  async (url, init) =>
    url === ZDR_URL ? zdr : fetchImpl(url, init)

describe('pickFreeModels (fail closed: never a paid model)', () => {
  const ctx = 200_000
  it('picks a :free model', () => {
    expect(
      pickFreeModels(
        [
          { id: 'vendor/paid', promptPriceUsdPerMTok: 0.1, contextTokens: ctx },
          { id: 'vendor/model:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
        ],
        NONE,
      ),
    ).toEqual(['vendor/model:free'])
  })

  it('picks at most three, each once', () => {
    const ids = ['d', 'b', 'a', 'c'].map((n) => `vendor-${n}/${n}:free`)
    expect(
      pickFreeModels(
        ids.map((id) => ({ id, promptPriceUsdPerMTok: 0, contextTokens: ctx })),
        NONE,
      ),
    ).toEqual(['vendor-a/a:free', 'vendor-b/b:free', 'vendor-c/c:free'])
  })

  it('picks each vendor once: two google models, one liquid, one nvidia give google, liquid, nvidia', () => {
    expect(
      pickFreeModels(
        [
          { id: 'google/gemma-b:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
          { id: 'google/gemma-a:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
          { id: 'liquid/lfm:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
          { id: 'nvidia/nemo:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
        ],
        NONE,
      ),
    ).toEqual(['google/gemma-a:free', 'liquid/lfm:free', 'nvidia/nemo:free'])
  })

  it('two vendors that share a first letter are both picked', () => {
    expect(
      pickFreeModels(
        [
          { id: 'mistral/m:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
          { id: 'meta/m:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
        ],
        NONE,
      ),
    ).toEqual(['meta/m:free', 'mistral/m:free'])
  })

  it('a catalog whose free models are all one vendor picks one id', () => {
    const ids = ['c', 'a', 'b'].map((n) => `vendor/${n}:free`)
    expect(
      pickFreeModels(
        ids.map((id) => ({ id, promptPriceUsdPerMTok: 0, contextTokens: ctx })),
        NONE,
      ),
    ).toEqual(['vendor/a:free'])
  })

  it('a zero-priced model without the :free suffix is not picked', () => {
    expect(
      pickFreeModels([{ id: 'vendor/zero', promptPriceUsdPerMTok: 0, contextTokens: ctx }], NONE),
    ).toEqual([])
  })

  it('a :free id with a non-zero price is not picked', () => {
    expect(
      pickFreeModels(
        [{ id: 'vendor/odd:free', promptPriceUsdPerMTok: 1, contextTokens: ctx }],
        NONE,
      ),
    ).toEqual([])
  })

  it('a listed free model is picked before an unlisted one that selectModel alone would put first', () => {
    const catalog = [
      { id: 'aaa/x:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
      { id: 'zzz/y:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
    ]
    expect(pickFreeModels(catalog, NONE)).toEqual(['aaa/x:free', 'zzz/y:free'])
    expect(pickFreeModels(catalog, new Set(['zzz/y:free']))).toEqual(['zzz/y:free', 'aaa/x:free'])
  })

  it('the vendor cap holds across the two groups: a listed google model and an unlisted one give one google model', () => {
    expect(
      pickFreeModels(
        [
          { id: 'google/a:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
          { id: 'google/b:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
          { id: 'liquid/c:free', promptPriceUsdPerMTok: 0, contextTokens: ctx },
        ],
        new Set(['google/b:free']),
      ),
    ).toEqual(['google/b:free', 'liquid/c:free'])
  })

  it('MAX_FREE_MODELS holds across the two groups: two listed and one unlisted, the fourth is dropped', () => {
    const ids = ['p1', 'p2', 'p3', 'p4'].map((n) => `${n}/x:free`)
    expect(
      pickFreeModels(
        ids.map((id) => ({ id, promptPriceUsdPerMTok: 0, contextTokens: ctx })),
        new Set(['p3/x:free', 'p4/x:free']),
      ),
    ).toEqual(['p3/x:free', 'p4/x:free', 'p1/x:free'])
  })

  it('a listed model that is paid, not :free, or not in the catalogue is never picked', () => {
    expect(
      pickFreeModels(
        [
          { id: 'vendor/paid', promptPriceUsdPerMTok: 0.1, contextTokens: ctx },
          { id: 'vendor/zero', promptPriceUsdPerMTok: 0, contextTokens: ctx },
          { id: 'vendor/odd:free', promptPriceUsdPerMTok: 1, contextTokens: ctx },
        ],
        new Set(['vendor/paid', 'vendor/zero', 'vendor/odd:free', 'ghost/none:free']),
      ),
    ).toEqual([])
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
    const result = await openRouterCheck({ fetchImpl: withZdr(fetchImpl) }).run({
      OPENROUTER_API_KEY: 'fake',
    })
    expect(result).toEqual({ outcome: 'ok', count: 1 })
    expect(bodies).toHaveLength(1)
    expect(JSON.parse(bodies[0]!).model).toBe('vendor/model:free')
  })

  it('the endpoint list is read with no API key, at its own URL', async () => {
    const calls: [string, Parameters<FetchLike>[1]][] = []
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push([url, init])
      if (url === ZDR_URL) return emptyList()
      if (url.includes('/models')) return reply(200, catalog)
      return reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [record] })))
    }
    await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: KEY })
    const list = calls.find(([url]) => url === ZDR_URL)
    expect(list).toBeDefined()
    expect(list?.[1]?.headers).toBeUndefined()
    expect(JSON.stringify(list)).not.toContain(KEY)
  })

  it('no free model in the catalog: empty, and no chat call is made', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(200, { data: [catalog.data[0]] }))
    expect(
      await openRouterCheck({ fetchImpl: withZdr(fetchImpl) }).run({ OPENROUTER_API_KEY: 'fake' }),
    ).toEqual({
      outcome: 'failed',
      failure: 'empty',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('a failed list read with no free model in the catalog: empty, and the zdr step is logged', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(200, { data: [catalog.data[0]] }))
    expect(
      await openRouterCheck({ fetchImpl: withZdr(fetchImpl, reply(500, {})) }).run({
        OPENROUTER_API_KEY: 'fake',
      }),
    ).toEqual({ outcome: 'failed', failure: 'empty', steps: [{ step: 'zdr', status: 500 }] })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('a schema-valid reply with no records is ok: the answer is counted, not its items', async () => {
    const fetchImpl: FetchLike = async (url) =>
      url.includes('/models')
        ? reply(200, catalog)
        : reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [] })))
    expect(
      await openRouterCheck({ fetchImpl: withZdr(fetchImpl) }).run({ OPENROUTER_API_KEY: 'fake' }),
    ).toEqual({
      outcome: 'ok',
      count: 1,
    })
  })

  it('a reply the production schema rejects twice is schema_mismatch, in 2 chat calls', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) =>
      url.includes('/models') ? reply(200, catalog) : reply(200, chat('{"records":"nope"}')),
    )
    expect(
      await openRouterCheck({ fetchImpl: withZdr(fetchImpl) }).run({ OPENROUTER_API_KEY: 'fake' }),
    ).toEqual({
      outcome: 'failed',
      failure: 'schema_mismatch',
      steps: [{ step: 'vendor/model:free', status: 200 }],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  describe('with four free models listed', () => {
    const free = (name: string) => `vendor-${name}/${name}:free`
    const listed = {
      data: ['a', 'b', 'c', 'd'].map((name) => ({
        id: free(name),
        context_length: 200_000,
        pricing: { prompt: '0' },
      })),
    }
    const good = reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [record] })))

    /**
     * Runs one attempt; `answer` gives each model's chat reply, `zdr` the endpoint list read.
     * Returns the models asked, in order.
     */
    const attempt = async (answer: (model: string) => Reply, zdr: ZdrRead = () => emptyList()) => {
      const asked: string[] = []
      const fetchImpl: FetchLike = async (url, init) => {
        if (url === ZDR_URL) return zdr(init)
        if (url.includes('/models')) return reply(200, listed)
        const { model } = JSON.parse(init?.body ?? '{}') as { model: string }
        asked.push(model)
        return answer(model)
      }
      const result = await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: KEY })
      return { asked, result }
    }
    // The live entries carry more keys (provider_name and the rest): the optional one is the one used here.
    const zdrOf =
      (...entries: { model_id: string; status: number; provider_name?: string }[]) =>
      () =>
        reply(200, { data: entries })

    it.each([
      ['is gone (404)', reply(404, {})],
      ['is gone (400 naming the model)', reply(400, { error: { message: 'model not found' } })],
      ['answers 500', reply(500, {})],
      ['answers 503', reply(503, {})],
      ['is rate limited', reply(429, {})],
    ])('the first %s and the second answers: ok', async (_, dead) => {
      const { asked, result } = await attempt((model) => (model === free('a') ? dead : good))
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      expect(asked).toEqual([free('a'), free('b')])
    })

    it('all of them dead is red with the last class, after three models', async () => {
      const { asked, result } = await attempt((model) =>
        model === free('c') ? reply(429, {}) : reply(503, {}),
      )
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'rate_limited',
        steps: [
          { step: free('a'), status: 503 },
          { step: free('b'), status: 503 },
          { step: free('c'), status: 429 },
        ],
      })
      expect(asked).toEqual([free('a'), free('b'), free('c')])
    })

    it('a refused key after a dead model is rejected, on the second model', async () => {
      const { asked, result } = await attempt((model) =>
        model === free('a') ? reply(503, {}) : reply(401, {}),
      )
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'rejected',
        steps: [
          { step: free('a'), status: 503 },
          { step: free('b'), status: 401 },
        ],
      })
      expect(asked).toEqual([free('a'), free('b')])
    })

    it('a network error on the first model is provider_error after one call', async () => {
      const { asked, result } = await attempt(() => {
        throw new TypeError('fetch failed')
      })
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'provider_error',
        steps: [{ step: free('a'), status: 0 }],
      })
      expect(asked).toEqual([free('a')])
    })

    it('a model the list keeps without data is asked first, though it sorts last', async () => {
      const { asked, result } = await attempt(
        (model) => (model === free('d') ? reply(503, {}) : good),
        zdrOf({ model_id: free('d'), status: 0, provider_name: 'extra key is fine' }),
      )
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      expect(asked).toEqual([free('d'), free('a')])
    })

    it('a listed endpoint with a negative status does not put its model first', async () => {
      const { asked, result } = await attempt(
        (model) => (model === free('d') ? reply(503, {}) : good),
        zdrOf({ model_id: free('d'), status: 0 }, { model_id: free('b'), status: -1 }),
      )
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      expect(asked).toEqual([free('d'), free('a')])
    })

    it.each<[string, () => Reply | Promise<Reply>, number]>([
      [
        'a network error',
        () => {
          throw new TypeError('fetch failed')
        },
        0,
      ],
      ['a 500', () => reply(500, {}), 500],
      ['a body that is not JSON', () => reply(200, 'not json'), 200],
      ['a body of another shape', () => reply(200, { data: 'nope' }), 200],
      ['a list whose only entry has no model_id', () => reply(200, { data: [{ status: 0 }] }), 200],
    ])(
      'a list read that fails with %s: the check goes on in today’s order, and the step is logged',
      async (_, zdr, status) => {
        const { asked, result } = await attempt(() => reply(503, {}), zdr)
        expect(result).toEqual({
          outcome: 'failed',
          failure: 'provider_error',
          steps: [
            { step: 'zdr', status },
            { step: free('a'), status: 503 },
            { step: free('b'), status: 503 },
            { step: free('c'), status: 503 },
          ],
        })
        expect(asked).toEqual([free('a'), free('b'), free('c')])
      },
    )

    /**
     * Runs an attempt whose list read is `zdr`, on fake timers, and pins the bound: the read is still
     * pending just before NO_RETENTION_TIMEOUT_MS, and given up at it. `zdr` gets `onAbort` to call when
     * its signal aborts, as a real fetch or body stream does.
     */
    const giveUpAtTheBound = async (
      zdr: (init: Init, onAbort: () => void) => Reply | Promise<Reply>,
    ) => {
      vi.useFakeTimers()
      try {
        let gaveUp = false
        const running = attempt(
          () => reply(503, {}),
          (init) =>
            zdr(init, () => {
              gaveUp = true
            }),
        )
        // The literals pin the 15 s bound itself: a constant moved to 16 s must turn these red.
        await vi.advanceTimersByTimeAsync(14_999)
        expect(gaveUp).toBe(false)
        await vi.advanceTimersByTimeAsync(1)
        expect(gaveUp).toBe(true)
        await vi.runAllTimersAsync()
        return await running
      } finally {
        vi.useRealTimers()
      }
    }
    const listGivenUp = {
      outcome: 'failed',
      failure: 'provider_error',
      steps: [
        { step: 'zdr', status: 0 },
        { step: free('a'), status: 503 },
        { step: free('b'), status: 503 },
        { step: free('c'), status: 503 },
      ],
    }

    it('a list read that hangs before the response is given up at 15 s, and the check goes on in today’s order', async () => {
      const { asked, result } = await giveUpAtTheBound(
        (init, onAbort) =>
          new Promise<Reply>((_, reject) =>
            init?.signal?.addEventListener('abort', () => {
              onAbort()
              reject(new DOMException('aborted', 'AbortError'))
            }),
          ),
      )
      expect(result).toEqual(listGivenUp)
      expect(asked).toEqual([free('a'), free('b'), free('c')])
    })

    it('a list read whose body hangs is given up at 15 s, and the check goes on in today’s order', async () => {
      const { asked, result } = await giveUpAtTheBound((init, onAbort) => {
        init?.signal?.addEventListener('abort', onAbort)
        return { status: 200, body: new ReadableStream<Uint8Array>(), text: async () => '' }
      })
      expect(result).toEqual(listGivenUp)
      expect(asked).toEqual([free('a'), free('b'), free('c')])
    })

    it('one malformed entry does not void the list: the good entry is asked first', async () => {
      const { asked, result } = await attempt(
        (model) => (model === free('d') ? reply(503, {}) : good),
        () => reply(200, { data: [{ status: 0 }, { model_id: free('d'), status: 0 }] }),
      )
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      expect(asked).toEqual([free('d'), free('a')])
    })

    it('a 401 on the list read does not reject the key: the chat calls still run in today’s order', async () => {
      // The list is sent with no key, so its refusal says nothing about the key of the chat calls.
      const { asked, result } = await attempt(
        () => good,
        () => reply(401, {}),
      )
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      expect(asked).toEqual([free('a')])
    })

    it('a 404 on the list read gives a zdr step with 404 and the check goes on', async () => {
      const { asked, result } = await attempt(
        () => reply(404, {}),
        () => reply(404, {}),
      )
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'provider_error',
        steps: [
          { step: 'zdr', status: 404 },
          { step: free('a'), status: 404 },
          { step: free('b'), status: 404 },
          { step: free('c'), status: 404 },
        ],
      })
      expect(asked).toEqual([free('a'), free('b'), free('c')])
    })

    it.each([
      ['401', reply(401, {}), 'rejected', 1, 401],
      ['402', reply(402, {}), 'rejected', 1, 402],
      ['403', reply(403, {}), 'rejected', 1, 403],
      [
        '403 whose body names the model (only a 404 or a 400 marks a model gone)',
        reply(403, { error: { message: `${free('a')} is not available` } }),
        'rejected',
        1,
        403,
      ],
      ['a 400 that does not name the model', reply(400, {}), 'provider_error', 1, 400],
      [
        'an answer outside the schema',
        reply(200, chat('{"records":"nope"}')),
        'schema_mismatch',
        2,
        200,
      ],
    ])('%s never moves on to another model', async (_, answer, failure, calls, status) => {
      const { asked, result } = await attempt(() => answer)
      expect(result).toEqual({
        outcome: 'failed',
        failure,
        steps: [{ step: free('a'), status }],
      })
      expect(asked).toEqual(Array.from({ length: calls }, () => free('a')))
    })
  })

  it('a rate-limited catalog read is rate_limited', async () => {
    const fetchImpl: FetchLike = async () => reply(429, {})
    expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
      outcome: 'failed',
      failure: 'rate_limited',
      steps: [{ step: 'catalog', status: 429 }],
    })
  })

  it.each([401, 402, 403])(
    'a catalog read refused with %i is rejected, with no chat call',
    async (status) => {
      const fetchImpl = vi.fn<FetchLike>(async () => reply(status, {}))
      expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
        outcome: 'failed',
        failure: 'rejected',
        steps: [{ step: 'catalog', status }],
      })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    },
  )

  describe('the log lines of a failed check (step and last HTTP status, nothing else)', () => {
    const modelsOf = (ids: string[]) => ({
      data: ids.map((id) => ({ id, context_length: 200_000, pricing: { prompt: '0' } })),
    })
    /** Runs the check; `chatReply` answers each chat call by model id. Returns the log lines. */
    const linesOf = async (
      list: unknown,
      chatReply: (model: string) => Reply,
      catalogReply: Reply = reply(200, list),
      zdrReply: Reply = emptyList(),
    ) => {
      const fetchImpl: FetchLike = async (url, init) => {
        if (url.includes('/models')) return catalogReply
        return chatReply((JSON.parse(init?.body ?? '{}') as { model: string }).model)
      }
      const result = await openRouterCheck({ fetchImpl: withZdr(fetchImpl, zdrReply) }).run({
        OPENROUTER_API_KEY: KEY,
      })
      return stepLines('openrouter', result)
    }
    const three = modelsOf(['alpha/a:free', 'beta/b:free', 'gamma/c:free'])

    it('a failed endpoint list read prints a zdr line before the model lines', async () => {
      expect(await linesOf(three, () => reply(404, {}), reply(200, three), reply(500, {}))).toEqual(
        [
          'provider=openrouter step=zdr status=500',
          'provider=openrouter step=alpha/a:free status=404',
          'provider=openrouter step=beta/b:free status=404',
          'provider=openrouter step=gamma/c:free status=404',
        ],
      )
    })

    it('a catalog 500 prints the catalog step with 500', async () => {
      expect(await linesOf(three, () => reply(200, {}), reply(500, {}))).toEqual([
        'provider=openrouter step=catalog status=500',
      ])
    })

    it('a 404 on all three models prints three lines', async () => {
      expect(await linesOf(three, () => reply(404, {}))).toEqual([
        'provider=openrouter step=alpha/a:free status=404',
        'provider=openrouter step=beta/b:free status=404',
        'provider=openrouter step=gamma/c:free status=404',
      ])
    })

    it('a chat 400 prints the model with 400', async () => {
      expect(await linesOf(three, () => reply(400, {}))).toEqual([
        'provider=openrouter step=alpha/a:free status=400',
      ])
    })

    it('a network error prints status 0', async () => {
      expect(
        await linesOf(three, () => {
          throw new TypeError('fetch failed')
        }),
      ).toEqual(['provider=openrouter step=alpha/a:free status=0'])
    })

    it('a model that failed before a model that passed prints nothing: the check is ok', async () => {
      const good = reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [record] })))
      expect(await linesOf(three, (m) => (m === 'alpha/a:free' ? reply(503, {}) : good))).toEqual(
        [],
      )
    })

    it('a status of an earlier call is not printed for a later call that got no answer', async () => {
      // The client asks again once when the first reply fails the schema; the second call throws.
      let call = 0
      const fetchImpl: FetchLike = async (url) => {
        if (url.includes('/models')) return reply(200, modelsOf(['vendor/a:free']))
        if (++call === 1) return reply(200, chat('{"records":"nope"}'))
        throw new TypeError('fetch failed')
      }
      const result = await openRouterCheck({ fetchImpl: withZdr(fetchImpl) }).run({
        OPENROUTER_API_KEY: KEY,
      })
      expect(call).toBe(2)
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'provider_error',
        steps: [{ step: 'vendor/a:free', status: 0 }],
      })
    })

    it.each([
      ['a newline', 'vendor/a\nx:free'],
      ['a newline and a double colon', 'vendor/a\n::error::x:free'],
      ['a URL scheme', 'https://host.example/x:free'],
      ['a double colon', 'vendor/a::free'],
      ['a space', 'vendor/a :free'],
      ['more than 80 characters', `vendor/${'a'.repeat(80)}:free`],
    ])('a model id with %s is not printed', async (_, id) => {
      const lines = await linesOf(modelsOf([id]), () => reply(404, {}))
      expect(lines).toEqual(['provider=openrouter step=invalid status=404'])
    })

    it('the key never appears in the lines', async () => {
      const lines = await linesOf(three, () => reply(401, { error: { message: KEY } }))
      expect(lines).toHaveLength(1)
      expect(lines.join('\n')).not.toContain(KEY)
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
