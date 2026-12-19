import { afterEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { withDerivedMinorUnits } from './__test-helpers__/etherscan-fake'
import { EtherscanService } from './etherscan.service'

/**
 * `DepositVerification.failure` — why a transfer could not be read as mined and
 * successful. Every path of `verifyDeposit` is pinned here: callers turn this
 * field into the message the payer sees, so a wrong value is a wrong instruction
 * ("send again" for a payment that is merely waiting).
 */

const WALLET = '0x1111111111111111111111111111111111111111'
const OTHER_WALLET = '0x2222222222222222222222222222222222222222'
const SENDER = '0x9999999999999999999999999999999999999999'
const TX_HASH = `0x${'ab12'.repeat(16)}`
const USDT_CONTRACT = '0xdAC17F958D2ee523a2206206994597C13D831ec7'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

const topic = (address: string) => `0x${'0'.repeat(24)}${address.slice(2)}`
const result = (value: unknown) => ({ jsonrpc: '2.0', result: value })

const TX = { hash: TX_HASH, blockNumber: '0x7b', from: SENDER, to: USDT_CONTRACT }
const transferTo = (to: string) => ({
  transactionHash: TX_HASH,
  blockNumber: '0x7b',
  address: USDT_CONTRACT,
  topics: [TRANSFER_TOPIC, topic(SENDER), topic(to)],
  data: `0x${(500_000_000).toString(16)}`,
})

const RECEIPT = {
  transactionHash: TX_HASH,
  blockNumber: '0x7b',
  status: '0x1',
  logs: [transferTo(WALLET)],
}

/** The three replies of a mined, successful transfer with 12 confirmations. */
const HAPPY = [result(TX), result(RECEIPT), result('0x87')]

function makeService(apiKey = 'TEST_KEY', nodeEnv = 'test'): EtherscanService {
  const env: Record<string, string> = { NODE_ENV: nodeEnv, ETHERSCAN_API_KEY: apiKey }
  const config = { get: (key: string) => env[key] }
  return new EtherscanService(config as unknown as ConfigService)
}

/** Answer the RPC calls in order: tx, receipt, head block, block. */
function mockReplies(bodies: unknown[]): void {
  let call = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      const body = bodies[call++]
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
    }),
  )
}

/** HAPPY with the reply at `index` replaced. */
const withReply = (index: number, body: unknown) => HAPPY.map((b, i) => (i === index ? body : b))

const verify = (notBefore?: Date) =>
  makeService().verifyDeposit(TX_HASH, WALLET, 12, notBefore && { notBefore })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('failure is absent on a mined, successful transfer', () => {
  it('confirmed transfer', async () => {
    mockReplies(HAPPY)
    const r = await verify()
    expect(r.confirmed).toBe(true)
    expect(r).not.toHaveProperty('failure')
  })

  it('transfer to another wallet', async () => {
    mockReplies(withReply(1, result({ ...RECEIPT, logs: [transferTo(OTHER_WALLET)] })))
    const r = await verify()
    expect(r.toMatches).toBe(false)
    expect(r).not.toHaveProperty('failure')
  })

  it('too few confirmations', async () => {
    mockReplies(withReply(2, result('0x80')))
    const r = await verify()
    expect(r).toMatchObject({ toMatches: true, confirmed: false, confirmations: 5 })
    expect(r).not.toHaveProperty('failure')
  })

  it('a head block behind the transfer block counts 0 confirmations', async () => {
    mockReplies(withReply(2, result('0x7a')))
    const r = await verify()
    expect(r).toMatchObject({ confirmed: false, confirmations: 0 })
    expect(r).not.toHaveProperty('failure')
  })

  it('transfer older than the request', async () => {
    mockReplies([...HAPPY, result({ timestamp: '0x1' })])
    const r = await verify(new Date(5000))
    expect(r.predatesNotBefore).toBe(true)
    expect(r).not.toHaveProperty('failure')
  })

  it('keyless dev stub', async () => {
    const r = await makeService('').verifyDeposit(TX_HASH, WALLET, 12)
    expect(r.confirmed).toBe(true)
    expect(r).not.toHaveProperty('failure')
  })
})

describe('NOT_FOUND — the network does not know the hash', () => {
  it('a null transaction', async () => {
    mockReplies([result(null)])
    expect(await verify()).toMatchObject({ failure: 'NOT_FOUND', found: false, confirmed: false })
  })

  it('a null transaction with an explicit null error', async () => {
    mockReplies([{ ...result(null), error: null }])
    expect((await verify()).failure).toBe('NOT_FOUND')
  })
})

describe('PENDING — known to the network, not in a block yet', () => {
  it('no receipt', async () => {
    mockReplies(withReply(1, result(null)))
    const r = await verify()
    expect(r).toMatchObject({ failure: 'PENDING', found: true, confirmed: false })
    expect(r).not.toHaveProperty('error')
  })

  it.each([[null], [undefined]])(
    'a successful receipt while the transaction still has block number %s',
    async (blockNumber) => {
      mockReplies(withReply(0, result({ ...TX, blockNumber })))
      expect(await verify()).toMatchObject({ failure: 'PENDING', confirmed: false })
    },
  )

  it('the same with a request date to check', async () => {
    mockReplies(withReply(0, result({ ...TX, blockNumber: null })))
    expect(await verify(new Date(0))).toMatchObject({ failure: 'PENDING', confirmed: false })
  })

  it('a block the provider has not indexed yet', async () => {
    mockReplies([...HAPPY, result(null)])
    expect(await verify(new Date(0))).toMatchObject({ failure: 'PENDING', confirmed: false })
  })
})

describe('REVERTED — the network executed the transaction and refused it', () => {
  it('receipt status 0x0', async () => {
    mockReplies(withReply(1, result({ ...RECEIPT, status: '0x0' })))
    expect(await verify()).toMatchObject({
      failure: 'REVERTED',
      found: true,
      confirmed: false,
      onChainSuccess: false,
    })
  })
})

describe('UNAVAILABLE — the verifier could not answer', () => {
  it('no API key in production', async () => {
    const r = await makeService('', 'production').verifyDeposit(TX_HASH, WALLET, 12)
    expect(r).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it.each(['', 'TEST_KEY'])('no wallet to check against (API key %j)', async (apiKey) => {
    const r = await makeService(apiKey).verifyDeposit(TX_HASH, null, 12)
    expect(r).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it('a network error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', found: false })
  })

  it('a body that is not JSON', async () => {
    const json = () => Promise.reject(new SyntaxError('Unexpected token <'))
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json }))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', found: false })
  })

  it('no answer within 10 seconds', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      ),
    )
    const pending = verify()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toMatchObject({ failure: 'UNAVAILABLE', found: false })
  })

  it.each([0, 1, 2])(
    'an HTTP error on call %i, even when its body looks valid',
    async (failing) => {
      const logged = vi.spyOn(Logger.prototype, 'error')
      let call = 0
      vi.stubGlobal(
        'fetch',
        vi.fn(() => {
          const i = call++
          return Promise.resolve({
            ok: i !== failing,
            status: i === failing ? 502 : 200,
            json: () => Promise.resolve(HAPPY[i]),
          })
        }),
      )
      expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
      // The status is the only trace of which outage this was.
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('HTTP 502'))
    },
  )

  it.each([0, 1, 2])('a rate-limit string on call %i', async (index) => {
    mockReplies(withReply(index, result('Max rate limit reached')))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it.each([0, 1, 2])('a JSON-RPC error with a null result on call %i', async (index) => {
    mockReplies(withReply(index, { ...result(null), error: { code: -32000, message: 'busy' } }))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it.each([[42], [true], [[]]])('a transaction that is not an object: %j', async (value) => {
    mockReplies(withReply(0, result(value)))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it.each([[42], [false], [[]]])('a receipt that is not an object: %j', async (value) => {
    mockReplies(withReply(1, result(value)))
    expect(await verify()).toMatchObject({
      failure: 'UNAVAILABLE',
      found: true,
      confirmed: false,
    })
  })

  it.each([['0x2'], [''], [0], [undefined]])(
    'a receipt status that is neither success nor revert: %j',
    async (status) => {
      mockReplies(withReply(1, result({ ...RECEIPT, status })))
      expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
    },
  )

  it.each([[undefined], [null], ['Max rate limit reached'], [{}], [7]])(
    'receipt logs that are not a list: %j',
    async (logs) => {
      mockReplies(withReply(1, result({ ...RECEIPT, logs })))
      expect(await verify()).toMatchObject({
        failure: 'UNAVAILABLE',
        toMatches: false,
        confirmed: false,
      })
    },
  )

  const LOG = transferTo(WALLET)
  // Each one sits beside a valid credit: skipping the bad entry would still confirm.
  it.each([
    ['null', null],
    ['a string', 'log'],
    ['a list', [LOG]],
    ['no address', { ...LOG, address: undefined }],
    ['a numeric address', { ...LOG, address: 7 }],
    ['no topics', { ...LOG, topics: undefined }],
    ['topics as a string', { ...LOG, topics: TRANSFER_TOPIC }],
    ['a topic that is not a string', { ...LOG, topics: [TRANSFER_TOPIC, topic(SENDER), 7] }],
    ['no data', { ...LOG, data: undefined }],
    ['data that is not hex', { ...LOG, data: '500' }],
    ['data with trailing garbage', { ...LOG, data: '0x1dcd6500zz' }],
    ['data with leading garbage', { ...LOG, data: 'z0x1dcd6500' }],
    ['data as a list', { ...LOG, data: [LOG.data] }],
    // Of another contract: the amount check, which comes later, does not see these.
    ['foreign data with trailing garbage', { ...LOG, address: SENDER, data: '0x12zz' }],
    ['foreign data with leading garbage', { ...LOG, address: SENDER, data: 'z0x12' }],
    ['no transaction hash', { ...LOG, transactionHash: undefined }],
    ['the hash of another transaction', { ...LOG, transactionHash: `0x${'cd34'.repeat(16)}` }],
    // A removed log belongs to a block the chain dropped: the receipt is stale.
    ['removed', { ...LOG, removed: true }],
    ['a removed flag that is not a boolean', { ...LOG, removed: 'false' }],
    ['a removed flag that is falsy but not `false`', { ...LOG, removed: 0 }],
  ])('a receipt log that is malformed: %s', async (_label, log) => {
    const logged = vi.spyOn(Logger.prototype, 'error')
    mockReplies(withReply(1, result({ ...RECEIPT, logs: [LOG, log] })))
    expect(await verify()).toMatchObject({
      failure: 'UNAVAILABLE',
      toMatches: false,
      confirmed: false,
      amountUsdtMinor: null,
    })
    // Refused by the shape check, not by an exception on the way.
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('malformed logs in the receipt'))
  })

  it('a credit with empty data', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error')
    mockReplies(withReply(1, result({ ...RECEIPT, logs: [LOG, { ...LOG, data: '0x' }] })))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', amountUsdtMinor: null })
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('transfer without an amount'))
  })

  it.each([
    ['another transaction', { transactionHash: `0x${'cd34'.repeat(16)}` }],
    ['no transaction', { transactionHash: undefined }],
    ['another block', { blockNumber: '0x7c' }],
    ['no block', { blockNumber: null }],
  ])('a receipt that names %s', async (_label, patch) => {
    const logged = vi.spyOn(Logger.prototype, 'error')
    mockReplies(withReply(1, result({ ...RECEIPT, ...patch })))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('receipt do not agree'))
    // The same for a "reverted" answer: it would tell the payer to send again.
    mockReplies(withReply(1, result({ ...RECEIPT, status: '0x0', ...patch })))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it.each([
    [null],
    [135],
    // A list is coerced to a valid-looking quantity by both the shape check and `parseInt`.
    [['0x87']],
    // `parseInt('Error…', 16)` is 14, a number that looks like a real block.
    ['Error! Invalid API key'],
    ['0x'],
    ['ffff'],
  ])('a head block that is not a hex quantity: %j', async (head) => {
    mockReplies(withReply(2, result(head)))
    expect(await verify()).toMatchObject({
      failure: 'UNAVAILABLE',
      confirmed: false,
      confirmations: 0,
    })
  })

  it('a block number wrapped in a list, before the receipt exists', async () => {
    // `RegExp.test` turns ['0x7b'] into '0x7b'; without a type check this reads as PENDING.
    mockReplies([result({ ...TX, blockNumber: ['0x7b'] }), result(null)])
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it.each([[''], ['zz']])('a transaction block number that is not hex: %j', async (blockNumber) => {
    mockReplies(withReply(0, result({ ...TX, blockNumber })))
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })

  it('a block without a timestamp when the transfer age must be checked', async () => {
    mockReplies([...HAPPY, result({})])
    expect(await verify(new Date(0))).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
  })
})

describe('withDerivedMinorUnits carries the failure', () => {
  it('an unscripted hash is NOT_FOUND, as in the real service', () => {
    expect(withDerivedMinorUnits(undefined)).toMatchObject({ found: false, failure: 'NOT_FOUND' })
  })

  it('passes a scripted failure through and adds none by itself', () => {
    expect(withDerivedMinorUnits({ found: true, failure: 'REVERTED' }).failure).toBe('REVERTED')
    expect(withDerivedMinorUnits({ found: true })).not.toHaveProperty('failure')
  })
})
