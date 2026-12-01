import { describe, expect, it } from 'vitest'
import { fakeCollectionContext, type FakeResponse } from '../../../test/fake-collection-context'
import { meteredContext } from '../../../test/quota-harness'
import { sourceFixtureText, sourceProvenance } from '../../../test/source-fixtures'
import { UnvalidatedConfigError } from '../reporting-provider'
import { SourceNotReadyError } from './quota-provider'
import {
  createWeb3CareerProvider,
  web3CareerJobs,
  WEB3CAREER_SOURCE_STATUS,
} from './web3career.provider'

/**
 * Web3.career through its public provider. `__fixtures__/web3career/api-v1-smoke.json` is the
 * CAPTURE of the controlled authenticated smoke of 2026-11-29 (see its provenance), trimmed to three
 * whole jobs. Expected values are hand-read from it and written as literals, never produced by
 * running the mapper. The edge cases the old hand-written example held are built below.
 *
 * THE TOKEN is an obviously fake string; no real credential appears here. It carries `+`, `/` and
 * `=` on purpose, so its percent-encoded wire form differs from the raw value.
 */

const NOW = new Date('2026-11-29T04:00:00Z')
const TOKEN = 'fake+w3c/token=0000000000'
const TOKEN_ENCODED = 'fake%2Bw3c%2Ftoken%3D0000000000'
const READY = { configured: true, apiKey: TOKEN, secrets: [TOKEN] } as const
const NOT_CONFIGURED = { configured: false, apiKey: null, secrets: [] } as const
const BASE = 'https://web3.career/api/v1?limit=100&show_description=true'

const provider = (
  credential: Parameters<typeof createWeb3CareerProvider>[0]['credential'] = READY,
) => createWeb3CareerProvider({ credential })
const cfg = (extra: Record<string, unknown> = {}, p = provider()) =>
  p.parseConfig({ configVersion: 1, ...extra })

const capture = (): FakeResponse => ({ bodyText: sourceFixtureText('web3career', 'api-v1-smoke') })
const job = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: 'Smart Contract Engineer',
  company: 'Example Chain',
  apply_url: `https://web3.career/example/${id}?utm_source=api`,
  date: 'Fri, 20 Nov 2026 10:00:00 +0000',
  ...over,
})
const body = (root: unknown): FakeResponse => ({ bodyText: JSON.stringify(root) })

async function run(
  responses: FakeResponse[],
  opts: { config?: ReturnType<typeof cfg>; p?: ReturnType<typeof provider> } = {},
) {
  const p = opts.p ?? provider()
  const f = fakeCollectionContext({ now: NOW, responses })
  const m = meteredContext(f)
  const batch = await p.collectReport(opts.config ?? cfg({}, p), m.ctx)
  return { batch, f, m }
}
type Batch = Awaited<ReturnType<typeof run>>['batch']
const byId = (b: Batch, id: string) => b.observations.find((o) => o.identity.nativeId === id)

describe('a missing token is a readiness error before the network', () => {
  it.each([
    ['not configured', NOT_CONFIGURED],
    ['configured with no token', { configured: true, apiKey: null, secrets: [] }],
    ['configured with an empty token', { configured: true, apiKey: '', secrets: [] }],
  ])('%s: refuses, reserves nothing, sends nothing', async (_label, credential) => {
    const p = provider(credential)
    const f = fakeCollectionContext({ now: NOW, responses: [capture()] })
    const m = meteredContext(f)
    await expect(p.collectReport(cfg({}, p), m.ctx)).rejects.toThrow(SourceNotReadyError)
    expect(m.events).toEqual([])
    expect(f.sent).toEqual([])
  })

  it('names the source and the variable, and never a token value', async () => {
    const p = provider(NOT_CONFIGURED)
    const f = fakeCollectionContext({ now: NOW, responses: [] })
    const error = await p.collectReport(cfg({}, p), meteredContext(f).ctx).catch((e: unknown) => e)
    expect((error as Error).message).toBe('WEB3CAREER_API: WEB3CAREER_API_TOKEN is not configured')
  })

  it('an unvalidated config is still refused first', async () => {
    const f = fakeCollectionContext({ now: NOW, responses: [] })
    await expect(
      provider().collectReport({ configVersion: 1 } as never, meteredContext(f).ctx),
    ).rejects.toThrow(UnvalidatedConfigError)
    expect(f.sent).toEqual([])
  })
})

describe('the request', () => {
  it('GETs the latest jobs with the token as the LAST query parameter, percent-encoded', async () => {
    const { f } = await run([body([])])
    expect(f.sent).toHaveLength(1)
    expect(f.sent[0]?.url).toBe(`${BASE}&token=${TOKEN_ENCODED}`)
    expect(f.sent[0]?.method ?? 'GET').toBe('GET')
    expect(f.sent[0]?.headers).toEqual({ accept: 'application/json' })
  })

  it('carries every configured filter in a fixed order', async () => {
    const p = provider()
    const { f } = await run([body([])], {
      p,
      config: cfg({ limit: 25, tag: 'solidity', country: 'germany', remote: true }, p),
    })
    expect(f.sent[0]?.url).toBe(
      `https://web3.career/api/v1?limit=25&show_description=true&tag=solidity&country=germany&remote=true&token=${TOKEN_ENCODED}`,
    )
  })

  it('reports the URL with the token redacted, never the wire form', async () => {
    const { batch } = await run([body([])])
    expect(JSON.stringify(batch)).not.toContain(TOKEN_ENCODED)
    expect(JSON.stringify(batch)).not.toContain(TOKEN)
    // `show_description` is not on the reporting allowlist, so its value is redacted as well.
    expect(batch.requests[0]?.url).toBe(
      'https://web3.career/api/v1?limit=100&show_description=[REDACTED]&token=[REDACTED]',
    )
  })

  it('makes ONE request a run: the API has no paging, so no next page is ever asked for', async () => {
    const { batch, f } = await run([
      body(['meta', Array.from({ length: 100 }, (_, i) => job(`j${i}`))]),
    ])
    expect(f.sent).toHaveLength(1)
    expect(batch.counts.normalized).toBe(100)
    expect(batch.checkpoint?.position ?? null).not.toMatchObject({ cursor: expect.any(String) })
  })

  it('more jobs than the limit asked for is refused as over the page bound', async () => {
    const p = provider()
    const { batch } = await run([body(['meta', [job('a'), job('b'), job('c')]])], {
      p,
      config: cfg({ limit: 2 }, p),
    })
    expect(batch.requests.at(-1)?.error?.code).toBe('PAYLOAD_TOO_LARGE')
  })
})

describe('mapping the smoke capture (hand-read from api-v1-smoke.json)', () => {
  it('reads the nested job array past the two metadata strings, skipping the NON_IT sales title', async () => {
    const { batch } = await run([capture()])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts).toEqual({
      raw: 2,
      normalized: 2,
      invalid: 0,
      quarantined: 0,
      discarded: 0,
    })
    expect(batch.observations.map((o) => o.identity.nativeId)).toEqual(['156563', '156556'])
    expect(byId(batch, '156564')).toBeUndefined()
  })

  it('maps the security engineer: numeric id as text, apply_url as posting and application URL', async () => {
    const { batch } = await run([capture()])
    const o = byId(batch, '156563')
    expect(o?.identity).toMatchObject({
      provider: 'WEB3CAREER_API',
      namespace: 'web3career',
      nativeId: '156563',
      identityKind: 'NATIVE_ID',
    })
    expect(o?.sourcePostingUrl).toBe('https://web3.career/r/zYTN2UTM__WEB3CAREER_REF_REDACTED')
    expect(o?.applicationUrl).toBe('https://web3.career/r/zYTN2UTM__WEB3CAREER_REF_REDACTED')
    expect(o?.normalized.title).toBe('Blockchain Security Engineer (Smart Contract)')
    expect(o?.normalized.companyName).toBe('Archer')
    expect(o?.normalized.location).toBe('NY New York US')
    expect(o?.normalized.remote).toBe(false)
    expect(o?.adapterVersion).toBe('web3career-2')
  })

  it('reads the RFC 2822 date field, not the documented postedAt', async () => {
    const { batch } = await run([capture()])
    expect(
      byId(batch, '156563')?.normalized.dates.map((d) => [
        d.semantics,
        d.contract,
        d.raw,
        d.status,
      ]),
    ).toEqual([['PUBLISHED', 'RFC_2822', 'Sat, 28 Nov 2026 05:08:38 +0000', 'OK']])
  })

  it('carries the tags of the third job', async () => {
    const { batch } = await run([capture()])
    expect(byId(batch, '156556')?.normalized.tags).toEqual([
      'research',
      'ai',
      'engineer',
      'bitcoin',
      'blockchain',
      'node',
      'pytorch',
    ])
  })
})

describe('mapping built jobs', () => {
  it('is_remote true is remote; a job with a url is posted at it, applied to at apply_url', async () => {
    const { batch } = await run([
      body([
        'meta',
        [
          job('a', {
            is_remote: true,
            url: 'https://web3.career/backend-developer-rust/a',
            apply_url: 'https://web3.career/r/a?utm_source=api',
          }),
        ],
      ]),
    ])
    const o = byId(batch, 'a')
    expect(o?.normalized.remote).toBe(true)
    expect(o?.sourcePostingUrl).toBe('https://web3.career/backend-developer-rust/a')
    expect(o?.applicationUrl).toBe('https://web3.career/r/a?utm_source=api')
  })

  it('a date that is not RFC 2822 is INVALID with its raw text kept, never a crash', async () => {
    const { batch } = await run([body(['meta', [job('a', { date: '2026-11-20T10:00:00Z' })]])])
    expect(byId(batch, 'a')?.normalized.dates?.[0]).toMatchObject({
      raw: '2026-11-20T10:00:00Z',
      status: 'INVALID',
    })
  })

  it('a job with no date is still mapped, with no published date', async () => {
    const { batch } = await run([body(['meta', [job('a', { date: undefined })]])])
    expect(batch.counts.normalized).toBe(1)
    // No raw date is no date entry at all: nothing claims a published time.
    expect(byId(batch, 'a')?.normalized.dates).toEqual([])
    expect(byId(batch, 'a')?.normalized.publishedAt).toBeNull()
  })

  it('a non-boolean is_remote makes the job invalid (current behaviour: no coercion)', async () => {
    const { batch } = await run([body(['meta', [job('a', { is_remote: 'yes' }), job('b')]])])
    expect(batch.counts).toMatchObject({ raw: 2, normalized: 1, invalid: 1 })
    expect(byId(batch, 'a')).toBeUndefined()
    expect(byId(batch, 'b')).toBeDefined()
  })

  it('one malformed job is isolated; the rest are kept', async () => {
    const { batch } = await run([body(['meta', [job('a'), { id: 'x' }, job('b')]])])
    expect(batch.counts).toEqual({
      raw: 3,
      normalized: 2,
      invalid: 1,
      quarantined: 0,
      discarded: 0,
    })
  })
})

describe('the mixed root array', () => {
  it('jobs held directly in the root are read too', () => {
    const a = job('a')
    expect(web3CareerJobs(['meta', a, 7])).toEqual([a])
  })

  it('the FIRST nested array is the jobs, whatever follows', () => {
    const first = [job('a')]
    expect(web3CareerJobs(['meta', first, [job('b')]])).toBe(first)
  })

  it('a root of metadata only holds no jobs at all', () => {
    expect(web3CareerJobs(['web3.career', 'example'])).toBeNull()
  })

  it('an empty root and an empty job array are empty, not drift', async () => {
    expect(web3CareerJobs([])).toEqual([])
    const { batch } = await run([body(['web3.career', []])])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts.raw).toBe(0)
  })

  it.each([
    ['metadata only', ['web3.career', 'example']],
    ['an object root', { jobs: [] }],
    ['a string root', 'jobs'],
  ])('%s is PARSE_DRIFT', async (_label, root) => {
    const { batch } = await run([body(root)])
    expect(batch.requests.at(-1)?.error?.code).toBe('PARSE_DRIFT')
  })
})

describe('the token never reaches a report', () => {
  it('an error that quotes the raw token is redacted', async () => {
    const { batch } = await run([{ throws: new Error(`bad token ${TOKEN}`) }])
    expect(batch.requests[0]?.error?.message).toBe('bad token [REDACTED]')
  })

  it('an error that echoes the encoded wire form is redacted, with no form registered by the worker', async () => {
    const { batch } = await run([{ throws: new Error(`GET ?token=${TOKEN_ENCODED} failed`) }])
    expect(batch.requests[0]?.error?.message).toBe('GET ?token=[REDACTED] failed')
  })
})

describe('config is refused before any network call', () => {
  it.each([
    ['a limit over 100', { limit: 101 }],
    ['a limit of 0', { limit: 0 }],
    ['a tag that is not a slug', { tag: 'Solidity Dev' }],
    ['a country that is not a slug', { country: 'de/../x' }],
    ['remote false (absent is the off state)', { remote: false }],
    ['a query', { query: 'solidity' }],
    ['an unknown key', { page: 2 }],
  ])('%s', (_label, extra) => {
    expect(() => cfg(extra)).toThrow()
  })

  it('defaults to the documented maximum limit and the web3career namespace', () => {
    expect(cfg()).toMatchObject({ limit: 100, namespace: 'web3career' })
    expect(cfg({ limit: 1 })).toMatchObject({ limit: 1 })
  })
})

describe('the key-gated state', () => {
  it('is not blocked, needs its token, and the capture provenance agrees', () => {
    expect(WEB3CAREER_SOURCE_STATUS.blocked).toBe(false)
    expect(WEB3CAREER_SOURCE_STATUS.permission).toBe('KEY_REQUIRED')
    expect(WEB3CAREER_SOURCE_STATUS.reason).toContain('WEB3CAREER_API_TOKEN')
    expect(WEB3CAREER_SOURCE_STATUS.reason).toContain(
      'the controlled authenticated smoke of 2026-11-29 from the production server',
    )
    const prov = sourceProvenance('web3career', 'api-v1-smoke') as {
      permission: string
      httpStatus: number
      notes: string
    }
    expect(prov.permission).toBe(WEB3CAREER_SOURCE_STATUS.permission)
    expect(prov.httpStatus).toBe(200)
    expect(prov.notes).not.toMatch(/^SENTINEL:/)
    expect(prov.notes).toContain('link back')
  })
})

/** Survivors of the mutation gate, each turned into the assertion that kills it. */
describe('what a reviewer would otherwise have to take on trust', () => {
  it('declares its source type', () => {
    expect(provider().type).toBe('WEB3CAREER_API')
  })

  it('scopes the run by its filters', async () => {
    const p = provider()
    const { batch } = await run([body([])], { p, config: cfg({ tag: 'rust' }, p) })
    expect(batch.scope).toEqual({
      namespace: 'web3career',
      query: '{"tag":"rust"}',
      configVersion: 1,
      window: null,
    })
  })

  it('meters one REQUEST per run', async () => {
    const { m } = await run([body([])])
    expect(m.reserved).toEqual([{ unit: 'REQUEST', amount: 1 }])
  })

  it('maps the description as HTML, remote, and the tags without duplicates', async () => {
    const { batch } = await run([
      body([
        'm',
        [job('a', { is_remote: true, description: '<p>x</p>', tags: ['rust', 'rust', 'evm'] })],
      ]),
    ])
    const o = byId(batch, 'a')
    expect(o?.normalized).toMatchObject({ remote: true, tags: ['rust', 'evm'] })
    expect(o?.normalized.descriptionMd).toBe('x')
  })

  it('refusal reasons are the intended ones', () => {
    const reason = (extra: Record<string, unknown>) => {
      try {
        cfg(extra)
      } catch (e) {
        return e instanceof Error ? e.message : String(e)
      }
      return ''
    }
    expect(reason({ query: 'x' })).toContain('Web3.career filters live in tag / country / remote')
    expect(reason({ window: { from: '2026-10-01', to: '2026-10-02' } })).toContain(
      'Web3.career has no date window',
    )
  })

  it('a drifted root reports why it was refused', async () => {
    const { batch } = await run([body(['web3.career', 'example'])])
    expect(batch.requests.at(-1)?.error?.message).toContain(
      'the Web3.career root holds neither a job array nor job objects',
    )
  })

  it('a null in the root is not a job object', () => {
    expect(web3CareerJobs(['meta', null])).toBeNull()
  })

  it('a non-object job is never read as a title: it reaches validation and is invalid', async () => {
    const { batch } = await run([
      body(['m', [null, 'x', 7, { title: 7 }, { id: 'no-title' }, job('a')]]),
    ])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts).toEqual({
      raw: 6,
      normalized: 1,
      invalid: 5,
      quarantined: 0,
      discarded: 0,
    })
  })
})
