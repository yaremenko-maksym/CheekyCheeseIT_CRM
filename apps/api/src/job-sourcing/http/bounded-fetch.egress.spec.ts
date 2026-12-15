import dns, { type LookupAddress } from 'node:dns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
