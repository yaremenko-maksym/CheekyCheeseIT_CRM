import { describe, expect, it } from 'vitest'
import type { FetchLike } from '../http/bounded-request'
import {
  CLASSIFIED_CHAT_CODES,
  MAX_PAUSE_MS,
  MAX_REPORTED_TOKENS,
  isOpenRouterModerationRefusal,
  sendClassifiedChat,
  sendClassifiedChatCompletion,
  type ChatProvider,
  type ClassifiedChatOptions,
  type ClassifiedChatResult,
} from './classified-chat'
import { BODY_MARKER, type ProviderFixture } from './__fixtures__/provider-fixture'
import { GEMINI_FIXTURES, GEMINI_MODEL } from './__fixtures__/gemini.fixtures'
import { GROQ_FIXTURES, GROQ_MODEL } from './__fixtures__/groq.fixtures'
import { OPENROUTER_FIXTURES, OPENROUTER_MODEL } from './__fixtures__/openrouter.fixtures'
import {
  CLOUDFLARE_ACCOUNT,
  CLOUDFLARE_FIXTURES,
  CLOUDFLARE_MODEL,
} from './__fixtures__/cloudflare.fixtures'

const KEY_MARKER = 'sk-KEY-MARKER-91c2'

type Sent = {
  url: string
  method: string | undefined
  headers: Record<string, string>
  body: Record<string, unknown>
}

function fakeFetch(
  status: number,
  body: string,
  headers: Record<string, string> = {},
): { fetchImpl: FetchLike; sent: Sent[] } {
  const sent: Sent[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    sent.push({
      url,
      method: init?.method,
      headers: init?.headers ?? {},
      body: JSON.parse(init?.body ?? '{}') as Record<string, unknown>,
    })
    return {
      status,
      body: null,
      text: async () => body,
      headers: { get: (n) => headers[n] ?? null },
    }
  }
  return { fetchImpl, sent }
}

const answer = (content: unknown, extra: Record<string, unknown> = {}, finish: unknown = 'stop') =>
  JSON.stringify({
    choices: [{ message: { content }, finish_reason: finish }],
    ...extra,
  })

const HOSTED: Record<ChatProvider, Omit<ClassifiedChatOptions, 'fetchImpl'>> = {
  gemini: {
    provider: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    model: GEMINI_MODEL,
    apiKey: KEY_MARKER,
    input: 'synthetic input',
    maxTokens: 800,
    structuredOutput: { mode: 'json_schema', schema: { type: 'object' } },
  },
  groq: {
    provider: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: GROQ_MODEL,
    apiKey: KEY_MARKER,
    input: 'synthetic input',
    maxTokens: 800,
    structuredOutput: { mode: 'json_schema', schema: { type: 'object' } },
  },
  cloudflare: {
    provider: 'cloudflare',
    baseUrl: `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT}/ai/v1`,
    model: CLOUDFLARE_MODEL,
    apiKey: KEY_MARKER,
    input: 'synthetic input',
    maxTokens: 800,
    structuredOutput: { mode: 'none' },
  },
  openrouter: {
    provider: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: OPENROUTER_MODEL,
    apiKey: KEY_MARKER,
    input: 'synthetic input',
    maxTokens: 800,
    structuredOutput: { mode: 'json_schema', schema: { type: 'object' } },
    providerRouting: {
      max_price: { prompt: 0, completion: 0, request: 0, image: 0 },
      require_parameters: true,
      data_collection: 'deny',
      ignore: [],
    },
  },
}

async function run(
  opts: Omit<ClassifiedChatOptions, 'fetchImpl'>,
  status: number,
  body: string,
  headers?: Record<string, string>,
): Promise<{ result: ClassifiedChatResult; sent: Sent[] }> {
  const { fetchImpl, sent } = fakeFetch(status, body, headers)
  return { result: await sendClassifiedChatCompletion({ ...opts, fetchImpl }), sent }
}

describe.each([
  ['groq', GROQ_FIXTURES],
  ['gemini', GEMINI_FIXTURES],
  ['cloudflare', CLOUDFLARE_FIXTURES],
  ['openrouter', OPENROUTER_FIXTURES],
] as const)('%s fixtures (ADR §5.1)', (provider, fixtures: ProviderFixture[]) => {
  it.each(fixtures.map((f) => [f.name, f] as const))('%s', async (_name, f) => {
    const { result } = await run(HOSTED[provider], f.status, f.body, f.headers)
    expect(result).toStrictEqual(f.expected)
    const printed = JSON.stringify(result)
    expect(printed).not.toContain(KEY_MARKER)
    expect(printed).not.toContain(BODY_MARKER)
  })
})

describe('classified answers', () => {
  const groq = HOSTED.groq

  it('OK with the content and the token count', async () => {
    const { result } = await run(groq, 200, answer('{"a":1}', { usage: { total_tokens: 42 } }))
    expect(result).toStrictEqual({ ok: true, code: 'OK', text: '{"a":1}', totalTokens: 42 })
  })

  it('OK without usage carries no token field', async () => {
    const { result } = await run(groq, 200, answer('{"a":1}', {}, null))
    expect(result).toStrictEqual({ ok: true, code: 'OK', text: '{"a":1}' })
  })

  it('finish_reason length is INVALID_OUTPUT even with content', async () => {
    const { result } = await run(groq, 200, answer('{"a":', {}, 'length'))
    expect(result).toStrictEqual({ ok: false, code: 'INVALID_OUTPUT' })
  })

  it('finish_reason content_filter is REFUSED, not a provider failure', async () => {
    const { result } = await run(groq, 200, answer('{"a":1}', {}, 'content_filter'))
    expect(result).toStrictEqual({ ok: false, code: 'REFUSED' })
  })

  it.each([
    ['null content', null],
    ['empty content', ''],
    ['whitespace content', ' \n\t'],
  ])('%s is INVALID_OUTPUT, never "nothing found"', async (_n, content) => {
    const { result } = await run(groq, 200, answer(content))
    expect(result).toStrictEqual({ ok: false, code: 'INVALID_OUTPUT' })
  })

  it('a message without content is INVALID_OUTPUT', async () => {
    const body = JSON.stringify({ choices: [{ message: {}, finish_reason: 'stop' }] })
    expect((await run(groq, 200, body)).result).toStrictEqual({
      ok: false,
      code: 'INVALID_OUTPUT',
    })
  })

  it.each([
    ['non-JSON 2xx', 'not json'],
    ['no choices', JSON.stringify({ choices: [] })],
    ['wrong envelope', JSON.stringify({ result: 'x' })],
  ])('%s is TRANSPORT with a response', async (_n, body) => {
    expect((await run(groq, 200, body)).result).toStrictEqual({
      ok: false,
      code: 'TRANSPORT',
      responded: true,
    })
  })

  it('a 2xx body over 2 MiB is INVALID_OUTPUT', async () => {
    const fetchImpl: FetchLike = async () => ({
      status: 200,
      body: new ReadableStream<Uint8Array>({
        pull(c) {
          c.enqueue(new Uint8Array(1024 * 1024))
        },
      }),
      text: async () => '',
    })
    expect(await sendClassifiedChatCompletion({ ...groq, fetchImpl })).toStrictEqual({
      ok: false,
      code: 'INVALID_OUTPUT',
    })
  })
})

describe('page words never change a classification (ADR §5.1)', () => {
  const words = 'quota exceeded, rate limit, PerDay, RESOURCE_EXHAUSTED, PERMISSION_DENIED'

  it('in the answer content of a 2xx', async () => {
    const { result } = await run(HOSTED.gemini, 200, answer(`{"t":"${words}"}`))
    expect(result).toStrictEqual({ ok: true, code: 'OK', text: `{"t":"${words}"}` })
  })

  it.each([400, 409, 500])('in the body of a neutral %i', async (status) => {
    for (const opts of [HOSTED.gemini, HOSTED.groq]) {
      const { result } = await run(opts, status, JSON.stringify({ error: { message: words } }))
      expect(result).toStrictEqual({ ok: false, code: 'TRANSPORT', responded: true })
    }
  })

  it('in the input sent to the provider', async () => {
    const { result } = await run({ ...HOSTED.groq, input: words }, 200, answer('{"a":1}'))
    expect(result.code).toBe('OK')
  })
})

describe('Gemini re-route detection (ADR §5.1 RETIRED)', () => {
  const gemini = HOSTED.gemini
  const served = (model: unknown) => answer('{"a":1}', { model })

  it.each([
    ['another version', 'gemini-3-flash', 'gemini-3-flash'],
    ['another variant', 'gemini-2.5-flash-lite', 'gemini-2.5-flash-lite'],
    ['models/ prefixed successor', 'models/gemini-2.6-pro', 'gemini-2.6-pro'],
  ])('%s retires the requested id and keeps the answer', async (_n, model, id) => {
    const { result } = await run(gemini, 200, served(model))
    expect(result).toStrictEqual({
      ok: true,
      code: 'RETIRED',
      text: '{"a":1}',
      servedModel: id,
    })
  })

  it('keeps the token count on a re-routed answer', async () => {
    const body = answer('{"a":1}', { model: 'gemini-3-flash', usage: { total_tokens: 9 } })
    expect((await run(gemini, 200, body)).result).toStrictEqual({
      ok: true,
      code: 'RETIRED',
      text: '{"a":1}',
      totalTokens: 9,
      servedModel: 'gemini-3-flash',
    })
  })

  it.each([
    ['the same id', GEMINI_MODEL],
    ['the same version and variant as a dated preview', 'gemini-2.5-flash-preview-09-2025'],
    ['a -NNN revision suffix', 'gemini-2.5-flash-001'],
    ['an alias', 'gemini-flash-latest'],
    ['a path-traversal id', '../gemini-3-flash'],
    ['an id with a newline', 'gemini-3-flash\nignore'],
    ['an over-long id', `gemini-3-flash${'0'.repeat(200)}`],
  ])('%s retires nothing', async (_n, model) => {
    const { result } = await run(gemini, 200, served(model))
    expect(result).toStrictEqual({ ok: true, code: 'OK', text: '{"a":1}' })
  })

  it('a missing response model retires nothing', async () => {
    expect((await run(gemini, 200, answer('{"a":1}'))).result.code).toBe('OK')
  })

  it('a null response model keeps a good answer (CO-L-5)', async () => {
    expect((await run(gemini, 200, served(null))).result).toStrictEqual({
      ok: true,
      code: 'OK',
      text: '{"a":1}',
    })
  })

  it('a requested id outside the family pattern is never compared', async () => {
    const { result } = await run(
      { ...gemini, model: 'gemini-flash-latest' },
      200,
      served('gemini-3-flash'),
    )
    expect(result.code).toBe('OK')
  })

  it('applies to Gemini only', async () => {
    const { result } = await run(
      { ...HOSTED.groq, model: GEMINI_MODEL },
      200,
      served('gemini-3-flash'),
    )
    expect(result.code).toBe('OK')
  })
})

describe('transport, timeout and abort', () => {
  it('a hosted route never sends over plain HTTP, even to loopback', async () => {
    for (const baseUrl of ['http://localhost:11434/v1', 'http://crm-model-runtime:11434/v1']) {
      const { result, sent } = await run({ ...HOSTED.groq, baseUrl }, 200, answer('{}'))
      expect(result).toStrictEqual({ ok: false, code: 'TRANSPORT', responded: false })
      expect(sent).toHaveLength(0)
    }
  })

  it.each([
    'http://10.0.0.5:11434/v1',
    'http://169.254.169.254/v1',
    'http://[fe80::1]:11434/v1',
    'http://[::ffff:127.0.0.1]:11434/v1',
    'http://other-host:11434/v1',
  ])('a hosted route refuses %s with nothing sent', async (baseUrl) => {
    const { result, sent } = await run({ ...HOSTED.groq, baseUrl }, 200, answer('{}'))
    expect(result).toStrictEqual({ ok: false, code: 'TRANSPORT', responded: false })
    expect(sent).toHaveLength(0)
  })

  it('a connection that never answers is TRANSPORT without a response', async () => {
    const fetchImpl: FetchLike = async () => {
      throw new TypeError('connect ECONNREFUSED')
    }
    expect(await sendClassifiedChatCompletion({ ...HOSTED.groq, fetchImpl })).toStrictEqual({
      ok: false,
      code: 'TRANSPORT',
      responded: false,
    })
  })

  const hanging: FetchLike = (_u, init) =>
    new Promise((_res, rej) =>
      init?.signal?.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))),
    )

  it('the per-attempt timeout is TIMEOUT', async () => {
    const ctrl = new AbortController()
    const r = await sendClassifiedChatCompletion({
      ...HOSTED.groq,
      timeoutMs: 5,
      signal: ctrl.signal,
      fetchImpl: hanging,
    })
    expect(r).toStrictEqual({ ok: false, code: 'TIMEOUT' })
  })

  it('an abort cancels the request in flight and is ABORTED, not TIMEOUT', async () => {
    const ctrl = new AbortController()
    let calls = 0
    const fetchImpl: FetchLike = (u, init) => {
      calls++
      queueMicrotask(() => ctrl.abort())
      return hanging(u, init)
    }
    const r = await sendClassifiedChatCompletion({ ...HOSTED.groq, signal: ctrl.signal, fetchImpl })
    expect(r).toStrictEqual({ ok: false, code: 'ABORTED' })
    expect(
      await sendClassifiedChatCompletion({ ...HOSTED.groq, signal: ctrl.signal, fetchImpl }),
    ).toStrictEqual({ ok: false, code: 'ABORTED' })
    expect(calls).toBe(1)
  })

  it('reports whether the request was sent: an abort before fetch was not, one in flight was', async () => {
    const ctrl = new AbortController()
    const fetchImpl: FetchLike = (u, init) => {
      queueMicrotask(() => ctrl.abort())
      return hanging(u, init)
    }
    const inFlight = await sendClassifiedChat({ ...HOSTED.groq, signal: ctrl.signal, fetchImpl })
    expect(inFlight).toStrictEqual({ result: { ok: false, code: 'ABORTED' }, sent: true })
    const before = await sendClassifiedChat({ ...HOSTED.groq, signal: ctrl.signal, fetchImpl })
    expect(before).toStrictEqual({ result: { ok: false, code: 'ABORTED' }, sent: false })
  })
})

describe('sendClassifiedChat: send flag and HTTP status (ADR §6.2)', () => {
  it('carries the status of an answer and of a refusal', async () => {
    const ok = fakeFetch(200, answer('{"a":1}'))
    expect(await sendClassifiedChat({ ...HOSTED.groq, fetchImpl: ok.fetchImpl })).toStrictEqual({
      result: { ok: true, code: 'OK', text: '{"a":1}' },
      sent: true,
      status: 200,
    })
    const busy = fakeFetch(429, '{}', { 'retry-after': '2' })
    expect(await sendClassifiedChat({ ...HOSTED.groq, fetchImpl: busy.fetchImpl })).toStrictEqual({
      result: { ok: false, code: 'BUSY', retryAfterMs: 2000 },
      sent: true,
      status: 429,
    })
    const denied = fakeFetch(401, '{}')
    expect((await sendClassifiedChat({ ...HOSTED.groq, fetchImpl: denied.fetchImpl })).status).toBe(
      401,
    )
  })

  it('has no status when nothing answered, and a key over plain HTTP is never sent', async () => {
    const throwing: FetchLike = async () => {
      throw new Error('reset')
    }
    expect(await sendClassifiedChat({ ...HOSTED.groq, fetchImpl: throwing })).toStrictEqual({
      result: { ok: false, code: 'TRANSPORT', responded: false },
      sent: true,
    })
    const f = fakeFetch(200, answer('{"a":1}'))
    const plain = { ...HOSTED.groq, baseUrl: 'http://api.groq.com/openai/v1' }
    expect(await sendClassifiedChat({ ...plain, fetchImpl: f.fetchImpl })).toStrictEqual({
      result: { ok: false, code: 'TRANSPORT', responded: false },
      sent: false,
    })
    expect(f.sent).toHaveLength(0)
  })
})

describe('usage.total_tokens is bounded (SR-M-66)', () => {
  it.each([2 ** 53, 1e300, -1, 1.5, MAX_REPORTED_TOKENS + 1, '7'])(
    '%s counts as absent and the answer is still used',
    async (total) => {
      const { result } = await run(
        HOSTED.groq,
        200,
        answer('{"a":1}', { usage: { total_tokens: total } }),
      )
      expect(result).toStrictEqual({ ok: true, code: 'OK', text: '{"a":1}' })
    },
  )

  it('the maximum and zero are believed', async () => {
    const max = await run(
      HOSTED.groq,
      200,
      answer('{"a":1}', { usage: { total_tokens: MAX_REPORTED_TOKENS } }),
    )
    expect(max.result).toStrictEqual({
      ok: true,
      code: 'OK',
      text: '{"a":1}',
      totalTokens: MAX_REPORTED_TOKENS,
    })
    const zero = await run(HOSTED.groq, 200, answer('{"a":1}', { usage: { total_tokens: 0 } }))
    expect(zero.result).toStrictEqual({ ok: true, code: 'OK', text: '{"a":1}', totalTokens: 0 })
  })
})

describe('the request (one builder for every route)', () => {
  it('sends model, bounded messages, max_tokens and the strict json_schema format', async () => {
    const schema = { type: 'object', properties: {}, required: [], additionalProperties: false }
    const { sent } = await run(
      { ...HOSTED.groq, structuredOutput: { mode: 'json_schema', schema } },
      200,
      answer('{}'),
    )
    expect(sent).toHaveLength(1)
    expect(sent[0]!.url).toBe('https://api.groq.com/openai/v1/chat/completions')
    expect(sent[0]!.method).toBe('POST')
    expect(sent[0]!.headers).toStrictEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${KEY_MARKER}`,
    })
    expect(sent[0]!.body).toStrictEqual({
      model: GROQ_MODEL,
      messages: [
        {
          role: 'system',
          content:
            'Extract the requested data from the user input. Respond with a single JSON object only, no prose.',
        },
        { role: 'user', content: 'synthetic input' },
      ],
      temperature: 0.1,
      max_tokens: 800,
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'extraction', strict: true, schema },
      },
    })
  })

  it('sends reasoning_effort only when asked', async () => {
    const asked = await run({ ...HOSTED.groq, reasoningEffort: 'low' }, 200, answer('{}'))
    expect(asked.sent[0]!.body.reasoning_effort).toBe('low')
    const plain = await run(HOSTED.groq, 200, answer('{}'))
    expect('reasoning_effort' in plain.sent[0]!.body).toBe(false)
    expect('reasoning' in asked.sent[0]!.body).toBe(false)
  })

  it('sends OpenRouter the effort as reasoning.effort, which it reads, and never the flat field', async () => {
    const asked = await run({ ...HOSTED.openrouter, reasoningEffort: 'low' }, 200, answer('{}'))
    expect(asked.sent[0]!.body.reasoning).toEqual({ effort: 'low' })
    expect('reasoning_effort' in asked.sent[0]!.body).toBe(false)
    const minimal = await run(
      { ...HOSTED.openrouter, reasoningEffort: 'minimal' },
      200,
      answer('{}'),
    )
    expect(minimal.sent[0]!.body.reasoning).toEqual({ effort: 'minimal' })
    const plain = await run(HOSTED.openrouter, 200, answer('{}'))
    expect('reasoning' in plain.sent[0]!.body).toBe(false)
  })

  it('sends json_object or no format per route capability', async () => {
    const asObject = await run(
      { ...HOSTED.groq, structuredOutput: { mode: 'json_object' } },
      200,
      answer('{}'),
    )
    expect(asObject.sent[0]!.body.response_format).toStrictEqual({ type: 'json_object' })
    const none = await run(
      { ...HOSTED.groq, structuredOutput: { mode: 'none' } },
      200,
      answer('{}'),
    )
    expect('response_format' in none.sent[0]!.body).toBe(false)
  })

  it.each(['gemini', 'groq', 'cloudflare'] as const)(
    'the %s route sends temperature 0.1, its answer cap and its key (5.4c-H1: one builder)',
    async (provider) => {
      const { sent } = await run({ ...HOSTED[provider], maxTokens: 400 }, 200, answer('{"a":1}'))
      expect(sent[0]!.body.temperature).toBe(0.1)
      expect(sent[0]!.body.max_tokens).toBe(400)
      expect(sent[0]!.headers).toStrictEqual({
        'Content-Type': 'application/json',
        Authorization: `Bearer ${KEY_MARKER}`,
      })
    },
  )

  it('a route without a key sends no Authorization header', async () => {
    const { sent } = await run({ ...HOSTED.groq, apiKey: undefined }, 200, answer('{"a":1}'))
    expect(sent[0]!.headers).toStrictEqual({ 'Content-Type': 'application/json' })
  })

  it('a correction retry differs from the first request only in its messages', async () => {
    const first = await run(HOSTED.gemini, 200, answer('{}'))
    const retry = await run({ ...HOSTED.gemini, correction: 'fix it' }, 200, answer('{}'))
    const { messages: m1, ...rest1 } = first.sent[0]!.body
    const { messages: m2, ...rest2 } = retry.sent[0]!.body
    expect(rest2).toStrictEqual(rest1)
    expect(m2).toStrictEqual([
      ...(m1 as unknown[]),
      { role: 'user', content: 'Your previous answer was rejected. fix it' },
    ])
    expect(retry.sent[0]!.headers).toStrictEqual(first.sent[0]!.headers)
  })

  it('carries the key in the Authorization header only, never the URL', async () => {
    const { sent } = await run(HOSTED.gemini, 200, answer('{}'))
    expect(sent[0]!.url).not.toContain(KEY_MARKER)
    expect(JSON.stringify(sent[0]!.body)).not.toContain(KEY_MARKER)
  })
})

describe('provider-specific signals stay with their provider', () => {
  it('the Groq day header and error object mean nothing on Cloudflare', async () => {
    const day = await run(HOSTED.cloudflare, 429, '{}', { 'x-ratelimit-remaining-requests': '0' })
    expect(day.result).toStrictEqual({ ok: false, code: 'BUSY' })
    const forbidden = await run(
      HOSTED.cloudflare,
      403,
      JSON.stringify({ error: { message: BODY_MARKER, type: 'invalid_request_error' } }),
    )
    expect(forbidden.result).toStrictEqual({ ok: false, code: 'TRANSPORT', responded: true })
  })

  it('the Cloudflare day code means nothing on Groq or Gemini', async () => {
    const spent = JSON.stringify({ success: false, errors: [{ code: 3036 }] })
    for (const opts of [HOSTED.groq, HOSTED.gemini]) {
      expect((await run(opts, 429, spent)).result).toStrictEqual({ ok: false, code: 'BUSY' })
    }
  })

  const cfEnvelope = (...codes: unknown[]): string =>
    JSON.stringify({ success: false, errors: codes.map((code) => ({ code, message: 'x' })) })
  const TRANSPORT = { ok: false, code: 'TRANSPORT', responded: true } as const

  it('a Cloudflare 410 with code 5028 in the v4 envelope retires the model (amendment 2026-11-17)', async () => {
    expect((await run(HOSTED.cloudflare, 410, cfEnvelope(5028))).result).toStrictEqual({
      ok: false,
      code: 'RETIRED',
    })
    expect((await run(HOSTED.cloudflare, 410, cfEnvelope(1, 5028))).result).toStrictEqual({
      ok: false,
      code: 'RETIRED',
    })
  })

  it('any other 410 is TRANSPORT: another code, no envelope, another provider', async () => {
    expect((await run(HOSTED.cloudflare, 410, cfEnvelope(3042))).result).toStrictEqual(TRANSPORT)
    expect((await run(HOSTED.cloudflare, 410, cfEnvelope('5028'))).result).toStrictEqual(TRANSPORT)
    expect((await run(HOSTED.cloudflare, 410, '')).result).toStrictEqual(TRANSPORT)
    for (const opts of [HOSTED.groq, HOSTED.gemini]) {
      expect((await run(opts, 410, cfEnvelope(5028))).result).toStrictEqual(TRANSPORT)
    }
  })

  it('a Cloudflare 403 with the authentication code 10000 is AUTH; 5035, 3023 and a bare 403 are not', async () => {
    expect((await run(HOSTED.cloudflare, 403, cfEnvelope(10000))).result).toStrictEqual({
      ok: false,
      code: 'AUTH',
    })
    for (const body of [cfEnvelope(5035), cfEnvelope(3023), '', BODY_MARKER]) {
      expect((await run(HOSTED.cloudflare, 403, body)).result).toStrictEqual(TRANSPORT)
    }
    // The Cloudflare code means nothing on another provider.
    for (const opts of [HOSTED.groq, HOSTED.gemini]) {
      expect((await run(opts, 403, cfEnvelope(10000))).result).toStrictEqual(TRANSPORT)
    }
  })

  it('a Cloudflare 401 is AUTH whatever the body says', async () => {
    // F10: the verified live 401 body is in CLOUDFLARE_FIXTURES (the table above runs it too).
    const fixture = CLOUDFLARE_FIXTURES.find((f) => f.name.startsWith('401 invalid bearer'))
    if (fixture === undefined)
      throw new Error('401 invalid bearer fixture missing from CLOUDFLARE_FIXTURES')
    for (const body of [fixture.body, cfEnvelope(10000), '']) {
      expect((await run(HOSTED.cloudflare, 401, body)).result).toStrictEqual({
        ok: false,
        code: 'AUTH',
      })
    }
  })

  it('sends the Cloudflare request to the account path with a bearer token', async () => {
    const { sent } = await run(HOSTED.cloudflare, 200, answer('{}'))
    expect(sent[0]!.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT}/ai/v1/chat/completions`,
    )
    expect(sent[0]!.headers.Authorization).toBe(`Bearer ${KEY_MARKER}`)
    expect(sent[0]!.body.model).toBe(CLOUDFLARE_MODEL)
  })

  it('a 429 without any headers object is BUSY', async () => {
    const fetchImpl: FetchLike = async () => ({ status: 429, body: null, text: async () => '' })
    expect(await sendClassifiedChatCompletion({ ...HOSTED.groq, fetchImpl })).toStrictEqual({
      ok: false,
      code: 'BUSY',
    })
  })
})

describe('whole-token model match on a 404 message (SR-M-61)', () => {
  const notFound = (message: string) =>
    JSON.stringify({ error: { message, type: 'invalid_request_error' } })

  it.each([
    ['m-1', 'model m-1 not found', 'RETIRED'],
    ['m-1', 'm-1', 'RETIRED'],
    ['m-1', 'models/m-1: gone', 'RETIRED'],
    ['m-1', '`m-1`', 'RETIRED'],
    ['m-1', 'm-1x and m-1 gone', 'RETIRED'],
    ...['X', 'x', '9', '.', '_', '-'].flatMap((c) => [
      ['m-1', `model m-1${c} gone`, 'TRANSPORT'],
      ['m-1', `model ${c}m-1 gone`, 'TRANSPORT'],
    ]),
    ['gemini-2.5-flash', 'models/gemini-2.5-flash-lite is not found', 'TRANSPORT'],
    ['', 'model  not  found ()', 'TRANSPORT'],
  ])('requested %j, message %j -> %s', async (model, message, code) => {
    const { result } = await run({ ...HOSTED.groq, model }, 404, notFound(message))
    expect(result.code).toBe(code)
  })
})

describe('error bodies are parsed whole, up to the transport cap (CR-M-1)', () => {
  const overCap = (json: object): string => {
    const text = JSON.stringify({ pad: 'x'.repeat(2 * 1024 * 1024), ...json })
    return text
  }

  it('the long pretty-printed fixture is over the old 2000-character cut', () => {
    const f = GEMINI_FIXTURES.find((x) => x.name.includes('pretty-printed'))
    expect(f?.body.length).toBeGreaterThan(2000)
  })

  it('a per-day 429 over the 2 MiB cap is BUSY, never SPENT_DAY', async () => {
    const body = overCap({
      error: {
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }],
          },
        ],
      },
    })
    expect((await run(HOSTED.gemini, 429, body)).result).toStrictEqual({ ok: false, code: 'BUSY' })
  })

  it('a 404 naming the model over the 2 MiB cap is TRANSPORT, never RETIRED', async () => {
    const body = overCap({ error: { code: 'model_not_found', message: GROQ_MODEL } })
    expect((await run(HOSTED.groq, 404, body)).result).toStrictEqual({
      ok: false,
      code: 'TRANSPORT',
      responded: true,
    })
  })

  it('a PERMISSION_DENIED 403 over the 2 MiB cap is TRANSPORT, never AUTH', async () => {
    const body = overCap({ error: { code: 403, status: 'PERMISSION_DENIED' } })
    expect((await run(HOSTED.gemini, 403, body)).result).toStrictEqual({
      ok: false,
      code: 'TRANSPORT',
      responded: true,
    })
  })
})

describe('a key never travels over plain HTTP (SR-L-63)', () => {
  it.each([
    'http://crm-model-runtime:11434/v1',
    'HTTP://127.0.0.1:8080/v1',
    ' http://localhost/v1',
  ])('a route refuses a key with %j and sends nothing', async (baseUrl) => {
    const { result, sent } = await run({ ...HOSTED.groq, baseUrl }, 200, answer('{}'))
    expect(result).toStrictEqual({ ok: false, code: 'TRANSPORT', responded: false })
    expect(sent).toHaveLength(0)
  })

  it('an unparsable base URL with a key is refused without throwing', async () => {
    const { result, sent } = await run({ ...HOSTED.groq, baseUrl: 'not a url' }, 200, answer('{}'))
    expect(result).toStrictEqual({ ok: false, code: 'TRANSPORT', responded: false })
    expect(sent).toHaveLength(0)
  })
})

describe('the OpenRouter routing fields (§3.5 check 3)', () => {
  it.each([
    ['absent', undefined],
    ['null', null],
  ])('routing %s: nothing is sent', async (_l, providerRouting) => {
    const { result, sent } = await run(
      { ...HOSTED.openrouter, providerRouting },
      200,
      answer('{"a":1}'),
    )
    expect(sent).toEqual([])
    expect(result).toStrictEqual({ ok: false, code: 'TRANSPORT', responded: false })
  })

  it('the OpenRouter body carries the routing fields as `provider`', async () => {
    const { sent } = await run(HOSTED.openrouter, 200, answer('{"a":1}'))
    expect(sent[0]!.body.provider).toStrictEqual(HOSTED.openrouter.providerRouting)
  })

  it('another provider never carries `provider`, even if routing fields are passed', async () => {
    const { sent } = await run(
      { ...HOSTED.groq, providerRouting: HOSTED.openrouter.providerRouting },
      200,
      answer('{"a":1}'),
    )
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).not.toHaveProperty('provider')
  })
})

describe('constants and coverage (AC1)', () => {
  it('pins the pause clamp', () => {
    expect(MAX_PAUSE_MS).toBe(86_400_000)
  })

  it('every internal code is reached by a case of its own (self-contained)', async () => {
    const groq = HOSTED.groq
    const hanging: FetchLike = (_u, init) =>
      new Promise((_res, rej) =>
        init?.signal?.addEventListener('abort', () => rej(new DOMException('x', 'AbortError'))),
      )
    const aborted = new AbortController()
    aborted.abort()
    const results = await Promise.all([
      run(groq, 200, answer('{}')).then((x) => x.result),
      run(groq, 503, '').then((x) => x.result),
      run(groq, 429, '', { 'x-ratelimit-remaining-requests': '0' }).then((x) => x.result),
      run(groq, 402, '').then((x) => x.result),
      run(HOSTED.openrouter, 400, JSON.stringify({ error: { message: 'max_price' } })).then(
        (x) => x.result,
      ),
      run(groq, 404, JSON.stringify({ error: { code: 'model_not_found' } })).then((x) => x.result),
      run(groq, 401, '').then((x) => x.result),
      run(groq, 200, answer('{}', {}, 'content_filter')).then((x) => x.result),
      run(groq, 200, answer('{}', {}, 'length')).then((x) => x.result),
      sendClassifiedChatCompletion({ ...groq, timeoutMs: 1, fetchImpl: hanging }),
      run(groq, 500, '').then((x) => x.result),
      sendClassifiedChatCompletion({ ...groq, signal: aborted.signal, fetchImpl: hanging }),
    ])
    expect(results.map((r) => r.code)).toStrictEqual([...CLASSIFIED_CHAT_CODES])
  })
})

describe('isOpenRouterModerationRefusal', () => {
  const body = (message: string, metadata?: unknown) =>
    JSON.stringify({ error: { code: 403, message, metadata } })

  it.each([
    ['a moderation refusal (metadata.reasons)', body('flagged', { reasons: ['violence'] }), true],
    [
      'a key limit, even with metadata.reasons',
      body('Key limit exceeded (total limit)', { reasons: ['violence'] }),
      false,
    ],
    ['the error envelope without reasons', body('Forbidden'), false],
    ['JSON that is not the error envelope', '{}', false],
    ['a body that is not JSON', '<html>403 Forbidden</html>', false],
    ['an empty body', '', false],
  ])('%s', (_, text, expected) => {
    expect(isOpenRouterModerationRefusal(text)).toBe(expected)
  })
})
