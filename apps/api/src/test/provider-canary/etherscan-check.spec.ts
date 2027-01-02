import { afterEach, describe, expect, it, vi } from 'vitest'
import { CANARY_TX, etherscanCheck } from './etherscan-check'
import { runCheck } from './run-checks'

// Global fetch is stubbed in every case: the production EtherscanService runs, no network is used.
const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const pad = (addr: string) => `0x${addr.slice(2).padStart(64, '0')}`

function chain(opts: { amountMinor?: string; to?: string; status?: string; txFound?: boolean }) {
  const block = '0x112a880' // 18,000,000
  const amount = BigInt(opts.amountMinor ?? CANARY_TX.amountMinor)
  const replies: Record<string, unknown> = {
    eth_getTransactionByHash:
      opts.txFound === false
        ? null
        : { hash: CANARY_TX.hash, blockNumber: block, from: pad('0x01').slice(0, 42), to: USDT },
    eth_getTransactionReceipt: {
      transactionHash: CANARY_TX.hash,
      blockNumber: block,
      status: opts.status ?? '0x1',
      logs: [
        {
          address: USDT,
          blockNumber: block,
          transactionHash: CANARY_TX.hash,
          topics: [
            TRANSFER,
            pad('0x0000000000000000000000000000000000000001'),
            pad(opts.to ?? CANARY_TX.recipient),
          ],
          data: `0x${amount.toString(16).padStart(64, '0')}`,
        },
      ],
    },
    eth_blockNumber: '0x1500000',
  }
  const fetchStub = vi.fn(async (url: string) => {
    const action = new URL(url).searchParams.get('action') ?? ''
    return {
      ok: true,
      status: 200,
      json: async () => ({ jsonrpc: '2.0', result: replies[action] ?? null }),
    }
  })
  vi.stubGlobal('fetch', fetchStub)
  return fetchStub
}

const ENV = { ETHERSCAN_API_KEY: 'fake-etherscan-key' }

describe('etherscanCheck (production EtherscanService, stubbed fetch)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('the known public transfer verifies: ok, in at most 3 calls', async () => {
    const fetchStub = chain({})
    expect(await etherscanCheck().run(ENV)).toEqual({ outcome: 'ok', count: 1 })
    expect(fetchStub.mock.calls.length).toBeLessThanOrEqual(3)
  })

  it('a different amount is a schema mismatch, never ok', async () => {
    chain({ amountMinor: '1' })
    expect(await etherscanCheck().run(ENV)).toEqual({
      outcome: 'failed',
      failure: 'schema_mismatch',
    })
  })

  it('a different recipient is a schema mismatch, never ok', async () => {
    chain({ to: '0x2222222222222222222222222222222222222222' })
    expect(await etherscanCheck().run(ENV)).toEqual({
      outcome: 'failed',
      failure: 'schema_mismatch',
    })
  })

  it('a tx the explorer cannot find is empty', async () => {
    chain({ txFound: false })
    expect(await etherscanCheck().run(ENV)).toEqual({ outcome: 'failed', failure: 'empty' })
  })

  const http = (status: number) => async () => ({ ok: false, status, json: async () => ({}) })
  const page = { ok: true, status: 200, json: () => Promise.reject(new SyntaxError('<html>')) }
  const says = (body: unknown) => async () => ({ ok: true, status: 200, json: async () => body })

  it.each([
    ['answers 5xx', http(502), 'provider_error'],
    ['refuses the key', says({ status: '0', result: 'Invalid API Key' }), 'rejected'],
    ['is out of quota', http(429), 'rate_limited'],
    ['cannot be reached', () => Promise.reject(new TypeError('fetch failed')), 'unreachable'],
    ['sends a page for JSON', () => Promise.resolve(page), 'provider_error'],
    ['answers in another outer shape', says({}), 'provider_error'],
    ['gives a wrong answer in a valid reply', says({ result: true }), 'schema_mismatch'],
  ])('an explorer that %s', async (_label, reply, failure) => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(reply))
    const pending = etherscanCheck().run(ENV)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await pending).toEqual({ outcome: 'failed', failure })
  })

  it('a page for JSON is tried once more by the runner, a wrong answer is not', async () => {
    // The explorer works again when the runner has waited.
    const wait = vi.fn(async () => {
      chain({})
    })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(page))
    expect(await runCheck(etherscanCheck(), ENV, wait)).toEqual({ outcome: 'ok', count: 1 })
    expect(wait).toHaveBeenCalledTimes(1)

    vi.stubGlobal('fetch', vi.fn(says({ result: true })))
    expect(await runCheck(etherscanCheck(), ENV, wait)).toMatchObject({
      failure: 'schema_mismatch',
    })
    expect(wait).toHaveBeenCalledTimes(1)
  })

  it('an explorer that does not answer is a timeout', async () => {
    vi.useFakeTimers()
    const hang = (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    vi.stubGlobal('fetch', vi.fn(hang))
    const pending = etherscanCheck().run(ENV)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toEqual({ outcome: 'failed', failure: 'timeout' })
  })
})
