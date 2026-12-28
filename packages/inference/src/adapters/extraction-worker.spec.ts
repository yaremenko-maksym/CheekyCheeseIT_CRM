import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { ExtractionRequest } from '../contracts/extraction'
import type { FetchLike } from '../http/bounded-request'
import {
  createExtractionWorkerAdapter,
  createExtractionWorkerTransport,
  type ExtractionWorkerRoute,
} from './extraction-worker'

const SECRET = 'SECRET-MARKER-0123456789abcdef-0123456789'
const schema = z.object({ title: z.string() }).strict()
const HEALTH = { modelListStale: false, failedJobs: [] }

type Sent = { url: string; init: Parameters<FetchLike>[1] }

function fakeFetch(
  respond: (sent: Sent) => Promise<{ status: number; text: string }> | never,
): FetchLike & { sent: Sent[] } {
  const sent: Sent[] = []
  const f = async (url: string, init?: Parameters<FetchLike>[1]) => {
    const s = { url, init }
    sent.push(s)
    const r = await respond(s)
    return { status: r.status, body: null, text: async () => r.text }
  }
  return Object.assign(f, { sent })
}

const reply = (result: unknown, extra: object = {}) => ({
  status: 200,
  text: JSON.stringify({
    result,
    events: [{ type: 'CALL', code: 'OK' }],
    health: HEALTH,
    ...extra,
  }),
})

function setup(fetchImpl: FetchLike) {
  const port = createExtractionWorkerAdapter({
    baseUrl: 'http://crm-extraction-worker:3100',
    secret: SECRET,
    tableVersion: 'tv-1',
    timeoutMs: 1000,
    fetchImpl,
  })
  return { port }
}

const request = (extra: Partial<ExtractionRequest<{ title: string }>> = {}) => ({
  input: 'page text',
  instruction: 'caller instruction never crosses',
  schema,
  ...extra,
})

describe('extraction-worker adapter — what crosses', () => {
  it('sends only the input and the table version, with the secret as a bearer', async () => {
    const f = fakeFetch(async () =>
      reply({ ok: true, data: { title: 't' }, usage: { totalTokens: 3 } }),
    )
    const { port } = setup(f)
    const r = await port.extract(request())
    expect(r).toEqual({ ok: true, data: { title: 't' }, usage: { totalTokens: 3 } })
    expect(f.sent).toHaveLength(1)
    const sent = f.sent[0]!
    expect(sent.url).toBe('http://crm-extraction-worker:3100/extract')
    expect(sent.init?.method).toBe('POST')
    expect(sent.init?.headers).toEqual({
      authorization: `Bearer ${SECRET}`,
      'content-type': 'application/json',
    })
    expect(JSON.parse(sent.init?.body ?? '')).toEqual({ input: 'page text', tableVersion: 'tv-1' })
  })

  it('a background request is marked background', async () => {
    const f = fakeFetch(async () => reply({ ok: true, data: { title: 't' } }))
    await setup(f).port.extract(request({ priority: 'background' }))
    expect(JSON.parse(f.sent[0]?.init?.body ?? '')).toMatchObject({ priority: 'background' })
  })

  it('a priority other than background (an untyped caller) is not sent', async () => {
    const f = fakeFetch(async () => reply({ ok: true, data: { title: 't' } }))
    const odd = { priority: 'urgent' } as unknown as { priority: 'background' }
    await setup(f, odd).port.extract(request(odd))
    expect(JSON.parse(f.sent[0]?.init?.body ?? '')).not.toHaveProperty('priority')
  })

  it('an answer without usage passes through without usage', async () => {
    const { port } = setup(fakeFetch(async () => reply({ ok: true, data: { title: 't' } })))
    expect(await port.extract(request())).toEqual({ ok: true, data: { title: 't' } })
  })

  // ADR §5.4: each of these decides what happens to the record, so none may be flattened.
  it.each(['NOT_CONFIGURED', 'PROVIDER_ERROR', 'INVALID_OUTPUT', 'TIMEOUT', 'LIMITS_EXHAUSTED'])(
    'a worker failure code %s passes through bare',
    async (code) => {
      const { port } = setup(fakeFetch(async () => reply({ ok: false, code })))
      expect(await port.extract(request())).toEqual({ ok: false, code })
    },
  )

  it('RATE_LIMITED, which §5.4 has no row for, is PROVIDER_ERROR', async () => {
    const { port } = setup(fakeFetch(async () => reply({ ok: false, code: 'RATE_LIMITED' })))
    expect(await port.extract(request())).toEqual({ ok: false, code: 'PROVIDER_ERROR' })
  })

  it.each([
    ['fails the caller schema', { title: 1 }],
    ['has a foreign key', { title: 't', x: 1 }],
  ])('data that %s is PROVIDER_ERROR', async (_name, data) => {
    const { port } = setup(fakeFetch(async () => reply({ ok: true, data })))
    expect(await port.extract(request())).toEqual({ ok: false, code: 'PROVIDER_ERROR' })
  })

  it('an answer with raised health flags is still an answer', async () => {
    const health = { modelListStale: true, failedJobs: ['daily', 'chain'] }
    const { port } = setup(
      fakeFetch(async () => reply({ ok: true, data: { title: 't' } }, { health })),
    )
    expect(await port.extract(request())).toEqual({ ok: true, data: { title: 't' } })
  })
})

describe('extraction-worker adapter — images do not cross /extract', () => {
  it('a request with images is NOT_CONFIGURED and reaches no worker', async () => {
    const f = fakeFetch(async () => reply({ ok: true, data: { title: 't' } }))
    const { port } = setup(f)
    expect(await port.extract(request({ images: ['iVBORw0KGgo='] }))).toEqual({
      ok: false,
      code: 'NOT_CONFIGURED',
    })
    expect(f.sent).toHaveLength(0)
  })
})

describe('extraction-worker adapter — every refused, failed or malformed reply is PROVIDER_ERROR', () => {
  const PROVIDER_ERROR = { ok: false, code: 'PROVIDER_ERROR' }
  it.each([
    ['401 refused', { status: 401, text: '{"error":"UNAUTHORIZED"}' }],
    ['409 version mismatch', { status: 409, text: '{"error":"TABLE_VERSION_MISMATCH"}' }],
    ['500', { status: 500, text: '{"error":"INTERNAL"}' }],
    [
      '500 with a well-formed reply body',
      { ...reply({ ok: true, data: { title: 't' } }), status: 500 },
    ],
    [
      '429 with a well-formed reply body',
      { ...reply({ ok: true, data: { title: 't' } }), status: 429 },
    ],
    ['not JSON', { status: 200, text: '{"result":' }],
    ['no result', { status: 200, text: JSON.stringify({ events: [], health: HEALTH }) }],
    ['negative usage', reply({ ok: true, data: { title: 't' }, usage: { totalTokens: -1 } })],
    ['foreign usage key', reply({ ok: true, data: { title: 't' }, usage: { cost: 1 } })],
    ['unknown failure code', reply({ ok: false, code: 'SOMETHING' })],
    // H.6: localMs is withdrawn and a failure carries no usage at all.
    [
      'a failure carrying usage',
      reply({ ok: false, code: 'INVALID_OUTPUT', usage: { localMs: 4 } }),
    ],
    [
      'no events',
      {
        status: 200,
        text: JSON.stringify({ result: { ok: false, code: 'TIMEOUT' }, health: HEALTH }),
      },
    ],
    ['an event without a type', reply({ ok: false, code: 'TIMEOUT' }, { events: [{}] })],
    [
      'too many events',
      reply({ ok: false, code: 'TIMEOUT' }, { events: Array(101).fill({ type: 'X' }) }),
    ],
    [
      'malformed health',
      reply({ ok: false, code: 'TIMEOUT' }, { health: { modelListStale: 'no' } }),
    ],
    [
      'a foreign health key',
      reply({ ok: false, code: 'TIMEOUT' }, { health: { ...HEALTH, x: 1 } }),
    ],
    [
      'an unknown failed job',
      reply({ ok: false, code: 'TIMEOUT' }, { health: { ...HEALTH, failedJobs: ['x'] } }),
    ],
    ['a foreign top-level key', reply({ ok: false, code: 'TIMEOUT' }, { echo: 'x' })],
  ])('%s', async (_name, response) => {
    const { port } = setup(fakeFetch(async () => response))
    expect(await port.extract(request())).toEqual(PROVIDER_ERROR)
  })

  it('a transport failure', async () => {
    const { port } = setup(
      fakeFetch(async () => {
        throw new Error(`down ${SECRET}`)
      }),
    )
    expect(await port.extract(request())).toEqual(PROVIDER_ERROR)
  })

  it('a timer timeout', async () => {
    vi.useFakeTimers()
    try {
      const f = fakeFetch(
        (s) =>
          new Promise((_, reject) =>
            s.init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      )
      const { port } = setup(f)
      const pending = port.extract(request())
      await vi.advanceTimersByTimeAsync(1000)
      expect(await pending).toEqual(PROVIDER_ERROR)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a base URL outside the allow-policy sends nothing', async () => {
    const f = fakeFetch(async () => reply({ ok: true, data: { title: 't' } }))
    const port = createExtractionWorkerAdapter({
      baseUrl: 'http://example.test',
      secret: SECRET,
      tableVersion: 'tv-1',
      timeoutMs: 1000,
      fetchImpl: f,
    })
    expect(await port.extract(request())).toEqual(PROVIDER_ERROR)
    expect(f.sent).toHaveLength(0)
  })
})

describe('extraction-worker adapter — the abort signal closes the connection', () => {
  it('a caller abort aborts the request and answers TIMEOUT', async () => {
    let seen: AbortSignal | undefined
    const f = fakeFetch(
      (s) =>
        new Promise((_, reject) => {
          seen = s.init?.signal
          seen?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    const { port } = setup(f)
    const controller = new AbortController()
    const pending = port.extract(request({ signal: controller.signal }))
    await vi.waitFor(() => expect(seen).toBeDefined())
    controller.abort()
    expect(await pending).toEqual({ ok: false, code: 'TIMEOUT' })
    expect(seen?.aborted).toBe(true)
  })

  it('an already-aborted signal sends nothing', async () => {
    const f = fakeFetch(async () => reply({ ok: true, data: { title: 't' } }))
    const { port } = setup(f)
    const r = await port.extract(request({ signal: AbortSignal.abort() }))
    expect(r).toEqual({ ok: false, code: 'TIMEOUT' })
    expect(f.sent).toHaveLength(0)
  })
})

describe('version skew between an H1 and an H2 side fails closed (H.3)', () => {
  // The H1 envelopes as they shipped (5.4c-H1, PR #1381), pinned here: an H1 API parses with these.
  const H1_REPORT = {
    events: z.array(z.looseObject({ type: z.string() })).max(100),
    health: z
      .object({ modelListStale: z.boolean(), failedJobs: z.array(z.enum(['daily', 'chain'])) })
      .strict(),
  }
  const H1_CODES = ['NOT_CONFIGURED', 'PROVIDER_ERROR', 'INVALID_OUTPUT', 'RATE_LIMITED', 'TIMEOUT']
  const H1_EXTRACT = z
    .object({
      ...H1_REPORT,
      result: z.discriminatedUnion('ok', [
        z.object({ ok: z.literal(true), data: z.unknown() }).strict(),
        z.object({ ok: z.literal(false), code: z.enum(H1_CODES) }).strict(),
      ]),
    })
    .strict()

  it('an H1 API refuses an H2 LIMITS_EXHAUSTED extract reply instead of misreading it', () => {
    const h2 = { result: { ok: false, code: 'LIMITS_EXHAUSTED' }, events: [], health: HEALTH }
    expect(H1_EXTRACT.safeParse(h2).success).toBe(false)
  })
})

describe('createExtractionWorkerTransport — route allow-list (SR-M-1)', () => {
  const BASE = 'http://crm-extraction-worker:3100'

  it.each([
    '/extract',
    '/preflight',
    '/resume-write',
    '/visual-check',
    '/classify-roles',
    '/resume-tailor',
    '/pick-blocks',
  ] as const)('%s is sent to the worker with the secret', async (route) => {
    const fetchImpl = vi.fn<FetchLike>(() =>
      Promise.resolve({ status: 200, body: null, text: () => Promise.resolve('{}') }),
    )
    const post = createExtractionWorkerTransport({ baseUrl: BASE, secret: SECRET, fetchImpl })
    const res = await post(route, { body: '{}', timeoutMs: 1000 })
    expect(res.kind).toBe('ok')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(BASE + route)
    expect(fetchImpl.mock.calls[0]?.[1]?.headers?.authorization).toBe(`Bearer ${SECRET}`)
  })

  // Senior roles PR 3: the classify route is reachable, its look-alikes are not.
  it.each([
    '/admin',
    '/extract/../admin',
    '',
    '/EXTRACT',
    '//evil.example/x',
    '/classify-roles/',
    '/classify-role',
    '/resume-tailor/',
    '/resume-tailo',
    '/pick-blocks/',
    '/pick-block',
  ])('route %j is refused without a request', async (route) => {
    const fetchImpl = vi.fn<FetchLike>()
    const post = createExtractionWorkerTransport({ baseUrl: BASE, secret: SECRET, fetchImpl })
    await expect(
      post(route as ExtractionWorkerRoute, { body: '{}', timeoutMs: 1000 }),
    ).resolves.toEqual({ kind: 'transport' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
