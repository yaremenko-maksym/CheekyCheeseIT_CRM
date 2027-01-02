import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { errorName } from '../common/error-name'
import { findErrorCode } from '../database/pg-errors'

// ── Etherscan JSON-RPC response types (BIZ-08 / BIZ-16 direct lookup) ────────

/** eth_getTransactionByHash result */
interface EtherscanRpcTx {
  hash: string
  blockNumber: string | null // null when still in mempool
  from: string
  to: string | null
}

/** eth_getTransactionReceipt result — null when receipt not yet mined */
interface EtherscanRpcReceipt {
  transactionHash: string
  blockNumber: string
  status: string // '0x1' = success, '0x0' = reverted
  logs?: unknown // narrowed by `isReceiptLog`
}

/** One event of `receipt.logs`. For an ERC-20 Transfer: topics = [event, from, to]. */
interface EtherscanRpcLog {
  address: string // the contract that emitted the event
  topics: string[]
  data: string // hex; the amount, for a Transfer
}

/**
 * MED-2 (security-review PR #438) — Etherscan does NOT always answer with the
 * documented shape. On a rate limit / API error it returns a STRING in
 * `result` ("Max rate limit reached"), which is truthy: the old
 * `as RpcResponse<T>` cast sailed past it, `receipt.status === '0x1'` came out
 * false, and the operator was told "The transaction was cancelled on the blockchain
 * (reverted)" — a confidently WRONG diagnosis handed out exactly when the money
 * path is degraded. Behaviour was fail-closed (no credit), the DIAGNOSIS was
 * the bug.
 *
 * These guards narrow `unknown` before any field is read, so an unexpected
 * shape produces an honest "verifier unavailable" instead of a fake chain fact.
 */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The verifier could not answer. `summary` goes to the log, so it is always our own text, an HTTP
 * status, an error class or an RPC code: the provider's text can quote the key or an address.
 */
class VerifierError extends Error {
  constructor(
    readonly reason: VerifierUnavailableReason,
    readonly summary: string,
  ) {
    super(summary)
  }
}

/**
 * Extract `result` from a raw JSON body.
 *   • `status` 0 → throws a `VerifierError`, whatever `result` holds: Etherscan marks its
 *     own refusals with it, and a JSON-RPC answer has no `status`.
 *   • `null` result (tx not mined / no receipt) → `null` — a real chain answer,
 *     unless the reply also carries a JSON-RPC `error` or the text of a refusal:
 *     then nothing was looked up.
 *   • a string that is not a hex quantity (a text error), no result, a body that is
 *     not an object → throws a `VerifierError`.
 *   • any other value, a number or a boolean too → returned for the caller to narrow.
 */
function rpcResult(body: unknown): unknown {
  if (!isObject(body)) throw new VerifierError('PROVIDER_ERROR', 'the body is not an object')
  const { result, status } = body
  if (status === '0' || status === 0) throw refusal(body)
  if (result === null && (body['error'] ?? null) === null && refusedFor(body) === null) return null
  if (typeof result === 'string' ? HEX_QUANTITY.test(result) : (result ?? null) !== null) {
    return result
  }
  throw refusal(body)
}

/** Etherscan puts the text of a refusal in `result` or `message`, JSON-RPC in `error.message`. */
function says(body: Record<string, unknown>, pattern: RegExp): boolean {
  const error = isObject(body['error']) ? body['error'] : {}
  return [body['result'], body['message'], error['message']].some(
    (text) => typeof text === 'string' && pattern.test(text),
  )
}

/** The refusals Etherscan documents: https://docs.etherscan.io/common-error-messages */
function refusedFor(body: Record<string, unknown>): 'RATE_LIMITED' | 'REJECTED' | null {
  // The limit first: that text can also advise the use of an API key.
  if (says(body, /rate limit|api limit reached/i)) return 'RATE_LIMITED'
  if (says(body, /api key|api pro endpoint|not supported for this chain/i)) return 'REJECTED'
  return null
}

/** Why a body carries no answer. Its texts are only matched, never kept. */
function refusal(body: Record<string, unknown>): VerifierError {
  const reason = refusedFor(body)
  const { error, result } = body
  if (reason === null && (error ?? null) === null && result === undefined) {
    return new VerifierError('PROVIDER_ERROR', 'the body has no result')
  }
  const code =
    isObject(error) && Number.isInteger(error['code']) ? `, RPC error ${String(error['code'])}` : ''
  return new VerifierError(reason ?? 'PROVIDER_ERROR', `refused in the body${code}`)
}

/**
 * A refusal for the request rate, which a repeat after a pause can clear. The text of a spent quota
 * ("API limit reached") does not match: that one clears only at its reset time.
 */
function isRateLimited(body: unknown): boolean {
  return isObject(body) && says(body, /rate limit/i)
}

// ── Public result types ───────────────────────────────────────────────────────

/**
 * Why the check did not happen. For the operator only: to a payer every reason is the same
 * "not verified", and none of them may ever credit a transfer.
 *   NO_KEY / NO_WALLET — nothing to ask with, or nothing to compare to.
 *   REJECTED           — the provider refused the key, its plan or this client (401, 403, a text).
 *   RATE_LIMITED       — the request rate or the quota is used up.
 *   TIMEOUT / UNREACHABLE — no answer in time, or no connection.
 *   PROVIDER_ERROR     — another HTTP or RPC error, or a reply that is not a JSON-RPC reply at all
 *                        (a page, cut JSON, no `result`): a short outage looks like that.
 *   MALFORMED          — a wrong answer inside a valid reply.
 */
export type VerifierUnavailableReason =
  | 'NO_KEY'
  | 'NO_WALLET'
  | 'REJECTED'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'UNREACHABLE'
  | 'PROVIDER_ERROR'
  | 'MALFORMED'

/**
 * Why the transfer could not be read as mined and successful. Read it FIRST: when `failure` is
 * set, `toMatches`, `confirmed` and the amounts describe nothing.
 *   NOT_FOUND   — the network does not know the hash.
 *   PENDING     — known, but not in a block yet.
 *   REVERTED    — executed and refused by the network; no funds moved.
 *   UNAVAILABLE — the check itself did not happen. Says nothing about the chain.
 * Absent on a mined, successful transfer, also one to another wallet. Absence is NOT
 * permission to credit: that stays `toMatches && confirmed`.
 */
export type DepositOutcome =
  | { failure?: 'NOT_FOUND' | 'PENDING' | 'REVERTED'; unavailableReason?: never }
  | { failure: 'UNAVAILABLE'; unavailableReason: VerifierUnavailableReason }

/**
 * Result of verifying a USDT transfer against an expected recipient wallet.
 * Since company-account removal S2 the one live use is a payout: the recipient
 * is the sole ADMIN's personal USDT wallet stored on the payout request. Company
 * deposits no longer exist; the deposit-era names (`DepositVerification`,
 * `verifyDeposit`) stay until S3 for legacy callers. Asserts the on-chain
 * RECIPIENT and the CONFIRMATION COUNT — never credit a transfer whose recipient
 * is not the expected wallet, or which has not reached the confirmation threshold.
 *
 * BIZ-16 (AC2): `onChainSuccess` surfaces whether the transaction actually
 * succeeded on-chain (receipt status=0x1). A reverted tx can appear in tokentx
 * listings but MUST NOT credit the deposit. Callers should gate on
 * `toMatches && confirmed && onChainSuccess`.
 */
export type DepositVerification = DepositReading & DepositOutcome

export interface DepositReading {
  // tx exists on-chain as a USDT transfer.
  found: boolean
  // on-chain `to` equals the expected recipient wallet (case-insensitive).
  toMatches: boolean
  // task-onchain-payment-integrity. On-chain SENDER of the credited USDT
  // transfer: `topics[1]` (the ERC-20 `from`) of the first Transfer log that
  // credited the expected wallet, falling back to the tx-level `from` when no
  // such log resolved. Lowercase; null when unresolvable / on the keyless dev
  // path.
  //
  // OBSERVED, NOT ENFORCED (owner decision): staff frequently withdraw USDT
  // straight from an exchange, so `from` is the EXCHANGE's hot wallet rather
  // than their registered address — gating on it would reject honest payments.
  // It is therefore recorded on the payout / deposit row and surfaced to
  // ADMIN for investigation, while the enforcement barriers are:
  // the RECIPIENT match (`toMatches`), the EXACT amount match (caller-side,
  // `amountUsdtMinor`), and the cross-path consumed-hash registry.
  fromAddress: string | null
  // Safe-to-credit gate: recipient match AND confirmations >= threshold AND
  // on-chain receipt status = success.
  confirmed: boolean
  // live confirmation count (for the progress bar). 0 when unknown.
  confirmations: number
  // USDT amount transferred (null when not yet resolvable). FLOAT — for display
  // and for the deposit ledger amount. NEVER compare it against a declared
  // obligation: use `amountUsdtMinor`.
  amountUsdt: number | null
  // task-onchain-payment-integrity. The SAME amount as exact integer minor
  // units (USDT has 6 decimals), decimal-string encoded (`BigInt` is not
  // JSON-safe). This is the raw uint256 sum straight out of the Transfer logs —
  // no float ever touches it — so a caller can assert BYTE-EXACT equality with
  // a declared payable amount. `payPayoutRequest` does exactly that.
  amountUsdtMinor: string | null
  // AC2 (BIZ-16): true iff the on-chain receipt status = success (0x1).
  // false for reverted txs or when receipt not yet available (pending).
  // undefined on the keyless dev/test path (no chain call made).
  onChainSuccess?: boolean
  // company-account removal S2, round 3 H3: true when the caller passed
  // `notBefore` and the block that carried the crediting transfer was mined
  // strictly before it. `confirmed` is then false. The admin's personal wallet
  // is in general use, so an old transfer of the same amount must not settle a
  // newer payout. Absent otherwise.
  predatesNotBefore?: true
  // When the block that carried the crediting transfer was mined. Read only with `notBefore`.
  minedAt?: Date
  error?: string
}

/** Optional checks on top of the recipient / confirmation / amount gates. */
export interface VerifyDepositOptions {
  /** Refuse a transfer mined strictly before this instant (H3). */
  notBefore?: Date
}

// A hex quantity as Ethereum JSON-RPC encodes it: `0x` plus at least one hex digit.
const HEX_QUANTITY = /^0x[0-9a-f]+$/i

// Event data. Unlike a quantity it may be empty (`0x`): some contracts emit such events.
const HEX_DATA = /^0x[0-9a-f]*$/i

// ── Constants ─────────────────────────────────────────────────────────────────

/** USDT ERC-20 contract on Ethereum mainnet. Single source of truth. */
const USDT_CONTRACT = '0xdAC17F958D2ee523a2206206994597C13D831ec7'

/**
 * keccak256("Transfer(address,address,uint256)") — the ERC-20 Transfer event
 * topic. Any contract can emit it, so it proves nothing without the address.
 */
const ERC20_TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

/** USDT uses 6 decimals on mainnet. */
const USDT_DECIMALS = 6

/** Fetch timeout for all Etherscan calls — 10 seconds. */
const FETCH_TIMEOUT_MS = 10_000

/**
 * The pause before a rate-limited call is repeated. The free plan allows 3 calls per second
 * and a payout check makes 4, so the next one-second window is enough.
 */
const RATE_LIMIT_RETRY_MS = 1_100

/** The codes of a failed connection that a log may name. Any other one could be provider text. */
const NETWORK_CODE =
  /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ECONNABORTED|EHOSTUNREACH|ENETUNREACH|EPIPE|ETIMEDOUT|UND_ERR_(CONNECT_TIMEOUT|HEADERS_TIMEOUT|SOCKET)|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID|UNABLE_TO_VERIFY_LEAF_SIGNATURE)$/

/**
 * Decode an address out of an indexed event topic.
 *
 * ERC-20 Transfer indexes `from` (topics[1]) and `to` (topics[2]) as 32-byte
 * words with the 20-byte address right-aligned — `0x` + 24 zero nibbles + the
 * address. Returns a lowercase `0x…40hex` string, or null for a missing /
 * malformed topic (fail-closed: an undecodable topic never matches anything).
 */
function addressFromTopic(topic: string | undefined): string | null {
  if (!topic || topic.length < 40) return null
  return ('0x' + topic.slice(-40)).toLowerCase()
}

/** Case-insensitive equality of two hex strings. `a` is provider input of any type. */
function sameHex(a: unknown, b: string): boolean {
  return typeof a === 'string' && a.toLowerCase() === b.toLowerCase()
}

/**
 * A well-formed event of transaction `txHash`. One bad entry makes the whole receipt
 * unreadable: skipping it could hide the payment and blame the payer. A `removed` log
 * belongs to a block the chain dropped, so the receipt that carries it is stale.
 */
function isReceiptLog(log: unknown, txHash: string): log is EtherscanRpcLog {
  return (
    isObject(log) &&
    typeof log.address === 'string' &&
    Array.isArray(log.topics) &&
    log.topics.every((topic) => typeof topic === 'string') &&
    typeof log.data === 'string' &&
    HEX_DATA.test(log.data) &&
    sameHex(log.transactionHash, txHash) &&
    (log.removed ?? false) === false
  )
}

/**
 * SECURITY: the only place that decides that an event is a USDT transfer to `wallet`.
 *
 * `receipt.logs` holds the events of EVERY contract the transaction touched, and
 * nothing upstream filters them. Anyone can deploy a worthless token and emit
 * `Transfer(…, wallet, 740_000000)`: recipient and amount then match to the minor
 * unit. The emitting contract is the one thing that cannot be forged, so it is
 * checked here together with the event and its shape (USDT indexes both addresses,
 * hence exactly 3 topics). Dropping any of these checks credits fake money.
 *
 * The sender (`topics[1]`) is deliberately not checked: it is recorded, not a gate
 * (see `DepositVerification.fromAddress`).
 */
function isUsdtTransferTo(log: EtherscanRpcLog, wallet: string): boolean {
  return (
    sameHex(log.address, USDT_CONTRACT) &&
    sameHex(log.topics[0], ERC20_TRANSFER_TOPIC) &&
    log.topics.length === 3 &&
    addressFromTopic(log.topics[2]) === wallet.toLowerCase()
  )
}

// ── Service ───────────────────────────────────────────────────────────────────

@Injectable()
export class EtherscanService {
  private readonly logger = new Logger(EtherscanService.name)
  private readonly apiKey: string
  private readonly isProduction: boolean

  constructor(private config: ConfigService) {
    // Trimmed here too: for a blank value, which the env schema turns into undefined,
    // ConfigService falls back to the raw process.env.
    this.apiKey = this.config.get<string>('ETHERSCAN_API_KEY')?.trim() ?? ''
    // Audit 2026-06-28 (#13): FAIL-CLOSED by default. The keyless verifyDeposit
    // branch auto-credits ONLY when `!isProduction`. Treating "anything not
    // exactly 'production'" as non-prod meant an UNSET / typo'd / 'staging'
    // NODE_ENV opened the keyless auto-credit path in a real deployment. Invert
    // the default: only an explicit 'development' or 'test' is non-prod; every
    // other value (incl. unset) is treated as production → keyless fails closed.
    const nodeEnv = this.config.get<string>('NODE_ENV') ?? process.env.NODE_ENV
    this.isProduction = nodeEnv !== 'development' && nodeEnv !== 'test'
    // security (H1): a missing key in production is a misconfiguration that
    // would otherwise let the keyless path auto-confirm. Surface it loudly; the
    // verifyDeposit keyless branch fail-closes regardless (never auto-credits).
    if (this.isProduction && !this.apiKey) {
      this.logger.error(
        'ETHERSCAN_API_KEY is NOT set in production — deposit verification will fail-closed (no auto-credit). Configure the key.',
      )
    }
  }

  // ── Private helpers ─────────────────────────────────────────────────────────

  /**
   * MED-2 (security-review PR #438) — honest "the verifier could not answer".
   *
   * Fail-closed exactly like every other negative path — nothing is ever credited —
   * but the operator gets a TRUE diagnosis instead of a fake chain fact such as
   * "reverted", which is what a rate-limited reply once produced.
   */
  private unavailable(
    reason: VerifierUnavailableReason,
    summary: string,
    error: string,
  ): DepositVerification {
    this.logger.error(`Etherscan verification unavailable: ${reason} (${summary})`)
    return {
      found: false,
      toMatches: false,
      fromAddress: null,
      confirmed: false,
      confirmations: 0,
      amountUsdt: null,
      amountUsdtMinor: null,
      failure: 'UNAVAILABLE',
      unavailableReason: reason,
      error,
    }
  }

  /**
   * GET a JSON body; the timeout covers the body too. An HTTP 429 is returned as a body that
   * `isRateLimited` recognises. Throws a `VerifierError` on a timeout, a network error, any other
   * non-2xx status or a body that is not JSON.
   */
  private async fetchBody(url: string): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    try {
      const res = await fetch(url, { signal: controller.signal })
      // Not read below, and a large unread body keeps its connection open.
      if (!res.ok) void res.body?.cancel().catch(() => undefined)
      if (res.status === 429) return { result: 'HTTP 429: rate limit reached' }
      if (!res.ok) {
        const refused = res.status === 401 || res.status === 403
        throw new VerifierError(refused ? 'REJECTED' : 'PROVIDER_ERROR', `HTTP ${res.status}`)
      }
      return await res.json()
    } catch (err) {
      if (err instanceof VerifierError) throw err
      if (err instanceof SyntaxError) throw new VerifierError('PROVIDER_ERROR', errorName(err))
      const code = findErrorCode(err, NETWORK_CODE)
      const timedOut = controller.signal.aborted || /TIMED?OUT/.test(String(code))
      throw new VerifierError(
        timedOut ? 'TIMEOUT' : 'UNREACHABLE',
        code === null ? errorName(err) : `${errorName(err)} ${code}`,
      )
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * BIZ-08 (AC1) — Direct txHash lookup via Etherscan JSON-RPC proxy.
   *
   * The tokentx listing endpoint (action=tokentx) only returns the most recent
   * 10 000 transfers for an address. An older tx would silently return found=false
   * even though it is valid on-chain. This method bypasses the listing window by
   * querying the tx directly by hash:
   *
   *   1. eth_getTransactionByHash  — confirms the tx exists + gets its blockNumber.
   *   2. eth_getTransactionReceipt — checks AC2: on-chain success (status=0x1).
   *      A reverted tx has a receipt with status=0x0 and MUST NOT be credited.
   *      Its `logs` hold every event of the tx; the USDT transfers to the expected
   *      wallet are picked out in code (`isUsdtTransferTo`) and summed.
   *   3. eth_blockNumber           — computes live confirmation count from
   *      (currentHead − txBlockNumber).
   *   4. eth_getBlockByNumber      — ONLY when `notBefore` is given and a log
   *      credits the wallet: reads the timestamp of the transaction's block and
   *      refuses a transfer mined before `notBefore` (H3). No block yet (null
   *      block number or null block) is "not confirmed yet"; any other bad
   *      answer fails closed as "verifier unavailable".
   *
   * The V2 proxy has no eth_getLogs action (#1709), hence the receipt.
   *
   * The first rate-limited call is repeated once, after `RATE_LIMIT_RETRY_MS`; nothing else is
   * repeated. One repeat per check, not per call, bounds the check to 51.1 s (5 timeouts and the
   * pause), under the 60 s `proxy_read_timeout` of nginx. The caller must hold no transaction or
   * row lock here.
   *
   * Called ONLY from the keyed path (apiKey present).
   */
  private async verifyDepositDirect(
    txHash: string,
    expectedToAddress: string,
    threshold: number,
    notBefore?: Date,
  ): Promise<DepositVerification> {
    const base = `https://api.etherscan.io/v2/api?chainid=1&module=proxy&apikey=${this.apiKey}`
    let mayRepeat = true
    const call = async (query: string): Promise<unknown> => {
      const url = `${base}&${query}`
      const body = await this.fetchBody(url)
      if (!mayRepeat || !isRateLimited(body)) return rpcResult(body)
      mayRepeat = false
      await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_RETRY_MS))
      return rpcResult(await this.fetchBody(url))
    }

    // ── Step 1: eth_getTransactionByHash ──────────────────────────────────────
    const txResult = await call(`action=eth_getTransactionByHash&txhash=${txHash}`)
    if (txResult === null) {
      return {
        found: false,
        toMatches: false,
        fromAddress: null,
        confirmed: false,
        confirmations: 0,
        amountUsdt: null,
        amountUsdtMinor: null,
        failure: 'NOT_FOUND',
        error: 'Транзакция не найдена в блокчейне',
      }
    }
    // MED-2: anything else is a malformed answer, not "no such transaction".
    if (!isObject(txResult)) {
      throw new VerifierError('MALFORMED', 'the transaction is not an object')
    }
    const tx = txResult as unknown as EtherscanRpcTx

    // tx exists (possibly still in mempool if blockNumber is null)
    const txBlockHex = tx.blockNumber ?? null

    // ── Step 2: eth_getTransactionReceipt (AC2 — on-chain success) ───────────
    const receiptResult = await call(`action=eth_getTransactionReceipt&txhash=${txHash}`)
    const receipt = isObject(receiptResult)
      ? (receiptResult as unknown as EtherscanRpcReceipt)
      : null

    // The block number goes into a URL and decides the confirmations, and a receipt of
    // another transaction or block says nothing about this one, not even "reverted".
    const inBlock = txBlockHex !== null
    if (
      (inBlock && !(typeof txBlockHex === 'string' && HEX_QUANTITY.test(txBlockHex))) ||
      (receipt !== null &&
        (!sameHex(receipt.transactionHash, txHash) ||
          (inBlock && !sameHex(receipt.blockNumber, txBlockHex))))
    ) {
      throw new VerifierError('MALFORMED', 'the transaction and its receipt do not agree')
    }

    // receipt is null if tx hasn't been mined yet
    const onChainSuccess = receipt?.status === '0x1'

    if (!onChainSuccess) {
      // REVERTED tells the payer to send the money again, so only an explicit 0x0
      // may say it; any other unexpected status is a malformed answer.
      if (receiptResult !== null && receipt?.status !== '0x0') {
        throw new VerifierError('MALFORMED', 'the receipt has no known status')
      }
      // Pending (no receipt) or reverted — cannot credit. Surface confirmations=0.
      // Distinguish "pending mempool" (no receipt) vs "reverted" for the caller.
      // Use conditional spread to satisfy exactOptionalPropertyTypes (no explicit undefined).
      return {
        found: true,
        toMatches: false,
        // tx-level sender is already known here (recorded for audit); no
        // Transfer log was read yet, and nothing can be credited anyway.
        fromAddress: tx.from?.toLowerCase() ?? null,
        confirmed: false,
        confirmations: 0,
        amountUsdt: null,
        amountUsdtMinor: null,
        onChainSuccess,
        failure: receipt === null ? 'PENDING' : 'REVERTED',
        ...(receipt !== null && { error: 'Транзакция отменена на блокчейне (reverted)' }),
      }
    }

    // Missing or malformed logs are a degraded verifier, not "no transfers": degrading
    // them to `[]` would report a recipient mismatch, blaming the payer for our provider.
    const logs: unknown = receipt.logs
    if (!Array.isArray(logs) || !logs.every((log) => isReceiptLog(log, txHash))) {
      throw new VerifierError('MALFORMED', 'malformed logs in the receipt')
    }
    const incomingLogs = logs.filter((log) => isUsdtTransferTo(log, expectedToAddress))
    // `0x` is valid event data but not an amount.
    if (!incomingLogs.every((log) => HEX_QUANTITY.test(log.data))) {
      throw new VerifierError('MALFORMED', 'a USDT transfer without an amount')
    }

    const toMatches = incomingLogs.length > 0

    // ── SENDER, RECORDED (task-onchain-payment-integrity) ────────────────────
    // The ERC-20 `from` (topics[1]) of the first crediting Transfer log — the
    // TOKEN-level sender, which is what "who paid" means for a USDT transfer
    // (the tx-level `from` may be a router/relayer contract). Falls back to the
    // tx-level `from` below when no crediting log resolved. Callers persist it
    // on the payout / deposit row; it is observable, not enforced.
    const fromAddress =
      incomingLogs.length > 0 ? addressFromTopic(incomingLogs[0]?.topics[1]) : null

    // ── AMOUNT — summed EXACTLY, in minor units ──────────────────────────────
    // The Transfer `data` field is a uint256 raw amount ALREADY in minor units
    // (USDT: 6 decimals), so summing as BigInt is exact by construction: no
    // rounding, no binary-float representation error, whatever the magnitude.
    // `amountUsdtMinor` is what `payPayoutRequest` compares byte-for-byte with
    // the declared payable; `amountUsdt` is the float DERIVED from it, for
    // display and for the deposit ledger amount only.
    const amountMinor = incomingLogs.reduce((sum, log) => sum + BigInt(log.data), 0n)
    const amountUsdt = Number(amountMinor) / Math.pow(10, USDT_DECIMALS)

    // LOW (review): the sanity gate is applied to the EXACT integer, not to the
    // derived float. `Number(amountMinor)` silently loses precision above 2^53
    // minor units (~9.007e9 USDT) while the old `< 1e12` float bound let such
    // values through — so the bound is now the largest amount the float mirror
    // can represent faithfully. `amountUsdtMinor` stays exact regardless.
    const amountValid = amountMinor > 0n && amountMinor <= BigInt(Number.MAX_SAFE_INTEGER)

    // ── Step 3: eth_blockNumber — live confirmation count ────────────────────
    let confirmations = 0
    if (inBlock) {
      // A hex STRING is the documented answer; `parseInt` alone would read "Error…"
      // as 0xE, hence the shape check (MED-2).
      const headResult = await call('action=eth_blockNumber')
      if (typeof headResult !== 'string' || !HEX_QUANTITY.test(headResult)) {
        throw new VerifierError('MALFORMED', 'the head block is not a hex quantity')
      }
      // Ethereum confirmation count: 0 when tx is in the head block (same block),
      // 1 when the next block is mined, etc. Formula: currentHead − txBlock.
      // (Etherscan tokentx "confirmations" field uses the same formula.)
      confirmations = Math.max(0, parseInt(headResult, 16) - parseInt(txBlockHex, 16))
    }

    // ── Step 4 (H3): the transfer must not predate `notBefore` ────────────────
    // Only a crediting transfer can settle anything, so a non-matching tx skips
    // the extra call. A null block number or a null block is "not in a block
    // yet" (F6, below). Any other answer that is not a block with a hex timestamp
    // is "the verifier could not answer" — fail closed, never "old enough".
    const resolvedFrom = fromAddress ?? tx.from?.toLowerCase() ?? null
    // F6: "not in a block yet" (no block number, or a block the provider has not indexed) is a
    // chain answer, not a verifier failure: report it as not confirmed yet. Confirmations are
    // forced to 0 because the block's age is unknown; nothing can be credited.
    const notYetInBlock: DepositVerification = {
      found: true,
      toMatches,
      fromAddress: resolvedFrom,
      confirmed: false,
      confirmations: 0,
      amountUsdt: null,
      amountUsdtMinor: null,
      onChainSuccess,
      failure: 'PENDING',
    }
    let predatesNotBefore = false
    let minedAt: Date | undefined
    if (notBefore && toMatches) {
      if (!inBlock) return notYetInBlock
      const blockResult = await call(`action=eth_getBlockByNumber&tag=${txBlockHex}&boolean=false`)
      if (blockResult === null) return notYetInBlock
      const timestamp = isObject(blockResult) ? blockResult.timestamp : undefined
      if (typeof timestamp !== 'string' || !HEX_QUANTITY.test(timestamp)) {
        throw new VerifierError('MALFORMED', 'the block has no hex timestamp')
      }
      // Equal passes: a transfer in the same second as the request is not older.
      minedAt = new Date(parseInt(timestamp, 16) * 1000)
      predatesNotBefore = minedAt.getTime() < notBefore.getTime()
    }

    if (predatesNotBefore) {
      return {
        found: true,
        toMatches,
        fromAddress: resolvedFrom,
        confirmed: false,
        confirmations,
        amountUsdt: amountValid ? amountUsdt : null,
        amountUsdtMinor: amountValid ? amountMinor.toString() : null,
        onChainSuccess,
        predatesNotBefore: true,
        error: 'Переказ здійснено раніше, ніж створено заявку на виплату',
      }
    }

    return {
      found: true,
      toMatches,
      fromAddress: resolvedFrom,
      // confirmed requires: recipient match + threshold + on-chain success (AC2).
      confirmed: toMatches && onChainSuccess && confirmations >= threshold,
      confirmations,
      amountUsdt: amountValid ? amountUsdt : null,
      amountUsdtMinor: amountValid ? amountMinor.toString() : null,
      onChainSuccess,
      ...(minedAt && { minedAt }),
      // Until the block number is known the confirmation count means nothing.
      ...(!inBlock && { failure: 'PENDING' as const }),
    }
  }

  // ── Public methods ──────────────────────────────────────────────────────────

  /**
   * Verify a USDT transfer onto `expectedToAddress`. S2: the live caller is the
   * payout pay path, which passes the sole ADMIN's personal wallet from the payout
   * request; company deposits no longer exist, and the name stays until S3.
   *
   * BIZ-08 (AC1) — tokentx 10k-window fix:
   *   Uses direct JSON-RPC lookup (eth_getTransactionByHash + eth_getTransactionReceipt
   *   + eth_blockNumber) instead of the `account/tokentx` listing.
   *   The listing only covers the most recent 10 000 transfers; an older valid tx
   *   would silently return found=false. The direct path has no window limitation.
   *
   * BIZ-16 (AC2) — on-chain success check:
   *   Checks eth_getTransactionReceipt.status === '0x1'. A reverted tx
   *   (status=0x0) has found=true but confirmed=false and onChainSuccess=false,
   *   so the caller's gate `toMatches && confirmed` correctly rejects it.
   *
   * task-onchain-payment-integrity — SENDER + EXACT AMOUNT:
   *   `fromAddress` reports WHO sent the USDT (`topics[1]`, tx `from` as
   *   fallback) so callers can persist it for audit. It is NOT a gate — staff
   *   often withdraw from an exchange, whose hot wallet would be the sender.
   *   `amountUsdtMinor` reports the transferred amount as exact integer minor
   *   units, so a caller can demand BYTE-EXACT equality with the amount the
   *   payer owes instead of a percentage band.
   *
   * Returns recipient-match + live confirmation count so the caller can enforce
   * the security invariant: credit ONLY when `toMatches && confirmed`.
   * The `confirmed` flag already embeds the onChainSuccess requirement.
   *
   * Threshold default 12 (the payout path passes its own configured threshold).
   *
   * Dev/test (no API key): auto-confirm so the flow is testable without a real
   * key. Integration tests inject a mock EtherscanService to exercise the
   * mismatch / pending branches deterministically.
   */
  async verifyDeposit(
    txHash: string,
    expectedToAddress: string | null,
    threshold = 12,
    opts?: VerifyDepositOptions,
  ): Promise<DepositVerification> {
    const noWallet = () =>
      this.unavailable('NO_WALLET', 'no expected wallet', 'Гаманець компанії не налаштовано')
    if (!this.apiKey) {
      // security (H1): in PRODUCTION the keyless path must NEVER auto-confirm —
      // otherwise any submitter could get a payout marked PAID without a real
      // on-chain check. Fail-closed: the deposit stays PENDING (not
      // credited) until a real key verifies it. The keyless auto-confirm exists
      // ONLY for local dev/test of the happy flow.
      if (this.isProduction) {
        return this.unavailable(
          'NO_KEY',
          'ETHERSCAN_API_KEY not set in production, refusing to auto-confirm deposit',
          'Верифікація недоступна: ключ Etherscan не налаштовано',
        )
      }
      this.logger.warn('ETHERSCAN_API_KEY not set — keyless deposit verification (dev/test only)')
      // Dev/test keyless: auto-confirm the happy path, but only when a wallet is
      // actually configured — a null wallet can never "match", preserving the
      // invariant that an unconfigured account never auto-credits.
      if (!expectedToAddress) return noWallet()
      // Dev stub amount so the keyless happy-path actually credits (the M4 gate
      // requires a positive amount; without it a keyless deposit would sit at
      // N/N "confirming" forever). Real amounts come from the keyed path in
      // prod; this only affects local dev/test where no chain data exists.
      // NOTE: with the exact-amount rule, this stub can only ever settle a
      // payout whose payable is exactly 1000 USDT — dev payout rehearsals use
      // the `simulateResult` toggle instead, which bypasses verification.
      return {
        found: true,
        toMatches: true,
        fromAddress: null,
        confirmed: true,
        confirmations: threshold,
        amountUsdt: 1000,
        amountUsdtMinor: (1000n * 10n ** BigInt(USDT_DECIMALS)).toString(),
      }
    }

    if (!expectedToAddress) return noWallet()

    try {
      // BIZ-08 (AC1): use direct txHash lookup — no 10k-window dependency.
      return await this.verifyDepositDirect(txHash, expectedToAddress, threshold, opts?.notBefore)
    } catch (err) {
      // Graceful on fetch error so the progress bar does not hang: caller
      // treats `found:false` as "still pending / retry".
      // Anything but a `VerifierError` broke while an answer was read: a field of a wrong type.
      const { reason, summary } =
        err instanceof VerifierError ? err : new VerifierError('MALFORMED', errorName(err))
      return this.unavailable(
        reason,
        summary,
        'Верифікація недоступна: блокчейн-провайдер не відповів коректно, спробуйте пізніше',
      )
    }
  }
}
