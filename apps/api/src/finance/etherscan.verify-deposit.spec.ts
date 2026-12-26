import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfigService } from '@nestjs/config'
import { EtherscanService } from './etherscan.service'

/**
 * task-company-account-backend — unit tests for EtherscanService.verifyDeposit.
 *
 * This is the SECURITY-CRITICAL layer (invariant #1): a deposit may only be
 * credited when the on-chain recipient is the company wallet AND confirmations
 * reach the threshold. We mock global `fetch` to drive deterministic chain
 * responses and assert each branch.
 *
 * BIZ-08 migration note: verifyDeposit was refactored to use direct JSON-RPC
 * lookup (eth_getTransactionByHash + eth_getTransactionReceipt + eth_getLogs +
 * eth_blockNumber) instead of the tokentx listing endpoint. Mocks updated
 * accordingly to match the 4-call sequential JSON-RPC pattern.
 */

const COMPANY_WALLET = '0x1111111111111111111111111111111111111111'
const OTHER_WALLET = '0x2222222222222222222222222222222222222222'
/** Registered wallet of the payer/submitter — the default `from` of the fixtures. */
const SENDER_WALLET = '0x9999999999999999999999999999999999999999'
/** A THIRD party's wallet — the attacker scenario (someone else's transfer). */
const STRANGER_WALLET = '0x3333333333333333333333333333333333333333'
const TX_HASH = '0xabc1230000000000000000000000000000000000000000000000000000000def'
const USDT_CONTRACT = '0xdAC17F958D2ee523a2206206994597C13D831ec7'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

/** Run a check to the end without really waiting for the repeat of a rate-limited call. */
async function settled<T>(check: () => Promise<T>): Promise<T> {
  vi.useFakeTimers()
  try {
    const pending = check()
    await vi.runAllTimersAsync()
    return await pending
  } finally {
    vi.useRealTimers()
  }
}

function makeService(apiKey: string, nodeEnv: string | undefined = 'test'): EtherscanService {
  // Per-key config stub: ETHERSCAN_API_KEY → apiKey; NODE_ENV → nodeEnv. The
  // keyless dev/test auto-confirm branch (audit 2026-06-28 #13) keys off NODE_ENV,
  // so the stub must distinguish the two settings instead of returning apiKey for
  // everything. nodeEnv=undefined simulates an UNSET NODE_ENV (fail-closed).
  const config = {
    get: (key: string) => (key === 'NODE_ENV' ? nodeEnv : apiKey),
  } as unknown as ConfigService
  return new EtherscanService(config)
}

/**
 * Build a Transfer log as it appears in `receipt.logs`.
 * `to` address is padded as per ABI encoding (right-aligned in 32-byte topic).
 * `value` is USDT units (e.g. 500 = 500 USDT) converted to raw uint256 (6 decimals).
 */
function makeTransferLog(opts: {
  to: string
  value: number
  blockNumber?: string
  from?: string
  /** Emitting token contract — defaults to real USDT. Override to fake a token. */
  address?: string
}) {
  const from = opts.from ?? SENDER_WALLET
  return {
    transactionHash: TX_HASH,
    blockNumber: opts.blockNumber ?? '0x7b', // block 123
    address: opts.address ?? USDT_CONTRACT,
    topics: [
      TRANSFER_TOPIC,
      `0x000000000000000000000000${from.replace('0x', '').toLowerCase()}`, // from (padded)
      `0x000000000000000000000000${opts.to.replace('0x', '').toLowerCase()}`, // to (padded)
    ],
    data: `0x${BigInt(Math.round(opts.value * 1_000_000))
      .toString(16)
      .padStart(64, '0')}`,
  }
}

/**
 * Set up fetch mock sequence for the direct-lookup path.
 * verifyDeposit makes 3 sequential JSON-RPC calls:
 *   1. eth_getTransactionByHash
 *   2. eth_getTransactionReceipt (carries the logs)
 *   3. eth_blockNumber
 */
function mockDirectLookup(opts: {
  txFound?: boolean
  txBlockHex?: string
  receiptFound?: boolean
  receiptStatus?: '0x0' | '0x1'
  logs?: Array<{ to: string; value: number; from?: string; address?: string }>
  currentBlock?: number
  /** tx-level `from` (eth_getTransactionByHash) — defaults to SENDER_WALLET. */
  txFrom?: string
  /** H3: the whole JSON body of a 4th call (eth_getBlockByNumber); omitted = no 4th response. */
  blockBody?: unknown
}) {
  const {
    txFound = true,
    txBlockHex = '0x7b', // block 123
    receiptFound = true,
    receiptStatus = '0x1',
    logs = [{ to: COMPANY_WALLET, value: 500 }],
    currentBlock = 135, // 12 confirmations above block 123
    txFrom = SENDER_WALLET,
  } = opts

  const txResponse = txFound
    ? {
        jsonrpc: '2.0',
        result: {
          hash: TX_HASH,
          blockNumber: txBlockHex,
          from: txFrom,
          to: USDT_CONTRACT,
        },
      }
    : { jsonrpc: '2.0', result: null }

  const receiptResponse = receiptFound
    ? {
        jsonrpc: '2.0',
        result: {
          transactionHash: TX_HASH,
          blockNumber: txBlockHex,
          status: receiptStatus,
          logs: logs.map((l) => makeTransferLog({ ...l, blockNumber: txBlockHex })),
        },
      }
    : { jsonrpc: '2.0', result: null }

  const blockNumberResponse = {
    jsonrpc: '2.0',
    result: `0x${currentBlock.toString(16)}`,
  }

  const responses: unknown[] = [txResponse, receiptResponse, blockNumberResponse]
  if ('blockBody' in opts) responses.push(opts.blockBody)
  let idx = 0

  // @ts-expect-error — test stub for global fetch
  globalThis.fetch = vi.fn().mockImplementation(() => {
    const body = responses[idx++] ?? { jsonrpc: '2.0', result: null }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
  })
}

describe('EtherscanService.verifyDeposit (keyed — real verification branch)', () => {
  let svc: EtherscanService

  beforeEach(() => {
    svc = makeService('TEST_API_KEY')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('SECURITY: recipient mismatch → toMatches=false, NOT confirmed (no credit)', async () => {
    // Transfer log goes to OTHER_WALLET, not COMPANY_WALLET
    mockDirectLookup({ logs: [{ to: OTHER_WALLET, value: 500 }] })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.found).toBe(true)
    expect(r.toMatches).toBe(false)
    // Even with 12 confirmations, a non-matching recipient must NEVER be confirmed.
    expect(r.confirmed).toBe(false)
  })

  // ── H2: the keyed request MUST use direct txHash lookup (JSON-RPC proxy) ──
  // New BIZ-08 path uses eth_getTransactionByHash, NOT tokentx listing.
  // Assert the first fetch URL carries the correct JSON-RPC action and txhash.
  it('H2: keyed request uses eth_getTransactionByHash with the tx hash', async () => {
    mockDirectLookup({})
    await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>
    // At least 1 call
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(1)
    const firstUrl = String(fetchMock.mock.calls[0]![0])
    expect(firstUrl).toContain('action=eth_getTransactionByHash')
    expect(firstUrl).toContain(`txhash=${TX_HASH}`)
    // Should NOT use the old tokentx listing endpoint
    expect(firstUrl).not.toContain('action=tokentx')
  })

  it('SECURITY: recipient match but below threshold → pending (confirmed=false)', async () => {
    // block 123, currentBlock 129 → 6 confirmations
    mockDirectLookup({ txBlockHex: '0x7b', currentBlock: 129 })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.toMatches).toBe(true)
    expect(r.confirmations).toBe(6)
    expect(r.confirmed).toBe(false)
  })

  it('recipient match AND confirmations >= threshold → confirmed=true + amount', async () => {
    mockDirectLookup({ logs: [{ to: COMPANY_WALLET, value: 750 }], currentBlock: 135 })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.toMatches).toBe(true)
    expect(r.confirmed).toBe(true)
    expect(r.confirmations).toBe(12)
    expect(r.amountUsdt).toBe(750)
  })

  it('case-insensitive recipient match', async () => {
    // Transfer log has uppercase wallet address (minus 0x prefix which is lowercase)
    const upperWallet = COMPANY_WALLET.toUpperCase().replace('0X', '0x')
    mockDirectLookup({ logs: [{ to: upperWallet, value: 300 }], currentBlock: 135 })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.toMatches).toBe(true)
    expect(r.confirmed).toBe(true)
  })

  it('tx not found on-chain → found=false, not confirmed', async () => {
    mockDirectLookup({ txFound: false })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.found).toBe(false)
    expect(r.confirmed).toBe(false)
    expect(r.error).toBeDefined()
  })

  it('fetch error → graceful found=false (does not throw / hang)', async () => {
    // @ts-expect-error — test stub
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network down'))
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.found).toBe(false)
    expect(r.confirmed).toBe(false)
    expect(r.error).toBeDefined()
  })

  it('null company wallet → never matches / never confirmed (invariant)', async () => {
    mockDirectLookup({})
    const r = await svc.verifyDeposit(TX_HASH, null, 12)
    expect(r.toMatches).toBe(false)
    expect(r.confirmed).toBe(false)
    expect(r.error).toBe('Гаманець компанії не налаштовано')
  })

  it('confirmations not parseable → treated as 0, not confirmed', async () => {
    // Simulate eth_blockNumber returning a non-parseable value
    const responses = [
      {
        jsonrpc: '2.0',
        result: {
          hash: TX_HASH,
          blockNumber: '0x7b',
          from: '0x9999999999999999999999999999999999999999',
          to: USDT_CONTRACT,
        },
      },
      {
        jsonrpc: '2.0',
        result: {
          transactionHash: TX_HASH,
          blockNumber: '0x7b',
          status: '0x1',
          logs: [makeTransferLog({ to: COMPANY_WALLET, value: 500, blockNumber: '0x7b' })],
        },
      },
      { jsonrpc: '2.0', result: 'not-a-hex' }, // unparseable block number
    ]
    let idx = 0
    // @ts-expect-error — test stub for global fetch
    globalThis.fetch = vi.fn().mockImplementation(() => {
      const body = responses[idx++] ?? { jsonrpc: '2.0', result: null }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
    })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    // NaN - NaN = NaN → Math.max(0, NaN) = 0
    expect(r.confirmations).toBe(0)
    expect(r.confirmed).toBe(false)
  })

  // Audit 2026-06-28 (#12): a single on-chain tx can emit MULTIPLE USDT transfers
  // to the wallet under the same hash — sum ALL of them, not just the first.
  it('two USDT transfers with the same hash to the wallet → amount summed', async () => {
    mockDirectLookup({
      logs: [
        { to: COMPANY_WALLET, value: 500 },
        { to: COMPANY_WALLET, value: 250 },
      ],
      currentBlock: 135,
    })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.found).toBe(true)
    expect(r.toMatches).toBe(true)
    expect(r.confirmed).toBe(true)
    expect(r.amountUsdt).toBe(750) // 500 + 250 summed, not just the first
  })

  // Only transfers TO the company wallet are summed; a same-hash transfer to a
  // different recipient must NOT inflate the credited amount.
  it('same-hash transfer to a different wallet is excluded from the sum', async () => {
    mockDirectLookup({
      logs: [
        { to: COMPANY_WALLET, value: 500 }, // company wallet — counts
        { to: OTHER_WALLET, value: 999 }, // different wallet — must be ignored
      ],
      currentBlock: 135,
    })
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.amountUsdt).toBe(500) // only the company-wallet transfer
  })

  // ── task-onchain-payment-integrity: the SENDER is now READ and REPORTED ───
  // Before this, `from` was fetched and never read by anyone, so nobody could
  // tell who actually paid. It is now surfaced as `fromAddress` for the callers
  // to persist. It is deliberately NOT a gate (staff withdraw from exchanges,
  // whose hot wallet is the sender) — these tests pin that BOTH facts hold:
  // the address is reported, AND a foreign sender still verifies.
  describe('on-chain sender (topics[1]) is reported, never enforced', () => {
    it('reports the ERC-20 `from` of the crediting transfer, lowercase', async () => {
      mockDirectLookup({
        logs: [{ to: COMPANY_WALLET, value: 500, from: SENDER_WALLET }],
        currentBlock: 135,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.fromAddress).toBe(SENDER_WALLET.toLowerCase())
      expect(r.confirmed).toBe(true)
    })

    it('prefers the TOKEN-level sender over the tx-level `from` (router/relayer)', async () => {
      // The tx was submitted by a router contract, but the USDT moved from the
      // exchange/user wallet in topics[1] — the latter is "who paid".
      mockDirectLookup({
        logs: [{ to: COMPANY_WALLET, value: 500, from: SENDER_WALLET }],
        txFrom: STRANGER_WALLET,
        currentBlock: 135,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.fromAddress).toBe(SENDER_WALLET.toLowerCase())
    })

    it('a THIRD-PARTY sender (e.g. exchange hot wallet) still verifies — recorded, not blocked', async () => {
      mockDirectLookup({
        logs: [{ to: COMPANY_WALLET, value: 500, from: STRANGER_WALLET }],
        txFrom: STRANGER_WALLET,
        currentBlock: 135,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.fromAddress).toBe(STRANGER_WALLET.toLowerCase())
      expect(r.toMatches).toBe(true)
      expect(r.confirmed).toBe(true) // owner decision: sender is NOT a gate
    })

    it('falls back to the tx-level `from` when no crediting log resolved', async () => {
      // Reverted tx: the receipt branch returns before logs are read.
      mockDirectLookup({ receiptStatus: '0x0', txFrom: STRANGER_WALLET })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.fromAddress).toBe(STRANGER_WALLET.toLowerCase())
      expect(r.confirmed).toBe(false)
    })

    it('falls back to the lowercased tx-level `from` on a mined tx with no crediting log', async () => {
      const upper = '0x' + STRANGER_WALLET.slice(2).toUpperCase()
      mockDirectLookup({ logs: [{ to: OTHER_WALLET, value: 500 }], txFrom: upper })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.found).toBe(true)
      expect(r.fromAddress).toBe(STRANGER_WALLET.toLowerCase())
    })

    it('reports a null sender when neither a crediting log nor the tx names one', async () => {
      mockDirectLookup({
        logs: [{ to: OTHER_WALLET, value: 500 }],
        txFrom: null as unknown as string,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.found).toBe(true)
      expect(r.fromAddress).toBeNull()
    })
  })

  // ── task-onchain-payment-integrity: EXACT amount in minor units ───────────
  // The payout path compares this against `payableAmount` byte-for-byte, so it
  // must be the raw on-chain integer — never a float round-trip.
  describe('amountUsdtMinor — exact integer minor units', () => {
    it('reports the raw uint256 sum as a decimal string', async () => {
      mockDirectLookup({ logs: [{ to: COMPANY_WALLET, value: 750 }], currentBlock: 135 })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.amountUsdtMinor).toBe('750000000') // 750 × 10^6
      expect(r.amountUsdt).toBe(750)
    })

    it('is exact for an amount a float would mangle (740.07)', async () => {
      // 740.07 * 1e6 === 740069999.9999999 in IEEE-754 — a float pipeline would
      // silently produce a value that never equals the declared payable.
      mockDirectLookup({ logs: [{ to: COMPANY_WALLET, value: 740.07 }], currentBlock: 135 })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.amountUsdtMinor).toBe('740070000')
    })

    it('sums multiple crediting transfers exactly', async () => {
      mockDirectLookup({
        logs: [
          { to: COMPANY_WALLET, value: 0.1 },
          { to: COMPANY_WALLET, value: 0.2 },
        ],
        currentBlock: 135,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      // 0.1 + 0.2 = 0.30000000000000004 as floats; exact as minor units.
      expect(r.amountUsdtMinor).toBe('300000')
    })

    it('null when nothing credited the company wallet', async () => {
      mockDirectLookup({ logs: [{ to: OTHER_WALLET, value: 500 }], currentBlock: 135 })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.amountUsdtMinor).toBeNull()
    })
  })

  // ── CONDITION 2 of the verification spec: CURRENCY (security-review) ───────
  // Recipient + amount alone are forgeable for free: anyone can deploy a
  // worthless ERC-20 and emit a Transfer of "740" to the company wallet. Only
  // the emitting-contract check makes the credited asset actually USDT.
  describe('currency — the transfer must be REAL USDT', () => {
    const FAKE_TOKEN = '0xbadbadbadbadbadbadbadbadbadbadbadbadbad0'

    it('SECURITY: a fake-token Transfer with the right recipient and amount is NOT credited', async () => {
      mockDirectLookup({
        logs: [{ to: COMPANY_WALLET, value: 740, address: FAKE_TOKEN }],
        currentBlock: 135,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.toMatches).toBe(false) // no USDT reached the company wallet
      expect(r.confirmed).toBe(false)
      expect(r.amountUsdtMinor).toBeNull() // nothing to compare against a payable
    })

    it('SECURITY: a fake-token Transfer does not top up a real USDT transfer', async () => {
      // Real 40 USDT + fake "700" in the same tx must credit 40, not 740.
      mockDirectLookup({
        logs: [
          { to: COMPANY_WALLET, value: 40 },
          { to: COMPANY_WALLET, value: 700, address: FAKE_TOKEN },
        ],
        currentBlock: 135,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.amountUsdtMinor).toBe('40000000')
    })

    it('accepts the USDT contract in any case (checksum vs lowercase)', async () => {
      mockDirectLookup({
        logs: [{ to: COMPANY_WALLET, value: 500, address: USDT_CONTRACT.toLowerCase() }],
        currentBlock: 135,
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.confirmed).toBe(true)
      expect(r.amountUsdtMinor).toBe('500000000')
    })
  })

  // ── MED-2 (security-review): degraded verifier must not lie ───────────────
  describe('RPC payload validation — honest "unavailable" instead of a fake fact', () => {
    /** Etherscan answers a rate-limited call with a STRING in `result`. */
    function mockRateLimited(afterCalls: number) {
      const ok = [
        { jsonrpc: '2.0', result: { hash: TX_HASH, blockNumber: '0x7b', from: SENDER_WALLET } },
        {
          jsonrpc: '2.0',
          result: {
            transactionHash: TX_HASH,
            blockNumber: '0x7b',
            status: '0x1',
            logs: [makeTransferLog({ to: COMPANY_WALLET, value: 500 })],
          },
        },
      ]
      let idx = 0
      // @ts-expect-error — test stub for global fetch
      globalThis.fetch = vi.fn().mockImplementation(() => {
        const body =
          idx < afterCalls
            ? (ok[idx++] ?? { jsonrpc: '2.0', result: null })
            : { jsonrpc: '2.0', result: 'Max rate limit reached' }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) })
      })
    }

    it('rate-limited eth_getTransactionByHash → "верификация недоступна", NOT "reverted"', async () => {
      mockRateLimited(0)
      const r = await settled(() => svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12))
      expect(r.confirmed).toBe(false) // fail-closed, as before
      expect(r.error).toMatch(/Верифікація недоступна/)
      // The old code reported a confident, WRONG chain fact here.
      expect(r.error).not.toMatch(/отменена/)
    })

    it('rate-limited eth_getTransactionReceipt → "верификация недоступна", NOT "reverted"', async () => {
      mockRateLimited(1)
      const r = await settled(() => svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12))
      expect(r.confirmed).toBe(false)
      expect(r.error).toMatch(/Верифікація недоступна/)
      expect(r.error).not.toMatch(/отменена/)
    })

    it('rate-limited eth_blockNumber → "верификация недоступна", NOT a recipient mismatch', async () => {
      mockRateLimited(2)
      const r = await settled(() => svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12))
      expect(r.toMatches).toBe(false)
      expect(r.confirmed).toBe(false)
      expect(r.error).toMatch(/Верифікація недоступна/)
    })

    it('a body without `result` at all → "верификация недоступна"', async () => {
      // @ts-expect-error — test stub
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ status: '0', message: 'NOTOK' }),
      })
      const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
      expect(r.error).toMatch(/Верифікація недоступна/)
    })
  })
})

describe('EtherscanService.verifyDeposit (keyless — dev/test branch)', () => {
  it('keyless + wallet configured → auto-confirm deterministic (confirmations=threshold)', async () => {
    const svc = makeService('') // no API key
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.toMatches).toBe(true)
    expect(r.confirmed).toBe(true)
    expect(r.confirmations).toBe(12)
  })

  it('keyless + NULL wallet → never auto-confirms (invariant preserved)', async () => {
    const svc = makeService('')
    const r = await svc.verifyDeposit(TX_HASH, null, 12)
    expect(r.toMatches).toBe(false)
    expect(r.confirmed).toBe(false)
    expect(r.error).toBe('Гаманець компанії не налаштовано')
  })

  // The keyless dev stub has no chain data, so it reports no sender and its
  // minor-units amount mirrors the stubbed 1000 USDT.
  it('keyless stub reports no sender and exact minor units for its stub amount', async () => {
    const svc = makeService('')
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.fromAddress).toBeNull()
    expect(r.amountUsdtMinor).toBe('1000000000')
  })

  // Audit 2026-06-28 (#13): FAIL-CLOSED when NODE_ENV is NOT explicitly dev/test.
  // A non-dev/test NODE_ENV (e.g. 'staging') OR an UNSET NODE_ENV with no API key
  // must be treated as production → the keyless auto-confirm path must NOT mint a
  // credit. The config stub returns 'staging' directly (no process.env fallback,
  // so the assertion is deterministic regardless of the test runner's env).
  it("keyless + NODE_ENV='staging' + wallet configured → does NOT auto-confirm (fail-closed)", async () => {
    mockDirectLookup({})
    const svc = makeService('', 'staging')
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.confirmed).toBe(false)
    expect(r.amountUsdt).toBeNull()
    expect(r.error).toBe('Верифікація недоступна: ключ Etherscan не налаштовано')
  })

  // 'production' NODE_ENV → fail-closed (the canonical prod case). Pins that the
  // keyless branch never auto-credits in a real deployment.
  it("keyless + NODE_ENV='production' + wallet configured → does NOT auto-confirm (fail-closed)", async () => {
    mockDirectLookup({})
    const svc = makeService('', 'production')
    const r = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(r.confirmed).toBe(false)
    expect(r.amountUsdt).toBeNull()
    expect(r.error).toBe('Верифікація недоступна: ключ Etherscan не налаштовано')
  })
})

// ── company-account removal S2, round 3 H3: the transfer must postdate the request ──
// The admin's personal wallet is in general use and its history is public, so an old,
// unconsumed transfer of exactly the payable amount must not settle a newer payout.
describe('EtherscanService.verifyDeposit — notBefore (H3 transfer age)', () => {
  // Block 123's timestamp in these fixtures: 2026-12-16T10:00:00Z.
  const BLOCK_TS_SECONDS = Date.UTC(2026, 11, 16, 10, 0, 0) / 1000
  const tsHex = '0x' + BLOCK_TS_SECONDS.toString(16)
  const blockBody = (timestamp: unknown) => ({
    jsonrpc: '2.0',
    result: { number: '0x7b', timestamp },
  })
  let svc: EtherscanService

  beforeEach(() => {
    svc = makeService('TEST_API_KEY')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetches the block of the crediting log through the proxy module', async () => {
    mockDirectLookup({ blockBody: blockBody(tsHex) })
    await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(BLOCK_TS_SECONDS * 1000),
    })
    const calls = vi.mocked(globalThis.fetch).mock.calls
    expect(calls).toHaveLength(4)
    const url = String(calls[3]![0])
    expect(url).toContain('module=proxy')
    expect(url).toContain('&action=eth_getBlockByNumber&tag=0x7b&boolean=false')
    expect(url).toContain('apikey=TEST_API_KEY')
  })

  it('refuses a transfer mined BEFORE notBefore: confirmed=false, predatesNotBefore=true', async () => {
    mockDirectLookup({ blockBody: blockBody(tsHex) })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(BLOCK_TS_SECONDS * 1000 + 1),
    })
    expect(result.found).toBe(true)
    expect(result.toMatches).toBe(true)
    expect(result.confirmed).toBe(false)
    expect(result.predatesNotBefore).toBe(true)
    expect(result.error).toBe('Переказ здійснено раніше, ніж створено заявку на виплату')
  })

  it('accepts a transfer mined exactly AT notBefore (equal passes)', async () => {
    mockDirectLookup({ blockBody: blockBody(tsHex) })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(BLOCK_TS_SECONDS * 1000),
    })
    expect(result.confirmed).toBe(true)
    expect(result.predatesNotBefore).toBeUndefined()
    expect(result.error).toBeUndefined()
    expect(result.amountUsdtMinor).toBe('500000000')
    // Backlog 329: the caller dates the settled row by this block.
    expect(result.minedAt).toEqual(new Date(BLOCK_TS_SECONDS * 1000))
  })

  it('accepts a transfer mined AFTER notBefore', async () => {
    mockDirectLookup({ blockBody: blockBody(tsHex) })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(BLOCK_TS_SECONDS * 1000 - 1),
    })
    expect(result.confirmed).toBe(true)
    expect(result.predatesNotBefore).toBeUndefined()
  })

  it('without notBefore makes no block call (no request date, three calls)', async () => {
    mockDirectLookup({ blockBody: blockBody(tsHex) })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12)
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(3)
    expect(result.confirmed).toBe(true)
    expect(result.predatesNotBefore).toBeUndefined()
    expect(result.minedAt).toBeUndefined()
  })

  it('makes no block call when no log credits the wallet (already refused)', async () => {
    mockDirectLookup({ logs: [{ to: OTHER_WALLET, value: 500 }], blockBody: blockBody(tsHex) })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(0),
    })
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(3)
    expect(result.toMatches).toBe(false)
    expect(result.confirmed).toBe(false)
  })

  it.each([
    ['a string result', { jsonrpc: '2.0', result: 'Error! Invalid API key' }],
    ['a body without result', { jsonrpc: '2.0' }],
    ['a block without timestamp', { jsonrpc: '2.0', result: { number: '0x7b' } }],
    ['a non-hex timestamp', blockBody('1765879200')],
    ['a hex prefix with no digits', blockBody('0x')],
    ['a timestamp with trailing garbage', blockBody(tsHex + 'zz')],
    ['a numeric timestamp', blockBody(BLOCK_TS_SECONDS)],
    ['a timestamp with leading garbage', blockBody('junk' + tsHex)],
    // An array stringifies to its element and would pass a bare regex test.
    ['an array-wrapped timestamp', blockBody([tsHex])],
  ])('fails CLOSED on %s: verifier unavailable, nothing confirmed', async (_label, body) => {
    mockDirectLookup({ blockBody: body })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(0),
    })
    expect(result.found).toBe(false)
    expect(result.toMatches).toBe(false)
    expect(result.confirmed).toBe(false)
    expect(result.amountUsdtMinor).toBeNull()
    expect(result.error).toMatch(/^Верифікація недоступна/)
  })

  // F6: "not in a block yet" is a chain answer, not a verifier failure. The recipient already
  // matched, so the payer sees "not confirmed yet" instead of "verifier unavailable".
  const PENDING = {
    found: true,
    toMatches: true,
    fromAddress: SENDER_WALLET,
    confirmed: false,
    confirmations: 0,
    amountUsdt: null,
    amountUsdtMinor: null,
    onChainSuccess: true,
    failure: 'PENDING',
  }

  it('F6: a tx with no block number yet (successful receipt) is pending, not verifier-unavailable', async () => {
    mockDirectLookup({
      txBlockHex: null as unknown as string,
      blockBody: blockBody(tsHex),
    })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(0),
    })
    // tx, receipt; no head-block call and no block call without a block number.
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(2)
    expect(result).toEqual(PENDING)
  })

  it('F6: a tx reply without a blockNumber key at all is pending too', async () => {
    mockDirectLookup({ blockBody: blockBody(tsHex) })
    const base = vi.mocked(globalThis.fetch).getMockImplementation()!
    let n = 0
    vi.mocked(globalThis.fetch).mockImplementation((...args) => {
      n += 1
      if (n === 1) {
        void base(...args) // keep the fixture's response cursor in step
        const tx = { hash: TX_HASH, from: SENDER_WALLET, to: USDT_CONTRACT }
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ jsonrpc: '2.0', result: tx }),
        } as Response)
      }
      return base(...args)
    })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(0),
    })
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(2)
    expect(result).toEqual(PENDING)
  })

  it('F6: a block the provider has not indexed yet (null result) is pending, with confirmations forced to 0', async () => {
    mockDirectLookup({ blockBody: { jsonrpc: '2.0', result: null } })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(0),
    })
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(4)
    // The head-block step counted 12 confirmations; an unknown block must not report them.
    expect(result).toEqual(PENDING)
  })

  it('F6: a non-null block reply with a non-hex timestamp still fails CLOSED', async () => {
    mockDirectLookup({ blockBody: { jsonrpc: '2.0', result: { timestamp: 'zz' } } })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(0),
    })
    expect(result.found).toBe(false)
    expect(result.confirmed).toBe(false)
    expect(result.error).toMatch(/^Верифікація недоступна/)
  })

  it('fails CLOSED when the block fetch itself throws', async () => {
    mockDirectLookup({})
    const base = vi.mocked(globalThis.fetch).getMockImplementation()!
    let n = 0
    vi.mocked(globalThis.fetch).mockImplementation((...args) => {
      n += 1
      if (n === 4) return Promise.reject(new Error('network down'))
      return base(...args)
    })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(0),
    })
    expect(result.found).toBe(false)
    expect(result.confirmed).toBe(false)
  })

  it('leaves the keyless dev/test branch untouched (no chain call, still confirms)', async () => {
    const keyless = makeService('')
    // @ts-expect-error — test stub for global fetch
    globalThis.fetch = vi.fn()
    const result = await keyless.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, {
      notBefore: new Date(Date.now() + 86_400_000),
    })
    expect(globalThis.fetch).not.toHaveBeenCalled()
    expect(result.confirmed).toBe(true)
  })
})

describe('EtherscanService.verifyDeposit — notBefore block tag hygiene', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('refuses before any further call when the tx carries a non-hex block number', async () => {
    const svc = makeService('TEST_API_KEY')
    mockDirectLookup({
      txBlockHex: '0x7b&module=account',
      blockBody: { jsonrpc: '2.0', result: { timestamp: '0x1' } },
    })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, { notBefore: new Date(0) })
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(2)
    expect(result.confirmed).toBe(false)
    expect(result.error).toMatch(/^Верифікація недоступна/)
  })

  it('F6: an empty-string block number is not "no block yet": it still fails CLOSED', async () => {
    const svc = makeService('TEST_API_KEY')
    mockDirectLookup({
      txBlockHex: '',
      blockBody: { jsonrpc: '2.0', result: { timestamp: '0x1' } },
    })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, { notBefore: new Date(0) })
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(2)
    expect(result.confirmed).toBe(false)
    expect(result.error).toMatch(/^Верифікація недоступна/)
  })

  it('refuses before any further call when the tx block number is not a string (array-wrapped hex)', async () => {
    const svc = makeService('TEST_API_KEY')
    mockDirectLookup({
      // An array stringifies to '0x7b' and would pass a bare regex test.
      txBlockHex: ['0x7b'] as unknown as string,
      blockBody: { jsonrpc: '2.0', result: { timestamp: '0x1' } },
    })
    const result = await svc.verifyDeposit(TX_HASH, COMPANY_WALLET, 12, { notBefore: new Date(0) })
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(2)
    expect(result.confirmed).toBe(false)
    expect(result.error).toMatch(/^Верифікація недоступна/)
  })
})
