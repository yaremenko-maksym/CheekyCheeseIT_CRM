import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EtherscanService } from './etherscan.service'

/**
 * Transfers are read from `receipt.logs` over the Etherscan V2 proxy (#1709).
 * A receipt lists the events of EVERY contract the transaction touched, so each
 * credit must be proven in code: the USDT contract, the Transfer event, the wallet.
 */

interface ReceiptLog {
  address: string
  topics: string[]
  data: string
  blockNumber: string
  transactionHash: string
  logIndex: string
  removed: boolean
}

interface MainnetFixture {
  tx: { hash: string; blockNumber: string; from: string; to: string }
  receipt: { transactionHash: string; blockNumber: string; status: string; logs: ReceiptLog[] }
  block: { number: string; timestamp: string }
}

/** A real swap: USDT to two addresses, and three events of other contracts. */
const REAL = JSON.parse(
  readFileSync(join(__dirname, '__fixtures__/usdt-swap-receipt.mainnet.json'), 'utf8'),
) as MainnetFixture

const API_KEY = 'TESTKEY1234567890'
const USDT = '0xdac17f958d2ee523a2206206994597c13d831ec7'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const APPROVAL = '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b291e5b200ac8c7c3b925'
/** Received 399164929 minor units of USDT and nothing else. */
const POOL = '0x4d68b530920d26c3b01c99fecc19e21011b72bbd'
/** Received 98616775 minor units of USDT and 205817447 of USDC in the same transaction. */
const POOL_MANAGER = '0x000000000004444c5dc75cb358380d2e3de08a90'
/** Received another token in this transaction, and sent the USDT. */
const ROUTER = '0xe41698520e4817b55c1841859a36847d50f0c82f'
const HEAD = `0x${(parseInt(REAL.receipt.blockNumber, 16) + 12).toString(16)}`

function stubFetch(reply: (url: URL) => unknown): () => URL[] {
  const fetchMock = vi.fn((url: string) =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(reply(new URL(url))) }),
  )
  vi.stubGlobal('fetch', fetchMock)
  return () => fetchMock.mock.calls.map(([url]) => new URL(url))
}

/** Answers like the V2 proxy module: by action, with an error string for an unknown one. */
function mockProxy(logs: unknown = REAL.receipt.logs): () => URL[] {
  const replies: Record<string, unknown> = {
    eth_getTransactionByHash: REAL.tx,
    eth_getTransactionReceipt: { ...REAL.receipt, logs },
    eth_blockNumber: HEAD,
    eth_getBlockByNumber: REAL.block,
  }
  return stubFetch((url) => ({
    jsonrpc: '2.0',
    result:
      replies[url.searchParams.get('action') ?? ''] ?? 'Error! Missing Or invalid Action name',
  }))
}

function makeService(apiKey: string | undefined): EtherscanService {
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'production',
    ETHERSCAN_API_KEY: apiKey,
  }
  const config = { get: (key: string) => env[key] }
  return new EtherscanService(config as unknown as ConfigService)
}

const verify = (wallet: string, notBefore?: Date) =>
  makeService(API_KEY).verifyDeposit(REAL.tx.hash, wallet, 12, notBefore && { notBefore })

const topic = (address: string) => `0x${'0'.repeat(24)}${address.slice(2)}`

/** A log of the fixture's transaction; a USDT transfer of `minor` units to POOL by default. */
const log = (minor: number, patch: Partial<ReceiptLog> = {}): ReceiptLog => ({
  address: USDT,
  topics: [TRANSFER, topic(ROUTER), topic(POOL)],
  data: `0x${minor.toString(16).padStart(64, '0')}`,
  blockNumber: REAL.receipt.blockNumber,
  transactionHash: REAL.tx.hash,
  logIndex: '0x0',
  removed: false,
  ...patch,
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('requests', () => {
  it('asks the V2 endpoint for Ethereum mainnet and never for eth_getLogs', async () => {
    const urls = mockProxy()
    await verify(POOL, new Date(0))
    expect(urls().map((u) => u.searchParams.get('action'))).toEqual([
      'eth_getTransactionByHash',
      'eth_getTransactionReceipt',
      'eth_blockNumber',
      'eth_getBlockByNumber',
    ])
    for (const url of urls()) {
      expect(url.origin + url.pathname).toBe('https://api.etherscan.io/v2/api')
      expect(url.searchParams.get('chainid')).toBe('1')
      expect(url.searchParams.get('module')).toBe('proxy')
      expect(url.searchParams.get('apikey')).toBe(API_KEY)
    }
  })

  it('drops whitespace around the key', async () => {
    const urls = mockProxy()
    await makeService(` ${API_KEY}\n`).verifyDeposit(REAL.tx.hash, POOL, 12)
    expect(urls()[0]?.searchParams.get('apikey')).toBe(API_KEY)
  })

  it.each([undefined, '  '])('key %j is a missing key: no request, no credit', async (key) => {
    const urls = mockProxy()
    const result = await makeService(key).verifyDeposit(REAL.tx.hash, POOL, 12)
    expect(urls()).toHaveLength(0)
    expect(result).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })
})

describe('a real mainnet receipt', () => {
  it('reads the exact USDT amount and the token-level sender', async () => {
    mockProxy()
    expect(await verify(POOL)).toEqual({
      found: true,
      toMatches: true,
      fromAddress: ROUTER, // not REAL.tx.from, which is the account that signed
      confirmed: true,
      confirmations: 12,
      amountUsdt: 399.164929,
      amountUsdtMinor: '399164929',
      onChainSuccess: true,
    })
  })

  it('SECURITY: USDC received by the same wallet in the same transaction adds nothing', async () => {
    mockProxy()
    expect(await verify(POOL_MANAGER)).toMatchObject({
      confirmed: true,
      amountUsdtMinor: '98616775',
    })
  })

  it('SECURITY: a wallet that received only another token received no USDT', async () => {
    mockProxy()
    const result = await verify(ROUTER)
    expect(result).toMatchObject({ toMatches: false, confirmed: false, amountUsdtMinor: null })
    expect(result).not.toHaveProperty('failure')
  })

  it('compares the block time with the request date', async () => {
    const mined = parseInt(REAL.block.timestamp, 16) * 1000
    mockProxy()
    expect((await verify(POOL, new Date(mined))).confirmed).toBe(true)
    expect(await verify(POOL, new Date(mined + 1))).toMatchObject({
      predatesNotBefore: true,
      confirmed: false,
    })
  })
})

describe('which logs count', () => {
  it('sums several USDT transfers to the wallet and skips the one to another wallet', async () => {
    const elsewhere = log(999, { topics: [TRANSFER, topic(ROUTER), topic(POOL_MANAGER)] })
    mockProxy([log(100_000), elsewhere, log(200_000)])
    expect(await verify(POOL)).toMatchObject({ confirmed: true, amountUsdtMinor: '300000' })
  })

  it('accepts a log without a `removed` field', async () => {
    const { removed: _removed, ...plain } = log(5)
    mockProxy([plain])
    expect((await verify(POOL)).amountUsdtMinor).toBe('5')
  })

  it.each<[string, Partial<ReceiptLog>]>([
    ['a fake token', { address: '0xbadbadbadbadbadbadbadbadbadbadbadbadbad0' }],
    ['another USDT event', { topics: [APPROVAL, topic(ROUTER), topic(POOL)] }],
    ['a Transfer with one address not indexed', { topics: [TRANSFER, topic(POOL)] }],
    [
      'a Transfer with a 4th topic',
      { topics: [TRANSFER, topic(ROUTER), topic(POOL), topic(POOL)] },
    ],
    ['an event with no topics', { topics: [] }],
  ])('SECURITY: %s is not a credit, alone or beside a real one', async (_label, patch) => {
    mockProxy([log(740_000_000, patch)])
    expect(await verify(POOL)).toMatchObject({
      toMatches: false,
      confirmed: false,
      amountUsdtMinor: null,
    })
    mockProxy([log(740_000_000, patch), log(40_000_000)])
    expect(await verify(POOL)).toMatchObject({ confirmed: true, amountUsdtMinor: '40000000' })
  })

  it('another contract may emit an event with no data', async () => {
    mockProxy([log(0, { address: ROUTER, data: '0x' }), log(7)])
    expect((await verify(POOL)).amountUsdtMinor).toBe('7')
  })

  it('a transaction with no events paid nobody', async () => {
    mockProxy([])
    const result = await verify(POOL)
    expect(result).toMatchObject({ found: true, toMatches: false, confirmed: false })
    expect(result).not.toHaveProperty('failure')
  })
})

describe('the API key never reaches a log or the result', () => {
  const run = async () => {
    const spies = (['error', 'warn', 'log', 'debug'] as const).map((level) =>
      vi.spyOn(Logger.prototype, level),
    )
    const result = await verify(POOL)
    return { result, logged: JSON.stringify(spies.flatMap((spy) => spy.mock.calls)) }
  }

  it('when the request fails with an error that quotes the URL', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => Promise.reject(new TypeError(`Failed to parse URL from ${url}`))),
    )
    const { result, logged } = await run()
    expect(result.failure).toBe('UNAVAILABLE')
    expect(logged).toContain('Failed to parse URL')
    expect(logged).toContain('apikey=[redacted]')
    expect(logged).not.toContain(API_KEY)
    expect(JSON.stringify(result)).not.toContain(API_KEY)
  })

  it('when the provider echoes the key back', async () => {
    stubFetch(() => ({ status: '0', message: 'NOTOK', result: `Invalid API Key ${API_KEY}` }))
    const { result, logged } = await run()
    expect(result.failure).toBe('UNAVAILABLE')
    expect(logged).toContain('Invalid API Key')
    expect(logged).not.toContain(API_KEY)
    expect(JSON.stringify(result)).not.toContain(API_KEY)
  })
})
