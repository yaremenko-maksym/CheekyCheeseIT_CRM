import { describe, expect, it } from 'vitest'
import { fakeCollectionContext, type FakeResponse } from '../../../test/fake-collection-context'
import { meteredContext } from '../../../test/quota-harness'
import { sourceFixtureText, sourceProvenance } from '../../../test/source-fixtures'
import { UnvalidatedConfigError } from '../reporting-provider'
import { createFindworkProvider, FINDWORK_SOURCE_STATUS } from './findwork.provider'
import { SourceNotReadyError } from './quota-provider'

/**
 * Findwork through its public provider. `__fixtures__/findwork/jobs-smoke.json` is the CAPTURE of
 * the controlled authenticated smoke of 2026-11-29 (see its provenance), trimmed to three whole
 * results. Expected values are hand-read from it and written as literals, never produced by running
 * the mapper. The edge cases the old hand-written example held are built below.
 *
 * THE TOKEN is an obviously fake string; no real credential appears here.
 */

// The capture's fetchedAt.
const NOW = new Date('2026-11-29T14:37:37Z')
const TOKEN = '0000fake0000findwork0000token0000'
const READY = { configured: true, apiKey: TOKEN, secrets: [TOKEN] } as const
const NOT_CONFIGURED = { configured: false, apiKey: null, secrets: [] } as const
const SEEDED = { search: 'developer', remote: true }
const PAGE_1 = 'https://findwork.dev/api/jobs/?search=developer&remote=true&page=1'

const provider = (credential: Parameters<typeof createFindworkProvider>[0]['credential'] = READY) =>
  createFindworkProvider({ credential })
const cfg = (extra: Record<string, unknown> = {}, p = provider()) =>
  p.parseConfig({ configVersion: 1, ...SEEDED, ...extra })

const capture = (): FakeResponse => ({ bodyText: sourceFixtureText('findwork', 'jobs-smoke') })
const job = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  role: 'Software Engineer',
  company_name: 'Example Co',
  url: `https://findwork.dev/${id}/software-engineer-at-example-co`,
  date_posted: '2026-11-20T09:15:00Z',
  ...over,
})
const jobs = (n: number, from = 1) => Array.from({ length: n }, (_, i) => job(from + i))
const body = (results: unknown[], next: string | null = null): FakeResponse => ({
  bodyText: JSON.stringify({ count: results.length, next, previous: null, results }),
})
const NEXT = 'https://findwork.dev/api/jobs/?page=2'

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
    expect((error as Error).message).toBe('FINDWORK_API: FINDWORK_API_TOKEN is not configured')
  })

  it('an unvalidated config is still refused first', async () => {
    const f = fakeCollectionContext({ now: NOW, responses: [] })
    await expect(
      provider().collectReport({ configVersion: 1, ...SEEDED } as never, meteredContext(f).ctx),
    ).rejects.toThrow(UnvalidatedConfigError)
    expect(f.sent).toEqual([])
  })
})

describe('the request', () => {
  it('GETs the seeded search with `Authorization: Token <token>`, the token out of the URL', async () => {
    const { f, batch } = await run([body([])])
    expect(f.sent[0]?.url).toBe(PAGE_1)
    expect(f.sent[0]?.method ?? 'GET').toBe('GET')
    expect(f.sent[0]?.headers).toEqual({
      accept: 'application/json',
      authorization: `Token ${TOKEN}`,
    })
    expect(JSON.stringify(batch)).not.toContain(TOKEN)
  })

  it('omits every unset filter', async () => {
    const p = provider()
    const { f } = await run([body([])], { p, config: p.parseConfig({ configVersion: 1 }) })
    expect(f.sent[0]?.url).toBe('https://findwork.dev/api/jobs/?page=1')
  })

  it('carries location when configured', async () => {
    const p = provider()
    const { f } = await run([body([])], { p, config: cfg({ location: 'London' }, p) })
    expect(f.sent[0]?.url).toBe(
      'https://findwork.dev/api/jobs/?search=developer&location=London&remote=true&page=1',
    )
  })
})

describe('mapping the smoke capture (hand-read from jobs-smoke.json)', () => {
  it('keeps the two IT roles of the three and skips the NON_IT marketing one', async () => {
    const { batch } = await run([capture()])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts).toEqual({
      raw: 2,
      normalized: 2,
      invalid: 0,
      quarantined: 0,
      discarded: 0,
    })
    expect(batch.observations.map((o) => o.identity.nativeId)).toEqual(['Mr2AxEM', 'np25gxM'])
    expect(byId(batch, 'nY7lwqM')).toBeUndefined()
  })

  it('maps the first result: a string id, null location, remote, keywords as tags', async () => {
    const { batch } = await run([capture()])
    const o = byId(batch, 'Mr2AxEM')
    expect(o?.identity).toMatchObject({
      provider: 'FINDWORK_API',
      namespace: 'findwork',
      nativeId: 'Mr2AxEM',
      identityKind: 'NATIVE_ID',
    })
    const url =
      'https://findwork.dev/Mr2AxEM/senior-data-architect-digital-transformation-latam-at-truelogic-software'
    expect(o?.sourcePostingUrl).toBe(url)
    expect(o?.applicationUrl).toBe(url)
    expect(o?.normalized.title).toBe('Senior Data Architect - Digital Transformation - LATAM')
    expect(o?.normalized.companyName).toBe('Truelogic Software')
    expect(o?.normalized.location).toBeNull()
    expect(o?.normalized.remote).toBe(true)
    expect(o?.normalized.tags).toEqual(['snowflake', 'etl', 'sql', 'ai', 'ml', 'python'])
    expect(o?.adapterVersion).toBe('findwork-1')
  })

  // 43 minutes after the provenance fetchedAt (an upper bound on the request): why Findwork dates
  // run ahead of the fetch is recorded, unsettled, in jobs-smoke.provenance.json `notes`.
  it('a date_posted 43 minutes after the capture time is still OK (inside the future tolerance)', async () => {
    const { batch } = await run([capture()])
    expect(
      byId(batch, 'Mr2AxEM')?.normalized.dates.map((d) => [d.semantics, d.raw, d.status]),
    ).toEqual([['PUBLISHED', '2026-11-29T15:20:45Z', 'OK']])
  })

  it('a full page with a next URL leaves a checkpoint naming page 2 as the next cursor', async () => {
    const { batch } = await run([capture()])
    expect(batch.checkpoint?.position).toEqual({ kind: 'CURSOR', page: 1, cursor: 'page:2' })
  })

  it('maps the HTML text of Mr2AxEM to a non-empty description', async () => {
    const { batch } = await run([capture()])
    const md = byId(batch, 'Mr2AxEM')?.normalized.descriptionMd ?? ''
    expect(md).toContain('At Truelogic we are a leading provider of nearshore staff augmentation')
    expect(md).not.toContain('<p>')
  })
})

describe('mapping built jobs', () => {
  it('a job with location, no text and remote false maps, not remote', async () => {
    const { batch } = await run([
      body([job(7, { location: 'Lisbon, Portugal', remote: false, employment_type: 'full time' })]),
    ])
    const o = byId(batch, '7')
    expect(o?.normalized.location).toBe('Lisbon, Portugal')
    expect(o?.normalized.remote).toBe(false)
    expect(o?.normalized.descriptionMd).toBe('')
  })

  it('text is read as HTML into the description', async () => {
    const { batch } = await run([body([job(8, { text: '<p>x</p>' })])])
    expect(byId(batch, '8')?.normalized.descriptionMd).toBe('x')
  })

  it('one malformed job is isolated; the rest are kept', async () => {
    const { batch } = await run([body([job(1), { id: 2 }, job(3)])])
    expect(batch.counts).toEqual({
      raw: 3,
      normalized: 2,
      invalid: 1,
      quarantined: 0,
      discarded: 0,
    })
  })

  it('an envelope without `results` is drift', async () => {
    const { batch } = await run([{ bodyText: JSON.stringify({ count: 0, next: null }) }])
    expect(batch.requests.at(-1)?.error?.code).toBe('PARSE_DRIFT')
  })

  it('a root array is drift', async () => {
    const { batch } = await run([{ bodyText: JSON.stringify([job(1)]) }])
    expect(batch.requests.at(-1)?.error?.code).toBe('PARSE_DRIFT')
  })
})

describe('paging', () => {
  const twoPages = () => cfg({ maxPages: 2 })

  it('a null next stops after one page', async () => {
    const { f } = await run([body(jobs(2))], { config: twoPages() })
    expect(f.sent).toHaveLength(1)
  })

  it('a non-null next asks for page 2 on OUR endpoint, never the link', async () => {
    const { f } = await run([body(jobs(2), NEXT), body(jobs(1, 10))], { config: twoPages() })
    expect(f.sent.map((r) => r.url)).toEqual([
      PAGE_1,
      'https://findwork.dev/api/jobs/?search=developer&remote=true&page=2',
    ])
  })

  it('a next link on a foreign host is never requested: the token goes only to findwork.dev', async () => {
    const evil = 'https://attacker.example/steal?page=2'
    const { f } = await run([body(jobs(2), evil), body([])], { config: twoPages() })
    expect(f.sent.every((r) => r.url.startsWith('https://findwork.dev/api/jobs/'))).toBe(true)
    expect(f.sent.map((r) => r.url)).not.toContain(evil)
  })

  it('an empty page stops even with a next link', async () => {
    const { f } = await run([body([], NEXT)], { config: twoPages() })
    expect(f.sent).toHaveLength(1)
  })

  it('maxPages bounds the walk (1 of many)', async () => {
    const { batch, f } = await run([body(jobs(2), NEXT)], { config: cfg({ maxPages: 1 }) })
    expect(f.sent).toHaveLength(1)
    expect(batch.requests.at(-1)?.error?.code).toBe('PAGE_CAP')
  })

  it('a page over the item fence (101 of 100) is refused', async () => {
    const { batch } = await run([body(jobs(101))])
    expect(batch.requests.at(-1)?.error?.code).toBe('PAYLOAD_TOO_LARGE')
  })
})

describe('the token never reaches a report', () => {
  it('an error that echoes the header is redacted', async () => {
    const { batch } = await run([{ throws: new Error(`refused: authorization: Token ${TOKEN}`) }])
    expect(batch.requests[0]?.error?.message).toBe('refused: authorization: Token [REDACTED]')
  })
})

describe('config is refused before any network call', () => {
  it.each([
    ['maxPages over the ceiling', { maxPages: 6 }],
    ['maxPages of 0', { maxPages: 0 }],
    ['an empty search', { search: '' }],
    ['a search over 100 characters', { search: 'x'.repeat(101) }],
    ['a location over 100 characters', { location: 'x'.repeat(101) }],
    ['remote false (absent is the off state)', { remote: false }],
    ['a query', { query: 'developer' }],
    ['an unknown key', { page: 2 }],
  ])('%s', (_label, extra) => {
    expect(() => cfg(extra)).toThrow()
  })

  it('accepts the seeded config, defaults, and both maxPages bounds', () => {
    expect(cfg()).toMatchObject({ ...SEEDED, maxPages: 1, namespace: 'findwork' })
    expect(cfg({ maxPages: 5, search: 'x'.repeat(100) })).toMatchObject({ maxPages: 5 })
  })
})

describe('the key-gated state', () => {
  it('is not blocked, needs its token, and the capture provenance agrees', () => {
    expect(FINDWORK_SOURCE_STATUS.blocked).toBe(false)
    expect(FINDWORK_SOURCE_STATUS.permission).toBe('KEY_REQUIRED')
    expect(FINDWORK_SOURCE_STATUS.reason).toContain('FINDWORK_API_TOKEN')
    expect(FINDWORK_SOURCE_STATUS.reason).toContain(
      'the controlled authenticated smoke of 2026-11-29 from the production server',
    )
    const prov = sourceProvenance('findwork', 'jobs-smoke') as {
      permission: string
      httpStatus: number
      notes: string
    }
    expect(prov.permission).toBe(FINDWORK_SOURCE_STATUS.permission)
    expect(prov.httpStatus).toBe(200)
    expect(prov.notes).not.toMatch(/^SENTINEL:/)
  })
})

/** Survivors of the mutation gate, each turned into the assertion that kills it. */
describe('what a reviewer would otherwise have to take on trust', () => {
  it('declares its source type', () => {
    expect(provider().type).toBe('FINDWORK_API')
  })

  it('scopes the run by its search', async () => {
    const { batch } = await run([body([])])
    expect(batch.scope).toEqual({
      namespace: 'findwork',
      query: '{"search":"developer","remote":true}',
      configVersion: 1,
      window: null,
    })
  })

  it('the next page cursor names the next page', async () => {
    const { batch } = await run([body(jobs(2), NEXT)], { config: cfg({ maxPages: 1 }) })
    expect(batch.checkpoint?.position).toEqual({ kind: 'CURSOR', page: 1, cursor: 'page:2' })
  })

  it('meters one REQUEST per page', async () => {
    const { m } = await run([body(jobs(1), NEXT), body([])], { config: cfg({ maxPages: 2 }) })
    expect(m.reserved).toEqual([
      { unit: 'REQUEST', amount: 1 },
      { unit: 'REQUEST', amount: 1 },
    ])
  })

  it('maps employment_type and drops duplicate keywords; a string id is kept as is', async () => {
    const { batch } = await run([
      body([job(1, { id: 'fw-1', employment_type: 'contract', keywords: ['go', 'go', 'k8s'] })]),
    ])
    const o = byId(batch, 'fw-1')
    expect(o?.normalized.tags).toEqual(['go', 'k8s'])
    expect(o?.normalized.employmentType).toBe('contract')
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
    expect(reason({ query: 'x' })).toContain('Findwork search text lives in search / location')
    expect(reason({ window: { from: '2026-10-01', to: '2026-10-02' } })).toContain(
      'Findwork has no date window',
    )
  })

  it('an error that quotes the bare token is redacted', async () => {
    const { batch } = await run([{ throws: new Error(`invalid ${TOKEN} for account`) }])
    expect(batch.requests[0]?.error?.message).toBe('invalid [REDACTED] for account')
  })

  it('a non-object result is never read as a title: it reaches validation and is invalid', async () => {
    const { batch } = await run([body([null, 'x', 7, { role: 7 }, { id: 9 }, job(1)])])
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
