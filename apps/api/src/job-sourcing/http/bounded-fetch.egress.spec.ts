import dns, { type LookupAddress } from 'node:dns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { JobSourceType } from '@crm/shared'
import { FIXTURE_ROOT } from '../../test/fixture-provenance'
import type { ClaimedRun } from '../ownership/job-run-ledger'
import { buildManifest } from '../providers/manifest'
import { MANIFEST_VALIDATION_ADAPTERS } from '../providers/manifest.adapters'
import { MANIFEST_DEFINITIONS } from '../providers/manifest.definitions'
import type { ReportingJobSourceProvider } from '../providers/reporting-provider'
import { ReportingAdapter } from '../registry/registered-adapter'
import { REPORTING_WIRING } from '../registry/reporting-wiring'
import { buildCollectionContext } from '../runtime/collection-context'
import { __resetThrottleForTests, boundedFetchText } from './bounded-fetch'

/** Backlog 341f: the DEFAULT egress check (real `guardedLookup`), with only `dns.lookup` stubbed. */
const hosts = ['api.example.test', 'cdn.example.test']

function resolveAs(table: Record<string, string>) {
  return vi.spyOn(dns, 'lookup').mockImplementation(((
    host: string,
    _opts: unknown,
    cb: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
  ) => {
    const address = table[host] ?? '93.184.216.34'
    cb(null, [{ address, family: address.includes(':') ? 6 : 4 }])
  }) as unknown as typeof dns.lookup)
}

beforeEach(() => __resetThrottleForTests())
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('boundedFetchText — egress check before each hop (341f)', () => {
  it('refuses a host resolving to a private address and sends no request', async () => {
    resolveAs({ 'api.example.test': '10.0.0.5' })
    const f = vi.fn()
    vi.stubGlobal('fetch', f)
    await expect(
      boundedFetchText('https://api.example.test/x', { allowedHosts: hosts, minGapMs: 0 }),
    ).rejects.toMatchObject({
      code: 'EGRESS_FORBIDDEN_ADDRESS',
      message: expect.stringMatching(/^EGRESS_FORBIDDEN_ADDRESS: api\.example\.test /),
    })
    expect(f).not.toHaveBeenCalled()
  })

  it('refuses a redirect to a host resolving to loopback before the second request', async () => {
    resolveAs({ 'cdn.example.test': '127.0.0.1' })
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('', { status: 302, headers: { location: 'https://cdn.example.test/y' } }),
      )
    vi.stubGlobal('fetch', f)
    await expect(
      boundedFetchText('https://api.example.test/x', { allowedHosts: hosts, minGapMs: 0 }),
    ).rejects.toMatchObject({ code: 'EGRESS_FORBIDDEN_ADDRESS' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('lets a public answer through', async () => {
    const lookup = resolveAs({})
    const f = vi.fn().mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', f)
    await expect(
      boundedFetchText('https://api.example.test/x', { allowedHosts: hosts, minGapMs: 0 }),
    ).resolves.toBe('ok')
    expect(lookup).toHaveBeenCalledWith('api.example.test', { all: true }, expect.any(Function))
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('uses an injected egressCheck instead of DNS', async () => {
    const lookup = resolveAs({})
    const egressCheck = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response('ok', { status: 200 })))
    await boundedFetchText('https://api.example.test/x', {
      allowedHosts: hosts,
      minGapMs: 0,
      egressCheck,
    })
    expect(egressCheck).toHaveBeenCalledWith('api.example.test', expect.any(AbortSignal))
    expect(lookup).not.toHaveBeenCalled()
  })
})

describe('a refused hop through the production context degrades the run (341f)', () => {
  const manifest = buildManifest({
    definitions: MANIFEST_DEFINITIONS,
    adapters: MANIFEST_VALIDATION_ADAPTERS,
    fixtureRoot: FIXTURE_ROOT,
  })

  // The real adapter, the PRODUCTION context, the real `boundedFetchText`; only DNS is stubbed.
  it.each(['GREENHOUSE_ATS', 'WWR_RSS'] as const)(
    '%s: the batch reports TRANSIENT_NETWORK with the egress code, no request is sent',
    async (type: JobSourceType) => {
      vi.spyOn(dns, 'lookup').mockImplementation(((
        _host: string,
        _opts: unknown,
        cb: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
      ) => cb(null, [{ address: '10.0.0.5', family: 4 }])) as unknown as typeof dns.lookup)
      const f = vi.fn()
      vi.stubGlobal('fetch', f)
      const entry = manifest.entries.find((e) => e.type === type)!
      const provider = MANIFEST_VALIDATION_ADAPTERS.get(
        type,
      ) as unknown as ReportingJobSourceProvider
      const adapter = new ReportingAdapter(provider, REPORTING_WIRING[type])
      const config = provider.parseConfig({ ...entry.config, configVersion: entry.configVersion })
      const run: ClaimedRun = {
        runId: '00000000-0000-4000-8000-0000000000aa',
        ownerToken: 'w:1',
        fencingEpoch: 1,
        sourceId: '00000000-0000-4000-8000-0000000000bb',
        cycleId: '00000000-0000-4000-8000-0000000000cc',
        attemptId: 'run-x',
        accountKey: '#source:00000000-0000-4000-8000-0000000000bb',
        sourceType: type,
        checkpoint: null,
      }
      const { ctx } = buildCollectionContext(
        { recordBan: async () => undefined, savePage: async () => undefined },
        {
          run,
          hostKey: entry.hostKey,
          floorHours: 0,
          banScope: undefined,
          allowedHosts: adapter.allowedHostsFor(config),
          requestsPerRun: 100,
          meter: null,
          secrets: [],
          policyVersion: 1,
          deadline: new Date(Date.now() + 60_000),
          leaseMs: 60_000,
          pageWriteTimeoutMs: 5_000,
        },
      )
      const batch = await provider.collectReport(config, ctx)
      expect(f).not.toHaveBeenCalled()
      expect(batch.observations).toHaveLength(0)
      expect(batch.requests[0]?.error).toMatchObject({
        code: 'TRANSIENT_NETWORK',
        message: expect.stringMatching(/^EGRESS_FORBIDDEN_ADDRESS: /),
      })
    },
  )
})
