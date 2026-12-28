import { routerInputCeilingChars } from '@crm/inference'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EXTRACTION_TABLE_VERSION } from '../../extraction-worker/link-contract'
import type { HtmlStructurerRequest } from './html-structurer.port'
import {
  WORKER_ADAPTER_TIMEOUT_MS,
  buildBlockPicker,
  buildManualStructurer,
  readExtractionWorkerEnv,
  readExtractionInputWindow,
} from './model-extraction-wiring'
import { EXTRACTION_SYSTEM_PROMPT } from './prompt-envelope'

const SECRET = 'SECRET-MARKER-0123456789abcdef-0123456789'
const URL_ = 'http://crm-extraction-worker:3100'
const ENV = {
  EXTRACTION_WORKER_URL: 'http://crm-extraction-worker:3100',
  EXTRACTION_WORKER_SECRET: SECRET,
  EXTRACTION_INPUT_CONTEXT_TOKENS: '8192',
  EXTRACTION_INPUT_MAX_ANSWER_TOKENS: '512',
}

const request = (text: string): HtmlStructurerRequest => ({
  aiInput: 'yes',
  policy: { onUnspecified: 'block' },
  records: [{ id: 'r1', url: 'https://jobs.example.com/vacancy/r1', text }],
  extractionVersion: 'html-v1',
})

const REPLY = {
  result: { ok: false, code: 'PROVIDER_ERROR' },
  events: [{ type: 'CALL', code: 'PROVIDER_ERROR', latencyMs: 1 }],
  health: { modelListStale: false, failedJobs: [] },
}

function fakeWorker(reply: object = REPLY) {
  const calls: { url: string; headers: Record<string, string>; body: unknown }[] = []
  const fetchImpl = vi.fn(
    (
      url: string,
      init?: { headers?: Record<string, string>; body?: string; signal?: AbortSignal },
    ) => {
      calls.push({ url, headers: init?.headers ?? {}, body: JSON.parse(init?.body ?? 'null') })
      return Promise.resolve(new Response(JSON.stringify(reply), { status: 200 }))
    },
  )
  return { calls, fetchImpl }
}

afterEach(() => {
  vi.useRealTimers()
})

it('the transport outlives the 120 s hosted maximum of the router by two margins', () => {
  expect(WORKER_ADAPTER_TIMEOUT_MS).toBe(120_000 + 20_000)
})

describe('readExtractionWorkerEnv', () => {
  it.each(['', '/', '///'])('reads the address and the secret, trailing "%s" cut', (slashes) => {
    expect(
      readExtractionWorkerEnv({
        EXTRACTION_WORKER_URL: `${URL_}${slashes}`,
        EXTRACTION_WORKER_SECRET: SECRET,
      }),
    ).toEqual({ kind: 'ok', url: URL_, secret: SECRET })
  })

  it.each([
    ['both empty', { EXTRACTION_WORKER_URL: '', EXTRACTION_WORKER_SECRET: '' }],
    ['the URL empty, the secret unset', { EXTRACTION_WORKER_URL: '' }],
    ['the secret empty, the URL unset', { EXTRACTION_WORKER_SECRET: '' }],
  ])('%s: no worker', (_name, env) => {
    expect(readExtractionWorkerEnv(env)).toEqual({ kind: 'unset' })
  })

  it('one missing key is invalid by name', () => {
    expect(readExtractionWorkerEnv({ EXTRACTION_WORKER_URL: URL_ })).toEqual({
      kind: 'invalid',
      keys: ['EXTRACTION_WORKER_SECRET'],
    })
  })

  it.each([
    [
      'the URL alone',
      { EXTRACTION_WORKER_URL: ENV.EXTRACTION_WORKER_URL },
      'EXTRACTION_WORKER_SECRET',
    ],
    ['the secret alone', { EXTRACTION_WORKER_SECRET: SECRET }, 'EXTRACTION_WORKER_URL'],
    [
      'a non-http URL',
      { ...ENV, EXTRACTION_WORKER_URL: 'ftp://crm-extraction-worker' },
      'EXTRACTION_WORKER_URL',
    ],
    [
      'a scheme ending in http',
      { ...ENV, EXTRACTION_WORKER_URL: 'xhttp://crm-extraction-worker' },
      'EXTRACTION_WORKER_URL',
    ],
    [
      'a scheme starting with http',
      { ...ENV, EXTRACTION_WORKER_URL: 'httpx://crm-extraction-worker' },
      'EXTRACTION_WORKER_URL',
    ],
    [
      'credentials in the URL',
      { ...ENV, EXTRACTION_WORKER_URL: 'http://u:p@crm-extraction-worker' },
      'EXTRACTION_WORKER_URL',
    ],
    [
      'a user in the URL',
      { ...ENV, EXTRACTION_WORKER_URL: 'http://u@crm-extraction-worker' },
      'EXTRACTION_WORKER_URL',
    ],
    [
      'a password in the URL',
      { ...ENV, EXTRACTION_WORKER_URL: 'http://:p@crm-extraction-worker' },
      'EXTRACTION_WORKER_URL',
    ],
    [
      'a short secret',
      { ...ENV, EXTRACTION_WORKER_SECRET: 'abcdefgh' },
      'EXTRACTION_WORKER_SECRET',
    ],
    [
      'a one-letter secret',
      { ...ENV, EXTRACTION_WORKER_SECRET: 's'.repeat(64) },
      'EXTRACTION_WORKER_SECRET',
    ],
  ])('%s is refused by key, never by value', (_name, env, key) => {
    const r = readExtractionWorkerEnv(env)
    expect(r).toEqual({ kind: 'invalid', keys: [key] })
    for (const value of ['abcdefgh', 'u:p', 'ftp:', SECRET]) {
      expect(JSON.stringify(r)).not.toContain(value)
    }
  })
})

describe('readExtractionInputWindow', () => {
  it('reads both limits as numbers', () => {
    expect(readExtractionInputWindow(ENV)).toEqual({ contextTokens: 8192, maxAnswerTokens: 512 })
  })

  it.each([
    ['a context window in exponent form', 'EXTRACTION_INPUT_CONTEXT_TOKENS', '1e4'],
    ['a context window in hex', 'EXTRACTION_INPUT_CONTEXT_TOKENS', '0x2000'],
    ['a context window not a number', 'EXTRACTION_INPUT_CONTEXT_TOKENS', '8k'],
    ['a zero context window', 'EXTRACTION_INPUT_CONTEXT_TOKENS', '0'],
    ['no context window', 'EXTRACTION_INPUT_CONTEXT_TOKENS', undefined],
    ['no answer budget', 'EXTRACTION_INPUT_MAX_ANSWER_TOKENS', '0'],
  ])('%s is no window', (_name, key, value) => {
    expect(readExtractionInputWindow({ ...ENV, [key]: value })).toBeNull()
  })
})

describe('buildManualStructurer — external vacancy intake (spec §D)', () => {
  const TIMEOUT = 30_000
  const WORKER_ONLY = {
    EXTRACTION_WORKER_URL: ENV.EXTRACTION_WORKER_URL,
    EXTRACTION_WORKER_SECRET: SECRET,
  }
  const twoRecords: HtmlStructurerRequest = {
    ...request('Senior Go Engineer'),
    records: [
      { id: 'r1', url: '', text: 'Senior Go Engineer' },
      { id: 'r2', url: '', text: 'Junior Go Engineer' },
    ],
  }

  it('no worker env, or an invalid one, is no structurer', () => {
    expect(buildManualStructurer({}, { timeoutMs: TIMEOUT })).toBeUndefined()
    expect(
      buildManualStructurer(
        { ...WORKER_ONLY, EXTRACTION_WORKER_URL: 'ftp://x' },
        { timeoutMs: TIMEOUT },
      ),
    ).toBeUndefined()
  })

  it('posts to the worker /extract with the bearer secret and the table version, no preflight', async () => {
    const w = fakeWorker()
    const build = buildManualStructurer(WORKER_ONLY, { timeoutMs: TIMEOUT, fetchImpl: w.fetchImpl })
    await build!().structure(request('Senior Go Engineer'))
    expect(w.calls).toHaveLength(1)
    expect(w.calls[0]!.url).toBe('http://crm-extraction-worker:3100/extract')
    expect(w.calls[0]!.headers.authorization).toBe(`Bearer ${SECRET}`)
    expect((w.calls[0]!.body as { tableVersion: unknown }).tableVersion).toBe(
      EXTRACTION_TABLE_VERSION,
    )
    // An HR click: interactive, no priority on the wire.
    expect(w.calls[0]!.body).not.toHaveProperty('priority')
  })

  it('each structurer has its own one-call budget', async () => {
    const w = fakeWorker()
    const build = buildManualStructurer(WORKER_ONLY, {
      timeoutMs: TIMEOUT,
      fetchImpl: w.fetchImpl,
    })!
    await build().structure(twoRecords)
    expect(w.calls).toHaveLength(1)
    await build().structure(request('Senior Go Engineer'))
    expect(w.calls).toHaveLength(2)
  })

  it('cuts the input to the hosted window when it is set, and not otherwise', async () => {
    const long = 'Go '.repeat(20_000)
    const cut = fakeWorker()
    await buildManualStructurer(ENV, { timeoutMs: TIMEOUT, fetchImpl: cut.fetchImpl })!().structure(
      request(long),
    )
    const ceiling = routerInputCeilingChars(
      { contextTokens: 8192, maxAnswerTokens: 512 },
      EXTRACTION_SYSTEM_PROMPT,
    )
    expect((cut.calls[0]!.body as { input: string }).input.length).toBeLessThanOrEqual(ceiling)
    const whole = fakeWorker()
    await buildManualStructurer(WORKER_ONLY, {
      timeoutMs: TIMEOUT,
      fetchImpl: whole.fetchImpl,
    })!().structure(request(long))
    expect((whole.calls[0]!.body as { input: string }).input.length).toBeGreaterThan(ceiling)
  })

  it('gives up at its own timeout, not before: the transport outlives it', async () => {
    const signals: AbortSignal[] = []
    const fetchImpl = (_url: string, init?: { signal?: AbortSignal }) => {
      const signal = init!.signal!
      signals.push(signal)
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    }
    const structurer = buildManualStructurer(WORKER_ONLY, { timeoutMs: TIMEOUT, fetchImpl })!()
    vi.useFakeTimers()
    let outcome: string | undefined
    void structurer.structure(request('Senior Go Engineer')).then((r) => {
      outcome = r.kind
    })
    await vi.advanceTimersByTimeAsync(TIMEOUT - 1)
    expect(signals).toHaveLength(1)
    expect(signals[0]!.aborted).toBe(false)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(signals[0]!.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(outcome).toBe('EXTRACTOR_FAILED')
  })
})

describe('buildBlockPicker — the bookmarklet block map (worker /pick-blocks)', () => {
  const TIMEOUT = 30_000
  const WORKER_ONLY = {
    EXTRACTION_WORKER_URL: ENV.EXTRACTION_WORKER_URL,
    EXTRACTION_WORKER_SECRET: SECRET,
  }
  const BODY = {
    url: 'https://jobs.example.com/vacancy/1',
    tabTitle: 'Go Engineer',
    blocks: [
      { t: 'Go Engineer', k: 'h1', fs: 32, fw: 700, x: 0, y: 0, w: 800, r: 'main' as const },
    ],
  }
  const PICK = { title: 0, company: null, description: [{ from: 0, to: 0 }] }
  const envelope = (result: object) => ({
    result,
    events: [],
    health: { modelListStale: false, failedJobs: [] },
  })
  const answering = (status: number, text: string) =>
    vi.fn(() => Promise.resolve(new Response(text, { status })))

  it('no worker env, or an invalid one, is no picker', () => {
    expect(buildBlockPicker({}, { timeoutMs: TIMEOUT })).toBeUndefined()
    expect(
      buildBlockPicker(
        { ...WORKER_ONLY, EXTRACTION_WORKER_URL: 'ftp://x' },
        { timeoutMs: TIMEOUT },
      ),
    ).toBeUndefined()
  })

  it('posts the body and the table version to /pick-blocks with the secret, no preflight', async () => {
    const w = fakeWorker(envelope({ ok: true, data: PICK }))
    const pick = buildBlockPicker(WORKER_ONLY, { timeoutMs: TIMEOUT, fetchImpl: w.fetchImpl })!
    expect(await pick(BODY)).toEqual({ ok: true, reply: PICK })
    expect(w.calls).toHaveLength(1)
    expect(w.calls[0]!.url).toBe(`${URL_}/pick-blocks`)
    expect(w.calls[0]!.headers['authorization']).toBe(`Bearer ${SECRET}`)
    expect(w.calls[0]!.body).toEqual({ ...BODY, tableVersion: EXTRACTION_TABLE_VERSION })
  })

  it('the worker failure code is the reason', async () => {
    const w = fakeWorker(envelope({ ok: false, code: 'TIMEOUT' }))
    const pick = buildBlockPicker(WORKER_ONLY, { timeoutMs: TIMEOUT, fetchImpl: w.fetchImpl })!
    expect(await pick(BODY)).toEqual({ ok: false, reason: 'TIMEOUT' })
  })

  it.each([
    ['a non-JSON body', 'not json'],
    ['a word for an id', JSON.stringify(envelope({ ok: true, data: { ...PICK, title: 'first' } }))],
    ['no result', JSON.stringify({ events: [] })],
    ['an unknown failure code', JSON.stringify(envelope({ ok: false, code: 'SOMETHING' }))],
  ])('%s is INVALID_REPLY', async (_, text) => {
    const pick = buildBlockPicker(WORKER_ONLY, {
      timeoutMs: TIMEOUT,
      fetchImpl: answering(200, text),
    })!
    expect(await pick(BODY)).toEqual({ ok: false, reason: 'INVALID_REPLY' })
  })

  it('a non-2xx answer is the transport kind, never its body', async () => {
    const pick = buildBlockPicker(WORKER_ONLY, {
      timeoutMs: TIMEOUT,
      fetchImpl: answering(400, JSON.stringify(envelope({ ok: true, data: PICK }))),
    })!
    expect(await pick(BODY)).toEqual({ ok: false, reason: 'transport' })
  })

  it('the call ends at the caller timeout, as `timeout`', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          )
        }),
    )
    const pick = buildBlockPicker(WORKER_ONLY, { timeoutMs: TIMEOUT, fetchImpl })!
    let outcome: unknown
    void pick(BODY).then((o) => (outcome = o))
    await vi.advanceTimersByTimeAsync(TIMEOUT - 1)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome).toEqual({ ok: false, reason: 'timeout' })
  })
})
