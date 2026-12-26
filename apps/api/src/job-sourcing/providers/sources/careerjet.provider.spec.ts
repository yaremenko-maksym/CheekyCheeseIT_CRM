import { describe, expect, it } from 'vitest'
import { fakeCollectionContext, type FakeResponse } from '../../../test/fake-collection-context'
import { meteredContext } from '../../../test/quota-harness'
import { sourceFixtureText } from '../../../test/source-fixtures'
import { UnvalidatedConfigError } from '../reporting-provider'
import {
  CAREERJET_SOURCE_STATUS,
  careerjetBasicAuth,
  createCareerjetProvider,
} from './careerjet.provider'
import { SourceNotReadyError } from './quota-provider'

/**
 * Careerjet through its public provider. `__fixtures__/careerjet/query-smoke.json` is the trimmed
 * capture of 2026-12-26 (see its provenance); expected values are hand-read from it and written as
 * literals, never produced by running the mapper.
 *
 * THE KEY is an obviously fake string, and the IP is a documentation address (RFC 5737).
 */

const NOW = new Date('2026-12-26T13:00:00Z')
const KEY = 'fake0000careerjet0000key0000fake'
// base64 of "<KEY>:" and of "<KEY>", computed once with `Buffer.from(..).toString('base64')`.
const BASIC_OF_KEY_AND_COLON = 'ZmFrZTAwMDBjYXJlZXJqZXQwMDAwa2V5MDAwMGZha2U6'
const BASIC_OF_KEY_ONLY = 'ZmFrZTAwMDBjYXJlZXJqZXQwMDAwa2V5MDAwMGZha2U='
const IP = '192.0.2.17'
const READY = { configured: true, apiKey: KEY, secrets: [KEY, IP], companion: IP } as const
const SEEDED = { keywords: 'developer', localeCode: 'de_DE' }
const UA = 'CheekyCheeseIT-CRM/1.0 (job sourcing; +https://cheekycheese.tech)'

const provider = (
  credential: Parameters<typeof createCareerjetProvider>[0]['credential'] = READY,
) => createCareerjetProvider({ credential })
const cfg = (extra: Record<string, unknown> = {}, p = provider()) =>
  p.parseConfig({ configVersion: 1, ...SEEDED, ...extra })

const capture = (): FakeResponse => ({
  bodyText: sourceFixtureText('careerjet', 'query-smoke'),
})
const captured = () =>
  (JSON.parse(sourceFixtureText('careerjet', 'query-smoke')) as { jobs: Record<string, unknown>[] })
    .jobs
const job = (n: number, over: Record<string, unknown> = {}) => ({
  title: 'Backend Developer',
  company: 'Example',
  date: 'Wed,15 Nov 2025 19:13:43 GMT',
  description: 'Build things.',
  locations: 'Berlin',
  url: `https://jobviewtrack.com/v2/link-${n}`,
  ...over,
})
const jobs = (n: number, from = 1) => Array.from({ length: n }, (_, i) => job(from + i))
const body = (list: unknown[], pages?: number): FakeResponse => ({
  bodyText: JSON.stringify(
    pages === undefined ? { type: 'JOBS', jobs: list } : { type: 'JOBS', jobs: list, pages },
  ),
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
const byUrl = (b: Batch, url: string) => b.observations.find((o) => o.sourcePostingUrl === url)

describe('a missing credential is a readiness error before the network', () => {
  it.each([
    ['not configured', { configured: false, apiKey: null, secrets: [], companion: null }],
    ['the key without the IP', { configured: true, apiKey: KEY, secrets: [KEY] }],
    ['the IP without the key', { configured: false, apiKey: null, secrets: [], companion: IP }],
    ['an empty IP', { configured: true, apiKey: KEY, secrets: [KEY], companion: '' }],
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
    expect(await message({ configured: false, apiKey: null, secrets: [], companion: null })).toBe(
      'CAREERJET_API: CAREERJET_USER_IP is not configured',
    )
    const noKey = await message({ configured: false, apiKey: null, secrets: [], companion: IP })
    expect(noKey).toBe('CAREERJET_API: CAREERJET_AFFID is not configured')
    expect(noKey).not.toContain(IP)
  })

  it('an unvalidated config is still refused first', async () => {
    const f = fakeCollectionContext({ now: NOW, responses: [] })
    await expect(
      provider().collectReport({ configVersion: 1, ...SEEDED } as never, meteredContext(f).ctx),
    ).rejects.toThrow(UnvalidatedConfigError)
    expect(f.sent).toEqual([])
  })
})

describe('stored data', () => {
  it('no stored field of a mapped posting carries the key or the user IP', async () => {
    const { batch } = await run([capture()])
    expect(batch.observations.length).toBeGreaterThan(0)
    const stored = JSON.stringify(batch.observations)
    expect(stored).not.toContain(KEY)
    expect(stored).not.toContain(IP)
  })
})

describe('the request', () => {
  it('GETs v4/query with Basic auth: the key as the username, an empty password', async () => {
    const { f } = await run([body([], 0)])
    const sent = new URL(f.sent[0]?.url ?? '')
    expect(`${sent.origin}${sent.pathname}`).toBe('https://search.api.careerjet.net/v4/query')
    expect(f.sent[0]?.method ?? 'GET').toBe('GET')
    expect(f.sent[0]?.headers).toEqual({
      accept: 'application/json',
      authorization: `Basic ${BASIC_OF_KEY_AND_COLON}`,
      // the v4 docs require a Referer: the CRM's own origin, never a browser spoof
      referer: 'https://app.cheekycheese.tech/',
    })
    expect(careerjetBasicAuth(KEY)).toBe(`Basic ${BASIC_OF_KEY_AND_COLON}`)
    expect(BASIC_OF_KEY_AND_COLON).not.toBe(BASIC_OF_KEY_ONLY)
  })

  it("sends the server's own user_ip and user agent, never a browser string", async () => {
    const { f } = await run([body([], 0)])
    const q = new URL(f.sent[0]?.url ?? '').searchParams
    expect(q.get('user_ip')).toBe(IP)
    expect(q.get('user_agent')).toBe(UA)
    expect(q.get('user_agent')).not.toMatch(/Mozilla|Chrome|Safari/)
  })

  it('sends the search, the locale, the page and its size; location only when configured', async () => {
    const { f } = await run([body([], 0)])
    const q = new URL(f.sent[0]?.url ?? '').searchParams
    expect([...q.keys()]).toEqual([
      'keywords',
      'locale_code',
      'sort',
      'page',
      'page_size',
      'user_ip',
      'user_agent',
    ])
    expect(q.get('keywords')).toBe('developer')
    expect(q.get('locale_code')).toBe('de_DE')
    expect(q.get('sort')).toBe('date')
    expect(q.get('page')).toBe('1')
    expect(q.get('page_size')).toBe('100')
    const p = provider()
    const at = await run([body([], 0)], { p, config: cfg({ location: 'Berlin' }, p) })
    expect(new URL(at.f.sent[0]?.url ?? '').searchParams.get('location')).toBe('Berlin')
  })
})

describe('mapping the capture (hand-read from query-smoke.json)', () => {
  const FIRST = 'https://jobviewtrack.com/v2/CAREERJET_TRACKING_REDACTED_1'

  it('maps every field of the first job', async () => {
    const { batch } = await run([capture()])
    expect(batch.counts).toMatchObject({ raw: 3, normalized: 3, invalid: 0 })
    const o = byUrl(batch, FIRST)
    expect(o?.identity).toMatchObject({ provider: 'CAREERJET_API', namespace: 'careerjet' })
    expect(o?.identity.nativeId).toMatch(/^[0-9a-f]{64}$/)
    // The link is stored as the posting url only: `applicationUrl` is hashed, the token is not stable.
    expect(o?.applicationUrl).toBeNull()
    expect(o?.normalized.title).toBe('Senior Software Developer')
    expect(o?.normalized.companyName).toBe('ROI Automotive')
    expect(o?.normalized.location).toBe('United Kingdom')
    expect(o?.normalized.publishedAt?.toISOString()).toBe('2026-12-25T07:46:45.000Z')
    expect(o?.normalized.descriptionMd).toContain('**TypeScript**')
    expect(o?.normalized.descriptionMd).not.toContain('<b>')
    expect(o?.adapterVersion).toBe('careerjet-2')
  })

  it('skips a NON_IT title (a captured record retitled as sales) before validation', async () => {
    const [first, second] = captured()
    const { batch } = await run([body([first, { ...second, title: 'Sales Manager' }], 1)])
    expect(batch.observations.map((o) => o.normalized.title)).toEqual(['Senior Software Developer'])
    expect(batch.counts.raw).toBe(1)
  })

  it("reads the documentation's date form too (no space after the comma)", async () => {
    const [first] = captured()
    const { batch } = await run([body([{ ...first, date: 'Fri,25 Dec 2026 07:46:45 GMT' }], 1)])
    expect(batch.observations[0]?.normalized.publishedAt?.toISOString()).toBe(
      '2026-12-25T07:46:45.000Z',
    )
  })

  it('a date without a zone is MISSING_ZONE with its raw text kept', async () => {
    const { batch } = await run([body([job(1, { date: 'Wed,15 Nov 2025 19:13:43' })], 1)])
    expect(batch.observations[0]?.normalized.dates?.[0]).toMatchObject({
      raw: 'Wed,15 Nov 2025 19:13:43',
      status: 'MISSING_ZONE',
      value: null,
    })
  })

  it('a null, a string and a title-less object in jobs are invalid, never a crash', async () => {
    const { batch } = await run([body([null, 'a string', { company: 'A' }, job(1)], 1)])
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.counts).toEqual({
      raw: 4,
      normalized: 1,
      invalid: 3,
      quarantined: 0,
      discarded: 0,
    })
  })

  it('one malformed job is isolated; the rest are kept', async () => {
    const { batch } = await run([body([job(1), { title: 7 }, job(2)], 1)])
    expect(batch.counts).toEqual({
      raw: 3,
      normalized: 2,
      invalid: 1,
      quarantined: 0,
      discarded: 0,
    })
  })

  it('a LOCATIONS answer (an ambiguous location) is drift, not an empty success', async () => {
    const { batch } = await run([
      { bodyText: JSON.stringify({ type: 'LOCATIONS', locations: [] }) },
    ])
    expect(batch.requests.at(-1)?.error?.code).toBe('PARSE_DRIFT')
  })

  it('an envelope without `jobs` is drift', async () => {
    const { batch } = await run([{ bodyText: JSON.stringify({ type: 'JOBS', hits: 1 }) }])
    expect(batch.requests.at(-1)?.error?.code).toBe('PARSE_DRIFT')
  })
})

describe('identity: the url token is probably issued per search, so it is not the identity', () => {
  const keys = async (list: unknown[]) => {
    const { batch } = await run([body(list, 1)])
    return batch.observations.map((o) => o.identity.identityKey)
  }
  it('the same posting under two urls is one identity', async () => {
    const [a, b] = await keys([job(1), job(1, { url: 'https://jobviewtrack.com/v2/other' })])
    expect(a).toBeDefined()
    expect(b).toBe(a)
  })

  it('the same posting under two urls has one content hash: a new link is not a new revision', async () => {
    const other = 'https://jobviewtrack.com/v2/other'
    const { batch } = await run([body([job(1), job(1, { url: other })], 1)])
    const [a, b] = batch.observations
    expect(a?.contentHash).toBeDefined()
    expect(b?.contentHash).toBe(a?.contentHash)
    expect(b?.sourcePostingUrl).toBe(other)
  })

  it('a null field and an empty one give the same id', async () => {
    const [a, b] = await keys([job(1, { locations: null }), job(1, { locations: '' })])
    expect(a).toBeDefined()
    expect(b).toBe(a)
  })

  it('two company-less postings stay two listed identities, not one id of an empty company', async () => {
    const list = [1, 2].map((n) => job(n, { company: '', locations: null }))
    const { batch } = await run([body(list, 1)])
    expect(batch.counts.quarantined).toBe(2)
    expect(new Set(batch.present?.quarantined).size).toBe(2)
  })

  it('case, spacing and the description fragment do not change it', async () => {
    const [a, b] = await keys([
      job(1),
      job(1, {
        title: '  BACKEND   developer ',
        company: 'EXAMPLE',
        description: 'another fragment',
      }),
    ])
    expect(b).toBe(a)
  })

  it.each([
    ['title', 'Frontend Developer'],
    ['company', 'Another'],
    ['locations', 'Hamburg'],
  ])('a different %s is another posting', async (field, value) => {
    const [a, b] = await keys([job(1), job(1, { [field]: value })])
    expect(a).toBeDefined()
    expect(b).not.toBe(a)
  })

  it.each([
    ['a later date', 'Sat, 26 Dec 2026 07:46:45 GMT'],
    ["the documentation's form of the same date", 'Fri,25 Dec 2026 07:46:45 GMT'],
    ['no date', null],
  ])('the date is not part of the id: %s keeps it', async (_label, date) => {
    const [a, b] = await keys([job(1, { date: 'Fri, 25 Dec 2026 07:46:45 GMT' }), job(1, { date })])
    expect(a).toBeDefined()
    expect(b).toBe(a)
  })

  it.each([
    ['an empty company', { company: '' }],
    ['a blank company and no date', { company: '  ', date: null }],
  ])('%s: no id is claimed and the posting is quarantined', async (_label, over) => {
    const { batch } = await run([body([job(1, over), job(2)], 1)])
    expect(batch.observations.map((o) => o.sourcePostingUrl)).toEqual([job(2).url])
    expect(batch.counts).toMatchObject({ raw: 2, normalized: 1, quarantined: 1, invalid: 0 })
    expect(batch.invalidSamples[0]?.reason).toBe('QUARANTINED: MISSING_COMPANY')
  })

  // sha256 of '["backend developer","example","berlin"]', computed with `shasum -a 256`.
  it('pins the id of a fixed posting', async () => {
    const { batch } = await run([body([job(1)], 1)])
    expect(batch.observations[0]?.identity.nativeId).toBe(
      'e7e9a57c58e53f4b7713e0c3a33d574022b90e5dd27875c0244597f77dff742f',
    )
  })

  it('one posting listed twice on a page keeps both observations, in page order', async () => {
    const [first, second] = [job(1), job(2)]
    const { batch } = await run([body([first, second], 1)])
    expect(batch.observations.map((o) => o.sourcePostingUrl)).toEqual([first.url, second.url])
    expect(new Set(batch.observations.map((o) => o.identity.identityKey)).size).toBe(1)
    expect(batch.outcome).toBe('SUCCEEDED')
  })
})

describe('paging', () => {
  const walk = (p = provider(), extra: Record<string, unknown> = {}) =>
    p.parseConfig({ configVersion: 1, ...SEEDED, maxPages: 10, ...extra })
  const asked = (f: Awaited<ReturnType<typeof run>>['f']) =>
    f.sent.map((r) => new URL(r.url).searchParams.get('page'))
  const fullPages = (n: number, pages?: number) =>
    Array.from({ length: n }, (_, i) => body(jobs(20, i * 20 + 1), pages))
  const ALL_TEN = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']

  it('a page shorter than pageSize continues: the capture got 20 for page_size=5', async () => {
    const p = provider()
    const { f, batch } = await run([body(jobs(20), 2), body(jobs(20, 21), 2)], {
      p,
      config: walk(p),
    })
    expect(asked(f)).toEqual(['1', '2'])
    expect(batch.observations).toHaveLength(40)
  })

  it.each([
    ['the reported last page', [body(jobs(20), 2), body(jobs(3, 21), 2)]],
    ['an empty page, with a page count', [body(jobs(20), 9), body([], 9)]],
    ['an empty page, without a page count', [body(jobs(20)), body([])]],
  ])('%s ends the walk as the whole answer', async (_label, responses) => {
    const p = provider()
    const { f, batch } = await run(responses, { p, config: walk(p) })
    expect(asked(f)).toEqual(['1', '2'])
    expect(batch.requests.map((r) => r.error)).toEqual([null, null])
    expect(batch.coverage).toBe('WINDOW')
  })

  it('page 10 as the reported last page is the whole answer, not a cap', async () => {
    const p = provider()
    const { f, batch } = await run(fullPages(10, 10), { p, config: walk(p) })
    expect(asked(f)).toEqual(ALL_TEN)
    expect(batch.coverage).toBe('WINDOW')
  })

  it('a null page count is no count: the walk continues', async () => {
    const p = provider()
    const nullPages = { bodyText: JSON.stringify({ type: 'JOBS', jobs: jobs(20), pages: null }) }
    const { f } = await run([nullPages, body([])], { p, config: walk(p) })
    expect(asked(f)).toEqual(['1', '2'])
  })

  it.each([
    ['with 44 pages reported', 44],
    ['without a page count', undefined],
  ])('stops at the documented page 10 as PAGE_CAP, PARTIAL, %s', async (_label, pages) => {
    const p = provider()
    const { f, batch } = await run(fullPages(10, pages), { p, config: walk(p) })
    expect(asked(f)).toEqual(ALL_TEN)
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.requests.at(-1)?.error?.code).toBe('PAGE_CAP')
    expect(batch.coverage).toBe('PARTIAL')
  })

  it('every run starts at page 1: no cursor is left behind', async () => {
    const p = provider()
    let stored = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const f = fakeCollectionContext({ now: NOW, responses: fullPages(10, 44), stored })
      await p.collectReport(walk(p), meteredContext(f).ctx)
      expect(asked(f)).toEqual(ALL_TEN)
      stored = f.saved.at(-1) ?? null
      expect(stored?.position.kind).toBe('RESTART')
    }
  })

  it('maxPages bounds the walk (the default is one page)', async () => {
    const { f, batch } = await run([body(jobs(20), 44)])
    expect(f.sent).toHaveLength(1)
    expect(batch.requests.at(-1)?.error?.code).toBe('PAGE_CAP')
    expect(batch.checkpoint?.position).toEqual({ kind: 'RESTART', page: 1 })
  })

  it('a smaller pageSize still accepts the 20 the API sends', async () => {
    const p = provider()
    const { batch } = await run([body(jobs(20), 1)], { p, config: walk(p, { pageSize: 5 }) })
    expect(batch.outcome).toBe('SUCCEEDED')
    expect(batch.observations).toHaveLength(20)
  })

  it('accepts 100 jobs and refuses 101', async () => {
    const full = await run([body(jobs(100), 1)])
    expect(full.batch.observations).toHaveLength(100)
    const over = await run([body(jobs(101), 1)])
    expect(over.batch.requests.at(-1)?.error?.code).toBe('PAYLOAD_TOO_LARGE')
  })
})

describe('metering: one request is one REQUEST against the account meter', () => {
  it('reserve, mark sent, fetch, settle, in that order', async () => {
    const { m } = await run([body(jobs(1), 1)])
    expect(m.reserved).toEqual([{ unit: 'REQUEST', amount: 1 }])
    expect(m.events).toEqual(['reserve', 'markSent', 'fetch', 'reconcile:USED'])
  })
})

describe('the key never reaches a report', () => {
  it('an error that echoes the Basic header is redacted, with nothing registered by the worker', async () => {
    const { batch } = await run([
      { throws: new Error(`refused: authorization: Basic ${BASIC_OF_KEY_AND_COLON} end`) },
    ])
    expect(batch.requests[0]?.error?.message).toBe('refused: authorization: Basic [REDACTED] end')
    expect(JSON.stringify(batch)).not.toContain(KEY)
  })

  it('an error that quotes the user IP is redacted', async () => {
    const { batch } = await run([{ throws: new Error(`blocked address ${IP}`) }])
    expect(batch.requests[0]?.error?.message).toBe('blocked address [REDACTED]')
    expect(JSON.stringify(batch)).not.toContain(IP)
  })

  it('an error that quotes `key:` (the username form) is redacted whole', async () => {
    const { batch } = await run([{ throws: new Error(`user ${KEY}: rejected`) }])
    expect(batch.requests[0]?.error?.message).toBe('user [REDACTED] rejected')
  })
})

describe('config is refused before any network call', () => {
  it.each([
    ['no keywords', { keywords: undefined }],
    ['no locale', { localeCode: undefined }],
    ['a malformed locale', { localeCode: 'de-DE' }],
    ['a locale with a leading extra', { localeCode: 'xde_DE' }],
    ['a locale with a trailing extra', { localeCode: 'de_DEx' }],
    ['a one-letter language', { localeCode: 'd_DE' }],
    ['a one-letter country', { localeCode: 'de_D' }],
    ['a lower-case country', { localeCode: 'de_de' }],
    ['an upper-case language', { localeCode: 'DE_DE' }],
    ['a free-text query', { query: 'x' }],
    ['a date window', { window: { from: '2026-01-01', to: '2026-02-01' } }],
    ['pageSize over 100', { pageSize: 101 }],
    ['pageSize of 0', { pageSize: 0 }],
    ['maxPages over the ceiling', { maxPages: 11 }],
    ['maxPages of 0', { maxPages: 0 }],
    ['empty keywords', { keywords: '' }],
    ['keywords over 100 characters', { keywords: 'x'.repeat(101) }],
    ['an empty location', { location: '' }],
    ['a location over 100 characters', { location: 'x'.repeat(101) }],
    ['an unknown field', { affid: 'x' }],
  ])('%s', (_label, extra) => {
    expect(() => cfg(extra)).toThrow()
  })

  it('accepts every bound itself', () => {
    const long = 'x'.repeat(100)
    expect(cfg({ keywords: long, location: long, pageSize: 1, maxPages: 5 })).toMatchObject({
      keywords: long,
      location: long,
      pageSize: 1,
      maxPages: 5,
    })
    expect(cfg({ keywords: 'x', location: 'y', localeCode: 'en_GB' })).toMatchObject({
      keywords: 'x',
      location: 'y',
      localeCode: 'en_GB',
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
    expect(reason({ query: 'x' })).toContain('Careerjet search text lives in keywords / location')
    expect(reason({ window: { from: '2026-10-01', to: '2026-10-02' } })).toContain(
      'Careerjet has no date window',
    )
  })

  it('accepts the seeded config and fills the defaults', () => {
    expect(cfg()).toMatchObject({
      namespace: 'careerjet',
      keywords: 'developer',
      localeCode: 'de_DE',
      pageSize: 100,
      maxPages: 1,
    })
  })
})

describe('the key-gated state', () => {
  it('is not blocked, needs its key, and says what was observed', () => {
    expect(CAREERJET_SOURCE_STATUS).toEqual({
      blocked: false,
      permission: 'KEY_REQUIRED',
      reason:
        'runs only with the Careerjet publisher key and the server egress IP (CAREERJET_AFFID, CAREERJET_USER_IP); the payload was observed in one authenticated capture from the production server on 2026-12-26 (locale en_GB only; de_DE and pl_PL were not observed)',
    })
  })

  it('scopes the run by its search', async () => {
    const { batch } = await run([body([], 0)])
    expect(batch.scope).toMatchObject({
      namespace: 'careerjet',
      query: '{"keywords":"developer","localeCode":"de_DE"}',
      window: null,
    })
  })
})
