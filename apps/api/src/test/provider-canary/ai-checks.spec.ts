import type { FetchLike } from '@crm/inference'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SYNTHETIC_RESUME,
  SYNTHETIC_VACANCY,
  cloudflareCheck,
  jevCheck,
  openRouterCheck,
  pickFreeModels,
} from './ai-checks'
import { stepLines } from './canary-result'

// Every transport is stubbed: the production clients run, no provider is called.
type Reply = Awaited<ReturnType<FetchLike>>
const reply = (status: number, body: unknown): Reply => ({
  status,
  body: null,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
})

const ZDR_URL = 'https://openrouter.ai/api/v1/endpoints/zdr'
const KEY = 'sk-or-v1-should-never-print'

describe('pickFreeModels (fail closed: never a paid model)', () => {
  const ctx = 200_000
  it('picks a :free model', () => {
    expect(
      pickFreeModels([
        {
          id: 'vendor/paid',
          promptPriceUsdPerMTok: 0.1,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
        {
          id: 'vendor/model:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
      ]),
    ).toEqual(['vendor/model:free'])
  })

  it('picks every vendor of the catalogue once, with no cap', () => {
    const ids = ['d', 'b', 'a', 'c', 'e', 'f'].map((n) => `vendor-${n}/${n}:free`)
    expect(
      pickFreeModels(
        ids.map((id) => ({
          id,
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        })),
      ),
    ).toEqual(['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `vendor-${n}/${n}:free`))
  })

  it('a "~" alias is the same vendor as its plain id: ~z-ai/x:free and z-ai/y:free give one model', () => {
    const picked = pickFreeModels([
      {
        id: '~z-ai/x:free',
        promptPriceUsdPerMTok: 0,
        completionPriceUsdPerMTok: 0,
        contextTokens: ctx,
      },
      {
        id: 'z-ai/y:free',
        promptPriceUsdPerMTok: 0,
        completionPriceUsdPerMTok: 0,
        contextTokens: ctx,
      },
      {
        id: 'liquid/c:free',
        promptPriceUsdPerMTok: 0,
        completionPriceUsdPerMTok: 0,
        contextTokens: ctx,
      },
    ])
    expect(picked).toHaveLength(2)
    expect(picked).toContain('liquid/c:free')
    expect(picked.filter((id) => id.includes('z-ai/'))).toHaveLength(1)
  })

  it('picks each vendor once: two google models, one liquid, one nvidia give google, liquid, nvidia', () => {
    expect(
      pickFreeModels([
        {
          id: 'google/gemma-b:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
        {
          id: 'google/gemma-a:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
        {
          id: 'liquid/lfm:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
        {
          id: 'nvidia/nemo:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
      ]),
    ).toEqual(['google/gemma-a:free', 'liquid/lfm:free', 'nvidia/nemo:free'])
  })

  it('two vendors that share a first letter are both picked', () => {
    expect(
      pickFreeModels([
        {
          id: 'mistral/m:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
        {
          id: 'meta/m:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
      ]),
    ).toEqual(['meta/m:free', 'mistral/m:free'])
  })

  it('a catalog whose free models are all one vendor picks one id', () => {
    const ids = ['c', 'a', 'b'].map((n) => `vendor/${n}:free`)
    expect(
      pickFreeModels(
        ids.map((id) => ({
          id,
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        })),
      ),
    ).toEqual(['vendor/a:free'])
  })

  it('a zero-priced model without the :free suffix is not picked', () => {
    expect(
      pickFreeModels([
        {
          id: 'vendor/zero',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
      ]),
    ).toEqual([])
  })

  it('a :free id with a non-zero price is not picked', () => {
    expect(
      pickFreeModels([
        {
          id: 'vendor/odd:free',
          promptPriceUsdPerMTok: 1,
          completionPriceUsdPerMTok: 0,
          contextTokens: ctx,
        },
      ]),
    ).toEqual([])
  })

  it('a :free id with a non-zero completion price is not picked', () => {
    expect(
      pickFreeModels([
        {
          id: 'vendor/odd:free',
          promptPriceUsdPerMTok: 0,
          completionPriceUsdPerMTok: 1,
          contextTokens: ctx,
        },
      ]),
    ).toEqual([])
  })
})

describe('openRouterCheck', () => {
  const catalog = {
    data: [
      {
        id: 'vendor/paid',
        context_length: 200_000,
        pricing: { prompt: '0.000001', completion: '0' },
      },
      {
        id: 'vendor/model:free',
        context_length: 200_000,
        pricing: { prompt: '0', completion: '0' },
      },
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
    const result = await openRouterCheck({ fetchImpl: fetchImpl }).run({
      OPENROUTER_API_KEY: 'fake',
    })
    expect(result).toEqual({ outcome: 'ok', count: 1 })
    expect(bodies).toHaveLength(1)
    expect(JSON.parse(bodies[0]!).model).toBe('vendor/model:free')
  })

  describe('what a chat call sends', () => {
    const run = async () => {
      const calls: { url: string; body: string }[] = []
      const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, body: init?.body ?? '' })
        if (url.includes('/models')) return reply(200, catalog)
        return reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [record] })))
      }
      const result = await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: KEY })
      return { calls, result }
    }

    it('the second call of a model carries the same provider restriction as the first', async () => {
      const bodies: Record<string, unknown>[] = []
      const fetchImpl: FetchLike = async (url, init) => {
        if (url.includes('/models')) return reply(200, catalog)
        bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>)
        return reply(200, chat('{"records":"nope"}'))
      }
      await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: KEY })
      expect(bodies).toHaveLength(2)
      expect(bodies[0]!['provider']).toEqual({ data_collection: 'allow' })
      expect(bodies[1]!['provider']).toEqual(bodies[0]!['provider'])
    })

    it('carries data_collection allow, and otherwise the production body', async () => {
      const { calls, result } = await run()
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      const body = JSON.parse(
        calls.find((c) => c.url.includes('/chat/completions'))!.body,
      ) as Record<string, unknown>
      expect(body['provider']).toEqual({ data_collection: 'allow' })
      expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'provider', 'temperature'])
      expect(body['model']).toBe('vendor/model:free')
      expect(body['temperature']).toBe(0.1)
    })

    it('sends only the text built from the synthetic vacancy', async () => {
      const { calls } = await run()
      const chats = calls.filter((c) => c.url.includes('/chat/completions'))
      expect(chats).toHaveLength(1)
      const { messages } = JSON.parse(chats[0]!.body) as {
        messages: { role: string; content: string }[]
      }
      expect(messages.map((m) => m.role)).toEqual(['system', 'user'])
      expect(messages[1]!.content).toContain(SYNTHETIC_VACANCY)
      expect(chats[0]!.body).not.toContain(SYNTHETIC_RESUME)
      expect(chats[0]!.body).not.toContain(KEY)
    })

    it('makes no request to the zero-retention list', async () => {
      const { calls } = await run()
      expect(calls.map((c) => c.url).filter((u) => u.includes('/endpoints'))).toEqual([])
      expect(calls.some((c) => c.url === ZDR_URL)).toBe(false)
    })
  })

  it('no free model in the catalog: empty, and no chat call is made', async () => {
    const fetchImpl = vi.fn<FetchLike>(async () => reply(200, { data: [catalog.data[0]] }))
    expect(
      await openRouterCheck({ fetchImpl: fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' }),
    ).toEqual({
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
    expect(
      await openRouterCheck({ fetchImpl: fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' }),
    ).toEqual({
      outcome: 'ok',
      count: 1,
    })
  })

  it('a reply the production schema rejects twice is ok with a note: the provider answered, in 2 chat calls', async () => {
    const fetchImpl = vi.fn<FetchLike>(async (url) =>
      url.includes('/models') ? reply(200, catalog) : reply(200, chat('{"records":"nope"}')),
    )
    const result = await openRouterCheck({ fetchImpl: fetchImpl }).run({
      OPENROUTER_API_KEY: 'fake',
    })
    expect(result).toEqual({
      outcome: 'ok',
      count: 1,
      outsideSchema: 1,
      steps: [{ step: 'vendor/model:free', status: 200, failure: 'schema_mismatch' }],
    })
    expect(stepLines('openrouter', result)).toEqual([
      'provider=openrouter step=vendor/model:free status=200 class=schema_mismatch',
      'provider=openrouter note=no_model_matched_schema answered=1',
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  describe('with four free models listed', () => {
    const free = (name: string) => `vendor-${name}/${name}:free`
    const listOf = (names: string[]) => ({
      data: names.map((name) => ({
        id: free(name),
        context_length: 200_000,
        pricing: { prompt: '0', completion: '0' },
      })),
    })
    const listed = listOf(['a', 'b', 'c', 'd'])
    const good = reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [record] })))

    /**
     * Runs one attempt; `answer` gives each model's chat reply.
     * Returns the models asked, in order.
     */
    const attempt = async (answer: (model: string) => Reply, list: unknown = listed) => {
      const asked: string[] = []
      const fetchImpl: FetchLike = async (url, init) => {
        if (url.includes('/models')) return reply(200, list)
        const { model } = JSON.parse(init?.body ?? '{}') as { model: string }
        asked.push(model)
        return answer(model)
      }
      const result = await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: KEY })
      return { asked, result }
    }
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

    it('all of them dead is red with the last class, after every model, one step line each', async () => {
      const { asked, result } = await attempt((model) =>
        model === free('d') ? reply(429, {}) : reply(503, {}),
      )
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'rate_limited',
        steps: [
          { step: free('a'), status: 503, failure: 'provider_error' },
          { step: free('b'), status: 503, failure: 'provider_error' },
          { step: free('c'), status: 503, failure: 'provider_error' },
          { step: free('d'), status: 429, failure: 'rate_limited' },
        ],
      })
      expect(asked).toEqual([free('a'), free('b'), free('c'), free('d')])
    })

    // Each model answers 503 after 50 s. The last model may start at 315 s (440 - 2 x 60 - 5), with
    // 125 s left exactly. The deadline counts from the start of `run`, so the catalogue read is part of it.
    it.each([
      [
        'no time spent on the catalogue: starts at 0, 50 ... 300 s, the eighth would at 350 s',
        0,
        7,
      ],
      ['a catalogue read of 55 s: starts at 55 ... 305 s, the seventh would at 355 s', 55_000, 6],
      ['a catalogue read of 15 s: the seventh starts at 315 s, exactly 125 s left', 15_000, 7],
    ])(
      'slow models, %s: timeout before the limit, with its step lines, and nothing asked after it returned',
      async (_, catalogMs, models) => {
        vi.useFakeTimers()
        try {
          const asked: string[] = []
          const fetchImpl: FetchLike = async (url, init) => {
            if (url.includes('/models')) {
              await new Promise((resolve) => setTimeout(resolve, catalogMs))
              return reply(200, listOf('abcdefghij'.split('')))
            }
            const { model } = JSON.parse(init?.body ?? '{}') as { model: string }
            asked.push(model)
            await new Promise((resolve) => setTimeout(resolve, 50_000))
            return reply(503, {})
          }
          const started = Date.now()
          let returnedAt = Number.POSITIVE_INFINITY
          const running = openRouterCheck({ fetchImpl })
            .run({ OPENROUTER_API_KEY: KEY })
            .then((r) => {
              returnedAt = Date.now() - started
              return r
            })
          await vi.advanceTimersByTimeAsync(500_000)
          const result = await running
          const askedWhenReturned = asked.length
          expect(result).toEqual({
            outcome: 'failed',
            failure: 'timeout',
            steps: 'abcdefghij'
              .slice(0, models)
              .split('')
              .map((n) => ({ step: free(n), status: 503, failure: 'provider_error' })),
          })
          expect(askedWhenReturned).toBe(models)
          await vi.runAllTimersAsync()
          expect(asked).toHaveLength(askedWhenReturned)
          expect(returnedAt).toBeLessThan(440_000)
        } finally {
          vi.useRealTimers()
        }
      },
    )

    it('the fifth vendor is the first that answers: the check is ok, and the sixth is not asked', async () => {
      const dead: Record<string, Reply> = {
        [free('a')]: reply(404, {}),
        [free('b')]: reply(429, {}),
        [free('c')]: reply(503, {}),
        [free('d')]: reply(400, {}),
      }
      const { asked, result } = await attempt(
        (model) => dead[model] ?? good,
        listOf(['a', 'b', 'c', 'd', 'e', 'f']),
      )
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      expect(asked).toEqual(['a', 'b', 'c', 'd', 'e'].map(free))
    })

    it.each<[string, (model: string) => Reply]>([
      ['a 400 that does not name the model', () => reply(400, {})],
      ['an answer outside the schema', () => reply(200, chat('{"records":"nope"}'))],
      [
        'a network error',
        () => {
          throw new TypeError('fetch failed')
        },
      ],
    ])('%s on the first model moves on to the second, which answers: ok', async (_, dead) => {
      const { asked, result } = await attempt((model) => (model === free('a') ? dead(model) : good))
      expect(result).toEqual({ outcome: 'ok', count: 1 })
      expect(asked.at(-1)).toBe(free('b'))
      expect(asked).not.toContain(free('c'))
    })

    it('a refused key after a dead model is rejected, on the second model', async () => {
      const { asked, result } = await attempt((model) =>
        model === free('a') ? reply(503, {}) : reply(401, {}),
      )
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'rejected',
        steps: [
          { step: free('a'), status: 503, failure: 'provider_error' },
          { step: free('b'), status: 401, failure: 'rejected' },
        ],
      })
      expect(asked).toEqual([free('a'), free('b')])
    })

    describe('a 403 that is a moderation refusal of one model, not of the key', () => {
      const moderated = reply(403, {
        error: { code: 403, message: 'flagged', metadata: { reasons: ['violence'] } },
      })

      it('gives way to the next model, which answers: ok', async () => {
        const { asked, result } = await attempt((m) => (m === free('a') ? moderated : good))
        expect(result).toEqual({ outcome: 'ok', count: 1 })
        expect(asked).toEqual([free('a'), free('b')])
      })

      it('on every model is provider_error, never rejected', async () => {
        const { asked, result } = await attempt(() => moderated)
        expect(result).toEqual({
          outcome: 'failed',
          failure: 'provider_error',
          steps: ['a', 'b', 'c', 'd'].map((n) => ({
            step: free(n),
            status: 403,
            failure: 'provider_error',
          })),
        })
        expect(asked).toHaveLength(4)
      })

      it('a 403 body over the size cap is cut off, not read whole: a refused key', async () => {
        const chunk = new Uint8Array(1024 * 1024)
        let chunks = 0
        let cancelled = false
        const body = new ReadableStream<Uint8Array>({
          pull: (controller) => {
            chunks += 1
            if (chunks > 20) controller.close()
            else controller.enqueue(chunk)
          },
          cancel: () => {
            cancelled = true
          },
        })
        const { result } = await attempt(() => ({
          status: 403,
          body,
          text: () => new Response(body).text(),
        }))
        expect(result).toMatchObject({ outcome: 'failed', failure: 'rejected' })
        expect(cancelled).toBe(true)
        expect(chunks).toBeLessThan(6)
      })
    })

    it('a network error on every model is provider_error, with one step line per model', async () => {
      const { asked, result } = await attempt(() => {
        throw new TypeError('fetch failed')
      })
      expect(result).toEqual({
        outcome: 'failed',
        failure: 'provider_error',
        steps: ['a', 'b', 'c', 'd'].map((n) => ({
          step: free(n),
          status: 0,
          failure: 'provider_error',
        })),
      })
      expect(asked).toEqual(['a', 'b', 'c', 'd'].map(free))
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
    ])(
      '%s stops at once: rejected, no other model is asked',
      async (_, answer, failure, calls, status) => {
        const { asked, result } = await attempt(() => answer)
        expect(result).toEqual({
          outcome: 'failed',
          failure,
          steps: [{ step: free('a'), status, failure: 'rejected' }],
        })
        expect(asked).toEqual(Array.from({ length: calls }, () => free('a')))
      },
    )

    it.each<[string, Reply, string, number, number]>([
      ['a 400 that does not name the model', reply(400, {}), 'provider_error', 1, 400],
    ])(
      '%s on every model is red with its class, after every model',
      async (_, answer, failure, calls, status) => {
        const { asked, result } = await attempt(() => answer)
        expect(result).toEqual({
          outcome: 'failed',
          failure,
          steps: ['a', 'b', 'c', 'd'].map((n) => ({ step: free(n), status, failure })),
        })
        expect(asked).toHaveLength(4 * calls)
      },
    )

    describe('a completion outside the schema is a working provider', () => {
      const outside = reply(200, chat('{"records":"nope"}'))

      it('one 200 outside the schema among rate limits is ok, with a note and a line per model', async () => {
        const { result } = await attempt((model) =>
          model === free('b') ? outside : reply(429, {}),
        )
        expect(result).toEqual({
          outcome: 'ok',
          count: 1,
          outsideSchema: 1,
          steps: [
            { step: free('a'), status: 429, failure: 'rate_limited' },
            { step: free('b'), status: 200, failure: 'schema_mismatch' },
            { step: free('c'), status: 429, failure: 'rate_limited' },
            { step: free('d'), status: 429, failure: 'rate_limited' },
          ],
        })
        expect(stepLines('openrouter', result)).toEqual([
          `provider=openrouter step=${free('a')} status=429 class=rate_limited`,
          `provider=openrouter step=${free('b')} status=200 class=schema_mismatch`,
          `provider=openrouter step=${free('c')} status=429 class=rate_limited`,
          `provider=openrouter step=${free('d')} status=429 class=rate_limited`,
          'provider=openrouter note=no_model_matched_schema answered=1',
        ])
      })

      it('every model outside the schema is ok, and the note counts them', async () => {
        const { result } = await attempt(() => outside)
        expect(result).toMatchObject({ outcome: 'ok', count: 4, outsideSchema: 4 })
        expect(stepLines('openrouter', result).at(-1)).toBe(
          'provider=openrouter note=no_model_matched_schema answered=4',
        )
      })

      // The first reply is an object outside the schema, the correction call gets another answer.
      const afterOutside = (second: Reply) => {
        const calls = new Map<string, number>()
        return (model: string) => {
          const n = (calls.get(model) ?? 0) + 1
          calls.set(model, n)
          return n === 1 ? outside : second
        }
      }

      it('a 429 on the correction call does not undo the first reply: ok, with the note', async () => {
        const { result } = await attempt(afterOutside(reply(429, {})))
        expect(result).toMatchObject({ outcome: 'ok', count: 4, outsideSchema: 4 })
        expect(stepLines('openrouter', result)).toEqual([
          ...['a', 'b', 'c', 'd'].map(
            (n) => `provider=openrouter step=${free(n)} status=429 class=rate_limited`,
          ),
          'provider=openrouter note=no_model_matched_schema answered=4',
        ])
      })

      it('a 401 on the correction call is a refused key: rejected, no note', async () => {
        const { asked, result } = await attempt(afterOutside(reply(401, {})))
        expect(result).toEqual({
          outcome: 'failed',
          failure: 'rejected',
          steps: [{ step: free('a'), status: 401, failure: 'rejected' }],
        })
        expect(asked).toEqual([free('a'), free('a')])
      })

      it('every model rate limited stays red, with no note', async () => {
        const { result } = await attempt(() => reply(429, {}))
        expect(result).toMatchObject({ outcome: 'failed', failure: 'rate_limited' })
        expect(stepLines('openrouter', result)).toHaveLength(4)
      })

      it.each([
        ['after', (m: string) => (m === free('a') ? outside : reply(401, {}))],
        ['before', (m: string) => (m === free('a') ? reply(403, {}) : outside)],
      ])('a rejected key %s a 200 outside the schema is red: rejected', async (_, answer) => {
        const { result } = await attempt(answer)
        expect(result).toMatchObject({ outcome: 'failed', failure: 'rejected' })
        expect(stepLines('openrouter', result).join('\n')).not.toContain('note=')
      })

      // The last column: chat calls a model takes (an unusable text is asked again once).
      it.each<[string, Reply, string, number]>([
        ['empty content', reply(200, chat('')), 'schema_mismatch', 2],
        ['blank content', reply(200, chat('   ')), 'schema_mismatch', 2],
        [
          'a reply cut off at the length limit',
          reply(200, {
            choices: [{ message: { content: '{"records":' }, finish_reason: 'length' }],
          }),
          'schema_mismatch',
          2,
        ],
        ['an envelope without choices', reply(200, {}), 'provider_error', 1],
      ])(
        '%s with 200 on every model is red, with no note: it is not an answer',
        async (_, answer, failure, calls) => {
          const { asked, result } = await attempt(() => answer)
          expect(result).toMatchObject({ outcome: 'failed', failure })
          expect(asked).toHaveLength(4 * calls)
          expect(stepLines('openrouter', result)).toHaveLength(4)
          expect(stepLines('openrouter', result).join('\n')).not.toContain('note=')
        },
      )

      it('one empty 200 does not count next to a real completion outside the schema', async () => {
        const { result } = await attempt((m) => (m === free('b') ? outside : reply(200, chat(''))))
        expect(result).toMatchObject({ outcome: 'ok', count: 1, outsideSchema: 1 })
      })

      // The first model answers at once, seven slow ones follow, and the deadline stops the loop.
      const withSlowModels = async (first: Reply) => {
        vi.useFakeTimers()
        try {
          const fetchImpl: FetchLike = async (url, init) => {
            if (url.includes('/models')) return reply(200, listOf('abcdefghij'.split('')))
            const { model } = JSON.parse(init?.body ?? '{}') as { model: string }
            if (model === free('a')) return first
            await new Promise((resolve) => setTimeout(resolve, 50_000))
            return reply(503, {})
          }
          const running = openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: KEY })
          await vi.advanceTimersByTimeAsync(500_000)
          return await running
        } finally {
          vi.useRealTimers()
        }
      }

      it('the deadline after an answer outside the schema is ok with the note, not timeout', async () => {
        const result = await withSlowModels(outside)
        expect(result).toMatchObject({ outcome: 'ok', count: 1, outsideSchema: 1 })
        expect(stepLines('openrouter', result)).toHaveLength(9)
      })

      it('the deadline with no answer before it stays timeout', async () => {
        const result = await withSlowModels(reply(503, {}))
        expect(result).toMatchObject({ outcome: 'failed', failure: 'timeout' })
        expect(stepLines('openrouter', result)).toHaveLength(8)
      })

      it('a gone model (404) on every model stays red: only a completion outside the schema counts', async () => {
        const { result } = await attempt(() => reply(404, {}))
        expect(result.outcome).toBe('failed')
      })
    })
  })

  it('a rate-limited catalog read is rate_limited', async () => {
    const fetchImpl: FetchLike = async () => reply(429, {})
    expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
      outcome: 'failed',
      failure: 'rate_limited',
      steps: [{ step: 'catalog', status: 429, failure: 'rate_limited' }],
    })
  })

  it.each([401, 402, 403])(
    'a catalog read refused with %i is rejected, with no chat call',
    async (status) => {
      const fetchImpl = vi.fn<FetchLike>(async () => reply(status, {}))
      expect(await openRouterCheck({ fetchImpl }).run({ OPENROUTER_API_KEY: 'fake' })).toEqual({
        outcome: 'failed',
        failure: 'rejected',
        steps: [{ step: 'catalog', status, failure: 'rejected' }],
      })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    },
  )

  describe('the log lines of a failed check (step, last HTTP status and class, nothing else)', () => {
    const modelsOf = (ids: string[]) => ({
      data: ids.map((id) => ({
        id,
        context_length: 200_000,
        pricing: { prompt: '0', completion: '0' },
      })),
    })
    /** Runs the check; `chatReply` answers each chat call by model id. Returns the log lines. */
    const linesOf = async (
      list: unknown,
      chatReply: (model: string) => Reply,
      catalogReply: Reply = reply(200, list),
    ) => {
      const fetchImpl: FetchLike = async (url, init) => {
        if (url.includes('/models')) return catalogReply
        return chatReply((JSON.parse(init?.body ?? '{}') as { model: string }).model)
      }
      const result = await openRouterCheck({ fetchImpl: fetchImpl }).run({
        OPENROUTER_API_KEY: KEY,
      })
      return stepLines('openrouter', result)
    }
    const three = modelsOf(['alpha/a:free', 'beta/b:free', 'gamma/c:free'])

    it('a catalog 500 prints the catalog step with 500', async () => {
      expect(await linesOf(three, () => reply(200, {}), reply(500, {}))).toEqual([
        'provider=openrouter step=catalog status=500 class=provider_error',
      ])
    })

    it('a 404 on all three models prints three lines', async () => {
      expect(await linesOf(three, () => reply(404, {}))).toEqual([
        'provider=openrouter step=alpha/a:free status=404 class=provider_error',
        'provider=openrouter step=beta/b:free status=404 class=provider_error',
        'provider=openrouter step=gamma/c:free status=404 class=provider_error',
      ])
    })

    it('a chat 400 on every model prints each model with 400', async () => {
      expect(await linesOf(three, () => reply(400, {}))).toEqual([
        'provider=openrouter step=alpha/a:free status=400 class=provider_error',
        'provider=openrouter step=beta/b:free status=400 class=provider_error',
        'provider=openrouter step=gamma/c:free status=400 class=provider_error',
      ])
    })

    it('a network error on every model prints status 0 for each', async () => {
      expect(
        await linesOf(three, () => {
          throw new TypeError('fetch failed')
        }),
      ).toEqual([
        'provider=openrouter step=alpha/a:free status=0 class=provider_error',
        'provider=openrouter step=beta/b:free status=0 class=provider_error',
        'provider=openrouter step=gamma/c:free status=0 class=provider_error',
      ])
    })

    it('a model that failed before a model that passed prints nothing: the check is ok', async () => {
      const good = reply(200, chat(JSON.stringify({ extractionVersion: '1', records: [record] })))
      expect(await linesOf(three, (m) => (m === 'alpha/a:free' ? reply(503, {}) : good))).toEqual(
        [],
      )
    })

    it('a status of an earlier call is not printed for a later call that got no answer', async () => {
      // The client asks again once when the first reply fails the schema; the second call throws, which does not undo the first reply.
      let call = 0
      const fetchImpl: FetchLike = async (url) => {
        if (url.includes('/models')) return reply(200, modelsOf(['vendor/a:free']))
        if (++call === 1) return reply(200, chat('{"records":"nope"}'))
        throw new TypeError('fetch failed')
      }
      const result = await openRouterCheck({ fetchImpl: fetchImpl }).run({
        OPENROUTER_API_KEY: KEY,
      })
      expect(call).toBe(2)
      expect(result).toEqual({
        outcome: 'ok',
        count: 1,
        outsideSchema: 1,
        steps: [{ step: 'vendor/a:free', status: 0, failure: 'provider_error' }],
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
      expect(lines).toEqual(['provider=openrouter step=invalid status=404 class=provider_error'])
    })

    it('the key never appears in the lines', async () => {
      const lines = await linesOf(three, () => reply(401, { error: { message: KEY } }))
      expect(lines).toHaveLength(1)
      expect(lines.join('\n')).not.toContain(KEY)
    })
  })
})

describe('jevCheck', () => {
  it('a refused key (401) is rejected', async () => {
    const fetchImpl: FetchLike = async () => reply(401, {})
    expect(await jevCheck({ fetchImpl }).run({ JEV_API_KEY: 'fake' })).toEqual({
      outcome: 'failed',
      failure: 'rejected',
    })
  })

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
    ['401', 401, '{}', 'rejected'],
    ['403 with the auth code', 403, '{"errors":[{"code":10000}]}', 'rejected'],
    ['403 without it', 403, '{"errors":[{"code":5016}]}', 'provider_error'],
  ])('a %s (%i, %s) is %s', async (_, status, body, failure) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status, text: async () => body })),
    )
    const env = { CLOUDFLARE_ACCOUNT_ID: 'fake-account', CLOUDFLARE_AI_TOKEN: 'fake-token' }
    expect(await cloudflareCheck().run(env)).toEqual({ outcome: 'failed', failure })
  })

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
