import type { DecisionAnswer, DecisionPort, DecisionRequest } from '@crm/inference'
import { Logger } from '@nestjs/common'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourcePayloadTooLargeError,
  SourceRateLimitedError,
} from '../../http/source-errors'
import type { RobotsCheck } from '../../structuring/robots-policy'
import type {
  HtmlStructurer,
  StructuredRecord,
  StructurerOutcome,
} from '../../structuring/html-structurer.port'
import { baseSourceConfigSchema, type PageTarget } from '../api-json.provider'
import type {
  CollectionContext,
  FetchedText,
  FetchRequest,
  ReservationResolution,
  ValidatedCheckpoint,
} from '../reporting-provider'
import {
  type EnrichmentStatePort,
  type HtmlDetailFields,
  type HtmlDiscoveryStrategy,
  InMemoryEnrichmentState,
  InMemoryHostGate,
} from './html-ports'
import { HtmlProvider, type HtmlLimits, type HtmlProviderDeps } from './html-provider'

/*
 * Seams: a fake `fetchText` routed by URL, a fake robots port, a JSON "page" strategy (the base
 * never parses markup itself — the strategy is a port), a fake structurer, in-memory state, and an
 * injectable clock on the host gate. No network, no model, no key.
 */

const BASE = 'https://jobs.example'
const NOW = new Date('2026-11-01T10:00:00Z')

type Cfg = { namespace: string; configVersion: number; query: string | null; window: null }

class TestHtmlProvider extends HtmlProvider<Cfg> {
  readonly type = 'THEHUB_HTML' as const
  readonly adapterVersion = 'thehub-test-1'
  protected readonly configSchema = baseSourceConfigSchema as never
  constructor(
    deps: HtmlProviderDeps,
    readonly parserVersion = 'p1',
    private readonly listingUrl: (at: PageTarget) => string = (at) =>
      `${BASE}/list?page=${at.page}${at.cursor === null ? '' : `&after=${at.cursor}`}`,
  ) {
    super(deps)
  }
  protected baseUrl(): string {
    return BASE
  }
  protected approvedHosts(): readonly string[] {
    return ['jobs.example', 'Tenant.Example']
  }
  protected listingRequest(_config: Cfg, at: PageTarget): FetchRequest {
    return { url: this.listingUrl(at) }
  }
}

/** A listing body: JSON standing in for markup, read by the JSON strategy below. */
const listing = (items: unknown[], nextCursor: string | null = null) =>
  JSON.stringify({ items, nextCursor })
const item = (id: string, postingUrl = `/jobs/${id}`, extra: Record<string, unknown> = {}) => ({
  id,
  postingUrl,
  title: `Engineer ${id}`,
  companyName: 'Acme',
  ...extra,
})
const detail = (fields: HtmlDetailFields) => JSON.stringify(fields)

const jsonStrategy: HtmlDiscoveryStrategy = {
  parseListing: (html) => (html.startsWith('{') ? (JSON.parse(html) as never) : null),
  parseDetail: (html) => JSON.parse(html) as HtmlDetailFields,
}

const allowed = (crawlDelaySeconds: number | null = null): RobotsCheck => ({
  verdict: 'ALLOWED',
  reason: null,
  crawlDelaySeconds,
  aiInput: 'yes',
})

interface Reply {
  status?: number
  bodyText?: string
  etag?: string | null
  conditional?: true
  throws?: unknown
}

function world(opts: {
  routes: Record<string, Reply>
  robots?: (url: string) => RobotsCheck
  now?: Date
  policyVersion?: number
  reserveNullAfter?: number
  markSentThrows?: boolean
  deadline?: Date
  stored?: ValidatedCheckpoint | null
}) {
  const sent: string[] = []
  const robotsChecked: string[] = []
  const reserved: number[] = []
  const units: string[] = []
  const reconciled: ReservationResolution[] = []
  const saved: ValidatedCheckpoint[] = []
  let marked = 0
  const ctx: CollectionContext = {
    run: { sourceId: 's', cycleId: 'c', attemptId: 'a', fencingEpoch: 1 },
    policyVersion: opts.policyVersion ?? 1,
    signal: new AbortController().signal,
    deadline: opts.deadline ?? new Date('2030-01-01T00:00:00Z'),
    now: () => opts.now ?? NOW,
    secrets: [],
    async fetchText(request: FetchRequest): Promise<FetchedText> {
      sent.push(request.url)
      const reply = opts.routes[request.url]
      if (reply === undefined) throw new Error(`unrouted ${request.url}`)
      if (reply.throws !== undefined) throw reply.throws
      return {
        status: reply.status ?? 200,
        bodyText: reply.bodyText ?? '',
        headers: {},
        etag: reply.etag ?? null,
        ...(reply.conditional ? { conditional: true as const } : {}),
      }
    },
    meter: {
      async reserve(unit, amount) {
        if (opts.reserveNullAfter !== undefined && reserved.length >= opts.reserveNullAfter) {
          return null
        }
        reserved.push(amount)
        units.push(unit)
        return { id: `r${reserved.length}`, unit, amount }
      },
      async markSent() {
        if (opts.markSentThrows) throw new Error('meter down')
        marked += 1
      },
      async reconcile(_r, resolution) {
        reconciled.push(resolution)
      },
    },
    checkpoints: {
      async load() {
        return opts.stored ?? null
      },
      async savePage({ checkpoint }) {
        saved.push(checkpoint)
      },
    },
    cache: {
      async get() {
        return null
      },
      async put() {},
    },
  }
  const robots = {
    check: vi.fn(async (url: string) => {
      robotsChecked.push(url)
      return (opts.robots ?? (() => allowed()))(url)
    }),
  }
  return {
    ctx,
    sent,
    robots,
    robotsChecked,
    reserved,
    units,
    reconciled,
    saved,
    get marked() {
      return marked
    },
  }
}

function provider(
  w: ReturnType<typeof world>,
  extra: Partial<HtmlProviderDeps> & {
    limits?: Partial<HtmlLimits>
    parserVersion?: string
    listingUrl?: (at: PageTarget) => string
  } = {},
) {
  const acquired: { origin: string; gap: number }[] = []
  const enrichment: EnrichmentStatePort = extra.enrichment ?? new InMemoryEnrichmentState()
  const p = new TestHtmlProvider(
    {
      robots: w.robots,
      hostGate: extra.hostGate ?? {
        async acquire(origin, gap) {
          acquired.push({ origin, gap })
        },
      },
      enrichment,
      strategy: extra.strategy ?? jsonStrategy,
      ...(extra.model ? { model: extra.model } : {}),
      ...(extra.limits ? { limits: extra.limits } : {}),
    },
    extra.parserVersion,
    extra.listingUrl,
  )
  return { p, acquired, enrichment }
}

const config = (query: string | null = null) =>
  new TestHtmlProvider({} as HtmlProviderDeps).parseConfig({
    namespace: 'board',
    configVersion: 1,
    query,
  })

/** The stable error code enrichment state recorded for an item. */
const errorOf = async (state: EnrichmentStatePort, id: string) =>
  (await state.get(JSON.stringify(['THEHUB_HTML', 'board', id])))?.error

const page1 = `${BASE}/list?page=1`
const detailUrl = (id: string) => `${BASE}/jobs/${id}`

// ---------------------------------------------------------------------------
// AC1 — discovery / detail separation and truncation
// ---------------------------------------------------------------------------

describe('AC1 discovery and detail are separate stages', () => {
  it('fetches the listing first, then only the due detail pages', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a'), item('b')]) },
        [detailUrl('a')]: { bodyText: detail({ description: 'A' }) },
        [detailUrl('b')]: { bodyText: detail({ description: 'B' }) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('a'), detailUrl('b')])
    expect(r.batch.outcome).toBe('SUCCEEDED')
    expect(r.batch.observations.map((o) => o.identity.nativeId)).toEqual(['a', 'b'])
    expect(r.discovery).toMatchObject({
      method: 'HTML_LISTING',
      status: 'COMPLETE',
      items: 2,
      stop: null,
      stops: {},
      policyReason: null,
    })
    expect(r.discovery.scope).toEqual({
      namespace: 'board',
      query: null,
      configVersion: 1,
      window: null,
    })
    expect(r.detail).toMatchObject({ method: 'HTML_DETAIL', status: 'COMPLETE', fetched: 2 })
    expect(r.enrichments).toEqual([
      {
        id: 'a',
        fields: { description: 'A' },
        methods: { description: 'DETAIL_HTML' },
        evidence: [],
      },
      {
        id: 'b',
        fields: { description: 'B' },
        methods: { description: 'DETAIL_HTML' },
        evidence: [],
      },
    ])
  })

  it('collectReport returns the discovery batch', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a', 'https://elsewhere.example/a')]) },
      },
    })
    const { p } = provider(w)
    const batch = await p.collectReport(config(), w.ctx)
    expect(batch.observations).toHaveLength(1)
    expect(w.sent).toEqual([page1])
  })

  it('refuses a config parseConfig never validated', async () => {
    const w = world({ routes: {} })
    const { p } = provider(w)
    await expect(
      p.collectHtml(
        { namespace: 'b', configVersion: 1, query: null, window: null } as never,
        w.ctx,
      ),
    ).rejects.toThrow(/never validated/)
    expect(w.sent).toEqual([])
  })

  it('a page cap is a counted stop: discovery PARTIAL, nothing past the cap fetched', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a')], 'c2') },
        [`${BASE}/list?page=2&after=c2`]: { bodyText: listing([item('b')], 'c3') },
      },
    })
    const { p } = provider(w, { limits: { maxPages: 2 } })
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent.filter((u) => u.includes('/list'))).toHaveLength(2)
    expect(r.discovery).toMatchObject({ status: 'PARTIAL', stop: 'PAGE_CAP', items: 2 })
    expect(r.discovery.stops).toEqual({ PAGE_CAP: 1 })
    expect(r.batch.coverage).toBe('PARTIAL')
  })

  // CR-M-4 (backlog 470): the batch was WINDOW under AC1; a capped search claims nothing now.
  it('a SEARCH scope that hits the cap is PARTIAL on the batch and in discovery', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a')], 'c2') },
      },
    })
    const { p } = provider(w, { limits: { maxPages: 1 } })
    const r = await p.collectHtml(config('rust'), w.ctx)
    expect(r.batch.coverage).toBe('PARTIAL')
    expect(r.discovery.status).toBe('PARTIAL')
    expect(r.discovery.scope.query).toBe('rust')
  })

  it('a page over the item cap after a kept page is PARTIAL, and the kept page stands', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a')], 'c2') },
        [`${BASE}/list?page=2&after=c2`]: { bodyText: listing([item('b'), item('c'), item('d')]) },
        [detailUrl('a')]: { bodyText: detail({ description: 'A' }) },
      },
    })
    const { p } = provider(w, { limits: { maxItemsPerPage: 2 } })
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.batch.outcome).toBe('PARTIAL')
    expect(r.discovery).toMatchObject({ status: 'PARTIAL', stop: 'PAYLOAD_TOO_LARGE', items: 1 })
    expect(r.detail.fetched).toBe(1)
  })

  it('a listing body over the byte cap is refused before parsing (PAYLOAD_TOO_LARGE)', async () => {
    const parseListing = vi.fn(jsonStrategy.parseListing)
    const w = world({ routes: { [page1]: { bodyText: listing([item('a')]) } } })
    const { p } = provider(w, {
      limits: { maxListingBytes: 10 },
      strategy: { ...jsonStrategy, parseListing },
    })
    const r = await p.collectHtml(config(), w.ctx)
    expect(parseListing).not.toHaveBeenCalled()
    expect(r.discovery).toMatchObject({ status: 'FAILED', stop: 'PAYLOAD_TOO_LARGE', items: 0 })
    expect(r.batch.requests[0]?.error?.message).toBe('listing page over the byte cap')
    expect(r.detail.status).toBe('SKIPPED')
  })

  it('accepts a listing body exactly at the byte cap', async () => {
    const body = listing([item('a', 'https://elsewhere.example/a')])
    const w = world({ routes: { [page1]: { bodyText: body } } })
    const { p } = provider(w, { limits: { maxListingBytes: Buffer.byteLength(body) } })
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.discovery.status).toBe('COMPLETE')
  })

  it('a body that is not a listing (null or a throwing strategy) is PARSE_DRIFT', async () => {
    for (const parseListing of [
      () => null,
      () => {
        throw new Error('boom')
      },
    ]) {
      const w = world({ routes: { [page1]: { bodyText: '<html>captcha</html>' } } })
      const { p } = provider(w, { strategy: { ...jsonStrategy, parseListing } })
      const r = await p.collectHtml(config(), w.ctx)
      expect(r.discovery).toMatchObject({ status: 'FAILED', stop: 'PARSE_DRIFT' })
      expect(r.batch.requests[0]?.error?.message).toBe('not a listing page')
    }
  })
})

// ---------------------------------------------------------------------------
// AC2 — pagination and cursor loops
// ---------------------------------------------------------------------------

describe('AC2 pagination stops on loops with a counted reason', () => {
  it('a repeated cursor stops as CURSOR_CYCLE', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a')], 'x') },
        [`${BASE}/list?page=2&after=x`]: { bodyText: listing([item('b')], 'x') },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.discovery).toMatchObject({
      status: 'PARTIAL',
      stop: 'CURSOR_CYCLE',
      duplicatePages: 0,
    })
    expect(r.discovery.stops).toEqual({ CURSOR_CYCLE: 1 })
    expect(w.sent.filter((u) => u.includes('/list'))).toHaveLength(2)
  })

  it('a page repeating an earlier page under a new cursor is a counted duplicate', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a'), item('b')], 'c2') },
        [`${BASE}/list?page=2&after=c2`]: { bodyText: listing([item('a'), item('b')], 'c3') },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.discovery).toMatchObject({
      status: 'PARTIAL',
      stop: 'CURSOR_CYCLE',
      duplicatePages: 1,
      items: 2,
    })
    expect(r.batch.requests[1]?.error?.message).toBe('listing page repeats an earlier page')
    expect(w.sent.filter((u) => u.includes('/list'))).toHaveLength(2)
  })

  it('two empty pages are not a duplicate', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([], 'c2') },
        [`${BASE}/list?page=2&after=c2`]: { bodyText: listing([]) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.discovery).toMatchObject({ status: 'COMPLETE', duplicatePages: 0, items: 0 })
    expect(r.detail.status).toBe('SKIPPED')
  })

  it('two pages of id-less items are not a duplicate: only string ids identify an item', async () => {
    const page2 = `${BASE}/list?page=2&after=c2`
    const w = world({
      routes: {
        [page1]: { bodyText: listing([{ postingUrl: '/x' }, { id: 7 }], 'c2') },
        [page2]: { bodyText: listing([{ postingUrl: '/y' }, { id: 7 }]) },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, page2])
    expect(r.discovery.duplicatePages).toBe(0)
    expect(r.discovery.stops).not.toHaveProperty('CURSOR_CYCLE')
  })

  it('pages with different items continue to the end', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a')], 'c2') },
        [`${BASE}/list?page=2&after=c2`]: { bodyText: listing([item('b')]) },
        [detailUrl('a')]: { bodyText: detail({}) },
        [detailUrl('b')]: { bodyText: detail({}) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.discovery).toMatchObject({ status: 'COMPLETE', items: 2, duplicatePages: 0 })
    expect(r.batch.coverage).toBe('FULL_INVENTORY')
  })

  it('resumes the listing from a stored checkpoint without refetching earlier pages', async () => {
    const stored: ValidatedCheckpoint = {
      position: { kind: 'CURSOR', page: 1, cursor: 'c2' },
      configVersion: 1,
      policyVersion: 1,
      adapterVersion: 'thehub-test-1',
      completedAt: new Date('2026-11-01T09:00:00Z'),
    } as ValidatedCheckpoint
    const w = world({
      stored,
      routes: {
        [page1]: { bodyText: listing([item('a')], 'c2') },
        [`${BASE}/list?page=2&after=c2`]: { bodyText: listing([item('b')]) },
        [detailUrl('b')]: { bodyText: detail({}) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([`${BASE}/list?page=2&after=c2`, detailUrl('b')])
    expect(r.batch.observations.map((o) => o.identity.nativeId)).toEqual(['b'])
    // A resumed attempt never saw the pages before it: no stop, yet discovery is PARTIAL.
    expect(r.discovery).toMatchObject({ status: 'PARTIAL', stop: null })
  })

  it('an aborted listing is a FAILED discovery', async () => {
    const controller = new AbortController()
    controller.abort()
    const w = world({ routes: twoItems() })
    w.ctx.signal = controller.signal
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.batch.outcome).toBe('CANCELLED')
    expect(r.discovery.status).toBe('FAILED')
    expect(w.sent).toEqual([])
  })

  it('isolates a null listing item and keeps the rest', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([null, item('a', 'https://o.example/a')]) },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.batch.counts).toMatchObject({ raw: 2, invalid: 1, normalized: 1 })
    expect(r.discovery.status).toBe('PARTIAL')
  })

  it('bounds the item id at 256 characters', async () => {
    const ok = 'x'.repeat(256)
    const w = world({
      routes: {
        [page1]: {
          bodyText: listing([
            item(ok, 'https://o.example/1'),
            item('y'.repeat(257), 'https://o.example/2'),
          ]),
        },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.batch.observations.map((o) => o.identity.nativeId)).toEqual([ok])
    expect(r.batch.counts.invalid).toBe(1)
  })

  it('an id identity refuses (control character) stays discovery-only, keyed by URL', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a\tb', '/jobs/ab'), item('c')]) },
        [detailUrl('c')]: { bodyText: detail({}) },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.batch.observations.map((o) => o.identity.nativeId)).toEqual([null, 'c'])
    expect(w.sent).toEqual([page1, detailUrl('c')])
    expect(r.detail.fetched).toBe(1)
  })

  it('two refused ids on one URL are an identity collision, not a silent merge', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a\t1', '/jobs/same'), item('a\t2', '/jobs/same')]) },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.batch.outcome).not.toBe('SUCCEEDED')
    expect(r.batch.observations).toEqual([])
  })

  it('reports a configured window in the scope', async () => {
    const window = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-31T00:00:00Z') }
    const w = world({ routes: { [page1]: { bodyText: listing([]) } } })
    const cfg = new TestHtmlProvider({} as HtmlProviderDeps).parseConfig({
      namespace: 'board',
      configVersion: 1,
      window,
    })
    const r = await provider(w).p.collectHtml(cfg, w.ctx)
    expect(r.discovery.scope.window).toEqual(window)
  })

  it('carries the listing location onto the observation', async () => {
    const w = world({
      routes: {
        [page1]: {
          bodyText: listing([item('a', 'https://o.example/a', { location: 'Kyiv' })]),
        },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.batch.observations[0]?.normalized.location).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// AC3 — links
// ---------------------------------------------------------------------------

describe('AC3 links: base resolution, approved hosts, posting vs application', () => {
  it('resolves a relative posting URL against the validated base and fetches it as detail', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a', '  /jobs/a  ')]) },
        [detailUrl('a')]: { bodyText: detail({}) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.batch.observations[0]?.sourcePostingUrl).toBe(detailUrl('a'))
    expect(w.sent).toContain(detailUrl('a'))
  })

  it('fetches a tenant host from the approved list (case-insensitive)', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a', 'https://tenant.example/jobs/a')]) },
        'https://tenant.example/jobs/a': { bodyText: detail({}) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toContain('https://tenant.example/jobs/a')
    expect(r.detail.fetched).toBe(1)
  })

  it('keeps an off-host posting as navigation only: observed, never detail-fetched', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a', 'https://other.example/a')]) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.batch.observations[0]?.sourcePostingUrl).toBe('https://other.example/a')
    expect(r.discovery.navigationOnly).toBe(1)
    expect(r.detail).toMatchObject({ navigationOnly: 1, fetched: 0, status: 'COMPLETE' })
  })

  it('keeps the application URL distinct from the posting URL and never fetches it', async () => {
    const w = world({
      routes: {
        [page1]: {
          bodyText: listing([item('a', '/jobs/a', { applicationUrl: '/apply/a' })]),
        },
        [detailUrl('a')]: { bodyText: detail({}) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.batch.observations[0]?.sourcePostingUrl).toBe(detailUrl('a'))
    expect(r.batch.observations[0]?.applicationUrl).toBe(`${BASE}/apply/a`)
    expect(w.sent).not.toContain(`${BASE}/apply/a`)
  })

  it('drops an application URL that checkStoredLink refuses', async () => {
    const w = world({
      routes: {
        [page1]: {
          bodyText: listing([item('a', '/jobs/a', { applicationUrl: 'javascript:alert(1)' })]),
        },
        [detailUrl('a')]: { bodyText: detail({}) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.batch.observations[0]?.applicationUrl).toBeNull()
  })

  it('has no application URL when the listing gives none or an empty one', async () => {
    const w = world({
      routes: {
        [page1]: {
          bodyText: listing([
            item('a', 'https://o.example/a'),
            item('b', 'https://o.example/b', { applicationUrl: '' }),
            item('c', 'https://o.example/c', { applicationUrl: null }),
          ]),
        },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.batch.observations.map((o) => o.applicationUrl)).toEqual([null, null, null])
  })

  it.each([
    ['credentials', 'https://user:pw@jobs.example/jobs/a'],
    ['an odd scheme', 'javascript:alert(1)'],
    ['plain http', 'http://jobs.example/jobs/a'],
    ['an IP literal', 'https://127.0.0.1/jobs/a'],
    ['an unparseable host', 'https://[bad/jobs/a'],
  ])('refuses a posting link with %s: quarantined, never fetched', async (_name, link) => {
    const w = world({ routes: { [page1]: { bodyText: listing([item('a', link)]) } } })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.discovery.rejectedLinks).toBe(1)
    expect(r.batch.counts.quarantined).toBe(1)
    expect(r.batch.observations).toHaveLength(0)
  })

  it('normalises the item id the way identity does, so the detail stage finds it', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('  a  ', '/jobs/a')]) },
        [detailUrl('a')]: { bodyText: detail({ location: 'Kyiv' }) },
      },
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.enrichments.map((e) => e.id)).toEqual(['a'])
  })

  it('refuses a listing request the adapter pointed off the approved hosts (no fetch of it)', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a', 'https://other.example/a')], 'c2') },
      },
    })
    const { p } = provider(w, {
      listingUrl: (at) => (at.page === 1 ? page1 : `https://evil.example/list?after=${at.cursor}`),
    })
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.discovery).toMatchObject({ status: 'PARTIAL', stop: 'ACCESS_POLICY' })
    expect(r.batch.requests[1]?.error?.message).toBe('html request refused: HOST_NOT_APPROVED')
  })

  it('refuses a listing request whose URL fails checkStoredLink', async () => {
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a', 'https://other.example/a')], 'c2') } },
    })
    const { p } = provider(w, {
      listingUrl: (at) => (at.page === 1 ? page1 : 'http://jobs.example/list'),
    })
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.batch.requests[1]?.error).toEqual({
      code: 'ACCESS_POLICY',
      message: 'html request refused: UNSAFE_SCHEME',
    })
  })

  it('refuses to run when the base URL fails the link policy or is not approved', async () => {
    class BadBase extends TestHtmlProvider {
      protected override baseUrl(): string {
        return 'http://jobs.example'
      }
    }
    class Unapproved extends TestHtmlProvider {
      protected override approvedHosts(): readonly string[] {
        return ['tenant.example']
      }
    }
    const w = world({ routes: {} })
    const deps = {
      robots: w.robots,
      hostGate: { acquire: async () => {} },
      enrichment: new InMemoryEnrichmentState(),
      strategy: jsonStrategy,
    }
    await expect(new BadBase(deps).collectHtml(config(), w.ctx)).rejects.toThrow(
      'html provider: base URL refused (UNSAFE_SCHEME)',
    )
    await expect(new Unapproved(deps).collectHtml(config(), w.ctx)).rejects.toThrow(
      'html provider: the base host is not among the approved hosts',
    )
    expect(w.sent).toEqual([])
    expect(w.robotsChecked).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// shared fakes for the later sections
// ---------------------------------------------------------------------------

const fakeStructurer = (
  outcome: StructurerOutcome | Error,
): HtmlStructurer & {
  calls: Parameters<HtmlStructurer['structure']>[0][]
} => {
  const calls: Parameters<HtmlStructurer['structure']>[0][] = []
  return {
    calls,
    async structure(request) {
      calls.push(request)
      if (outcome instanceof Error) throw outcome
      return outcome
    },
  }
}

const modelRecord = (sourceId: string, fields: Partial<StructuredRecord> = {}): StructuredRecord =>
  ({
    sourceId,
    externalId: null,
    title: null,
    company: null,
    location: null,
    remote: null,
    employmentType: null,
    salary: null,
    description: null,
    postedAt: null,
    postingUrl: null,
    applyUrl: null,
    evidence: [],
    uncertainty: 0.1,
    ...fields,
  }) as StructuredRecord

/** Two items on the base host, both with a detail page. */
const twoItems = (a: HtmlDetailFields = {}, b: HtmlDetailFields = {}) => ({
  [page1]: { bodyText: listing([item('a'), item('b')]) },
  [detailUrl('a')]: { bodyText: detail(a) },
  [detailUrl('b')]: { bodyText: detail(b) },
})

// ---------------------------------------------------------------------------
// AC4 — robots and the host gap
// ---------------------------------------------------------------------------

describe('AC4 policy: robots verdicts and the host gap', () => {
  it.each(['DENIED', 'PAUSED', 'UNREACHABLE_DENIED'] as const)(
    'all-robots-%s: a policy-block outcome with no fetch and no reservation at all',
    async (verdict) => {
      const w = world({
        routes: twoItems(),
        robots: () => ({
          verdict,
          reason: `R_${verdict}`,
          crawlDelaySeconds: null,
          aiInput: 'yes',
        }),
      })
      const { p } = provider(w)
      const r = await p.collectHtml(config(), w.ctx)
      expect(w.sent).toEqual([])
      expect(w.reserved).toEqual([])
      expect(w.robotsChecked).toEqual([page1])
      expect(r.batch.outcome).toBe('FAILED')
      expect(r.batch.coverage).toBe('PARTIAL')
      expect(r.batch.observations).toEqual([])
      expect(r.batch.requests).toHaveLength(1)
      expect(r.batch.requests[0]).toMatchObject({
        attempt: 1,
        page: 1,
        url: page1,
        status: null,
        startedAt: NOW,
        endedAt: NOW,
        error: { code: 'ACCESS_POLICY', message: `robots: R_${verdict}` },
        cost: null,
      })
      expect(r.discovery).toEqual({
        method: 'HTML_LISTING',
        status: 'POLICY_BLOCKED',
        scope: { namespace: 'board', query: null, configVersion: 1, window: null },
        items: 0,
        stop: 'ACCESS_POLICY',
        stops: { ACCESS_POLICY: 1 },
        duplicatePages: 0,
        rejectedLinks: 0,
        navigationOnly: 0,
        policyReason: `R_${verdict}`,
      })
      expect(r.detail).toEqual({
        method: 'HTML_DETAIL',
        status: 'SKIPPED',
        fetched: 0,
        unchanged: 0,
        notDue: 0,
        failed: 0,
        policyDenied: 0,
        navigationOnly: 0,
        stop: null,
        checkpoint: null,
      })
      expect(r.model).toEqual({
        method: 'MODEL',
        status: 'SKIPPED',
        reason: 'POLICY_BLOCKED',
        requested: 0,
        applied: 0,
        falseIdentity: 0,
        remainingIds: [],
        parkedIds: [],
      })
      expect(r.batch.invalidSamples).toEqual([])
      expect(r.batch.checkpoint).toBeNull()
      expect(r.enrichments).toEqual([])
      expect(r.usage).toEqual({ requests: 0, bytes: 0 })
    },
  )

  it('a refusal without a reason reports its verdict', async () => {
    const w = world({
      routes: twoItems(),
      robots: () => ({ verdict: 'PAUSED', reason: null, crawlDelaySeconds: null, aiInput: 'yes' }),
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.discovery.policyReason).toBe('PAUSED')
  })

  it.each(['DENIED', 'PAUSED', 'UNREACHABLE_DENIED'] as const)(
    'a %s detail URL is never fetched; the others are',
    async (verdict) => {
      const w = world({
        routes: twoItems({ description: 'A' }, { description: 'B' }),
        robots: (url) =>
          url === detailUrl('a')
            ? { verdict, reason: 'X', crawlDelaySeconds: null, aiInput: 'yes' }
            : allowed(),
      })
      const { p } = provider(w)
      const r = await p.collectHtml(config(), w.ctx)
      expect(w.sent).toEqual([page1, detailUrl('b')])
      expect(w.reserved).toHaveLength(2)
      expect(r.detail).toMatchObject({ status: 'PARTIAL', policyDenied: 1, fetched: 1 })
      expect(r.enrichments.map((e) => e.id)).toEqual(['b'])
    },
  )

  it('every detail denied is a POLICY_BLOCKED detail stage; discovery stands', async () => {
    const w = world({
      routes: twoItems(),
      robots: (url) =>
        url.includes('/jobs/')
          ? { verdict: 'DENIED', reason: 'X', crawlDelaySeconds: null, aiInput: 'yes' }
          : allowed(),
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.detail).toMatchObject({ status: 'POLICY_BLOCKED', policyDenied: 2 })
    expect(r.discovery.status).toBe('COMPLETE')
    expect(r.batch.observations).toHaveLength(2)
  })

  it('a later listing page denied by robots is refused before it is fetched', async () => {
    const page2 = `${BASE}/list?page=2&after=c2`
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a', 'https://o.example/a')], 'c2') } },
      robots: (url) =>
        url === page2
          ? {
              verdict: 'DENIED',
              reason: 'DISALLOWED_BY_ROBOTS',
              crawlDelaySeconds: null,
              aiInput: 'yes',
            }
          : allowed(),
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.discovery).toMatchObject({ status: 'PARTIAL', stop: 'ACCESS_POLICY' })
    expect(r.batch.requests[1]?.error?.message).toBe('html request refused: DISALLOWED_BY_ROBOTS')
  })

  it('a later listing page refused without a reason reports its verdict', async () => {
    const page2 = `${BASE}/list?page=2&after=c2`
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a', 'https://o.example/a')], 'c2') } },
      robots: (url) =>
        url === page2
          ? { verdict: 'PAUSED', reason: null, crawlDelaySeconds: null, aiInput: 'yes' }
          : allowed(),
    })
    const { p } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.batch.requests[1]?.error?.message).toBe('html request refused: PAUSED')
  })

  it('asks the host gate for 3 s, or for a larger Crawl-delay, per origin', async () => {
    const w = world({
      routes: twoItems(),
      robots: (url) => (url === detailUrl('b') ? allowed(10) : allowed(1)),
    })
    const { p, acquired } = provider(w)
    await p.collectHtml(config(), w.ctx)
    expect(acquired).toEqual([
      { origin: BASE, gap: 3_000 },
      { origin: BASE, gap: 3_000 },
      { origin: BASE, gap: 10_000 },
    ])
  })

  it('the host gap is real: on a fake clock every request after the first waits', async () => {
    let clock = 0
    const sleeps: number[] = []
    const hostGate = new InMemoryHostGate(
      () => clock,
      async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
      () => 0,
    )
    const w = world({
      routes: twoItems(),
      robots: (url) => (url === detailUrl('b') ? allowed(7) : allowed()),
    })
    const { p } = provider(w, { hostGate })
    await p.collectHtml(config(), w.ctx)
    expect(sleeps).toEqual([3_000, 3_000])
    expect(clock).toBe(6_000)
  })

  it('the host gap is jittered on top of max(MIN_HOST_GAP_MS, crawlDelay * 1000)', async () => {
    let clock = 0
    const sleeps: number[] = []
    // random returns 0.5 -> gap is minGap * 1.25
    const hostGate = new InMemoryHostGate(
      () => clock,
      async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
      () => 0.5,
    )
    const w = world({
      routes: twoItems(),
      // A 7 s Crawl-delay on every request, so the Crawl-delay branch (not the 3 s floor) binds.
      robots: () => allowed(7),
    })
    const { p } = provider(w, { hostGate })
    await p.collectHtml(config(), w.ctx)
    // max(3_000, 7_000) * 1.25 = 8_750
    expect(sleeps).toEqual([8_750, 8_750])
    expect(clock).toBe(17_500)
  })

  it('the 3 s floor is jittered too when no Crawl-delay is set', async () => {
    let clock = 0
    const sleeps: number[] = []
    const hostGate = new InMemoryHostGate(
      () => clock,
      async (ms) => {
        sleeps.push(ms)
        clock += ms
      },
      () => 0.5,
    )
    const w = world({ routes: twoItems(), robots: () => allowed() })
    const { p } = provider(w, { hostGate })
    await p.collectHtml(config(), w.ctx)
    // 3_000 * 1.25 = 3_750
    expect(sleeps).toEqual([3_750, 3_750])
    expect(clock).toBe(7_500)
  })
})

// ---------------------------------------------------------------------------
// AC5 — enrichment state
// ---------------------------------------------------------------------------

describe('AC5 enrichment state: reuse, invalidation, resume, failures', () => {
  const later = new Date(NOW.getTime() + 73 * 60 * 60 * 1000)

  it('records attempted/succeeded/next-due/hash/parser version per item', async () => {
    const w = world({ routes: twoItems({ description: 'A' }) })
    const { p, enrichment } = provider(w)
    await p.collectHtml(config(), w.ctx)
    const rec = await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))
    expect(rec).toEqual({
      attempts: 1,
      lastAttemptAt: NOW,
      succeededAt: NOW,
      error: null,
      nextDueAt: new Date(NOW.getTime() + 72 * 60 * 60 * 1000),
      contentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      validator: null,
      url: detailUrl('a'),
      parserVersion: 'p1',
      policyVersion: 1,
      modelPending: false,
      modelAttempts: 0,
    })
  })

  it('an item not yet due is not fetched again', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems() })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const second = world({ routes: twoItems(), now: new Date(NOW.getTime() + 1000) })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(second.sent).toEqual([page1])
    expect(r.detail).toMatchObject({ status: 'COMPLETE', notDue: 2, fetched: 0 })
  })

  it('is due again exactly at next-due', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems() })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const at = new Date(NOW.getTime() + 72 * 60 * 60 * 1000)
    const second = world({ routes: twoItems(), now: at })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail.notDue).toBe(0)
    expect(r.detail.unchanged).toBe(2)
  })

  it('unchanged content (same hash) is reused without reparsing', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems({ description: 'A' }) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const parseDetail = vi.fn(jsonStrategy.parseDetail)
    const second = world({ routes: twoItems({ description: 'A' }), now: later })
    const r = await provider(second, {
      enrichment,
      strategy: { ...jsonStrategy, parseDetail },
    }).p.collectHtml(config(), second.ctx)
    expect(parseDetail).not.toHaveBeenCalled()
    expect(r.detail).toMatchObject({ unchanged: 2, fetched: 0, status: 'COMPLETE' })
    expect(r.enrichments).toEqual([])
    const rec = await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))
    expect(rec).toMatchObject({ attempts: 2, succeededAt: later, lastAttemptAt: later })
  })

  it('a matching validator (ETag) is reused even when the body differs', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const routes = (body: string) => ({
      [page1]: { bodyText: listing([item('a')]) },
      [detailUrl('a')]: { bodyText: body, etag: '"v1"' },
    })
    const first = world({ routes: routes(detail({ description: 'A' })) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const second = world({ routes: routes(detail({ description: 'A2' })), now: later })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail.unchanged).toBe(1)
    const rec = await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))
    expect(rec?.validator).toBe('"v1"')
  })

  it('a detail 304 is a failure even when marked conditional: detail requests never ask (CR-M-6)', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({
      routes: {
        [page1]: { bodyText: listing([item('a')]) },
        [detailUrl('a')]: { bodyText: detail({ description: 'A' }), etag: '"v1"' },
      },
    })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const second = world({
      routes: {
        [page1]: { bodyText: listing([item('a')]) },
        [detailUrl('a')]: { status: 304, bodyText: '', conditional: true },
      },
      now: later,
    })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail).toMatchObject({ unchanged: 0, failed: 1 })
    expect(await errorOf(enrichment, 'a')).toBe('HTTP_304')
  })

  it('a weak ETag is not a validator: stored as null, never matched', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const routes = (body: string) => ({
      [page1]: { bodyText: listing([item('a')]) },
      [detailUrl('a')]: { bodyText: body, etag: 'W/"v1"' },
    })
    const first = world({ routes: routes(detail({ description: 'A' })) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    expect((await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a'])))?.validator).toBe(
      null,
    )
    const second = world({ routes: routes(detail({ description: 'A2' })), now: later })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail).toMatchObject({ unchanged: 0, fetched: 1 })
  })

  it('a record for another URL is not reused: the item is due and reparsed (SR-L-3)', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems({ description: 'A' }) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const moved = 'https://jobs.example/moved/a'
    const second = world({
      routes: {
        [page1]: { bodyText: listing([item('a', moved)]) },
        [moved]: { bodyText: detail({ description: 'A' }) },
      },
      now: new Date(NOW.getTime() + 1000),
    })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(second.sent).toEqual([page1, moved])
    expect(r.detail).toMatchObject({ notDue: 0, unchanged: 0, fetched: 1 })
    expect((await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a'])))?.url).toBe(moved)
  })

  it('a different ETag with a changed body is reparsed, and the new ETag stored', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const routes = (body: string, etag: string) => ({
      [page1]: { bodyText: listing([item('a')]) },
      [detailUrl('a')]: { bodyText: body, etag },
    })
    const first = world({ routes: routes(detail({ description: 'A' }), '"v1"') })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const second = world({ routes: routes(detail({ description: 'A2' }), '"v2"'), now: later })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail).toMatchObject({ fetched: 1, unchanged: 0 })
    expect((await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a'])))?.validator).toBe(
      '"v2"',
    )
  })

  it('an unasked-for 304 is a failure, not unchanged content', async () => {
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a')]) }, [detailUrl('a')]: { status: 304 } },
    })
    const { p, enrichment } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ failed: 1, unchanged: 0 })
    expect(await errorOf(enrichment, 'a')).toBe('HTTP_304')
  })

  it('changed content is reparsed and its new hash stored', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems({ description: 'A' }) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const key = JSON.stringify(['THEHUB_HTML', 'board', 'a'])
    const before = await enrichment.get(key)
    const second = world({ routes: twoItems({ description: 'A2' }), now: later })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail).toMatchObject({ fetched: 1, unchanged: 1 })
    expect(r.enrichments[0]?.fields).toEqual({ description: 'A2' })
    expect((await enrichment.get(key))?.contentHash).not.toBe(before?.contentHash)
  })

  it.each([
    ['parser version', { parserVersion: 'p2' }, 1],
    ['policy version', {}, 2],
  ])(
    'a %s change invalidates the cache, even before next-due',
    async (_n, extra, policyVersion) => {
      const enrichment = new InMemoryEnrichmentState()
      const first = world({ routes: twoItems({ description: 'A' }) })
      await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
      const second = world({ routes: twoItems({ description: 'A' }), policyVersion })
      const r = await provider(second, { enrichment, ...extra }).p.collectHtml(config(), second.ctx)
      expect(r.detail).toMatchObject({ fetched: 2, notDue: 0, unchanged: 0 })
      const rec = await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))
      expect(rec).toMatchObject({ parserVersion: extra.parserVersion ?? 'p1', policyVersion })
    },
  )

  it('exhaustion checkpoints the remaining items, and the next attempt resumes from them only', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const routes = {
      [page1]: { bodyText: listing(['a', 'b', 'c', 'd'].map((id) => item(id))) },
      ...Object.fromEntries(
        ['a', 'b', 'c', 'd'].map((id) => [detailUrl(id), { bodyText: detail({}) }]),
      ),
    }
    const first = world({ routes })
    const r1 = await provider(first, { enrichment, limits: { maxDetails: 2 } }).p.collectHtml(
      config(),
      first.ctx,
    )
    expect(r1.detail).toMatchObject({
      status: 'PARTIAL',
      fetched: 2,
      stop: 'DETAIL_QUOTA',
      checkpoint: { reason: 'DETAIL_QUOTA', remainingIds: ['c', 'd'] },
    })
    expect(r1.batch.outcome).toBe('SUCCEEDED')
    const second = world({ routes })
    const r2 = await provider(second, { enrichment, limits: { maxDetails: 2 } }).p.collectHtml(
      config(),
      second.ctx,
    )
    expect(second.sent).toEqual([page1, detailUrl('c'), detailUrl('d')])
    expect(r2.detail).toMatchObject({ status: 'COMPLETE', fetched: 2, notDue: 2, checkpoint: null })
  })

  it('a detail failure is recorded with a retry due date and leaves discovery intact', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a'), item('b')]) },
        [detailUrl('a')]: { status: 500, bodyText: 'oops' },
        [detailUrl('b')]: { status: 404 },
      },
    })
    const r = await provider(w, { enrichment }).p.collectHtml(config(), w.ctx)
    expect(r.batch.outcome).toBe('SUCCEEDED')
    expect(r.batch.observations).toHaveLength(2)
    expect(r.discovery.status).toBe('COMPLETE')
    expect(r.detail).toMatchObject({ status: 'PARTIAL', failed: 2, fetched: 0 })
    const recA = await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))
    expect(recA).toEqual({
      attempts: 1,
      lastAttemptAt: NOW,
      succeededAt: null,
      error: 'HTTP_500',
      nextDueAt: new Date(NOW.getTime() + 6 * 60 * 60 * 1000),
      contentHash: null,
      validator: null,
      url: detailUrl('a'),
      parserVersion: 'p1',
      policyVersion: 1,
      modelPending: false,
      modelAttempts: 0,
    })
    const recB = await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'b']))
    expect(recB?.error).toBe('HTTP_404')
  })

  it('a failure after a success keeps the earlier success time and drops the hash', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems({ description: 'A' }) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const key = JSON.stringify(['THEHUB_HTML', 'board', 'a'])
    const before = await enrichment.get(key)
    const second = world({
      routes: { ...twoItems(), [detailUrl('a')]: { status: 503 } },
      now: later,
    })
    await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(await enrichment.get(key)).toEqual({
      ...before,
      attempts: 2,
      lastAttemptAt: later,
      error: 'HTTP_503',
      nextDueAt: new Date(later.getTime() + 6 * 60 * 60 * 1000),
      contentHash: null,
      validator: null,
    })
  })

  it('a record carrying an error is never the reference for "unchanged", even with a hash', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const body = detail({ description: 'A' })
    enrichment.records.set(JSON.stringify(['THEHUB_HTML', 'board', 'a']), {
      attempts: 1,
      lastAttemptAt: NOW,
      succeededAt: null,
      error: 'HTTP_500',
      nextDueAt: NOW,
      contentHash: createHash('sha256').update(body).digest('hex'),
      validator: null,
      url: detailUrl('a'),
      parserVersion: 'p1',
      policyVersion: 1,
      modelPending: false,
      modelAttempts: 0,
    })
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a')]) }, [detailUrl('a')]: { bodyText: body } },
    })
    const r = await provider(w, { enrichment }).p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ unchanged: 0, fetched: 1 })
  })

  it('a success after a failure is never "unchanged": the failed attempt left no hash', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems({ description: 'A' }) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const failing = world({
      routes: { ...twoItems({ description: 'A' }), [detailUrl('a')]: { status: 503 } },
      now: later,
    })
    await provider(failing, { enrichment }).p.collectHtml(config(), failing.ctx)
    const third = world({
      routes: twoItems({ description: 'A' }),
      now: new Date(later.getTime() + 7 * 60 * 60 * 1000),
    })
    const r = await provider(third, { enrichment }).p.collectHtml(config(), third.ctx)
    expect(r.detail).toMatchObject({ fetched: 1, notDue: 1, unchanged: 0 })
  })

  it('the same unparseable body twice fails twice and never stores its hash (CR-H-2)', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const routes = {
      [page1]: { bodyText: listing([item('a')]) },
      [detailUrl('a')]: { bodyText: '<x' },
    }
    const first = world({ routes })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const second = world({ routes, now: new Date(NOW.getTime() + 7 * 60 * 60 * 1000) })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail).toMatchObject({ failed: 1, unchanged: 0, fetched: 0 })
    expect(await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))).toMatchObject({
      error: 'PARSE_DRIFT',
      succeededAt: null,
      contentHash: null,
      attempts: 2,
    })
  })

  it('a failure under a stale version is written under the current one, so its retry window holds (CR-H-3)', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems({ description: 'A' }) })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const failing = world({
      routes: { ...twoItems({ description: 'A' }), [detailUrl('a')]: { status: 503 } },
      policyVersion: 2,
    })
    await provider(failing, { enrichment, parserVersion: 'p2' }).p.collectHtml(
      config(),
      failing.ctx,
    )
    expect(await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))).toMatchObject({
      parserVersion: 'p2',
      policyVersion: 2,
      contentHash: null,
      validator: null,
    })
    const retry = world({
      routes: twoItems({ description: 'A' }),
      policyVersion: 2,
      now: new Date(NOW.getTime() + 60 * 1000),
    })
    const r = await provider(retry, { enrichment, parserVersion: 'p2' }).p.collectHtml(
      config(),
      retry.ctx,
    )
    expect(retry.sent).toEqual([page1])
    expect(r.detail).toMatchObject({ notDue: 2 })
  })

  it('accepts a 2xx at both ends of the range', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a'), item('b')]) },
        [detailUrl('a')]: { status: 200, bodyText: detail({}) },
        [detailUrl('b')]: { status: 299, bodyText: detail({}) },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ fetched: 2, failed: 0 })
  })

  it('refuses a 1xx/3xx detail answer', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a'), item('b')]) },
        [detailUrl('a')]: { status: 199 },
        [detailUrl('b')]: { status: 300 },
      },
    })
    const { p, enrichment } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ fetched: 0, failed: 2 })
    expect(await errorOf(enrichment, 'a')).toBe('HTTP_199')
    expect(await errorOf(enrichment, 'b')).toBe('HTTP_300')
  })

  it('a detail page the parser throws on is PARSE_DRIFT, retried later, success kept', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a')]) }, [detailUrl('a')]: { bodyText: '<x' } },
    })
    const r = await provider(w, { enrichment }).p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ failed: 1, fetched: 0, status: 'PARTIAL' })
    expect(r.enrichments).toEqual([])
    const rec = await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))
    expect(rec).toMatchObject({
      error: 'PARSE_DRIFT',
      succeededAt: null,
      nextDueAt: new Date(NOW.getTime() + 6 * 60 * 60 * 1000),
      attempts: 1,
    })
  })

  it('drops null and undefined detail fields so "absent" has one spelling', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a')]) },
        [detailUrl('a')]: {
          bodyText: JSON.stringify({ description: 'D', location: null, remote: false }),
        },
      },
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.enrichments[0]?.fields).toEqual({ description: 'D', remote: false })
    expect(r.enrichments[0]?.methods).toEqual({ description: 'DETAIL_HTML', remote: 'DETAIL_HTML' })
  })
})

// ---------------------------------------------------------------------------
// AC6 — the model is optional
// ---------------------------------------------------------------------------

const policy = { onUnspecified: 'block' as const }

describe('AC6 Stage C is optional and never closes or fails discovery', () => {
  it('without a structurer, A and B complete and C is SKIPPED', async () => {
    const w = world({ routes: twoItems() })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.detail.status).toBe('COMPLETE')
    expect(r.model).toEqual({
      method: 'MODEL',
      status: 'SKIPPED',
      reason: 'NOT_CONFIGURED',
      requested: 0,
      applied: 0,
      falseIdentity: 0,
      remainingIds: [],
      parkedIds: [],
    })
  })

  it('is not called when B recovered every fillable field', async () => {
    const full = { description: 'D', location: 'L', employmentType: 'FT', remote: true }
    const s = fakeStructurer(new Error('must not be called'))
    const w = world({ routes: twoItems(full, full) })
    const r = await provider(w, { model: { structurer: s, policy } }).p.collectHtml(config(), w.ctx)
    expect(s.calls).toEqual([])
    expect(r.model).toMatchObject({ status: 'SKIPPED', reason: 'NOTHING_TO_FILL' })
  })

  it('fills only the gaps B left, with MODEL method and evidence; drops a false identity', async () => {
    const s = fakeStructurer({
      kind: 'EXTRACTED',
      extractionVersion: 'p1',
      perRecordIssues: [],
      records: [
        modelRecord('a', {
          description: 'model desc',
          location: 'model loc',
          remote: true,
          evidence: [
            { field: 'location', quote: 'Kyiv' },
            { field: 'description', quote: 'nope' },
          ],
        }),
        modelRecord('a', { employmentType: 'second record ignored' }),
        modelRecord('zzz', { description: 'invented' }),
      ],
    })
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a')]) },
        [detailUrl('a')]: { bodyText: detail({ description: 'deterministic' }) },
      },
    })
    const r = await provider(w, { model: { structurer: s, policy } }).p.collectHtml(config(), w.ctx)
    expect(s.calls).toHaveLength(1)
    expect(s.calls[0]).toMatchObject({
      aiInput: 'yes',
      policy,
      extractionVersion: 'p1',
      records: [{ id: 'a', url: detailUrl('a'), text: detail({ description: 'deterministic' }) }],
    })
    expect(s.calls[0]?.signal).toBe(w.ctx.signal)
    expect(r.enrichments).toEqual([
      {
        id: 'a',
        fields: { description: 'deterministic', location: 'model loc', remote: true },
        methods: { description: 'DETAIL_HTML', location: 'MODEL', remote: 'MODEL' },
        evidence: [{ field: 'location', quote: 'Kyiv' }],
      },
    ])
    expect(r.model).toEqual({
      method: 'MODEL',
      status: 'COMPLETE',
      reason: null,
      requested: 1,
      applied: 1,
      falseIdentity: 1,
      remainingIds: [],
      parkedIds: [],
    })
    expect(w.sent).not.toContain('https://jobs.example/zzz')
  })

  it('a model record that fills nothing is not counted as applied', async () => {
    const s = fakeStructurer({
      kind: 'EXTRACTED',
      extractionVersion: 'p1',
      perRecordIssues: [],
      records: [modelRecord('a')],
    })
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a')]) }, [detailUrl('a')]: { bodyText: '{}' } },
    })
    const r = await provider(w, { model: { structurer: s, policy } }).p.collectHtml(config(), w.ctx)
    expect(r.model.applied).toBe(0)
    expect(r.enrichments[0]?.methods).toEqual({})
  })

  it.each([
    [['yes', 'no'], 'no'],
    [['yes', 'unspecified'], 'unspecified'],
    [['unspecified', 'no'], 'no'],
    [['yes', 'yes'], 'yes'],
  ] as const)('sends the strictest ai-input signal of %j: %s', async (signals, expected) => {
    const s = fakeStructurer({ kind: 'SKIPPED_AI_INPUT_NO' })
    const w = world({
      routes: twoItems(),
      robots: (url) => ({
        ...allowed(),
        aiInput: url === detailUrl('a') ? signals[0] : url === detailUrl('b') ? signals[1] : 'yes',
      }),
    })
    await provider(w, { model: { structurer: s, policy } }).p.collectHtml(config(), w.ctx)
    expect(s.calls[0]?.aiInput).toBe(expected)
  })

  it.each([
    [
      {
        kind: 'BUDGET_EXHAUSTED',
        cause: 'CYCLE_LIMIT',
        remainingIds: ['a', 'b'],
        perRecordIssues: [],
      },
      'FAILED',
      ['a', 'b'],
    ],
    [
      {
        kind: 'MODEL_UNAVAILABLE',
        code: 'NOT_CONFIGURED',
        remainingIds: ['a'],
        perRecordIssues: [],
      },
      'FAILED',
      ['a'],
    ],
    [
      { kind: 'LIMITS_EXHAUSTED', remainingIds: ['a', 'b'], perRecordIssues: [] },
      'FAILED',
      ['a', 'b'],
    ],
    [{ kind: 'SKIPPED_AI_INPUT_NO' }, 'SKIPPED', []],
    [{ kind: 'SKIPPED_AI_INPUT_UNSPECIFIED' }, 'SKIPPED', []],
  ] as const)('%j never fails the run or touches discovery', async (outcome, status, remaining) => {
    const s = fakeStructurer(outcome as StructurerOutcome)
    const w = world({ routes: twoItems({ title: 'T' }) })
    const r = await provider(w, { model: { structurer: s, policy } }).p.collectHtml(config(), w.ctx)
    expect(r.batch.outcome).toBe('SUCCEEDED')
    expect(r.batch.observations).toHaveLength(2)
    expect(r.detail.status).toBe('COMPLETE')
    expect(r.enrichments[0]?.fields).toEqual({ title: 'T' })
    expect(r.model).toEqual({
      method: 'MODEL',
      status,
      reason: outcome.kind,
      requested: 2,
      applied: 0,
      falseIdentity: 0,
      remainingIds: remaining,
      parkedIds: [],
    })
  })

  it('a PARTIAL model outcome applies what it has and reports the rest', async () => {
    const s = fakeStructurer({
      kind: 'PARTIAL',
      extractionVersion: 'p1',
      perRecordIssues: [],
      records: [modelRecord('a', { employmentType: 'FT' })],
      remainingIds: ['b'],
      parkedIds: [],
      stoppedBy: { kind: 'BUDGET_EXHAUSTED', cause: 'RATE_LIMITED' },
    })
    const w = world({ routes: twoItems() })
    const r = await provider(w, { model: { structurer: s, policy } }).p.collectHtml(config(), w.ctx)
    expect(r.model).toEqual({
      method: 'MODEL',
      status: 'PARTIAL',
      reason: 'BUDGET_EXHAUSTED',
      requested: 2,
      applied: 1,
      falseIdentity: 0,
      remainingIds: ['b'],
      parkedIds: [],
    })
    expect(r.enrichments.find((e) => e.id === 'a')?.fields).toEqual({ employmentType: 'FT' })
  })

  it('a PARTIAL stopped by LIMITS_EXHAUSTED applies what it has and leaves the rest owed, unparked', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const s = fakeStructurer({
      kind: 'PARTIAL',
      extractionVersion: 'p1',
      perRecordIssues: [],
      records: [modelRecord('a', { employmentType: 'FT' })],
      remainingIds: ['b'],
      stoppedBy: { kind: 'LIMITS_EXHAUSTED' },
    } as StructurerOutcome)
    const w = world({ routes: twoItems() })
    const r = await provider(w, { enrichment, model: { structurer: s, policy } }).p.collectHtml(
      config(),
      w.ctx,
    )
    expect(r.model).toMatchObject({
      status: 'PARTIAL',
      reason: 'LIMITS_EXHAUSTED',
      applied: 1,
      remainingIds: ['b'],
      parkedIds: [],
    })
    expect(r.enrichments.find((e) => e.id === 'a')?.fields).toEqual({ employmentType: 'FT' })
    expect(await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'b']))).toMatchObject({
      modelPending: true,
      modelAttempts: 0,
    })
  })

  it('a throwing structurer is a FAILED model stage, not a failed run', async () => {
    const s = fakeStructurer(new Error('endpoint exploded'))
    const w = world({ routes: twoItems() })
    const r = await provider(w, { model: { structurer: s, policy } }).p.collectHtml(config(), w.ctx)
    expect(r.batch.outcome).toBe('SUCCEEDED')
    expect(r.model).toEqual({
      method: 'MODEL',
      status: 'FAILED',
      reason: 'PORT_THREW',
      requested: 2,
      applied: 0,
      falseIdentity: 0,
      remainingIds: [],
      parkedIds: [],
    })
  })
})

// ---------------------------------------------------------------------------
// AC7 — metering and aggregate caps
// ---------------------------------------------------------------------------

describe('AC7 every subrequest is metered; aggregate caps stop with a checkpoint', () => {
  it('reserves, marks sent and reconciles USED for every listing and detail request', async () => {
    const w = world({ routes: twoItems() })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toHaveLength(3)
    expect(w.reserved).toEqual([1, 1, 1])
    expect(w.units).toEqual(['REQUEST', 'REQUEST', 'REQUEST'])
    expect(w.marked).toBe(3)
    expect(w.reconciled).toEqual(['USED', 'USED', 'USED'])
    expect(r.usage).toEqual({
      requests: 3,
      bytes: Buffer.byteLength(listing([item('a'), item('b')])) + 2 * Buffer.byteLength(detail({})),
    })
  })

  it('a refused detail reservation is a COST_STOP with a checkpoint', async () => {
    const w = world({ routes: twoItems(), reserveNullAfter: 2 })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('a')])
    expect(r.detail).toMatchObject({
      status: 'PARTIAL',
      stop: 'COST_STOP',
      checkpoint: { reason: 'COST_STOP', remainingIds: ['b'] },
    })
    expect(r.batch.outcome).toBe('SUCCEEDED')
  })

  it('a meter that throws on reserve stops the stage as METER_FAILED', async () => {
    const w = world({ routes: twoItems() })
    let calls = 0
    w.ctx.meter.reserve = async (unit, amount) => {
      calls += 1
      if (calls > 1) throw new Error('db down')
      return { id: 'r', unit, amount }
    }
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.detail.checkpoint).toEqual({ reason: 'METER_FAILED', remainingIds: ['a', 'b'] })
  })

  it('a markSent failure sends nothing and releases the reservation', async () => {
    const w = world({ routes: twoItems() })
    const markSent = w.ctx.meter.markSent
    let calls = 0
    w.ctx.meter.markSent = async (r) => {
      calls += 1
      if (calls > 1) throw new Error('meter down')
      return markSent(r)
    }
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(w.reconciled).toEqual(['USED', 'RELEASED'])
    expect(r.detail.checkpoint).toEqual({ reason: 'METER_FAILED', remainingIds: ['a', 'b'] })
  })

  it('a reconcile failure does not lose the attempt', async () => {
    const w = world({ routes: twoItems() })
    let calls = 0
    w.ctx.meter.reconcile = async () => {
      calls += 1
      if (calls > 1) throw new Error('meter down')
    }
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ status: 'COMPLETE', fetched: 2 })
  })

  it('a coded context refusal during a detail fetch stops the stage with its code; UNCERTAIN', async () => {
    const ceiling = Object.assign(new Error('ceiling'), { code: 'REQUEST_CEILING' })
    const w = world({ routes: { ...twoItems(), [detailUrl('a')]: { throws: ceiling } } })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.reconciled).toEqual(['USED', 'UNCERTAIN'])
    expect(r.detail.checkpoint).toEqual({ reason: 'REQUEST_CEILING', remainingIds: ['a', 'b'] })
    expect(r.batch.observations).toHaveLength(2)
  })

  it.each([
    ['a fence', Object.assign(new Error('fenced'), { code: 'RUN_FENCED' })],
    ['a block', new SourceBlockedError('jobs.example', 403)],
    ['a rate limit', new SourceRateLimitedError('jobs.example')],
  ])('%s during a detail fetch ends the run: rethrown, UNCERTAIN (CR-M-3)', async (_n, error) => {
    const w = world({ routes: { ...twoItems(), [detailUrl('a')]: { throws: error } } })
    await expect(provider(w).p.collectHtml(config(), w.ctx)).rejects.toBe(error)
    expect(w.sent).toEqual([page1, detailUrl('a')])
    expect(w.reconciled).toEqual(['USED', 'UNCERTAIN'])
  })

  it('any error after the run was aborted is rethrown, not counted as an item failure', async () => {
    const controller = new AbortController()
    const w = world({ routes: twoItems() })
    w.ctx.signal = controller.signal
    const inner = w.ctx.fetchText
    w.ctx.fetchText = async (req) => {
      if (req.url !== detailUrl('a')) return inner(req)
      controller.abort()
      throw new Error('aborted')
    }
    await expect(provider(w).p.collectHtml(config(), w.ctx)).rejects.toThrow('aborted')
  })

  it('a fence raised by markSent ends the run with the reservation RELEASED', async () => {
    const fenced = Object.assign(new Error('fenced'), { code: 'RUN_FENCED' })
    const w = world({ routes: twoItems() })
    const markSent = w.ctx.meter.markSent
    let calls = 0
    w.ctx.meter.markSent = async (r) => {
      calls += 1
      if (calls > 1) throw fenced
      return markSent(r)
    }
    await expect(provider(w).p.collectHtml(config(), w.ctx)).rejects.toBe(fenced)
    expect(w.sent).toEqual([page1])
    expect(w.reconciled).toEqual(['USED', 'RELEASED'])
  })

  it('an uncoded transport error fails that item with a retry date; the next item goes on (SR-L-2)', async () => {
    const w = world({ routes: { ...twoItems(), [detailUrl('a')]: { throws: new Error('reset') } } })
    const { p, enrichment } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('a'), detailUrl('b')])
    expect(r.detail).toMatchObject({ stop: null, failed: 1, fetched: 1, status: 'PARTIAL' })
    expect(w.reconciled).toEqual(['USED', 'UNCERTAIN', 'USED'])
    expect(await enrichment.get(JSON.stringify(['THEHUB_HTML', 'board', 'a']))).toMatchObject({
      error: 'TRANSIENT_NETWORK',
      nextDueAt: new Date(NOW.getTime() + 6 * 60 * 60 * 1000),
    })
    const w2 = world({ routes: twoItems() })
    const inner = w2.ctx.fetchText
    w2.ctx.fetchText = async (req) => {
      if (req.url === detailUrl('a')) throw null
      return inner(req)
    }
    const r2 = await provider(w2).p.collectHtml(config(), w2.ctx)
    expect(r2.detail).toMatchObject({ failed: 1, fetched: 1 })
  })

  it('a thrown HTTP status error fails only that item, USED; the items after it go on (CR-H-1)', async () => {
    const w = world({
      routes: {
        [page1]: { bodyText: listing([item('a'), item('b'), item('c')]) },
        [detailUrl('a')]: { bodyText: detail({}) },
        [detailUrl('b')]: { throws: new SourceHttpStatusError('jobs.example', 404) },
        [detailUrl('c')]: { bodyText: detail({}) },
      },
    })
    const { p, enrichment } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('a'), detailUrl('b'), detailUrl('c')])
    expect(r.detail).toMatchObject({ stop: null, failed: 1, fetched: 2 })
    expect(w.reconciled).toEqual(['USED', 'USED', 'USED', 'USED'])
    expect(await errorOf(enrichment, 'b')).toBe('HTTP_404')
  })

  it('a thrown payload-too-large fails only that item as PAYLOAD_TOO_LARGE, USED (CR-H-1)', async () => {
    const tooLarge = new SourcePayloadTooLargeError('jobs.example', 10, 'body')
    const w = world({ routes: { ...twoItems(), [detailUrl('a')]: { throws: tooLarge } } })
    const { p, enrichment } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ stop: null, failed: 1, fetched: 1 })
    expect(w.reconciled).toEqual(['USED', 'USED', 'USED'])
    expect(await errorOf(enrichment, 'a')).toBe('PAYLOAD_TOO_LARGE')
  })

  it('every request goes out with redirects off; a 301 detail fails as HTTP_301 (SR-M-1)', async () => {
    const seen: (false | undefined)[] = []
    const w = world({ routes: { ...twoItems(), [detailUrl('a')]: { status: 301 } } })
    const inner = w.ctx.fetchText
    w.ctx.fetchText = async (req) => {
      seen.push(req.followRedirects)
      return inner(req)
    }
    const { p, enrichment } = provider(w)
    const r = await p.collectHtml(config(), w.ctx)
    expect(seen).toEqual([false, false, false])
    expect(r.detail).toMatchObject({ failed: 1, fetched: 1 })
    expect(await errorOf(enrichment, 'a')).toBe('HTTP_301')
  })

  it('the aggregate byte budget stops detail fetching with a checkpoint', async () => {
    const body = listing([item('a'), item('b')])
    const w = world({ routes: twoItems({ description: 'x'.repeat(50) }) })
    const r = await provider(w, {
      limits: { maxTotalBytes: Buffer.byteLength(body) + 10 },
    }).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('a')])
    expect(r.detail.checkpoint).toEqual({ reason: 'BYTE_BUDGET', remainingIds: ['b'] })
  })

  it('caps every request at the bytes that remain', async () => {
    const seen: (number | undefined)[] = []
    const w = world({ routes: twoItems() })
    const inner = w.ctx.fetchText
    w.ctx.fetchText = async (req) => {
      seen.push(req.maxBytes)
      return inner(req)
    }
    const listingBytes = Buffer.byteLength(listing([item('a'), item('b')]))
    await provider(w, {
      limits: { maxTotalBytes: 5_000, maxListingBytes: 9_000, maxDetailBytes: 100 },
    }).p.collectHtml(config(), w.ctx)
    expect(seen).toEqual([5_000, 100, 100])
    expect(listingBytes).toBeLessThan(4_900)
  })

  it('caps a listing request with no own cap at the bytes that remain', async () => {
    const seen: (number | undefined)[] = []
    const w = world({ routes: twoItems() })
    const inner = w.ctx.fetchText
    w.ctx.fetchText = async (req) => {
      seen.push(req.maxBytes)
      return inner(req)
    }
    await provider(w, { limits: { maxTotalBytes: 3_000 } }).p.collectHtml(config(), w.ctx)
    expect(seen[0]).toBe(3_000)
  })

  it('a listing request after the byte budget is spent is a COST_STOP before any fetch', async () => {
    const first = listing([item('a', 'https://o.example/a')], 'c2')
    const w = world({ routes: { [page1]: { bodyText: first } } })
    const r = await provider(w, {
      limits: { maxTotalBytes: Buffer.byteLength(first) },
    }).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.discovery).toMatchObject({ status: 'PARTIAL', stop: 'COST_STOP' })
    expect(r.batch.requests[1]?.error?.message).toBe('html request refused: BYTE_BUDGET')
  })

  it('a detail page over its byte cap fails that item', async () => {
    const w = world({ routes: twoItems({ description: 'x'.repeat(200) }) })
    const { p, enrichment } = provider(w, { limits: { maxDetailBytes: 50 } })
    const r = await p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ failed: 1, fetched: 1 })
    expect(await errorOf(enrichment, 'a')).toBe('PAYLOAD_TOO_LARGE')
  })

  it('a failed detail still counts against the quota', async () => {
    const w = world({ routes: { ...twoItems(), [detailUrl('a')]: { status: 500 } } })
    const r = await provider(w, { limits: { maxDetails: 1 } }).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('a')])
    expect(r.detail.checkpoint).toEqual({ reason: 'DETAIL_QUOTA', remainingIds: ['b'] })
  })

  it('a byte budget spent exactly by the listing stops before any detail', async () => {
    const body = listing([item('a'), item('b')])
    const w = world({ routes: twoItems() })
    const r = await provider(w, {
      limits: { maxTotalBytes: Buffer.byteLength(body) },
    }).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.detail.checkpoint).toEqual({ reason: 'BYTE_BUDGET', remainingIds: ['a', 'b'] })
  })

  it('caps a detail request at the budget left when that is below the detail cap', async () => {
    const seen: (number | undefined)[] = []
    const w = world({ routes: twoItems() })
    const inner = w.ctx.fetchText
    w.ctx.fetchText = async (req) => {
      seen.push(req.maxBytes)
      return inner(req)
    }
    const listingBytes = Buffer.byteLength(listing([item('a'), item('b')]))
    await provider(w, {
      limits: { maxTotalBytes: listingBytes + 7, maxDetailBytes: 1_000 },
    }).p.collectHtml(config(), w.ctx)
    expect(seen.slice(0, 2)).toEqual([listingBytes + 7, 7])
  })

  it('accepts a detail page exactly at its byte cap', async () => {
    const body = detail({ description: 'D' })
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a')]) }, [detailUrl('a')]: { bodyText: body } },
    })
    const r = await provider(w, {
      limits: { maxDetailBytes: Buffer.byteLength(body) },
    }).p.collectHtml(config(), w.ctx)
    expect(r.detail.fetched).toBe(1)
  })

  it('a passed deadline stops before the first detail request', async () => {
    const w = world({ routes: twoItems(), deadline: new Date(NOW.getTime() + 1) })
    const listingOnly = world({ routes: twoItems(), deadline: NOW })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(r.detail.fetched).toBe(2)
    const r2 = await provider(listingOnly).p.collectHtml(config(), listingOnly.ctx)
    expect(listingOnly.sent).toEqual([])
    expect(r2.detail.status).toBe('SKIPPED')
    let now = NOW
    const w3 = world({ routes: twoItems() })
    w3.ctx.deadline = new Date(NOW.getTime() + 10)
    w3.ctx.now = () => now
    const inner = w3.ctx.fetchText
    w3.ctx.fetchText = async (req) => {
      const res = await inner(req)
      now = new Date(NOW.getTime() + 10)
      return res
    }
    const r3 = await provider(w3).p.collectHtml(config(), w3.ctx)
    expect(w3.sent).toEqual([page1])
    expect(r3.detail.checkpoint).toEqual({ reason: 'DEADLINE', remainingIds: ['a', 'b'] })
  })

  it('an aborted run stops detail fetching as CANCELLED', async () => {
    const controller = new AbortController()
    const w = world({ routes: twoItems() })
    w.ctx.signal = controller.signal
    const inner = w.ctx.fetchText
    w.ctx.fetchText = async (req) => {
      const res = await inner(req)
      controller.abort()
      return res
    }
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(r.detail.checkpoint).toEqual({ reason: 'CANCELLED', remainingIds: ['a', 'b'] })
  })
})

// ---------------------------------------------------------------------------
// Review round (5.5a): egress order, port failures, the model owed a pass
// ---------------------------------------------------------------------------

describe('one egress: admitted and paced before anything is reserved (CR-M-2, CR-M-4, CR-M-5)', () => {
  const page2 = `${BASE}/list?page=2&after=c2`

  it('a robots-denied page 2 reserves nothing and is never marked sent', async () => {
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a', 'https://o.example/a')], 'c2') } },
      robots: (url) =>
        url === page2 ? { ...allowed(), verdict: 'DENIED', reason: 'DISALLOWED' } : allowed(),
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(w.reserved).toEqual([1])
    expect(w.marked).toBe(1)
    expect(w.reconciled).toEqual(['USED'])
    expect(r.discovery).toMatchObject({ status: 'PARTIAL', stop: 'ACCESS_POLICY' })
    expect(r.batch.requests[1]).toMatchObject({
      page: 2,
      status: null,
      error: { code: 'ACCESS_POLICY', message: 'html request refused: DISALLOWED' },
    })
  })

  it('a host-gate wait aborted on page 2 is a CANCELLED stop with nothing reserved', async () => {
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a', 'https://o.example/a')], 'c2') } },
    })
    let calls = 0
    const { p } = provider(w, {
      hostGate: {
        async acquire() {
          calls += 1
          if (calls > 1) throw new Error('aborted')
        },
      },
    })
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.reserved).toEqual([1])
    expect(r.discovery.stop).toBe('CANCELLED')
    expect(r.batch.outcome).toBe('CANCELLED')
    expect(r.batch.requests[1]?.error).toEqual({
      code: 'CANCELLED',
      message: 'html request refused: CANCELLED',
    })
  })

  it('a host-gate wait aborted before a detail stops the stage CANCELLED, nothing reserved for it', async () => {
    const w = world({ routes: twoItems() })
    let calls = 0
    const { p } = provider(w, {
      hostGate: {
        async acquire() {
          calls += 1
          if (calls > 1) throw new Error('aborted')
        },
      },
    })
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(w.reserved).toEqual([1])
    expect(r.detail.checkpoint).toEqual({ reason: 'CANCELLED', remainingIds: ['a', 'b'] })
  })

  it('hands the host gate a signal that aborts with the run, on both paths', async () => {
    const controller = new AbortController()
    const w = world({ routes: twoItems() })
    w.ctx.signal = controller.signal
    const signals: (AbortSignal | undefined)[] = []
    const { p } = provider(w, {
      hostGate: {
        async acquire(_o, _g, signal) {
          signals.push(signal)
        },
      },
    })
    await p.collectHtml(config(), w.ctx)
    expect(signals).toHaveLength(3)
    expect(signals.map((s) => s?.aborted)).toEqual([false, false, false])
    controller.abort()
    expect(signals.map((s) => s?.aborted)).toEqual([true, true, true])
  })

  describe('the host gap never outlasts the run deadline (SR-M-3, SR-L-6)', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    /** A day-long Crawl-delay from page 2 / the first detail on, a 10 s deadline, a real gate. */
    function slowHost(routes: Record<string, Reply>) {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const w = world({
        routes,
        robots: () => allowed(86_400),
        deadline: new Date(NOW.getTime() + 10_000),
      })
      const { p } = provider(w, {
        hostGate: new InMemoryHostGate(undefined, undefined, () => 0),
      })
      return { w, p }
    }

    it('a deadline beyond the timer range (> 24.8 days) does not overflow into a false DEADLINE', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const warn = vi.spyOn(process, 'emitWarning')
      const w = world({
        routes: twoItems(),
        robots: () => allowed(5),
        deadline: new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000),
      })
      const { p } = provider(w, {
        hostGate: new InMemoryHostGate(undefined, undefined, () => 0),
      })
      const running = p.collectHtml(config(), w.ctx)
      await vi.advanceTimersByTimeAsync(10_000)
      const r = await running
      expect(w.sent).toEqual([page1, detailUrl('a'), detailUrl('b')])
      expect(r.detail).toMatchObject({ fetched: 2, stop: null })
      expect(warn.mock.calls.filter((c) => String(c[1]).includes('TimeoutOverflow'))).toEqual([])
      warn.mockRestore()
    })

    it('a wait that ends before the deadline lets the request go, and leaves no timer behind', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
      const w = world({
        routes: twoItems(),
        robots: () => allowed(5),
        deadline: new Date(NOW.getTime() + 10_000),
      })
      const { p } = provider(w, {
        hostGate: new InMemoryHostGate(undefined, undefined, () => 0),
      })
      const running = p.collectHtml(config(), w.ctx)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(w.sent).toEqual([page1, detailUrl('a')])
      await vi.advanceTimersByTimeAsync(5_000)
      const r = await running
      expect(w.sent).toEqual([page1, detailUrl('a'), detailUrl('b')])
      expect(r.detail).toMatchObject({ fetched: 2, stop: null })
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a listing page whose wait reaches the deadline is a DEADLINE refusal, nothing reserved', async () => {
      const { w, p } = slowHost({
        [page1]: { bodyText: listing([item('a', 'https://o.example/a')], 'c2') },
      })
      const running = p.collectHtml(config(), w.ctx)
      await vi.advanceTimersByTimeAsync(10_000)
      const r = await running
      expect(w.sent).toEqual([page1])
      expect(w.reserved).toEqual([1])
      expect(r.batch.requests[1]?.error).toEqual({
        code: 'DEADLINE',
        message: 'html request refused: DEADLINE',
      })
      expect(vi.getTimerCount()).toBe(0)
    })

    it('a detail whose wait reaches the deadline stops the stage DEADLINE, nothing reserved', async () => {
      const { w, p } = slowHost(twoItems())
      const running = p.collectHtml(config(), w.ctx)
      await vi.advanceTimersByTimeAsync(10_000)
      const r = await running
      expect(w.sent).toEqual([page1])
      expect(w.reserved).toEqual([1])
      expect(r.detail.checkpoint).toEqual({ reason: 'DEADLINE', remainingIds: ['a', 'b'] })
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  it('a deadline passed DURING a completed host wait stops before the reservation (SR-L-6)', async () => {
    let now = NOW
    const w = world({ routes: twoItems() })
    w.ctx.deadline = new Date(NOW.getTime() + 10)
    w.ctx.now = () => now
    let calls = 0
    const { p } = provider(w, {
      hostGate: {
        async acquire() {
          calls += 1
          if (calls === 2) now = new Date(NOW.getTime() + 10)
        },
      },
    })
    const r = await p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1])
    expect(w.reserved).toEqual([1])
    expect(r.detail.checkpoint).toEqual({ reason: 'DEADLINE', remainingIds: ['a', 'b'] })
  })

  it.each([
    ['a deadline', 'DEADLINE', 'the attempt deadline passed before this page', 'PARTIAL'],
    ['a cancel', 'CANCELLED', 'the run was cancelled before this page', 'CANCELLED'],
  ] as const)(
    '%s reached during a completed listing wait refuses the page before reserving (SR-L-6)',
    async (_n, code, message, outcome) => {
      const page2 = `${BASE}/list?page=2&after=c2`
      const controller = new AbortController()
      let now = NOW
      const w = world({
        routes: { [page1]: { bodyText: listing([item('a', 'https://o.example/a')], 'c2') } },
      })
      w.ctx.signal = controller.signal
      w.ctx.deadline = new Date(NOW.getTime() + 10)
      w.ctx.now = () => now
      let calls = 0
      const { p } = provider(w, {
        hostGate: {
          async acquire() {
            calls += 1
            if (calls !== 2) return
            if (code === 'DEADLINE') now = new Date(NOW.getTime() + 10)
            else controller.abort()
          },
        },
      })
      const r = await p.collectHtml(config(), w.ctx)
      expect(w.sent).toEqual([page1])
      expect(w.reserved).toEqual([1])
      expect(r.batch.requests[1]).toMatchObject({ url: page2, error: { code, message } })
      expect(r.batch.outcome).toBe(outcome)
    },
  )

  it('a robots port that throws refuses the request: preflight is a policy block', async () => {
    const w = world({ routes: twoItems() })
    w.robots.check.mockRejectedValue(new Error('robots down'))
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([])
    expect(r.discovery).toMatchObject({ status: 'POLICY_BLOCKED', policyReason: 'ROBOTS_FAILED' })
  })

  it('a robots port that throws on page 2 is an ACCESS_POLICY stop, nothing reserved', async () => {
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a', 'https://o.example/a')], 'c2') } },
    })
    w.robots.check.mockImplementation(async (url: string) => {
      if (url === page2) throw new Error('robots down')
      return allowed()
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.reserved).toEqual([1])
    expect(r.batch.requests[1]?.error).toEqual({
      code: 'ACCESS_POLICY',
      message: 'html request refused: ROBOTS_FAILED',
    })
  })

  it('a robots port that throws on a detail denies that item only (SR-L-5)', async () => {
    const w = world({ routes: twoItems() })
    w.robots.check.mockImplementation(async (url: string) => {
      if (url === detailUrl('a')) throw new Error('robots down')
      return allowed()
    })
    const r = await provider(w).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('b')])
    expect(r.detail).toMatchObject({ policyDenied: 1, fetched: 1, status: 'PARTIAL' })
  })
})

describe('a failing state port or a malformed record fails one item, never the batch (SR-L-5)', () => {
  it('a state port that throws on get fails that item; the rest go on', async () => {
    const state = new InMemoryEnrichmentState()
    const enrichment: EnrichmentStatePort = {
      get: async (key) => {
        if (key.includes('"a"')) throw new Error('db down')
        return state.get(key)
      },
      put: (key, record) => state.put(key, record),
    }
    const w = world({ routes: twoItems() })
    const r = await provider(w, { enrichment }).p.collectHtml(config(), w.ctx)
    expect(w.sent).toEqual([page1, detailUrl('b')])
    expect(r.detail).toMatchObject({ failed: 1, fetched: 1 })
    expect(r.batch.observations).toHaveLength(2)
  })

  it('a record whose nextDueAt is not a Date fails that item', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const first = world({ routes: twoItems() })
    await provider(first, { enrichment }).p.collectHtml(config(), first.ctx)
    const key = JSON.stringify(['THEHUB_HTML', 'board', 'a'])
    const rec = enrichment.records.get(key)
    enrichment.records.set(key, { ...rec, nextDueAt: '2026-11-01' } as never)
    const second = world({ routes: twoItems(), now: new Date(NOW.getTime() + 1000) })
    const r = await provider(second, { enrichment }).p.collectHtml(config(), second.ctx)
    expect(r.detail).toMatchObject({ failed: 1, notDue: 1 })
  })

  it('a state port that throws on put after a fetch fails that item', async () => {
    const enrichment: EnrichmentStatePort = {
      get: async () => null,
      put: async () => {
        throw new Error('db down')
      },
    }
    const w = world({ routes: twoItems() })
    const r = await provider(w, { enrichment }).p.collectHtml(config(), w.ctx)
    expect(r.detail).toMatchObject({ failed: 2, fetched: 0 })
    expect(r.enrichments).toEqual([])
  })
})

describe('the model stage owes a pass until it reaches an item (CR-M-1)', () => {
  const extracted = (ids: string[]): StructurerOutcome => ({
    kind: 'EXTRACTED',
    extractionVersion: 'p1',
    perRecordIssues: [],
    records: ids.map((id) => modelRecord(id, { location: 'Kyiv' })),
  })
  const key = (id: string) => JSON.stringify(['THEHUB_HTML', 'board', id])

  it('an item the model did not reach stays pending, due at the longest backoff, and is offered again', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const budget = fakeStructurer({
      kind: 'BUDGET_EXHAUSTED',
      cause: 'CYCLE_LIMIT',
      remainingIds: ['b'],
      perRecordIssues: [],
    } as StructurerOutcome)
    const first = world({ routes: twoItems() })
    await provider(first, { enrichment, model: { structurer: budget, policy } }).p.collectHtml(
      config(),
      first.ctx,
    )
    expect(await enrichment.get(key('a'))).toMatchObject({
      modelPending: false,
      nextDueAt: new Date(NOW.getTime() + 72 * 60 * 60 * 1000),
    })
    expect(await enrichment.get(key('b'))).toMatchObject({
      modelPending: true,
      nextDueAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    })

    const retryAt = new Date(NOW.getTime() + 24 * 60 * 60 * 1000)
    const s = fakeStructurer(extracted(['b']))
    const second = world({ routes: twoItems(), now: retryAt })
    const r = await provider(second, {
      enrichment,
      model: { structurer: s, policy },
    }).p.collectHtml(config(), second.ctx)
    expect(second.sent).toEqual([page1, detailUrl('b')])
    expect(r.detail).toMatchObject({ notDue: 1, fetched: 1, unchanged: 0 })
    expect(s.calls[0]?.records.map((x) => x.id)).toEqual(['b'])
    expect(await enrichment.get(key('b'))).toMatchObject({
      modelPending: false,
      nextDueAt: new Date(retryAt.getTime() + 72 * 60 * 60 * 1000),
    })
  })

  it('a structurer that throws leaves every candidate pending', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const w = world({ routes: twoItems() })
    await provider(w, {
      enrichment,
      model: { structurer: fakeStructurer(new Error('boom')), policy },
    }).p.collectHtml(config(), w.ctx)
    expect((await enrichment.get(key('a')))?.modelPending).toBe(true)
    expect((await enrichment.get(key('b')))?.modelPending).toBe(true)
  })

  describe('the outcome table across cycles (ADR 5.4)', () => {
    const H = 60 * 60 * 1000
    const failure = (id: string) => ({
      id,
      failure: 'INVALID_OUTPUT' as const,
      droppedRecords: 0,
      nulledUrls: 0,
      droppedEvidence: 0,
      nulledFacts: 0,
    })
    const cycles = (
      enrichment: InMemoryEnrichmentState,
      structurer: ReturnType<typeof fakeStructurer>,
    ) => {
      return async (at: number, others: string[] = [], body: HtmlDetailFields = {}) => {
        const w = world({
          routes: {
            [page1]: { bodyText: listing(['a', ...others].map((id) => item(id))) },
            [detailUrl('a')]: { bodyText: detail(body) },
            ...Object.fromEntries(others.map((id) => [detailUrl(id), { bodyText: detail({}) }])),
          },
          now: new Date(NOW.getTime() + at),
        })
        const r = await provider(w, {
          enrichment,
          model: { structurer, policy },
        }).p.collectHtml(config(), w.ctx)
        return { r, sent: w.sent.length - 1 }
      }
    }

    it('a record-caused failure backs off 6 h, then 24 h, then parks, reported, until the content changes', async () => {
      const enrichment = new InMemoryEnrichmentState()
      // 'a' fails, every other record offered answers. A failure counts only beside a success, and
      // an answered sibling is not offered again, so each cycle needs a new one.
      const calls: Parameters<HtmlStructurer['structure']>[0][] = []
      const s = {
        calls,
        async structure(request: Parameters<HtmlStructurer['structure']>[0]) {
          calls.push(request)
          return {
            kind: 'EXTRACTED',
            extractionVersion: 'p1',
            records: request.records
              .filter(({ id }) => id !== 'a')
              .map(({ id }) => modelRecord(id, { location: 'Kyiv' })),
            perRecordIssues: [failure('a')],
          } as StructurerOutcome
        },
      }
      const run = cycles(enrichment, s)

      expect((await run(0, ['n1'])).r.model.parkedIds).toEqual([])
      expect(await enrichment.get(key('a'))).toMatchObject({
        modelPending: true,
        modelAttempts: 1,
        nextDueAt: new Date(NOW.getTime() + 6 * H),
      })
      expect((await run(6 * H - 1, ['n1'])).sent).toBe(0)
      expect((await run(6 * H, ['n2'])).r.model.parkedIds).toEqual([])
      expect(await enrichment.get(key('a'))).toMatchObject({
        modelPending: true,
        modelAttempts: 2,
        nextDueAt: new Date(NOW.getTime() + 30 * H),
      })
      expect((await run(30 * H, ['n3'])).r.model.parkedIds).toEqual(['a'])
      expect(await enrichment.get(key('a'))).toMatchObject({
        modelPending: false,
        modelAttempts: 3,
        nextDueAt: new Date(NOW.getTime() + 102 * H),
      })
      expect(s.calls).toHaveLength(3)

      // Parked: the revisit finds the same content unchanged and the model is not asked again.
      await run(102 * H, ['n3'])
      expect(s.calls).toHaveLength(3)
      // New content is owed a fresh round: the counter starts over.
      await run(174 * H, ['n4'], { title: 'changed' })
      expect(s.calls).toHaveLength(4)
      expect(await enrichment.get(key('a'))).toMatchObject({ modelPending: true, modelAttempts: 1 })
    })

    it.each([
      ['a throw', new Error('boom')],
      [
        'nothing succeeding (EXTRACTOR_FAILED)',
        {
          kind: 'EXTRACTOR_FAILED',
          code: 'INVALID_OUTPUT',
          remainingIds: [],
          perRecordIssues: [failure('a')],
        },
      ],
      [
        'a stop on TIMEOUT',
        { kind: 'EXTRACTOR_FAILED', code: 'TIMEOUT', remainingIds: ['a'], perRecordIssues: [] },
      ],
      [
        'an outage',
        {
          kind: 'MODEL_UNAVAILABLE',
          code: 'PROVIDER_ERROR',
          remainingIds: ['a'],
          perRecordIssues: [],
        },
      ],
      [
        'the local-time limit',
        {
          kind: 'BUDGET_EXHAUSTED',
          cause: 'CYCLE_LIMIT',
          remainingIds: ['a'],
          perRecordIssues: [],
        },
      ],
      [
        'every route limit-blocked (H.2)',
        { kind: 'LIMITS_EXHAUSTED', remainingIds: ['a'], perRecordIssues: [] },
      ],
    ] as [string, StructurerOutcome | Error][])(
      'three cycles of %s park nothing and leave modelAttempts unchanged',
      async (_name, outcome) => {
        const enrichment = new InMemoryEnrichmentState()
        const s = fakeStructurer(outcome)
        const run = cycles(enrichment, s)
        for (const at of [0, 24 * H, 48 * H]) {
          const { r } = await run(at)
          expect(r.model.parkedIds).toEqual([])
          expect(await enrichment.get(key('a'))).toMatchObject({
            modelPending: true,
            modelAttempts: 0,
            nextDueAt: new Date(NOW.getTime() + at + 24 * H),
          })
        }
        expect(s.calls).toHaveLength(3)
      },
    )

    it('a timed-out record is offered last from the next cycle, and stays last while owed', async () => {
      const enrichment = new InMemoryEnrichmentState()
      const s = fakeStructurer({
        kind: 'EXTRACTOR_FAILED',
        code: 'TIMEOUT',
        remainingIds: ['a', 'b'],
        perRecordIssues: [],
      } as StructurerOutcome)
      const run = cycles(enrichment, s)
      await run(0, ['b'])
      expect(s.calls[0]?.records.map(({ id }) => id)).toEqual(['a', 'b'])
      expect((await enrichment.get(key('a')))?.modelOfferLast).toBe(true)
      expect((await enrichment.get(key('b')))?.modelOfferLast).toBe(false)
      await run(24 * H, ['b'])
      expect(s.calls[1]?.records.map(({ id }) => id)).toEqual(['b', 'a'])
      expect((await enrichment.get(key('a')))?.modelOfferLast).toBe(true)
    })
  })

  it('an unavailable model is a configuration state: nothing stays owed (SR-M-4)', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const s = fakeStructurer({
      kind: 'MODEL_UNAVAILABLE',
      code: 'NOT_CONFIGURED',
      remainingIds: ['a', 'b'],
      perRecordIssues: [],
    } as StructurerOutcome)
    const first = world({ routes: twoItems() })
    const r = await provider(first, { enrichment, model: { structurer: s, policy } }).p.collectHtml(
      config(),
      first.ctx,
    )
    expect(r.model.remainingIds).toEqual(['a', 'b'])
    expect(await enrichment.get(key('a'))).toMatchObject({
      modelPending: false,
      modelAttempts: 0,
      nextDueAt: new Date(NOW.getTime() + 72 * 60 * 60 * 1000),
    })
    const second = world({ routes: twoItems(), now: new Date(NOW.getTime() + 6 * 60 * 60 * 1000) })
    await provider(second, { enrichment, model: { structurer: s, policy } }).p.collectHtml(
      config(),
      second.ctx,
    )
    expect(second.sent).toEqual([page1])
    expect(s.calls).toHaveLength(1)
  })

  it('without a model nothing is pending', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const w = world({ routes: twoItems() })
    await provider(w, { enrichment }).p.collectHtml(config(), w.ctx)
    expect((await enrichment.get(key('a')))?.modelPending).toBe(false)
  })

  it('a full detail owes the model nothing', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const full = { description: 'd', location: 'l', employmentType: 'e', remote: true }
    const w = world({ routes: twoItems(full, full) })
    const s = fakeStructurer(extracted([]))
    await provider(w, { enrichment, model: { structurer: s, policy } }).p.collectHtml(
      config(),
      w.ctx,
    )
    expect((await enrichment.get(key('a')))?.modelPending).toBe(false)
  })

  it('a write-back that fails leaves the item pending and loses nothing else', async () => {
    const state = new InMemoryEnrichmentState()
    let puts = 0
    const enrichment: EnrichmentStatePort = {
      get: (k) => state.get(k),
      put: async (k, record) => {
        puts += 1
        if (puts > 2) throw new Error('db down')
        return state.put(k, record)
      },
    }
    const w = world({ routes: twoItems() })
    const r = await provider(w, {
      enrichment,
      model: { structurer: fakeStructurer(extracted(['a', 'b'])), policy },
    }).p.collectHtml(config(), w.ctx)
    expect(r.model.status).toBe('COMPLETE')
    expect((await state.get(key('a')))?.modelPending).toBe(true)
  })

  it.each(['DEADLINE', 'CANCELLED', 'METER_FAILED'] as const)(
    'a %s detail stop skips the model stage and leaves its candidates pending',
    async (reason) => {
      const enrichment = new InMemoryEnrichmentState()
      const controller = new AbortController()
      let now = NOW
      const w = world({ routes: twoItems() })
      w.ctx.signal = controller.signal
      w.ctx.deadline = new Date(NOW.getTime() + 10)
      w.ctx.now = () => now
      const inner = w.ctx.fetchText
      w.ctx.fetchText = async (req) => {
        const res = await inner(req)
        if (req.url === detailUrl('a')) {
          if (reason === 'DEADLINE') now = new Date(NOW.getTime() + 10)
          if (reason === 'CANCELLED') controller.abort()
        }
        return res
      }
      let reserves = 0
      const reserve = w.ctx.meter.reserve
      w.ctx.meter.reserve = async (unit, amount) => {
        reserves += 1
        if (reason === 'METER_FAILED' && reserves > 2) throw new Error('db down')
        return reserve(unit, amount)
      }
      const s = fakeStructurer(extracted(['a']))
      const r = await provider(w, { enrichment, model: { structurer: s, policy } }).p.collectHtml(
        config(),
        w.ctx,
      )
      expect(r.detail.stop).toBe(reason)
      expect(s.calls).toEqual([])
      expect(r.model).toMatchObject({ status: 'SKIPPED', reason })
      expect((await enrichment.get(key('a')))?.modelPending).toBe(true)
    },
  )

  it('a non-ending detail stop still runs the model stage', async () => {
    const w = world({ routes: twoItems() })
    const s = fakeStructurer(extracted(['a']))
    const r = await provider(w, {
      model: { structurer: s, policy },
      limits: { maxDetails: 1 },
    }).p.collectHtml(config(), w.ctx)
    expect(r.detail.stop).toBe('DETAIL_QUOTA')
    expect(s.calls).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Jev first: Stage C asks Jev before the hosted structurer (rule `jev-first.md`)
// ---------------------------------------------------------------------------

describe('Stage C asks Jev first; the hosted structurer only gets what Jev left', () => {
  const key = (id: string) => JSON.stringify(['THEHUB_HTML', 'board', id])
  type Q = DecisionRequest['questions'][number]
  /** A Jev double answering each question by `answer`, recording every request. */
  const jev = (answer: (q: Q) => DecisionAnswer) => {
    const calls: DecisionRequest[] = []
    const decision: DecisionPort = {
      decide: async (req) => {
        calls.push(req)
        return { ok: true, answers: req.questions.map(answer) }
      },
    }
    return { decision, calls }
  }
  const choice = (id: string, value: string, probabilities: Record<string, number> = {}) =>
    ({ id, kind: 'choice', value, confidence: 0.9, probabilities }) as const
  /** Remote yes, full time, location block 0, every block a description. */
  const answers = (q: Q): DecisionAnswer =>
    q.id === 'remote' || q.id === 'onsite'
      ? {
          id: q.id,
          kind: 'noul',
          value: q.id === 'remote',
          probability: q.id === 'remote' ? 0.9 : 0.1,
        }
      : q.id === 'employmentType'
        ? choice(q.id, 'FULL_TIME')
        : q.id === 'location'
          ? choice(q.id, 'b0')
          : choice(q.id, 'description', { description: 0.9, other: 0.1, title: 0, company: 0 })
  const allButRemote = { description: 'D', location: 'L', employmentType: 'FT' }
  const oneItem = (fields: HtmlDetailFields) => ({
    [page1]: { bodyText: listing([item('a')]) },
    [detailUrl('a')]: { bodyText: detail(fields) },
  })

  it('AC1: a record missing only remote -> one Jev noul, zero hosted calls, cleared', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const s = fakeStructurer(new Error('must not be called'))
    const { decision, calls } = jev(answers)
    const w = world({ routes: oneItem(allButRemote) })
    const r = await provider(w, {
      enrichment,
      model: { structurer: s, policy, decision },
    }).p.collectHtml(config(), w.ctx)
    expect(s.calls).toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0]!.questions.map((q) => [q.id, q.kind])).toEqual([
      ['remote', 'noul'],
      ['onsite', 'noul'],
    ])
    expect(r.enrichments.find((e) => e.id === 'a')).toMatchObject({
      fields: { ...allButRemote, remote: true },
      methods: { remote: 'MODEL', description: 'DETAIL_HTML' },
    })
    expect(r.model).toMatchObject({ status: 'COMPLETE', requested: 0, applied: 1 })
    expect(await enrichment.get(key('a'))).toMatchObject({ modelPending: false })
  })

  it('AC2: a record missing description + location -> Jev fills both, zero hosted calls', async () => {
    const s = fakeStructurer(new Error('must not be called'))
    const { decision, calls } = jev(answers)
    const page = { employmentType: 'FT', remote: false }
    const w = world({ routes: oneItem(page) })
    const r = await provider(w, { model: { structurer: s, policy, decision } }).p.collectHtml(
      config(),
      w.ctx,
    )
    expect(s.calls).toEqual([])
    // the fake detail page is one line, so it is the one block both picks name
    const text = detail(page)
    expect(r.enrichments.find((e) => e.id === 'a')?.fields).toEqual({
      ...page,
      location: text,
      description: text,
    })
    // a field B recovered is never asked
    const asked = calls.flatMap((c) => c.questions.map((q) => q.id))
    expect(asked).not.toContain('remote')
    expect(asked).not.toContain('employmentType')
  })

  it('AC3: Jev unavailable -> zero hosted calls, every record stays model-pending (owed)', async () => {
    const enrichment = new InMemoryEnrichmentState()
    const s = fakeStructurer(new Error('must not be called'))
    let asked = 0
    const decision: DecisionPort = {
      decide: async () => {
        asked += 1
        return { ok: false, code: 'NOT_CONFIGURED' }
      },
    }
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const w = world({ routes: twoItems() })
    const r = await provider(w, {
      enrichment,
      model: { structurer: s, policy, decision },
    }).p.collectHtml(config(), w.ctx)
    expect(s.calls).toEqual([])
    // the first failure stops the cycle: the second record is not asked of a Jev that is down
    expect(asked).toBe(1)
    // one line per cycle, counts only
    expect(log.mock.calls.map(([m]) => m)).toContain(
      JSON.stringify({ event: 'html_structuring', viaJev: 0, viaHosted: 0, deferred: 2 }),
    )
    log.mockRestore()
    expect(r.model).toMatchObject({
      status: 'PARTIAL',
      reason: 'JEV_UNAVAILABLE',
      remainingIds: ['a', 'b'],
    })
    for (const id of ['a', 'b']) {
      expect(await enrichment.get(key(id))).toMatchObject({
        modelPending: true,
        nextDueAt: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
      })
    }
  })

  it('AC5: Jev leaves one record a field unresolved -> hosted is called for that record only', async () => {
    const s = fakeStructurer({
      kind: 'EXTRACTED',
      extractionVersion: 'p1',
      perRecordIssues: [],
      records: [modelRecord('b', { description: 'hosted desc' })],
    })
    // Only b misses a description; Jev rates its every block `other`, so its pick is empty.
    const { decision } = jev((q) =>
      /^b\d+$/.test(q.id) ? choice(q.id, 'other', { other: 1, description: 0 }) : answers(q),
    )
    const enrichment = new InMemoryEnrichmentState()
    const w = world({
      routes: twoItems(allButRemote, { location: 'L', employmentType: 'FT', remote: true }),
    })
    const r = await provider(w, {
      enrichment,
      model: { structurer: s, policy, decision },
    }).p.collectHtml(config(), w.ctx)
    expect(s.calls).toHaveLength(1)
    expect(s.calls[0]!.records.map((x) => x.id)).toEqual(['b'])
    expect(r.enrichments.find((e) => e.id === 'b')?.fields.description).toBe('hosted desc')
    expect(r.enrichments.find((e) => e.id === 'a')?.fields.remote).toBe(true)
    // a by Jev, b by the hosted route: both counted, nothing left owed
    expect(r.model).toMatchObject({ status: 'COMPLETE', applied: 2, remainingIds: [] })
    expect(await enrichment.get(key('a'))).toMatchObject({ modelPending: false })
  })

  it('a source whose robots ai-input is no sends nothing to Jev either', async () => {
    const s = fakeStructurer({ kind: 'SKIPPED_AI_INPUT_NO' })
    const { decision, calls } = jev(answers)
    const w = world({ routes: twoItems(), robots: () => ({ ...allowed(), aiInput: 'no' }) })
    await provider(w, { model: { structurer: s, policy, decision } }).p.collectHtml(config(), w.ctx)
    expect(calls).toEqual([])
  })

  /** Jev answering `answers`, except an empty pick for a and an outage for any request about b. */
  const bDown = (bCode: 'NOT_CONFIGURED' | 'INVALID_OUTPUT') => {
    const calls: DecisionRequest[] = []
    const decision: DecisionPort = {
      decide: async (req) => {
        calls.push(req)
        if (JSON.stringify(req.state).includes('Berlin')) return { ok: false, code: bCode }
        return {
          ok: true,
          answers: req.questions.map((q) =>
            /^b\d+$/.test(q.id) ? choice(q.id, 'other', { other: 1, description: 0 }) : answers(q),
          ),
        }
      },
    }
    return { decision, calls }
  }
  const hostedForA = () =>
    fakeStructurer({
      kind: 'EXTRACTED',
      extractionVersion: 'p1',
      perRecordIssues: [],
      records: [modelRecord('a', { description: 'hosted desc' })],
    })
  // a misses only a description (Jev's pick is empty); b's page names Berlin
  const aAndB = () =>
    twoItems({ location: 'L', employmentType: 'FT', remote: true }, { location: 'Berlin' })

  it('R3: hosted finishes its share but Jev owes b -> PARTIAL, b remaining', async () => {
    const s = hostedForA()
    const { decision } = bDown('NOT_CONFIGURED')
    const w = world({ routes: aAndB() })
    const r = await provider(w, { model: { structurer: s, policy, decision } }).p.collectHtml(
      config(),
      w.ctx,
    )
    expect(s.calls.map((c) => c.records.map((x) => x.id))).toEqual([['a']])
    expect(r.model).toMatchObject({
      status: 'PARTIAL',
      reason: 'JEV_UNAVAILABLE',
      remainingIds: ['b'],
    })
  })

  it('R2: a per-record INVALID_OUTPUT is not an outage -> b goes to hosted too, nothing owed', async () => {
    const s = fakeStructurer({
      kind: 'EXTRACTED',
      extractionVersion: 'p1',
      perRecordIssues: [],
      records: [
        modelRecord('a', { description: 'hosted desc' }),
        modelRecord('b', { description: 'hosted b' }),
      ],
    })
    const { decision, calls } = bDown('INVALID_OUTPUT')
    const w = world({ routes: aAndB() })
    const r = await provider(w, { model: { structurer: s, policy, decision } }).p.collectHtml(
      config(),
      w.ctx,
    )
    // b was asked (its pick too, after the field request failed) and handed to hosted, not owed
    expect(calls.filter((c) => JSON.stringify(c.state).includes('Berlin')).length).toBeGreaterThan(
      1,
    )
    expect(s.calls.map((c) => c.records.map((x) => x.id))).toEqual([['a', 'b']])
    expect(r.model).toMatchObject({ status: 'COMPLETE', remainingIds: [] })
  })

  it('R4: an HTML body reaches Jev as visible text (no markup, no <head>)', async () => {
    const html =
      '<!doctype html><html><head><title>Acme careers</title><script>var city="Lviv"</script></head>' +
      '<body><nav>Home</nav><h1>Engineer</h1><p>Kyiv, Ukraine</p></body></html>'
    const s = fakeStructurer(new Error('must not be called'))
    // block 0 "Home", 1 "# Engineer", 2 "Kyiv, Ukraine"
    const { decision, calls } = jev((q) => (q.id === 'location' ? choice(q.id, 'b2') : answers(q)))
    const w = world({
      routes: { [page1]: { bodyText: listing([item('a')]) }, [detailUrl('a')]: { bodyText: html } },
    })
    const strategy: HtmlDiscoveryStrategy = {
      ...jsonStrategy,
      parseDetail: () => ({ description: 'D', employmentType: 'FT', remote: true }),
    }
    const r = await provider(w, {
      strategy,
      model: { structurer: s, policy, decision },
    }).p.collectHtml(config(), w.ctx)
    const sent = JSON.stringify(calls)
    expect(sent).toContain('Kyiv, Ukraine')
    for (const leak of ['<p>', '</h1>', 'Acme careers', 'Lviv', 'doctype']) {
      expect(sent).not.toContain(leak)
    }
    expect(r.enrichments.find((e) => e.id === 'a')?.fields.location).toBe('Kyiv, Ukraine')
  })

  const oneDetail = (html: string) =>
    world({
      routes: { [page1]: { bodyText: listing([item('a')]) }, [detailUrl('a')]: { bodyText: html } },
    })
  const describedStrategy: HtmlDiscoveryStrategy = {
    ...jsonStrategy,
    parseDetail: () => ({ description: 'D', employmentType: 'FT', remote: true }),
  }

  it('R6: an underscore email and a bold-split phone never reach Jev', async () => {
    const html =
      '<html><body><h1>Engineer</h1><p>Write to ivan_petrenko@example.com</p>' +
      '<p>Call <b>+38 050</b> 123 45 67</p><p>Kyiv</p></body></html>'
    const { decision, calls } = jev((q) => (q.id === 'location' ? choice(q.id, 'b3') : answers(q)))
    const w = oneDetail(html)
    await provider(w, {
      strategy: describedStrategy,
      model: { structurer: fakeStructurer(new Error('must not be called')), policy, decision },
    }).p.collectHtml(config(), w.ctx)
    const sent = JSON.stringify(calls)
    expect(sent).toContain('Kyiv')
    for (const leak of ['petrenko', 'example.com', '050', '123 45 67']) {
      expect(sent).not.toContain(leak)
    }
  })

  it('R7: on a page cut at the converter cap, a "none" location goes to the hosted route', async () => {
    const nav = '<p>menu item</p>'.repeat(2000) // ~20k of visible text before the posting
    const html = `<html><body><nav>${nav}</nav><h1>Engineer</h1><p>Kyiv</p></body></html>`
    const s = fakeStructurer({ kind: 'SKIPPED_AI_INPUT_NO' })
    const { decision } = jev((q) => (q.id === 'location' ? choice(q.id, 'none') : answers(q)))
    const w = oneDetail(html)
    await provider(w, {
      strategy: describedStrategy,
      model: { structurer: s, policy, decision },
    }).p.collectHtml(config(), w.ctx)
    expect(s.calls).toHaveLength(1)
  })

  it('R7 control: on a whole page, a "none" location settles without the hosted route', async () => {
    const s = fakeStructurer(new Error('must not be called'))
    const { decision } = jev((q) => (q.id === 'location' ? choice(q.id, 'none') : answers(q)))
    const w = oneDetail('<html><body><h1>Engineer</h1><p>Kyiv</p></body></html>')
    await provider(w, {
      strategy: describedStrategy,
      model: { structurer: s, policy, decision },
    }).p.collectHtml(config(), w.ctx)
    expect(s.calls).toHaveLength(0)
  })

  it('R8: a location picked from markdown carries no escape artifact', async () => {
    const html = '<html><body><h1>Engineer</h1><p>Kyiv_Office *North*</p></body></html>'
    const { decision } = jev((q) => (q.id === 'location' ? choice(q.id, 'b1') : answers(q)))
    const w = oneDetail(html)
    const r = await provider(w, {
      strategy: describedStrategy,
      model: { structurer: fakeStructurer(new Error('must not be called')), policy, decision },
    }).p.collectHtml(config(), w.ctx)
    expect(r.enrichments.find((e) => e.id === 'a')?.fields.location).toBe('Kyiv_Office *North*')
  })
})
