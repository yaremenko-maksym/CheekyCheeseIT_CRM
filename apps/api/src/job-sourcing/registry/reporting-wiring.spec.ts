import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FIXTURE_ROOT } from '../../test/fixture-provenance'
import { declaredCapBytesFor } from '../health/provider-facts'
import {
  __resetThrottleForTests,
  DEFAULT_MAX_BYTES,
  type BoundedFetchOptions,
} from '../http/bounded-fetch'
import type { ClaimedRun } from '../ownership/job-run-ledger'
import { buildManifest } from '../providers/manifest'
import { MANIFEST_VALIDATION_ADAPTERS } from '../providers/manifest.adapters'
import { MANIFEST_DEFINITIONS } from '../providers/manifest.definitions'
import type { ReportingJobSourceProvider } from '../providers/reporting-provider'
import { createJoobleProvider } from '../providers/sources/jooble.provider'
import { createReedProvider } from '../providers/sources/reed.provider'
import { createAdzunaProvider } from '../providers/sources/adzuna.provider'
import { createCareerjetProvider } from '../providers/sources/careerjet.provider'
import { JUSTJOIN_SITE } from '../providers/sources/justjoin.provider'
import { createJSearchProvider } from '../providers/sources/jsearch.provider'
import { createTheirStackProvider } from '../providers/sources/theirstack.provider'
import { createWeb3CareerProvider } from '../providers/sources/web3career.provider'
import { createFindworkProvider } from '../providers/sources/findwork.provider'
import { readQuotaCredential } from '../quota-credentials'
import { buildCollectionContext } from '../runtime/collection-context'
import { ReportingAdapter } from './registered-adapter'
import { REPORTING_WIRING } from './reporting-wiring'

// Backlog 341f: bounded-fetch resolves each hop's host before fetch; fetch is stubbed here, so is DNS.
// The gap between robots.txt and the next request is real time in production.
vi.mock('../providers/html/html-ports', async (original) => ({
  ...(await original<object>()),
  realSleep: async () => undefined,
}))
vi.mock('../http/egress-lookup', () => ({ assertEgressAllowed: async () => undefined }))

/**
 * r5 Task 2.5 T6, AC 1 and AC 2: every reporting adapter's declared hosts and byte caps reach the
 * transport, through the PRODUCTION context, for every manifest entry; and the transport refuses
 * anything off the list. A spy stands in for the transport; nothing leaves the process.
 */
const manifest = buildManifest({
  definitions: MANIFEST_DEFINITIONS,
  adapters: MANIFEST_VALIDATION_ADAPTERS,
  fixtureRoot: FIXTURE_ROOT,
})

const KEY = readQuotaCredential('jooble', () => 'wiring-spec-key')
/** A key AND its companion value (Adzuna's app id, Careerjet's egress IP), both fake. */
const PAIR = readQuotaCredential('adzuna', () => 'wiring-spec-key')
/** The adapters, the keyed ones built WITH a (fake) key so they reach the transport. */
const ADAPTERS: ReadonlyMap<string, ReportingJobSourceProvider> = new Map(
  [
    ...MANIFEST_VALIDATION_ADAPTERS.values(),
    createJoobleProvider({ credential: KEY }),
    createJSearchProvider({ credential: KEY }),
    createReedProvider({ credential: KEY }),
    createTheirStackProvider({ credential: KEY }),
    createWeb3CareerProvider({ credential: KEY }),
    createFindworkProvider({ credential: KEY }),
    createAdzunaProvider({ credential: PAIR }),
    createCareerjetProvider({ credential: PAIR }),
  ].map((p) => [p.type, p as unknown as ReportingJobSourceProvider]),
)

const MiB = 1024 * 1024
/**
 * What each type's requests declare, read off the adapters' own documented caps (hand-written here,
 * not computed from the constants, so a changed cap fails this table). `undefined` = no cap
 * declared, so the transport's 2 MiB default applies.
 */
const EXPECTED_MAX_BYTES: Readonly<Record<string, number | undefined>> = {
  ARBEITNOW_API: 24 * MiB,
  ASHBY_ATS: 10 * MiB,
  GREENHOUSE_ATS: 10 * MiB,
  HN_HIRING: 4 * MiB,
  // The first request is robots.txt (task sources-16, H-1), capped at the RFC 9309 500 KiB, for
  // all four sitemap sites; their sitemaps declare 8 MiB (JustJoin.it), 2 MiB (Landing.jobs, The
  // Hub) and 4 MiB (Next Level Jobs), pinned in their own specs.
  JUSTJOIN_HTML: 500 * 1024,
  LANDINGJOBS_HTML: 500 * 1024,
  // LaraJobs reads robots.txt first too (500 KiB); its sitemaps declare 1 MiB, pinned in its spec.
  LARAJOBS_RSS: 500 * 1024,
  LEVER_ATS: 10 * MiB,
  NEXTLEVELJOBS_HTML: 500 * 1024,
  // The first request is robots.txt, capped at the RFC 9309 500 KiB; listings declare 4 MiB.
  DICE_HTML: 500 * 1024,
  NOFLUFF_HTML: 500 * 1024,
  // Wave 3, sitemap family: the same robots.txt first request (their sitemaps declare 2 to 4 MiB).
  RELOCATEME_HTML: 500 * 1024,
  REACTJOBS_HTML: 500 * 1024,
  REMOTEIO_HTML: 500 * 1024,
  REMOTEFIRSTJOBS_HTML: 500 * 1024,
  JOBSPRESSO_HTML: 500 * 1024,
  // Prod runs read 2.0-3.7 MB; 10 MiB for this host only (sources payload headroom, 2026-12-12).
  GERMANTECHJOBS_API: 10 * MiB,
  RECRUITEE_ATS: 10 * MiB,
  SOLIDJOBS_RSS: 4 * MiB,
  THEHUB_HTML: 500 * 1024,
  WORKABLE_ATS: 10 * MiB,
  WWR_RSS: 4 * MiB,
}

/**
 * The types whose first request is robots.txt (500 KiB), with the cap their NEXT request (sitemap or
 * listing) declares. Hand-written for the same reason as the table above.
 */
const ROBOTS_FIRST_PAGE_CAP: Readonly<Record<string, number>> = {
  DICE_HTML: 4 * MiB,
  JOBSPRESSO_HTML: 2 * MiB,
  JUSTJOIN_HTML: 8 * MiB,
  LANDINGJOBS_HTML: 2 * MiB,
  LARAJOBS_RSS: 1 * MiB,
  NEXTLEVELJOBS_HTML: 4 * MiB,
  NOFLUFF_HTML: 4 * MiB,
  REACTJOBS_HTML: 2 * MiB,
  RELOCATEME_HTML: 2 * MiB,
  REMOTEFIRSTJOBS_HTML: 4 * MiB,
  REMOTEIO_HTML: 4 * MiB,
  THEHUB_HTML: 2 * MiB,
}

/** Allows everything and declares the one sitemap an adapter insists on (JustJoin.it's CDN). */
const ROBOTS_TXT = `User-agent: *\nAllow: /\nSitemap: ${JUSTJOIN_SITE.sitemapUrl}\n`

const RUN = (sourceType: string): ClaimedRun => ({
  runId: '00000000-0000-4000-8000-0000000000aa',
  ownerToken: 'w:1',
  fencingEpoch: 1,
  sourceId: '00000000-0000-4000-8000-0000000000bb',
  cycleId: '00000000-0000-4000-8000-0000000000cc',
  attemptId: 'run-x',
  accountKey: '#source:00000000-0000-4000-8000-0000000000bb',
  sourceType: sourceType as ClaimedRun['sourceType'],
  checkpoint: null,
})

interface Seen {
  readonly url: string
  readonly opts: BoundedFetchOptions
}

/**
 * One run of the entry's adapter through the production context. Every request is refused, except
 * robots.txt when the caller gives its body.
 */
async function firstRequestOf(entry: (typeof manifest.entries)[number], robotsTxt?: string) {
  const provider = ADAPTERS.get(entry.type)!
  const adapter = new ReportingAdapter(provider, REPORTING_WIRING[entry.type])
  const config = provider.parseConfig({ ...entry.config, configVersion: entry.configVersion })
  const hosts = adapter.allowedHostsFor(config)
  const seen: Seen[] = []
  const control = buildCollectionContext(
    {
      transport: async (url, opts) => {
        seen.push({ url, opts })
        if (robotsTxt !== undefined && url.endsWith('/robots.txt')) return robotsTxt
        throw new Error('wiring-spec: stop')
      },
      recordBan: async () => undefined,
      savePage: async () => undefined,
      now: () => new Date('2026-10-25T10:00:00Z'),
    },
    {
      run: RUN(entry.type),
      hostKey: entry.hostKey,
      floorHours: 0,
      banScope: undefined,
      allowedHosts: hosts,
      requestsPerRun: 100,
      meter: null,
      secrets: [],
      policyVersion: 1,
      deadline: new Date('2026-10-25T11:00:00Z'),
      leaseMs: 60_000,
      pageWriteTimeoutMs: 5_000,
    },
  )
  await provider.collectReport(config, control.ctx).catch(() => undefined)
  return { adapter, hosts, seen }
}

const wiredEntries = manifest.entries.filter((e) => REPORTING_WIRING[e.type] !== undefined)

describe('T6 AC 1: declared hosts and byte caps reach the transport, for every entry', () => {
  it('every reporting type is wired (legacy DOU is not a reporting type)', () => {
    // Task sources-04 wired the last one, Working Nomads: it had been a blocked stub with no fetch
    // path, and now has a real adapter. An unwired reporting type is refused TRANSPORT_NOT_WIRED at
    // claim, so this equality is what makes every type reachable at all.
    const reporting = [...MANIFEST_VALIDATION_ADAPTERS.keys()].sort()
    const wired = Object.keys(REPORTING_WIRING).sort()
    expect(reporting.filter((t) => !wired.includes(t))).toEqual([])
    expect(wired.filter((t) => !reporting.includes(t as never))).toEqual([])
    expect(wired).toHaveLength(45)
  })

  it('Arbeitnow is pinned to exactly www.arbeitnow.com', () => {
    expect(REPORTING_WIRING.ARBEITNOW_API?.allowedHosts).toEqual(['www.arbeitnow.com'])
  })

  it('every one-host type is pinned to its literal host, with a version (hand-written table)', () => {
    const fixed: Record<string, string> = {
      ADZUNA_API: 'api.adzuna.com',
      CAREERJET_API: 'search.api.careerjet.net',
      ARBEITNOW_API: 'www.arbeitnow.com',
      ASHBY_ATS: 'api.ashbyhq.com',
      DJINNI_RSS: 'djinni.co',
      EUREMOTEJOBS_RSS: 'euremotejobs.com',
      GREENHOUSE_ATS: 'boards-api.greenhouse.io',
      HIMALAYAS_API: 'himalayas.app',
      HN_HIRING: 'hn.algolia.com',
      JOBGETHER_API: 'jobgether.com',
      JOBICY_API: 'jobicy.com',
      JOOBLE_API: 'jooble.org',
      JSEARCH_API: 'jsearch.p.rapidapi.com',
      LANDINGJOBS_HTML: 'landing.jobs',
      NEXTLEVELJOBS_HTML: 'nextleveljobs.eu',
      DICE_HTML: 'www.dice.com',
      NOFLUFF_HTML: 'nofluffjobs.com',
      REED_API: 'www.reed.co.uk',
      REMOTEOK_API: 'remoteok.com',
      REMOTIVE_API: 'remotive.com',
      SMARTRECRUITERS_ATS: 'api.smartrecruiters.com',
      THEHUB_HTML: 'thehub.io',
      THEIRSTACK_API: 'api.theirstack.com',
      WORKABLE_ATS: 'apply.workable.com',
      WWR_RSS: 'weworkremotely.com',
      WEB3CAREER_API: 'web3.career',
      FINDWORK_API: 'findwork.dev',
    }
    for (const [type, host] of Object.entries(fixed)) {
      const wiring = REPORTING_WIRING[type as keyof typeof REPORTING_WIRING]
      expect(wiring?.allowedHosts, type).toEqual([host])
      expect(wiring?.adapterVersion, type).toMatch(/^[a-z0-9-]+-\d+$/)
    }
    // JustJoin.it: the site and the CDN its sitemaps are read from.
    expect(REPORTING_WIRING.JUSTJOIN_HTML?.allowedHosts).toEqual([
      'justjoin.it',
      'public.justjoin.com',
    ])
    // the three config-dependent ones are functions (covered per entry below)
    for (const type of ['LEVER_ATS', 'PERSONIO_ATS', 'RECRUITEE_ATS'] as const) {
      expect(typeof REPORTING_WIRING[type]?.allowedHosts, type).toBe('function')
      expect(REPORTING_WIRING[type]?.adapterVersion, type).toMatch(/^[a-z0-9-]+-\d+$/)
    }
  })

  it('the robots-first table is exactly the types whose first request is robots.txt', () => {
    const robotsFirst = Object.entries(EXPECTED_MAX_BYTES)
      .filter(([, cap]) => cap === 500 * 1024)
      .map(([type]) => type)
    expect(Object.keys(ROBOTS_FIRST_PAGE_CAP).sort()).toEqual(robotsFirst.sort())
  })

  it.each(Object.entries(ROBOTS_FIRST_PAGE_CAP))(
    '%s: past robots.txt it declares its page cap, and the health cap is the larger of it and the detail default',
    async (type, pageCap) => {
      const entry = wiredEntries.find((e) => e.type === type)!
      const { seen } = await firstRequestOf(entry, ROBOTS_TXT)
      const page = seen.find((s) => !s.url.endsWith('/robots.txt'))
      expect(page?.opts.maxBytes).toBe(pageCap)
      expect(declaredCapBytesFor(entry.type)).toBe(Math.max(pageCap, DEFAULT_MAX_BYTES))
    },
  )

  it('the manifest has entries for the wired types, so the run below is not vacuous', () => {
    expect(wiredEntries.length).toBeGreaterThanOrEqual(30)
  })

  it.each(wiredEntries.map((e) => [e.id, e] as const))(
    '%s: the spy sees the adapter`s hosts and its declared maxBytes, and every request stays on them',
    async (_id, entry) => {
      const { adapter, hosts, seen } = await firstRequestOf(entry)
      expect(adapter.transportWired).toBe(true)
      expect(adapter.adapterVersion).toMatch(/^[a-z0-9-]+-\d+$/)
      expect(hosts.length).toBeGreaterThan(0)
      expect(seen.length).toBeGreaterThan(0)
      for (const s of seen) {
        expect(s.opts.allowedHosts).toEqual(hosts)
        expect(hosts).toContain(new URL(s.url).host)
        expect(s.opts.maxBytes).toBe(EXPECTED_MAX_BYTES[entry.type])
        // The health near-cap reads the same cap the request declares (no second table drifting).
        // A robots-first type is compared on its next request, in the table test above.
        if (entry.type in ROBOTS_FIRST_PAGE_CAP) continue
        expect(declaredCapBytesFor(entry.type), entry.type).toBe(
          s.opts.maxBytes ?? DEFAULT_MAX_BYTES,
        )
      }
    },
  )

  describe('a config without the field its host is built from is refused, not guessed', () => {
    const hostsOf = (type: 'LEVER_ATS' | 'PERSONIO_ATS' | 'RECRUITEE_ATS', fields: object) => {
      const allowed = REPORTING_WIRING[type]!.allowedHosts as (c: object) => readonly string[]
      return allowed({ configVersion: 1, namespace: 'ns-x', ...fields })
    }

    it('reads the board, tld and region of a valid config', () => {
      expect(hostsOf('LEVER_ATS', { region: 'eu' })).toEqual(['api.eu.lever.co'])
      expect(hostsOf('PERSONIO_ATS', { board: 'acme', tld: 'com' })).toEqual([
        'acme.jobs.personio.com',
      ])
      expect(hostsOf('RECRUITEE_ATS', { board: 'acme' })).toEqual(['acme.recruitee.com'])
    })

    it.each([
      ['RECRUITEE_ATS', {}, 'board'],
      ['RECRUITEE_ATS', { board: '' }, 'board'],
      ['RECRUITEE_ATS', { board: 7 }, 'board'],
      ['PERSONIO_ATS', { tld: 'de' }, 'board'],
      ['PERSONIO_ATS', { board: 'acme' }, 'tld'],
      ['LEVER_ATS', {}, 'region'],
    ] as const)('%s with %j names the missing %s', (type, fields, key) => {
      expect(() => hostsOf(type, fields)).toThrow(new TypeError(`source config ns-x has no ${key}`))
    })

    it.each(['mars', 'constructor', 'toString'])('Lever refuses the region %s', (region) => {
      expect(() => hostsOf('LEVER_ATS', { region })).toThrow(
        new TypeError(`unknown Lever region ${region}`),
      )
    })
  })

  it('a tenant adapter is pinned to the tenant`s own host, never its apex', async () => {
    const byId = (id: string) => manifest.entries.find((e) => e.id === id)!
    expect((await firstRequestOf(byId('recruitee.board.bunq'))).hosts).toEqual([
      'bunq.recruitee.com',
    ])
    expect((await firstRequestOf(byId('personio.board.westwing'))).hosts).toEqual([
      'westwing.jobs.personio.de',
    ])
    expect((await firstRequestOf(byId('lever.board.eu.siteimprove'))).hosts).toEqual([
      'api.eu.lever.co',
    ])
    expect((await firstRequestOf(byId('lever.board.spotify'))).hosts).toEqual(['api.lever.co'])
  })

  it('an adapter with no wiring is not transport-wired (the claim refuses it)', () => {
    const provider = ADAPTERS.get('JOOBLE_API')!
    expect(new ReportingAdapter(provider).transportWired).toBe(false)
    expect(new ReportingAdapter(provider, { allowedHosts: [] }).transportWired).toBe(false)
    expect(new ReportingAdapter(provider, { allowedHosts: () => [] }).transportWired).toBe(true)
  })
})

describe('T6 AC 2: the production transport refuses an unlisted host and a redirect off the list', () => {
  const arbeitnow = () =>
    buildCollectionContext(
      {
        recordBan: async () => undefined,
        savePage: async () => undefined,
      },
      {
        run: RUN('ARBEITNOW_API'),
        hostKey: 'www.arbeitnow.com',
        floorHours: 0,
        banScope: undefined,
        allowedHosts: REPORTING_WIRING.ARBEITNOW_API!.allowedHosts as readonly string[],
        requestsPerRun: 100,
        meter: null,
        secrets: [],
        policyVersion: 1,
        deadline: new Date(Date.now() + 60_000),
        leaseMs: 60_000,
        pageWriteTimeoutMs: 5_000,
      },
    ).ctx

  beforeEach(() => __resetThrottleForTests())
  afterEach(() => vi.unstubAllGlobals())

  it.each(['https://arbeitnow.com/api/job-board-api', 'https://evil.example/api'])(
    'a request to %s is refused before anything is sent',
    async (url) => {
      const f = vi.fn()
      vi.stubGlobal('fetch', f)
      await expect(arbeitnow().fetchText({ url })).rejects.toThrow('host not allowed')
      expect(f).not.toHaveBeenCalled()
    },
  )

  it('a redirect from the pinned host to its apex is refused before the second request', async () => {
    const f = vi.fn().mockResolvedValueOnce(
      Object.defineProperty(
        new Response(null, {
          status: 302,
          headers: { location: 'https://arbeitnow.com/api/job-board-api' },
        }),
        'url',
        { value: 'https://www.arbeitnow.com/api/job-board-api' },
      ),
    )
    vi.stubGlobal('fetch', f)
    await expect(
      arbeitnow().fetchText({ url: 'https://www.arbeitnow.com/api/job-board-api' }),
    ).rejects.toThrow('host not allowed')
    expect(f).toHaveBeenCalledTimes(1)
  })
})
