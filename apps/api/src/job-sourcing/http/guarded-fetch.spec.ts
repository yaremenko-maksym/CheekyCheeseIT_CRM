import dns, { type LookupAddress } from 'node:dns'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetThrottleForTests, boundedFetchText } from './bounded-fetch'
import { DouRssProvider } from '../dou.provider'
import { guardedFetch } from './guarded-fetch'

/** Backlog 341f: the real global `fetch` on the real dispatcher; only `dns.lookup` is stubbed. */
type LookupCallback = (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void

/** A name that is public for the check before the request and private for the connection (rebinding). */
function rebindTo(privateAddress: string) {
  return vi
    .spyOn(dns, 'lookup')
    .mockImplementation(((_host: string, _opts: unknown, cb: LookupCallback) =>
      cb(null, [{ address: privateAddress, family: 4 }])) as unknown as typeof dns.lookup)
    .mockImplementationOnce(((_host: string, _opts: unknown, cb: LookupCallback) =>
      cb(null, [{ address: '93.184.216.34', family: 4 }])) as unknown as typeof dns.lookup)
}

const refusal = {
  code: 'EGRESS_FORBIDDEN_ADDRESS',
  message: expect.stringMatching(/^EGRESS_FORBIDDEN_ADDRESS: /),
}

let server: Server | undefined

beforeEach(() => __resetThrottleForTests())
afterEach(async () => {
  vi.restoreAllMocks()
  const running = server
  server = undefined
  if (running) await new Promise((resolve) => running.close(resolve))
})

describe('a DNS answer that turns private after the check (341f)', () => {
  it('refuses the connection of a source request', async () => {
    const lookup = rebindTo('127.0.0.1')
    await expect(
      boundedFetchText('https://api.example.test/x', {
        allowedHosts: ['api.example.test'],
        minGapMs: 0,
      }),
    ).rejects.toMatchObject(refusal)
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('refuses the connection of the DOU feed', async () => {
    const lookup = rebindTo('127.0.0.1')
    await expect(new DouRssProvider().collect()).rejects.toMatchObject(refusal)
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})

describe('guardedFetch', () => {
  it('answers like the global fetch: status, headers and a decoded body', async () => {
    server = createServer((req, res) => {
      const parts: Buffer[] = []
      req.on('data', (part: Buffer) => parts.push(part))
      req.on('end', () => {
        res.writeHead(200, { 'content-encoding': 'gzip', 'x-method': String(req.method) })
        res.end(gzipSync(Buffer.concat(parts)))
      })
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo

    // An address, not a name: nothing is looked up, so the loopback server stays reachable.
    const response = await guardedFetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      body: 'відповідь',
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('x-method')).toBe('POST')
    await expect(response.text()).resolves.toBe('відповідь')
  })

  it('rethrows any other failure unchanged', async () => {
    vi.spyOn(dns, 'lookup').mockImplementation(((
      _host: string,
      _opts: unknown,
      cb: LookupCallback,
    ) =>
      cb(
        Object.assign(new Error('gone'), { code: 'ENOTFOUND' }),
        [],
      )) as unknown as typeof dns.lookup)
    await expect(guardedFetch('https://api.example.test/', {})).rejects.toMatchObject({
      name: 'TypeError',
      message: 'fetch failed',
      cause: { code: 'ENOTFOUND' },
    })
  })
})
