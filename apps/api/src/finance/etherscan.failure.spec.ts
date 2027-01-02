import { afterEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import { type ScriptedVerification, withDerivedMinorUnits } from './__test-helpers__/etherscan-fake'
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
      found: false,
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

describe('unavailableReason: why the verifier could not answer', () => {
  const http = (status: number) => () =>
    Promise.resolve({ ok: false, status, json: () => Promise.resolve({}) })
  const body = (value: unknown) => () =>
    Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(value) })
  const notOk = (text: string) => body({ status: '0', message: 'NOTOK', result: text })
  const rpcError = (error: unknown) => body({ jsonrpc: '2.0', error })

  /** Serve `reply` for the call at `index`, the happy answers before it. */
  async function verifyWith(reply: () => Promise<unknown>, index = 0, notBefore?: Date) {
    vi.useFakeTimers()
    const logged = vi.spyOn(Logger.prototype, 'error')
    let call = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(() => {
        const i = call++
        return i < index ? body(HAPPY[i])() : reply()
      }),
    )
    const pending = verify(notBefore)
    await vi.advanceTimersByTimeAsync(60_000)
    return { r: await pending, lines: logged.mock.calls.map(([line]) => String(line)) }
  }

  const PROVIDER_TEXT = `quoted ${SENDER} `.repeat(200)

  /** The texts of https://docs.etherscan.io/common-error-messages, word for word. */
  const DOCUMENTED = [
    ['Missing/Invalid API Key', 'REJECTED'],
    ['Invalid API Key (#err2)', 'REJECTED'],
    ['Too many invalid api key attempts, please try again later', 'REJECTED'],
    [
      'Sorry, it looks like you are trying to access an API Pro endpoint. Contact us to upgrade to API Pro.',
      'REJECTED',
    ],
    [
      'Free API access is not supported for this chain. Please upgrade your api plan for full chain coverage.',
      'REJECTED',
    ],
    // This text names the key as well: the limit is what it reports.
    ['Max rate limit reached, please use API Key for higher rate limit', 'RATE_LIMITED'],
    [
      'Community Free API limit reached. Resets 2026-06-24 12:00:00 UTC. For higher, uninterrupted limits, please upgrade to API Pro: https://etherscan.io/apis',
      'RATE_LIMITED',
    ],
  ] as const

  describe.each([0, 1, 2])('on call %i', (index) => {
    it.each<readonly [string, () => Promise<unknown>, string]>([
      ['HTTP 401', http(401), 'REJECTED'],
      ['HTTP 403', http(403), 'REJECTED'],
      ['a refused key as an RPC error', rpcError({ message: 'Invalid API Key' }), 'REJECTED'],
      ['HTTP 429', http(429), 'RATE_LIMITED'],
      ['a rate limit as an RPC error', rpcError({ message: 'rate limit' }), 'RATE_LIMITED'],
      ['HTTP 502', http(502), 'PROVIDER_ERROR'],
      ['an RPC error', rpcError({ code: -32000, message: PROVIDER_TEXT }), 'PROVIDER_ERROR'],
      ['a refusal for another reason', notOk(PROVIDER_TEXT), 'PROVIDER_ERROR'],
      ['a network error', () => Promise.reject(new TypeError(PROVIDER_TEXT)), 'UNREACHABLE'],
      [
        'a body that is not JSON',
        () => Promise.resolve({ ok: true, json: () => Promise.reject(new SyntaxError('<html>')) }),
        'PROVIDER_ERROR',
      ],
      ['a list for a body', body([PROVIDER_TEXT]), 'PROVIDER_ERROR'],
      ['a body without a result', body({ jsonrpc: '2.0' }), 'PROVIDER_ERROR'],
      ['a result of a wrong type', body(result(true)), 'MALFORMED'],
      ...DOCUMENTED.map(([text, reason]) => [text, notOk(text), reason] as const),
    ])('%s', async (_label, reply, reason) => {
      const { r, lines } = await verifyWith(reply, index)
      expect(r).toMatchObject({
        failure: 'UNAVAILABLE',
        unavailableReason: reason,
        toMatches: false,
        confirmed: false,
        amountUsdtMinor: null,
      })
      expect(lines).toHaveLength(1)
      expect(lines[0]).toContain(reason)
      // Nothing the provider sent is repeated.
      expect(lines[0]).not.toMatch(/quoted|0x|html|API Key/i)
      expect(lines[0]?.length).toBeLessThan(200)
    })
  })

  it.each(DOCUMENTED)(
    'beside an empty result it is a refusal, not "no such transaction": %s',
    async (message, reason) => {
      const { r } = await verifyWith(body({ status: '0', message, result: null }))
      expect(r).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: reason })
    },
  )

  it.each([0, 1])(
    'the text of a refusal beside an empty result is enough, without a status, on call %i',
    async (index) => {
      const { r } = await verifyWith(body({ message: 'Invalid API Key', result: null }), index)
      expect(r).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: 'REJECTED' })
    },
  )

  // Etherscan marks its own errors with `status: '0'`. A JSON-RPC answer has no `status`.
  describe.each([0, 1])('an empty result on call %i', (index) => {
    it.each([
      ['an undocumented text', { status: '0', message: 'NOTOK', result: null }],
      ['no text', { status: '0', result: null }],
      ['a numeric status', { status: 0, message: PROVIDER_TEXT, result: null }],
    ])('with status 0 and %s is a refusal', async (_label, reply) => {
      const { r, lines } = await verifyWith(body(reply), index)
      expect(r).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: 'PROVIDER_ERROR' })
      expect(lines).toEqual([
        'Etherscan verification unavailable: PROVIDER_ERROR (refused in the body)',
      ])
    })

    it('without a status is an answer about the chain', async () => {
      const { r, lines } = await verifyWith(body({ jsonrpc: '2.0', id: 1, result: null }), index)
      expect(r.failure).toBe(index === 0 ? 'NOT_FOUND' : 'PENDING')
      expect(lines).toEqual([])
    })
  })

  it('status 0 on the block of the transfer is a refusal, not "not in a block yet"', async () => {
    mockReplies([...HAPPY, { status: '0', message: 'NOTOK', result: null }])
    expect(await verify(new Date(5000))).toMatchObject({
      failure: 'UNAVAILABLE',
      unavailableReason: 'PROVIDER_ERROR',
    })
  })

  it.each([0, 1, 2])('status 0 beside a valid result on call %i credits nothing', async (index) => {
    const { r } = await verifyWith(body({ ...HAPPY[index], status: '0' }), index)
    expect(r).toMatchObject({
      failure: 'UNAVAILABLE',
      unavailableReason: 'PROVIDER_ERROR',
      confirmed: false,
    })
  })

  const fetchFailed = (cause: unknown) => () =>
    Promise.reject(new TypeError('fetch failed', { cause }))
  const coded = (code: unknown) => Object.assign(new Error(PROVIDER_TEXT), { code })

  it.each([
    ['ENOTFOUND', 'UNREACHABLE'],
    ['EAI_AGAIN', 'UNREACHABLE'],
    ['ECONNREFUSED', 'UNREACHABLE'],
    ['ECONNRESET', 'UNREACHABLE'],
    ['ECONNABORTED', 'UNREACHABLE'],
    ['EHOSTUNREACH', 'UNREACHABLE'],
    ['ENETUNREACH', 'UNREACHABLE'],
    ['EPIPE', 'UNREACHABLE'],
    ['UND_ERR_SOCKET', 'UNREACHABLE'],
    ['CERT_HAS_EXPIRED', 'UNREACHABLE'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'UNREACHABLE'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNREACHABLE'],
    ['ETIMEDOUT', 'TIMEOUT'],
    ['UND_ERR_CONNECT_TIMEOUT', 'TIMEOUT'],
    ['UND_ERR_HEADERS_TIMEOUT', 'TIMEOUT'],
  ])('a failed connection logs its known code: %s is %s', async (code, reason) => {
    const { r, lines } = await verifyWith(fetchFailed(coded(code)))
    expect(r).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: reason })
    expect(lines).toEqual([`Etherscan verification unavailable: ${reason} (TypeError ${code})`])
  })

  it.each([
    ['an unknown code', coded('EQUOTED')],
    ['a code that only ends with a known one', coded('quoted ENOTFOUND')],
    ['a code that only starts with a known one', coded('ENOTFOUND quoted')],
    ['a code that is not text', coded(7)],
    ['no code', new Error(PROVIDER_TEXT)],
    ['a cause that is not an error', PROVIDER_TEXT],
  ])('a failed connection with %s logs the class only', async (_label, cause) => {
    const { lines } = await verifyWith(fetchFailed(cause))
    expect(lines).toEqual(['Etherscan verification unavailable: UNREACHABLE (TypeError)'])
  })

  // An unread body keeps its connection open.
  it.each([429, 403, 502])('the body of an HTTP %i is cancelled', async (status) => {
    const cancel = vi.fn(() => Promise.reject(new Error(PROVIDER_TEXT)))
    const { r, lines } = await verifyWith(() =>
      Promise.resolve({ ok: false, status, body: { cancel } }),
    )
    expect(r).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
    // A failed cancel changes nothing: the 429 is still repeated once.
    expect(cancel).toHaveBeenCalledTimes(status === 429 ? 2 : 1)
    expect(lines).toEqual([expect.not.stringContaining('quoted')])
  })

  it('the body of a successful answer is read, not cancelled', async () => {
    const replies = HAPPY.map((reply) => new Response(JSON.stringify(reply)))
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(replies.shift())),
    )
    expect(await verify()).toMatchObject({ confirmed: true, amountUsdtMinor: '500000000' })
  })

  it('no answer within 10 seconds is a TIMEOUT', async () => {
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
    expect(await pending).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: 'TIMEOUT' })
  })

  // The log line is the only trace of which check refused the answer.
  it.each<readonly [number, unknown, string, string]>([
    [0, null, 'PROVIDER_ERROR', 'the body is not an object'],
    [0, [result(TX)], 'PROVIDER_ERROR', 'the body is not an object'],
    [0, { jsonrpc: '2.0' }, 'PROVIDER_ERROR', 'the body has no result'],
    [0, { jsonrpc: '2.0', error: {} }, 'PROVIDER_ERROR', 'refused in the body'],
    [0, { message: 'Invalid API Key' }, 'REJECTED', 'refused in the body'],
    [0, result(true), 'MALFORMED', 'the transaction is not an object'],
    [1, result(true), 'MALFORMED', 'the receipt has no known status'],
    [1, result({ ...RECEIPT, status: '0x2' }), 'MALFORMED', 'the receipt has no known status'],
    [
      1,
      result({ ...RECEIPT, blockNumber: '0x7c' }),
      'MALFORMED',
      'the transaction and its receipt do not agree',
    ],
    [1, result({ ...RECEIPT, logs: {} }), 'MALFORMED', 'malformed logs in the receipt'],
    [
      1,
      result({ ...RECEIPT, logs: [{ ...transferTo(WALLET), data: '0x' }] }),
      'MALFORMED',
      'a USDT transfer without an amount',
    ],
    [2, result(135), 'MALFORMED', 'the head block is not a hex quantity'],
    [3, result({}), 'MALFORMED', 'the block has no hex timestamp'],
  ])('call %i answered with %j is %s: %s', async (index, reply, reason, summary) => {
    const { r, lines } = await verifyWith(body(reply), index, new Date(0))
    expect(r).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: reason, confirmed: false })
    expect(lines).toEqual([`Etherscan verification unavailable: ${reason} (${summary})`])
  })

  it('a field of a wrong type that breaks the reading is MALFORMED', async () => {
    mockReplies([result({ ...TX, from: 7 }), result(null)])
    expect(await verify()).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: 'MALFORMED' })
  })

  it('the JSON-RPC error code is logged, and only when it is an integer', async () => {
    const coded = await verifyWith(rpcError({ code: -32000, message: 'busy' }))
    expect(coded.lines).toEqual([expect.stringContaining('-32000')])
    vi.restoreAllMocks()
    const text = await verifyWith(rpcError({ code: PROVIDER_TEXT }))
    expect(text.lines).toEqual([expect.not.stringContaining('quoted')])
  })

  it.each([
    [
      'no key in production',
      '',
      'production',
      WALLET,
      'NO_KEY',
      'ETHERSCAN_API_KEY not set in production, refusing to auto-confirm deposit',
    ],
    ['no wallet, with a key', 'TEST_KEY', 'test', null, 'NO_WALLET', 'no expected wallet'],
    ['no wallet, without a key', '', 'test', null, 'NO_WALLET', 'no expected wallet'],
  ])('%s', async (_label, key, nodeEnv, wallet, reason, summary) => {
    const service = makeService(key, nodeEnv)
    // After the constructor, which has its own line for a missing key.
    const logged = vi.spyOn(Logger.prototype, 'error')
    const r = await service.verifyDeposit(TX_HASH, wallet, 12)
    expect(r).toMatchObject({ failure: 'UNAVAILABLE', unavailableReason: reason, confirmed: false })
    expect(logged.mock.calls).toEqual([
      [`Etherscan verification unavailable: ${reason} (${summary})`],
    ])
  })

  it.each([
    ['confirmed', HAPPY],
    ['not found', [result(null)]],
    ['pending', [result(TX), result(null)]],
    ['reverted', [result(TX), result({ ...RECEIPT, status: '0x0' })]],
  ])('is absent when the chain answered: %s', async (_label, replies) => {
    mockReplies(replies)
    expect(await verify()).not.toHaveProperty('unavailableReason')
  })
})

describe('withDerivedMinorUnits carries the failure', () => {
  it('an unscripted hash is NOT_FOUND, as in the real service', () => {
    expect(withDerivedMinorUnits(undefined)).toMatchObject({ found: false, failure: 'NOT_FOUND' })
  })

  it('passes a scripted failure through and adds none by itself', () => {
    expect(withDerivedMinorUnits({ found: true, failure: 'REVERTED' }).failure).toBe('REVERTED')
    expect(withDerivedMinorUnits({ found: true })).not.toHaveProperty('failure')
    const refused = { failure: 'UNAVAILABLE', unavailableReason: 'REJECTED' } as const
    expect(withDerivedMinorUnits(refused)).toMatchObject(refused)
  })

  it('a reason and UNAVAILABLE are scripted together or not at all', () => {
    const refusedByTheTypes: ScriptedVerification[] = [
      // @ts-expect-error a reason needs the failure
      { unavailableReason: 'REJECTED' },
      // @ts-expect-error another failure has no reason
      { failure: 'REVERTED', unavailableReason: 'REJECTED' },
      // @ts-expect-error UNAVAILABLE needs its reason
      { failure: 'UNAVAILABLE' },
    ]
    expect(refusedByTheTypes).toHaveLength(3)
  })

  it('passes a scripted block time through and adds none by itself', () => {
    const minedAt = new Date('2026-12-01T00:00:00.000Z')
    expect(withDerivedMinorUnits({ found: true, minedAt }).minedAt).toBe(minedAt)
    expect(withDerivedMinorUnits({ found: true })).not.toHaveProperty('minedAt')
  })
})

describe('a rate-limited call is repeated once', () => {
  const ANSWERS: Record<string, unknown> = {
    eth_getTransactionByHash: result(TX),
    eth_getTransactionReceipt: result(RECEIPT),
    eth_blockNumber: result('0x87'),
    eth_getBlockByNumber: result({ timestamp: '0x5' }),
  }
  const ACTIONS = Object.keys(ANSWERS)
  const HTTP_429 = { ok: false, status: 429, json: () => Promise.reject(new Error('not JSON')) }
  const says = (body: unknown) => ({ ok: true, status: 200, json: () => Promise.resolve(body) })
  const LIMITED = says(result('Max rate limit reached'))

  /** Answer by action, serving `refusals[action]` first. Returns the live list of calls. */
  function mockRefusals(refusals: Record<string, unknown[]>): string[] {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        const action = new URL(url).searchParams.get('action') ?? ''
        const served = calls.filter((call) => call === action).length
        calls.push(action)
        return Promise.resolve(refusals[action]?.[served] ?? says(ANSWERS[action]))
      }),
    )
    return calls
  }

  const verifyPaid = () => verify(new Date(5000))

  it.each(ACTIONS)('%s: waits 1.1 s, asks again and confirms the payment', async (action) => {
    vi.useFakeTimers()
    const calls = mockRefusals({ [action]: [LIMITED] })
    const pending = verifyPaid()
    await vi.advanceTimersByTimeAsync(1_099)
    // The wait is for a new one-second window, so nothing may be sent before it ends.
    expect(calls).toEqual(ACTIONS.slice(0, ACTIONS.indexOf(action) + 1))
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toMatchObject({ confirmed: true, amountUsdtMinor: '500000000' })
    expect(calls).toHaveLength(5)
    expect(calls.filter((call) => call === action)).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['HTTP 429', HTTP_429],
    [
      'a limit in `result`',
      says({
        status: '0',
        message: 'NOTOK',
        result: 'Max calls per sec rate limit reached (3/sec)',
      }),
    ],
    ['a limit in `message`, no result', says({ status: '0', message: 'Max rate limit reached' })],
    ['a limit as an RPC error', says({ error: { code: -32005, message: 'rate limit' } })],
  ])('%s is a refusal for the rate', async (_label, refusal) => {
    vi.useFakeTimers()
    const calls = mockRefusals({ eth_blockNumber: [refusal] })
    const pending = verifyPaid()
    await vi.advanceTimersByTimeAsync(1_100)
    expect((await pending).confirmed).toBe(true)
    expect(calls).toHaveLength(5)
  })

  it.each([
    ['HTTP 429', HTTP_429],
    ['a limit in the body', LIMITED],
  ])('a second refusal of the same call stays UNAVAILABLE: %s', async (_label, refusal) => {
    vi.useFakeTimers()
    const logged = vi.spyOn(Logger.prototype, 'error')
    const calls = mockRefusals({ eth_getTransactionByHash: [refusal, refusal] })
    const pending = verifyPaid()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await pending).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
    expect(calls).toEqual(['eth_getTransactionByHash', 'eth_getTransactionByHash'])
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('RATE_LIMITED'))
  })

  // `result: null` is also how the chain says "no such transaction" and "not in a block yet".
  describe.each([
    ['an empty result', { status: '0', message: 'Max rate limit reached', result: null }],
    ['no result', { status: '0', message: 'Max rate limit reached' }],
  ])('a limit in `message` with %s', (_label, body) => {
    it.each(['eth_getTransactionByHash', 'eth_getTransactionReceipt'])(
      'a second refusal of %s is UNAVAILABLE, not an answer about the chain',
      async (action) => {
        vi.useFakeTimers()
        const calls = mockRefusals({ [action]: [says(body), says(body)] })
        const pending = verifyPaid()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(await pending).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
        expect(calls.filter((call) => call === action)).toHaveLength(2)
      },
    )

    it('so is the first refusal of a call when the repeat is already spent', async () => {
      vi.useFakeTimers()
      const calls = mockRefusals({
        eth_getTransactionByHash: [LIMITED],
        eth_getTransactionReceipt: [says(body)],
      })
      const pending = verifyPaid()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await pending).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
      expect(calls.filter((call) => call === 'eth_getTransactionReceipt')).toHaveLength(1)
    })
  })

  // One check is then four calls, one wait and one repeat: 51.1 s at worst, under nginx's 60 s.
  it('one repeat per check: a refusal of a later call is not repeated', async () => {
    vi.useFakeTimers()
    const calls = mockRefusals({
      eth_getTransactionByHash: [LIMITED],
      eth_getBlockByNumber: [LIMITED],
    })
    const pending = verifyPaid()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await pending).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
    expect(calls.filter((call) => call === 'eth_getBlockByNumber')).toHaveLength(1)
  })

  it.each([
    ['HTTP 503', { ok: false, status: 503, json: () => LIMITED.json() }],
    ['another refusal', says({ status: '0', message: 'NOTOK', result: 'Invalid API Key' })],
    // A spent quota: it comes back at the reset time, not in a second.
    ['a spent quota', says({ status: '0', result: 'Community Free API limit reached. Resets' })],
    ['a body that is not an object', says('Max rate limit reached')],
    ['an empty body', says(null)],
    ['a limit that is not text', says({ result: ['Max rate limit reached'], message: 7 })],
  ])('%s is not repeated', async (_label, refusal) => {
    vi.useFakeTimers()
    const calls = mockRefusals({ eth_getTransactionByHash: [refusal] })
    const pending = verifyPaid()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await pending).toMatchObject({ failure: 'UNAVAILABLE', confirmed: false })
    expect(calls).toEqual(['eth_getTransactionByHash'])
  })

  it('a timeout is not repeated, and a body that never ends is a timeout too', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn((_url: string, init: RequestInit) =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          }),
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const settled = vi.fn()
    void verifyPaid().then(settled)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ failure: 'UNAVAILABLE' }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
