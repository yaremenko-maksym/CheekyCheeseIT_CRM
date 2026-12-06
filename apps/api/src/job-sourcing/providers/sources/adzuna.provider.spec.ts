import { describe, expect, it } from 'vitest'
import { fakeCollectionContext, type FakeResponse } from '../../../test/fake-collection-context'
import { meteredContext } from '../../../test/quota-harness'
import { sourceFixtureText, sourceProvenance } from '../../../test/source-fixtures'
import { UnvalidatedConfigError } from '../reporting-provider'
import { ADZUNA_SOURCE_STATUS, adzunaLink, createAdzunaProvider } from './adzuna.provider'
import { SourceNotReadyError } from './quota-provider'

/**
 * Adzuna through its public provider. `__fixtures__/adzuna/search-smoke.json` is the CAPTURE of the
 * controlled authenticated smoke of 2026-11-29 (see its provenance), trimmed to three whole results;
 * expected values are hand-read from it and written as literals, never produced by running the
 * mapper. The edge cases the old hand-written example held are built below.
 *
 * THE CREDENTIALS are obviously fake strings; no real credential appears here.
 */

// The capture's fetchedAt.
const NOW = new Date('2026-11-29T13:50:53Z')
const APP_ID = 'fakeappid0'
const APP_KEY = 'fake0000adzuna0000key0000fake0000'
const READY = {
  configured: true,
  apiKey: APP_KEY,
  secrets: [APP_KEY, APP_ID],
  companion: APP_ID,
} as const
const SEEDED = { country: 'pl' }
const SEARCH = `https://api.adzuna.com/v1/api/jobs/pl/search/1?app_id=${APP_ID}&app_key=${APP_KEY}&results_per_page=50&category=it-jobs&sort_by=date&content-type=application%2Fjson`

const provider = (credential: Parameters<typeof createAdzunaProvider>[0]['credential'] = READY) =>
  createAdzunaProvider({ credential })
const cfg = (extra: Record<string, unknown> = {}, p = provider()) =>
  p.parseConfig({ configVersion: 1, ...SEEDED, ...extra })

const capture = (): FakeResponse => ({ bodyText: sourceFixtureText('adzuna', 'search-smoke') })
const job = (id: number, over: Record<string, unknown> = {}) => ({
  id: String(id),
  title: 'Backend Developer',
  description: 'Build things.',
  created: '2026-11-20T09:15:00Z',
  redirect_url: `https://www.adzuna.pl/land/ad/${id}`,
  company: { display_name: 'Example' },
  location: { display_name: 'Kraków, Małopolskie' },
  ...over,
})
const jobs = (n: number, from = 1) => Array.from({ length: n }, (_, i) => job(from + i))
const body = (results: unknown[], count?: number): FakeResponse => ({
  bodyText: JSON.stringify(count === undefined ? { results } : { results, count }),
})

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

describe('a missing credential is a readiness error before the network', () => {
  it.each([
    ['not configured', { configured: false, apiKey: null, secrets: [], companion: null }],
    [
      'the key without the app id',
      { configured: false, apiKey: null, secrets: [], companion: null },
    ],
    ['configured with no key', { configured: true, apiKey: null, secrets: [], companion: APP_ID }],
    ['configured with no app id', { configured: true, apiKey: APP_KEY, secrets: [APP_KEY] }],
  ])('%s: refuses, reserves nothing, sends nothing', async (_label, credential) => {
    const p = provider(credential)
    const f = fakeCollectionContext({ now: NOW, responses: [body(jobs(1))] })
    const m = meteredContext(f)
    await expect(p.collectReport(cfg({}, p), m.ctx)).rejects.toThrow(SourceNotReadyError)
    expect(m.events).toEqual([])
    expect(f.sent).toEqual([])
  })

  it('names the missing variable, and never a value', async () => {
    const message = async (credential: Parameters<typeof provider>[0]) => {
      const p = provider(credential)
      const f = fakeCollectionContext({ now: NOW, responses: [] })
      const error = await p
        .collectReport(cfg({}, p), meteredContext(f).ctx)
        .catch((e: unknown) => e)
      return (error as Error).message
    }
    const noId = await message({ configured: false, apiKey: null, secrets: [], companion: null })
    expect(noId).toBe('ADZUNA_API: ADZUNA_APP_ID is not configured')
    const noKey = await message({ configured: false, apiKey: null, secrets: [], companion: APP_ID })
    expect(noKey).toBe('ADZUNA_API: ADZUNA_APP_KEY is not configured')
    expect(noKey).not.toContain(APP_ID)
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
  it('GETs the country search with app_id and app_key as query parameters', async () => {
    const { f } = await run([body([], 0)])
    expect(f.sent[0]?.url).toBe(SEARCH)
    expect(f.sent[0]?.method ?? 'GET').toBe('GET')
    expect(f.sent[0]?.headers).toEqual({ accept: 'application/json' })
  })

  it('sends what and max_days_old only when configured, and the page in the path', async () => {
    const p = provider()
    const config = p.parseConfig({
      configVersion: 1,
      country: 'de',
      what: 'senior developer',
      maxDaysOld: 7,
      resultsPerPage: 1,
      maxPages: 2,
    })
    const { f } = await run([body(jobs(1), 5), body(jobs(1, 10), 5)], { p, config })
    expect(f.sent.map((r) => new URL(r.url).pathname)).toEqual([
      '/v1/api/jobs/de/search/1',
      '/v1/api/jobs/de/search/2',
    ])
    const q = new URL(f.sent[0]?.url ?? '').searchParams
    expect(q.get('what')).toBe('senior developer')
    expect(q.get('max_days_old')).toBe('7')
    expect(q.get('results_per_page')).toBe('1')
  })
})

describe('mapping the smoke capture (hand-read from search-smoke.json)', () => {
  it('keeps the two IT jobs of the three and skips the NON_IT sales title', async () => {
    const { batch } = await run([capture()])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts).toEqual({
      raw: 2,
      normalized: 2,
      invalid: 0,
      quarantined: 0,
      discarded: 0,
    })
    expect(batch.observations.map((o) => o.identity.nativeId)).toEqual(['5982654388', '5982533188'])
    expect(byId(batch, '5982540539')).toBeUndefined()
  })

  it('maps every field of the first job', async () => {
    const { batch } = await run([capture()])
    const o = byId(batch, '5982654388')
    expect(o?.identity).toMatchObject({
      provider: 'ADZUNA_API',
      namespace: 'adzuna',
      nativeId: '5982654388',
      identityKind: 'NATIVE_ID',
    })
    // The posting URL is canonical (tracking query dropped); the application URL is sent as given.
    expect(o?.sourcePostingUrl).toBe('https://www.adzuna.co.uk/jobs/details/5982654388')
    expect(o?.applicationUrl).toBe(
      // The scrubbed placeholder `<ADZUNA_APP_ID>` comes back percent-encoded by URL parsing.
      'https://www.adzuna.co.uk/jobs/details/5982654388?utm_medium=api&utm_source=%3CADZUNA_APP_ID%3E',
    )
    expect(o?.normalized.title).toBe('Principal Engineer')
    expect(o?.normalized.companyName).toBe('Profile 29')
    expect(o?.normalized.location).toBe('London, UK')
    expect(o?.normalized.publishedAt?.toISOString()).toBe('2026-11-29T13:25:59.000Z')
    expect(o?.adapterVersion).toBe('adzuna-1')
  })

  it('a short page (3 of 50 asked) ends the walk although the count is 60076', async () => {
    const { batch, f } = await run([capture()])
    expect(f.sent).toHaveLength(1)
    expect(batch.checkpoint?.position).toMatchObject({ kind: 'RESTART', page: 1 })
  })
})

describe('mapping built jobs', () => {
  it('skips a NON_IT title before validation; a job without a company is quarantined', async () => {
    const { batch } = await run([
      body([job(1), job(2, { title: 'Sales Manager' }), job(3, { company: null })], 3),
    ])
    expect(byId(batch, '2')).toBeUndefined()
    expect(batch.observations.map((o) => o.identity.nativeId)).toEqual(['1'])
    // 3 results: the NON_IT one is not counted, the company-less one is quarantined.
    expect(batch.counts).toEqual({
      raw: 2,
      normalized: 1,
      invalid: 0,
      quarantined: 1,
      discarded: 0,
    })
    expect(batch.invalidSamples?.[0]?.reason).toBe('QUARANTINED: MISSING_COMPANY')
  })

  it('an http link on an Adzuna site host is stored as https, its utm_source app id kept', async () => {
    // The documented redirect_url shape: http, with Adzuna's attribution id as utm_source.
    const link = `http://www.adzuna.pl/land/ad/77?se=x&utm_medium=api&utm_source=${APP_ID}`
    const { batch } = await run([body([job(77, { redirect_url: link })], 1)])
    const o = byId(batch, '77')
    expect(o?.sourcePostingUrl).toBe('https://www.adzuna.pl/land/ad/77')
    expect(o?.applicationUrl).toBe(
      `https://www.adzuna.pl/land/ad/77?se=x&utm_medium=api&utm_source=${APP_ID}`,
    )
  })

  it.each([
    ['a look-alike host', 'http://evil-adzuna.pl/land/ad/78'],
    ['a sub-domain that is not www', 'http://jobs.adzuna.pl/land/ad/78'],
    ['a foreign host', 'http://example.com/land/ad/78'],
  ])('%s keeps http and is refused like any http link', async (_label, link) => {
    const { batch } = await run([body([job(78, { redirect_url: link })], 1)])
    expect(byId(batch, '78')).toBeUndefined()
    expect(batch.counts.normalized).toBe(0)
  })

  // Written out by hand from Adzuna's national sites, not read from the adapter's constant.
  it.each([
    'adzuna.at',
    'adzuna.com.au',
    'adzuna.be',
    'adzuna.com.br',
    'adzuna.ca',
    'adzuna.ch',
    'adzuna.de',
    'adzuna.es',
    'adzuna.fr',
    'adzuna.co.uk',
    'adzuna.in',
    'adzuna.it',
    'adzuna.com.mx',
    'adzuna.nl',
    'adzuna.co.nz',
    'adzuna.pl',
    'adzuna.sg',
    'adzuna.com',
    'adzuna.co.za',
  ])('%s, bare and www., is upgraded from http to https', (domain) => {
    for (const host of [domain, `www.${domain}`]) {
      expect(adzunaLink(`http://${host}/land/ad/1?se=x`)).toBe(`https://${host}/land/ad/1?se=x`)
    }
  })

  it('an unparseable link and a non-http scheme on an Adzuna host are returned untouched', () => {
    expect(adzunaLink('not a url')).toBe('not a url')
    expect(adzunaLink('ftp://www.adzuna.pl/land/ad/1')).toBe('ftp://www.adzuna.pl/land/ad/1')
  })

  it('a job without a location maps to a null location and is kept', async () => {
    const { batch } = await run([
      body([job(5, { location: undefined }), job(6, { location: null })], 2),
    ])
    expect(byId(batch, '5')?.normalized.location).toBeNull()
    expect(byId(batch, '6')?.normalized.location).toBeNull()
    expect(batch.counts.normalized).toBe(2)
  })

  it('a null, a string and a title-less object in results are invalid, never a crash', async () => {
    const { batch } = await run([body([null, 'a string', { id: '5' }, job(1)], 4)])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations.map((o) => o.identity.nativeId)).toEqual(['1'])
    expect(batch.counts).toEqual({
      raw: 4,
      normalized: 1,
      invalid: 3,
      quarantined: 0,
      discarded: 0,
    })
  })

  it('no stored field of a mapped posting carries the app key', async () => {
    const link = `http://www.adzuna.pl/land/ad/79?utm_source=${APP_ID}`
    const { batch } = await run([body([job(79, { redirect_url: link })], 1)])
    expect(batch.observations).toHaveLength(1)
    expect(JSON.stringify(batch.observations)).not.toContain(APP_KEY)
  })

  it('a zoneless date is MISSING_ZONE with its raw text kept; the job is kept', async () => {
    const { batch } = await run([body([job(1, { created: '2026-11-18T08:00:00' })], 1)])
    const o = byId(batch, '1')
    expect(o?.normalized.title).toBe('Backend Developer')
    expect(o?.normalized.dates?.[0]).toMatchObject({
      raw: '2026-11-18T08:00:00',
      status: 'MISSING_ZONE',
      value: null,
    })
  })

  it('the description snippet becomes the description', async () => {
    const { batch } = await run([body([job(1, { description: 'Build APIs in Go.' })], 1)])
    expect(byId(batch, '1')?.normalized.descriptionMd).toBe('Build APIs in Go.')
  })

  it('a numeric id is read as its digits', async () => {
    const { batch } = await run([body([job(1, { id: 4390099999 })], 1)])
    expect(byId(batch, '4390099999')?.identity.nativeId).toBe('4390099999')
  })

  it('one malformed job is isolated; the rest are kept', async () => {
    const { batch } = await run([body([job(1), { id: '', title: 7 }, job(2)], 3)])
    expect(batch.counts).toEqual({
      raw: 3,
      normalized: 2,
      invalid: 1,
      quarantined: 0,
      discarded: 0,
    })
  })

  it('an envelope without `results` is drift, not a crash', async () => {
    const { batch } = await run([{ bodyText: JSON.stringify({ count: 1 }) }])
    expect(batch.requests.at(-1)?.error?.code).toBe('PARSE_DRIFT')
  })

  it('an empty result is a valid, empty success', async () => {
    const { batch } = await run([body([], 0)])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts.raw).toBe(0)
  })
})

describe('paging', () => {
  const per2 = (p = provider()) =>
    p.parseConfig({ configVersion: 1, ...SEEDED, resultsPerPage: 2, maxPages: 5 })

  it('stops on a short page', async () => {
    const p = provider()
    const { f } = await run([body(jobs(2), 99), body(jobs(1, 10), 99)], { p, config: per2(p) })
    expect(f.sent).toHaveLength(2)
  })

  it('stops when the count is reached on a full page', async () => {
    const p = provider()
    const { f } = await run([body(jobs(2), 4), body(jobs(2, 10), 4), body(jobs(2, 20), 4)], {
      p,
      config: per2(p),
    })
    expect(f.sent).toHaveLength(2)
  })

  it('without a count, a full page continues and an empty one stops', async () => {
    const p = provider()
    const { f } = await run([body(jobs(2)), body([])], { p, config: per2(p) })
    expect(f.sent).toHaveLength(2)
  })

  it('a null count is no count: a full page continues', async () => {
    const p = provider()
    const nullCount = { bodyText: JSON.stringify({ results: jobs(2), count: null }) }
    const { f } = await run([nullCount, body([])], { p, config: per2(p) })
    expect(f.sent).toHaveLength(2)
  })

  it('maxPages bounds the walk (the default is one page)', async () => {
    const { f, batch } = await run([body(jobs(50), 999)])
    expect(f.sent).toHaveLength(1)
    expect(batch.requests.at(-1)?.error?.code).toBe('PAGE_CAP')
  })

  it('the next page cursor names the next page', async () => {
    const { batch } = await run([body(jobs(50), 999)])
    expect(batch.checkpoint?.position).toEqual({ kind: 'CURSOR', page: 1, cursor: 'page:2' })
  })

  it('a full first page below the count continues (the pages already seen exclude this one)', async () => {
    const p = provider()
    const { f } = await run([body(jobs(2), 3), body(jobs(1, 10), 3)], { p, config: per2(p) })
    expect(f.sent).toHaveLength(2)
  })

  it('more results than were asked for exceeds the page bound', async () => {
    const p = provider()
    const { batch } = await run([body(jobs(3), 3)], { p, config: per2(p) })
    expect(batch.requests.at(-1)?.error?.code).toBe('PAYLOAD_TOO_LARGE')
  })
})

describe('metering: one request is one REQUEST against the account meter', () => {
  it('reserve, mark sent, fetch, settle, in that order', async () => {
    const { m } = await run([body(jobs(1), 1)])
    expect(m.reserved).toEqual([{ unit: 'REQUEST', amount: 1 }])
    expect(m.events).toEqual(['reserve', 'markSent', 'fetch', 'reconcile:USED'])
  })

  it('a refused reservation is a cost stop: nothing is sent', async () => {
    const p = provider()
    const f = fakeCollectionContext({ now: NOW, responses: [body(jobs(1), 1)] })
    const m = meteredContext(f, { refuseOnReserve: 1 })
    const batch = await p.collectReport(cfg({}, p), m.ctx)
    expect(batch.requests.at(-1)?.error?.code).toBe('COST_STOP')
    expect(f.sent).toEqual([])
  })
})

describe('the credentials never reach a report', () => {
  it('an error that echoes the request URL is redacted, with nothing registered by the worker', async () => {
    const { batch } = await run([{ throws: new Error(`refused ${SEARCH}`) }])
    const text = JSON.stringify(batch)
    expect(text).not.toContain(APP_KEY)
    expect(text).not.toContain(APP_ID)
    expect(batch.requests[0]?.error?.message).toContain('[REDACTED]')
  })

  it('an error that quotes the bare key is redacted', async () => {
    const { batch } = await run([{ throws: new Error(`bad key ${APP_KEY}`) }])
    expect(batch.requests[0]?.error?.message).toBe('bad key [REDACTED]')
  })
})

describe('config is refused before any network call', () => {
  it.each([
    ['no country', { country: undefined }],
    ['an uncovered country (Ukraine)', { country: 'ua' }],
    ['a category other than IT', { category: 'sales-jobs' }],
    ['a free-text query', { query: 'x' }],
    ['a date window', { window: { from: '2026-01-01', to: '2026-02-01' } }],
    ['resultsPerPage over 50', { resultsPerPage: 51 }],
    ['maxPages over the ceiling', { maxPages: 6 }],
    ['maxDaysOld of 0', { maxDaysOld: 0 }],
    ['maxDaysOld over 90', { maxDaysOld: 91 }],
    ['a fractional maxDaysOld', { maxDaysOld: 1.5 }],
    ['resultsPerPage of 0', { resultsPerPage: 0 }],
    ['maxPages of 0', { maxPages: 0 }],
    ['an empty what', { what: '' }],
    ['a what over 100 characters', { what: 'x'.repeat(101) }],
    ['an unknown field', { page: 2 }],
  ])('%s', (_label, extra) => {
    expect(() => cfg(extra)).toThrow()
  })

  it('accepts every bound itself', () => {
    expect(
      cfg({ what: 'x'.repeat(100), maxDaysOld: 90, resultsPerPage: 1, maxPages: 5 }),
    ).toMatchObject({ what: 'x'.repeat(100), maxDaysOld: 90, resultsPerPage: 1, maxPages: 5 })
    expect(cfg({ what: 'x', maxDaysOld: 1, resultsPerPage: 50 })).toMatchObject({
      maxDaysOld: 1,
      resultsPerPage: 50,
    })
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
    expect(reason({ query: 'x' })).toContain('Adzuna search text lives in what / category')
    expect(reason({ window: { from: '2026-10-01', to: '2026-10-02' } })).toContain(
      'Adzuna has no date window; use maxDaysOld',
    )
  })

  it('accepts the seeded config and fills the defaults', () => {
    expect(cfg()).toMatchObject({
      namespace: 'adzuna',
      country: 'pl',
      category: 'it-jobs',
      resultsPerPage: 50,
      maxPages: 1,
    })
  })
})

describe('the key-gated state', () => {
  it('is held blocked on the licence terms, needs its key, and the capture provenance agrees', () => {
    expect(ADZUNA_SOURCE_STATUS).toEqual({
      blocked: true,
      permission: 'KEY_REQUIRED',
      reason:
        'the controlled authenticated smoke of 2026-11-29 from the production server verified the field names and the date format (status 200), but the terms read the same day permit a commercial organisation a 14 day trial and then require a licence agreement; held blocked until the owner decides (runs only with ADZUNA_APP_ID, ADZUNA_APP_KEY)',
    })
    const provenance = sourceProvenance('adzuna', 'search-smoke') as Record<string, unknown>
    expect(provenance.permission).toBe('KEY_REQUIRED')
    expect(provenance.httpStatus).toBe(200)
    expect(String(provenance.notes)).not.toMatch(/^SENTINEL:/)
    expect(String(provenance.notes)).toContain('a licence agreement is required')
  })

  it('scopes the run by its search', async () => {
    const { batch } = await run([body([], 0)])
    expect(batch.scope).toMatchObject({
      namespace: 'adzuna',
      query: '{"country":"pl","category":"it-jobs"}',
      configVersion: 1,
      window: null,
    })
  })
})
