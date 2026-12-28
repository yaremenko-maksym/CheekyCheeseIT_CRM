import dns, { type LookupAddress } from 'node:dns'
import { getEventListeners } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { assertEgressAllowed, guardedLookup, isForbiddenAddress } from './egress-lookup'

describe('isForbiddenAddress', () => {
  it.each([
    ['127.0.0.1', true],
    ['127.255.255.254', true],
    ['::1', true],
    ['0.0.0.0', true],
    ['0.1.2.3', true],
    ['::', true],
    ['10.0.0.5', true],
    ['172.16.0.1', true],
    ['172.31.255.255', true],
    ['192.168.1.1', true],
    ['169.254.169.254', true],
    ['fe80::1', true],
    ['100.64.0.1', true],
    ['100.127.255.255', true],
    ['fc00::1', true],
    ['fd00::1', true],
    ['224.0.0.1', true],
    ['239.255.255.255', true],
    ['ff02::1', true],
    ['::ffff:192.168.1.1', true],
    ['::ffff:c0a8:101', true],
    ['::ffff:127.0.0.1', true],
    ['64:ff9b::a00:5', true],
    ['64:ff9b::1:0:0', false],
    ['2002:a00:5::1', true],
    ['2003::1', false],
    ['192.0.0.1', true],
    ['192.0.1.1', false],
    ['192.0.2.1', true],
    ['192.0.3.1', false],
    ['192.88.99.1', true],
    ['192.88.100.1', false],
    ['198.18.0.1', true],
    ['198.19.255.255', true],
    ['198.17.255.255', false],
    ['198.20.0.1', false],
    ['198.51.100.1', true],
    ['198.51.101.1', false],
    ['203.0.113.1', true],
    ['203.0.114.1', false],
    ['240.0.0.1', true],
    ['255.255.255.255', true],
    ['::ffff:198.18.0.1', true],
    ['::a00:5', true],
    ['::1:0:0:0', false],
    ['::ffff:0:a00:5', true],
    ['64:ff9b:1::a00:5', true],
    ['64:ff9b:2::1', false],
    ['100::1', true],
    ['100:0:0:1::1', true],
    ['100:0:0:2::1', false],
    ['2001::1', true],
    ['2001:1::1', false],
    ['2001:2::1', true],
    ['2001:2:1::1', false],
    ['2001:f::1', false],
    ['2001:10::1', true],
    ['2001:1f:ffff::1', true],
    ['2001:20::1', true],
    ['2001:2f:ffff::1', true],
    ['2001:30::1', false],
    ['3ffe::1', false],
    ['3fff::1', true],
    ['3fff:fff::1', true],
    ['3fff:1000::1', false],
    ['2001:db8::1', true],
    ['2001:db9::1', false],
    ['5f00::1', true],
    ['5f01::1', false],
    ['fec0::1', true],
    ['not-an-ip', true],
    ['', true],
    ['93.184.216.34', false],
    ['8.8.8.8', false],
    ['172.32.0.1', false],
    ['100.128.0.1', false],
    ['2606:2800:220:1:248:1893:25c8:1946', false],
    ['::ffff:93.184.216.34', false],
  ])('%s -> %s', (ip, forbidden) => {
    expect(isForbiddenAddress(ip)).toBe(forbidden)
  })
})

type LookupResult = {
  err: NodeJS.ErrnoException | null
  address: string | LookupAddress[]
  family: number | undefined
}

function stubResolution(addresses: LookupAddress[]) {
  return vi
    .spyOn(dns, 'lookup')
    .mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
    ) => cb(null, addresses)) as unknown as typeof dns.lookup)
}

function run(options: dns.LookupOptions): Promise<LookupResult> {
  return new Promise((resolve) =>
    guardedLookup('feed.example.com', options, (err, address, family) =>
      resolve({ err, address, family }),
    ),
  )
}

describe('guardedLookup', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([
    '127.0.0.1',
    '10.0.0.5',
    '::ffff:192.168.1.1',
    'fd00::1',
    '64:ff9b::a00:5',
    '2002:a00:5::1',
  ])('refuses a host resolving to %s', async (ip) => {
    stubResolution([{ address: ip, family: ip.includes(':') ? 6 : 4 }])
    const { err } = await run({ all: true })
    expect(err?.code).toBe('EGRESS_FORBIDDEN_ADDRESS')
  })

  it('refuses when ANY resolved address is forbidden (no partial use)', async () => {
    stubResolution([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.5', family: 4 },
    ])
    expect((await run({ all: true })).err?.code).toBe('EGRESS_FORBIDDEN_ADDRESS')
    const single = await run({})
    expect(single.err?.code).toBe('EGRESS_FORBIDDEN_ADDRESS')
    // The code leads the persisted message, and no address is handed to the socket.
    expect(single.err?.message).toBe(
      'EGRESS_FORBIDDEN_ADDRESS: feed.example.com resolves to a forbidden address',
    )
    expect(single.address).toBe('')
  })

  it('refuses an empty resolution', async () => {
    stubResolution([])
    const result = await run({ all: true })
    expect(result.err?.code).toBe('EGRESS_FORBIDDEN_ADDRESS')
    expect(result.err?.message).toBe(
      'EGRESS_FORBIDDEN_ADDRESS: feed.example.com resolves to no address',
    )
    expect(result.address).toBe('')
  })

  it('allows a public address in the shape the caller asked for, from one resolution', async () => {
    const spy = stubResolution([{ address: '93.184.216.34', family: 4 }])
    expect(await run({ all: true })).toEqual({
      err: null,
      address: [{ address: '93.184.216.34', family: 4 }],
      family: undefined,
    })
    expect(await run({ family: 4 })).toEqual({ err: null, address: '93.184.216.34', family: 4 })
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy.mock.calls[1]?.[1]).toEqual({ family: 4, all: true })
  })

  it('passes a resolver error through unchanged', async () => {
    const failure = Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })
    vi.spyOn(dns, 'lookup').mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: (err: NodeJS.ErrnoException) => void,
    ) => cb(failure)) as unknown as typeof dns.lookup)
    const result = await run({ all: true })
    expect(result.err).toBe(failure)
    expect(result.address).toBe('')
  })
})

describe('assertEgressAllowed', () => {
  afterEach(() => vi.restoreAllMocks())

  it('resolves for a public host and rejects with the code for a private one', async () => {
    stubResolution([{ address: '93.184.216.34', family: 4 }])
    await expect(assertEgressAllowed('feed.example.com')).resolves.toBeUndefined()
    vi.restoreAllMocks()
    stubResolution([{ address: '10.0.0.5', family: 4 }])
    await expect(assertEgressAllowed('feed.example.com')).rejects.toMatchObject({
      code: 'EGRESS_FORBIDDEN_ADDRESS',
    })
  })

  it('rejects with the abort reason without resolving when the signal is already aborted', async () => {
    const spy = stubResolution([{ address: '93.184.216.34', family: 4 }])
    const reason = new Error('deadline')
    await expect(assertEgressAllowed('feed.example.com', AbortSignal.abort(reason))).rejects.toBe(
      reason,
    )
    expect(spy).not.toHaveBeenCalled()
  })

  it('rejects with the abort reason when the signal fires while the resolver hangs', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation((() => undefined) as unknown as typeof dns.lookup)
    const controller = new AbortController()
    const pending = assertEgressAllowed('feed.example.com', controller.signal)
    const reason = new Error('timeout')
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
  })

  it('leaves no abort listener on the caller`s signal once the lookup settles', async () => {
    const controller = new AbortController()
    stubResolution([{ address: '93.184.216.34', family: 4 }])
    await expect(
      assertEgressAllowed('feed.example.com', controller.signal),
    ).resolves.toBeUndefined()
    vi.restoreAllMocks()
    stubResolution([{ address: '10.0.0.5', family: 4 }])
    await expect(assertEgressAllowed('feed.example.com', controller.signal)).rejects.toMatchObject({
      code: 'EGRESS_FORBIDDEN_ADDRESS',
    })
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })
})
