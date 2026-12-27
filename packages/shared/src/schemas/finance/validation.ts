import { z } from 'zod'
import { moneyFloorAndPrecisionError } from '../money'

function isRealCalendarDate(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/**
 * SR-809-L-2 — the sane year window every operator-entered financial date sits
 * inside. Before this, "is a real calendar day" was the ONLY check, so `0000-01-01`
 * and `9999-12-31` both validated; year 0 does not exist for Postgres
 * `timestamptz`, so it surfaced as a driver 500 instead of a 400.
 *
 * The lower bound is the first year this company has financial records for. The
 * upper bound is a typo-catcher, deliberately far beyond any legitimate planned
 * row (a pending salary is planned weeks ahead, not decades), so widening the
 * window is never needed to record real business.
 *
 * This window is role- and flow-INDEPENDENT on purpose. "How far back may THIS
 * caller backdate" and "may THIS flow accept a future date at all" depend on the
 * caller's role and on the flow; a Zod schema cannot see either, so those live in
 * the server-side policy (`transaction-date-policy.ts`) instead.
 */
export const MIN_TRANSACTION_BUSINESS_YEAR = 2020
export const MAX_TRANSACTION_BUSINESS_YEAR = 2100

/**
 * Owner decision D-2: how far back (in days) a non-privileged role may date a
 * row; beyond it ADMIN needs a reason. Enforced by the server policy
 * (`transaction-date-policy.ts`); shared so UI hints cannot drift from it.
 */
export const BACKDATE_LIMIT_DAYS = 31

/** The oldest business day that needs no reason, for a `today` in Kyiv (`YYYY-MM-DD`). Inclusive. */
export function oldestUnexplainedDay(today: string): string {
  const day = new Date(`${today}T00:00:00.000Z`)
  day.setUTCDate(day.getUTCDate() - BACKDATE_LIMIT_DAYS)
  return day.toISOString().slice(0, 10)
}

function isWithinBusinessYearWindow(value: string): boolean {
  const year = Number(value.slice(0, 4))
  return year >= MIN_TRANSACTION_BUSINESS_YEAR && year <= MAX_TRANSACTION_BUSINESS_YEAR
}

// Every financial date input uses one strict YYYY-MM-DD calendar validator.
// Whether a future date is legal is flow-specific (for example, NBU-priced
// settlement forbids it, while a pending salary may legitimately be planned) and
// is decided by the server-side policy, not here.
export const transactionBusinessDateSchema = z
  .string()
  .refine(isRealCalendarDate, { message: 'zod.DATE_FORMAT_YYYYMMDD' })
  .refine(isWithinBusinessYearWindow, { message: 'zod.DATE_YEAR_OUT_OF_RANGE' })

/**
 * SR-809-H-1 / owner decision D-2 — the operator-chosen business date and the
 * reason that may be required to justify it, as ONE spread so a writer cannot
 * accept the date while silently lacking the channel for its justification.
 *
 * `backdateReason` is optional here because it is conditionally required: the
 * server-side policy (`transaction-date-policy.ts`) demands it only when an
 * ADMIN dates a row beyond the 31-day backdating window, and ignores
 * it otherwise. That condition depends on the caller's role and so cannot be
 * expressed in this schema — which is exactly why the requirement is enforced
 * server-side and this field is merely the transport for it.
 */
export const transactionBusinessDateFields = {
  txDate: transactionBusinessDateSchema.optional().nullable(),
  backdateReason: z.string().trim().max(500).optional().nullable(),
}

// ---------------------------------------------------------------------------
// Create / Update schemas
// ---------------------------------------------------------------------------

/**
 * task-money-floor-and-lying-comments — decision ledger for EVERY money
 * amount in this file (AC1: "a decision for every amount, including the ones
 * you don't change"). Full per-field reasoning lives in the PR body; this is
 * the durable, in-repo index so a future reader does not have to dig through
 * PR history to see the classification.
 *
 * HAND-ENTERED — floored by this task (a human types the figure; a value
 * that would silently round to zero/lose digits on write must be rejected,
 * not accepted and corrupted):
 *   createAdminIncomeSchema.amount, createUsdtIncomeSchema.amount,
 *   createSeniorIncomeSchema.amount, createDropIncomeSchema.amount,
 *   updateSeniorIncomeSchema.amount, updateDropIncomeSchema.amount,
 *   createExpenseSchema.amount, createSalarySchema.amount (the field named in
 *   the task — `createSalary(amount: 1e-7)` used to validate and land as
 *   `0.000000`), createAdminTransferSchema.amount,
 *   adminUpdateTransactionSchema.amount, and
 *   updateProjectFinanceSettingsSchema.juniorSalaryOverride (its OWN floor —
 *   `numeric(10,2)`, not `(18,6)`; feeds the `createMonthlySalaries` cron
 *   insert directly, bypassing `createSalarySchema` entirely).
 *
 * MED-1 (security-review): `juniorSalaryOverride` is only HALF of
 * `createMonthlySalaries`' `salaryAmount = juniorSalaryOverride ??
 * user.monthlySalary` expression — the OTHER operand, `users.monthly_salary`
 * (same `numeric(10,2)` scale), was reachable via THREE more unguarded write
 * paths outside this file (`createUserSchema`/`adminUpdateUserSchema` in
 * `users.ts`, `changeSalarySchema` in `admin-actions.ts`) and a SECOND direct
 * cron insert (`amount: emp.monthlySalary`, HR) that bypasses
 * `createSalarySchema` exactly like the JUNIOR one does. All four now run the
 * SAME shared `withSalaryFloor`/`salaryAmountFloorError` in `./money` — see
 * that file's module comment for the full write-path map, AND for exactly
 * what that floor does and does not close (it rejects a value strictly
 * BELOW one storable unit; an explicit `0` is unaffected by design, and
 * still reaches `paySalary` with no further check when `paidAmount` is
 * omitted — a separate, open business question, not a gap in this floor).
 *
 * HAND-ENTERED — already floored (security-review PR #485, untouched here):
 *   paySalarySchema.paidAmount (`transactionAmountError`).
 *
 * COMPUTED or READ-ONLY — deliberately left WITHOUT a floor. A floor here
 * would reject a legitimate long-tail float (e.g. `income * 0.5` →
 * `333.33333333333337`) as if it were a typo — the exact trap this task
 * warns against. Every one of these is either a server-derived aggregate
 * (income × percent splits, sums, balances) or a plain read-DTO mirror of a
 * row whose WRITE side is already covered above:
 *   transactionSchema.{amount,originalAmount,exchangeRate},
 *   payoutRequestSchema.{incomeAmount,payableAmount},
 *   projectFinanceSettingsSchema.juniorSalaryOverride (read mirror of the
 *   now-floored write side), pendingObligationSchema.amount (booked as
 *   `share% × income` by bookAdminObligations — see `settledAmountError`'s
 *   comment in exchange-rate.util.ts for the sibling rule that governs a
 *   computed figure), cryptoRecipientSchema.amount (Phase 4-B split math),
 *   balanceSchema.balance, totalEarnedSchema.totalEarned,
 *   dropSelfSummarySchema.{balance,debtToCompany,pendingObligationAmount},
 *   dropIncomeDtoSchema.amount, dropPaymentDtoSchema.amount,
 *   financeSummarySchema.{totalIncome,totalExpenses,totalSalaries,netBalance,
 *   adminBalances[].balance,dropBalances[].balance,monthly[].*},
 *   accountantSummarySchema.{pendingValidation,validatedThisMonth,
 *   paidThisMonth}.amount, seniorMonthlyEarningSchema.amount,
 *   seniorSummarySchema.seniorShareIncome.{total,thisMonth},
 *   seniorEarningsStatsSchema.lastMonthIncome.
 */

/**
 * BIZ-13 — the single reasonable ceiling every money amount in this module is
 * capped by. Was a bare `500_000` literal repeated at ~10 call sites (each with
 * its own `// BIZ-13` comment); named here so a new amount field (e.g.
 * task-salary-pay-amount's `paidAmount`) can carry PROVABLY the same ceiling as
 * `createSalarySchema.amount` — referencing one symbol rather than re-typing a
 * literal that could silently drift.
 */
export const MAX_TRANSACTION_AMOUNT = 500_000

// `AMOUNT_DECIMAL_PLACES` / `MIN_TRANSACTION_AMOUNT` / `decimalPlacesOf` /
// `moneyFloorAndPrecisionError` / `withMoneyFloor` live in `./money` — see
// that file's module comment for why (BLOCKER round: the mutation-testing
// blind spot that made a suppression here unavoidable while the function
// stayed in THIS file, which consumes it 11 times at module-import time).

/**
 * The ONE definition of "is this a storable money amount", shared verbatim by
 * the Zod boundary, the service's defense-in-depth re-check and the client's
 * inline validation — so the three can never disagree about what is accepted or
 * about what the user is told. Returns a stable `zod.<CODE>` key (see
 * `zod-errors.ts`), or
 * `null` when the amount is fine.
 *
 * Order matters: a too-small value is reported as too small, not as
 * "too many decimals" (which is true of `1e-7` as well, but useless to read).
 */
export function transactionAmountError(value: number): string | null {
  if (!Number.isFinite(value)) return 'zod.AMOUNT_NOT_A_NUMBER'
  if (value <= 0) return 'zod.AMOUNT_MUST_BE_POSITIVE'
  if (value > MAX_TRANSACTION_AMOUNT) {
    return 'zod.TRANSACTION_AMOUNT_EXCEEDS_MAX'
  }
  // Floor + precision — delegates to the SAME function `./money`'s own
  // 11 module-import-time callers use (task-i18n-stage4-task4, COPY-M-shared-10
  // dedup): this used to repeat `moneyFloorAndPrecisionError`'s two branches
  // verbatim. Order is unaffected — a value cannot be both `< MIN_TRANSACTION_AMOUNT`
  // and `> MAX_TRANSACTION_AMOUNT` at once (MIN < MAX), so moving the max
  // check ahead of the delegated floor+precision check cannot change which
  // branch a given value hits.
  return moneyFloorAndPrecisionError(value)
}

/**
 * Receipt payload — uploaded document FK XOR external URL.
 *
 * The transactions table enforces this exclusivity at the DB level with a
 * row-level CHECK constraint (`receipt_document_id IS NULL OR
 * receipt_external_url IS NULL`). We mirror that contract here so callers
 * get a human-readable Zod error instead of a 500 from postgres.
 *
 * Both fields are optional + nullable so the same shape can be reused for
 * Create (where the caller may omit receipt entirely) and Patch (where
 * undefined = "leave unchanged" and null = "clear field").
 *
 * MED-2 fix: receiptExternalUrl is scheme-restricted via an explicit refine
 * on top of .url() — blocks javascript:/data: XSS vectors that .url() alone
 * does not reject in all Zod versions.
 *
 * fix/external-receipt-rendering: tightened from http(s) to https-only for
 * NEW input. `http://` already silently failed for the viewer (mixed content
 * — the site is https, and `img-src`/CSP allow `https:` only), so accepting
 * it here just deferred a guaranteed-broken value to render time. This is the
 * WRITE-side schema only; the READ-side `transactionSchema.receiptExternalUrl`
 * above still accepts `^https?://` so already-saved http:// rows keep parsing
 * and displaying (their "Open receipt" link still works — only the embed is
 * skipped, see `receipt-panel.tsx`).
 */
export const receiptFields = {
  // Lower case as stored: the services compare it with the id already on the row.
  receiptDocumentId: z.string().uuid().toLowerCase().optional().nullable(),
  receiptExternalUrl: z
    .string()
    .url('zod.LINK_FORMAT')
    .refine((v) => /^https:\/\//i.test(v), { message: 'zod.LINK_FORMAT' })
    .optional()
    .nullable(),
}

export const receiptXor = (data: {
  receiptDocumentId?: string | null | undefined
  receiptExternalUrl?: string | null | undefined
}) => !(data.receiptDocumentId && data.receiptExternalUrl)

export const receiptXorMessage = {
  message: 'zod.RECEIPT_BOTH_NOT_ALLOWED',
  path: ['receiptExternalUrl'],
}

// ---------------------------------------------------------------------------
// Mandatory receipt + blockchain-explorer allowlist (task-receipts-backend)
// ---------------------------------------------------------------------------

/**
 * Blockchain-explorer host allowlist — the SINGLE source of truth for both the
 * frontend hint and the backend validation. A USDT-currency
 * transaction's receipt MUST be a link to one of these explorers (a file is NOT
 * accepted); partners often send TRC-20 from Tron because of the cheap fees, so
 * the list spans the networks where USDT realistically moves. The owner may
 * widen / narrow this set — it is config, not logic.
 */
export const BLOCKCHAIN_EXPLORER_HOSTS: ReadonlySet<string> = new Set([
  'etherscan.io', // Ethereum ERC-20 (canonical — verified in etherscan.service.ts)
  'tronscan.org', // Tron TRC-20
  'bscscan.com', // BNB Chain BEP-20
  'polygonscan.com', // Polygon
  'arbiscan.io', // Arbitrum
  'basescan.org', // Base
  'optimistic.etherscan.io', // Optimism
  'snowtrace.io', // Avalanche C-Chain
])

/**
 * True iff `url` is an https link to a known blockchain-explorer host with a
 * non-empty path (a bare host is not a transaction proof). Host match is
 * case-insensitive with a leading `www.` stripped. Rejects non-https, unknown
 * hosts, and `javascript:` / `data:` schemes.
 *
 * The host is the one a browser opens (`new URL`), so a look-alike like
 * `etherscan.io.evil.com`, `evil.com/etherscan.io`, or a userinfo trick
 * `etherscan.io@evil.com` all fail. Only a plainly spelled one passes: a browser
 * also reads `evil.com\@etherscan.io` as evil.com and `tron%73can.org` as
 * Tronscan, and the ledger's SQL (`TRON_TX_HASH_RE`) cannot.
 */
export function isExplorerUrl(url: string): boolean {
  // Something must follow the host (path, query OR fragment: tronscan.org/#/transaction/<hash>),
  // a bare host or a lone `/` is not a tx proof.
  if (!/^https:\/\/[\w.:@-]+(?:\/|(?=[?#])).+$/i.test(url)) return false
  try {
    return BLOCKCHAIN_EXPLORER_HOSTS.has(new URL(url).hostname.replace(/^www\./, ''))
  } catch {
    return false
  }
}

type ReceiptShape = {
  receiptDocumentId?: string | null | undefined
  receiptExternalUrl?: string | null | undefined
}

/**
 * Pure, framework-agnostic receipt validator SHARED by the Zod refine (client +
 * controller boundary) and the service defense-in-depth re-check. Returns a
 * stable `zod.<CODE>` key (fix-round 1, COPY-H-2 — this used to return a raw
 * English literal because of dual-use across many `apps/api` direct-throw
 * call sites outside this task's original scope; the orchestrator's
 * fix-round decision reverses that: the code is registered like every other
 * message in this file, and those throw-sites now resolve it via
 * `zodErrorBadRequest` (`apps/api/src/common/zod-error-exception.ts`), which
 * itself delegates to `zodErrorFallbackText` — the ONE place that owns the
 * `code → EN fallback` mapping (fix-round 2, CR-M-2) — instead of getting a literal
 * for free — see each call site), or `null` when the receipt is valid for the
 * given EFFECTIVE currency. Rules:
 *   - exactly ONE of receiptDocumentId / receiptExternalUrl (mandatory — neither
 *     present → error; both present → error);
 *   - effective currency === 'USDT' → receiptExternalUrl REQUIRED and MUST pass
 *     isExplorerUrl; receiptDocumentId FORBIDDEN (a file is not accepted);
 *   - otherwise → a file OR any http(s) url is accepted.
 */
export function receiptMandatoryError(
  receipt: ReceiptShape,
  effectiveCurrency: string | undefined,
): string | null {
  const hasDoc = !!receipt.receiptDocumentId
  const hasUrl = !!receipt.receiptExternalUrl
  if (hasDoc && hasUrl) {
    return 'zod.RECEIPT_BOTH_NOT_ALLOWED'
  }
  if (!hasDoc && !hasUrl) {
    return 'zod.RECEIPT_REQUIRED'
  }
  if (effectiveCurrency === 'USDT') {
    if (hasDoc) {
      return 'zod.RECEIPT_USDT_LINK_ONLY'
    }
    if (!isExplorerUrl(receipt.receiptExternalUrl!)) {
      return 'zod.RECEIPT_USDT_LINK_REQUIRED'
    }
  }
  return null
}

/**
 * superRefine factory that makes the receipt MANDATORY + currency-aware on
 * create/pay schemas. `getCurrency` derives the EFFECTIVE currency from the
 * parsed data (e.g. `data.currency`, or the `USDT` literal). Delegates the
 * rule set to the shared `receiptMandatoryError` so the client, the controller
 * and the service never drift. IMPORTANT: the receipt fields stay optional in the object shape
 * (so the inferred DTO type keeps them optional and frontend call-sites that
 * have not yet added the receipt still TYPE-check); the requirement is enforced
 * at PARSE time (400), not at the type level.
 */
export function mandatoryReceiptRefine<T extends ReceiptShape>(
  getCurrency: (data: T) => string | undefined,
) {
  return (data: T, ctx: z.RefinementCtx): void => {
    const message = receiptMandatoryError(data, getCurrency(data))
    if (message) {
      ctx.addIssue({
        code: 'custom',
        message,
        path: data.receiptDocumentId ? ['receiptDocumentId'] : ['receiptExternalUrl'],
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Sender/receiver invariant (task-sender-receiver-invariant, backlog A-2)
// ---------------------------------------------------------------------------

/**
 * Pure, framework-agnostic mirror of the DB-level
 * `ck_transactions_sender_ne_receiver` CHECK on `transactions`
 * (`sender_id <> receiver_id`, see the constraint's doc comment in
 * `apps/api/src/database/schema.ts`) — SAME shape as `receiptMandatoryError`
 * above: one function, called wherever a write path needs a friendly 400
 * INSTEAD of letting the constraint reject the INSERT/UPDATE as a raw
 * Postgres error.
 *
 * Mirrors the DB's SQL three-valued-logic semantics exactly, on purpose:
 * `senderId === receiverId` only ever returns an error when BOTH are
 * non-null AND equal. Either side `null`/`undefined` always passes — most
 * `transactions` rows legitimately carry one or both sides empty (a
 * company-labelled sender via `senderLabel`, an obligation row with no
 * `senderId` yet, …), exactly the case the DB CHECK's `<>` (not
 * `IS DISTINCT FROM`) was chosen to keep passing.
 *
 * security-review round 2 (MED-2): compares CASE-INSENSITIVELY. Postgres's
 * `uuid` column type normalises on comparison — `'AAAA…'::uuid =
 * 'aaaa…'::uuid` is TRUE — so the DB CHECK this function mirrors would
 * reject two differently-cased strings that name the SAME row. A naive `===`
 * would not: it treats them as different and lets the INSERT/UPDATE through
 * to fail on the constraint with an opaque 500, defeating the entire point
 * of this function (AC4 — a friendly 400 BEFORE the DB). Reachable in
 * practice where one side is a raw client-supplied UUID string (case not
 * normalised by Zod's `.uuid()`, which is format-only) compared against a stored id, always
 * lower-case as returned by Postgres.
 */
export function selfPayError(
  senderId: string | null | undefined,
  receiverId: string | null | undefined,
  // Default is the coded key (fix-round 1, COPY-H-2 — same treatment as
  // `receiptMandatoryError` above), translated through `zodErrorBadRequest` /
  // `translateZodMessage` at every call site. fix-round 2 (COPY-M-12):
  // `transactions.service.ts`'s `createAdminTransfer` used to override this
  // with its own literal (`'Cannot transfer to yourself'`) — an
  // untranslated English duplicate of the SAME refusal every other self-pay
  // check already speaks through the registry. That override is gone; EVERY
  // caller now goes through this one default, so there is exactly one
  // sentence for "sender and receiver cannot be the same", not two.
  message = 'zod.SENDER_RECEIVER_SAME',
): string | null {
  if (
    senderId != null &&
    receiverId != null &&
    senderId.toLowerCase() === receiverId.toLowerCase()
  ) {
    return message
  }
  return null
}

/**
 * A real Ethereum transaction hash ANYWHERE in the input — deliberately
 * NON-anchored so one rule covers both a bare hash and an explorer link
 * (`https://etherscan.io/tx/0x…`).
 *
 * SECURITY (security-review PR #438, HIGH-1): this is the SINGLE definition of
 * "what is a real on-chain hash" for the whole system. It used to be three
 * different rules — an anchored `^0x[0-9a-f]{64}$` in the consumed-hash
 * registry, a non-anchored one in `submitDeposit`, and a bare
 * `length >= 10` in `manualConfirmPayout` — and the gap between them WAS an
 * exploit: a manual confirmation pasted as an explorer LINK credited the
 * company account while the registry's anchored regex saw "not a hash" and
 * silently skipped the claim, so the same transfer could then be credited a
 * second time as a deposit.
 *
 * The run must be EXACTLY 64 hex characters. A longer one is a typing or paste
 * error, and keeping its first 64 would claim a hash nobody entered. So no hex
 * character may follow, and none may precede the `0x` (two hashes glued
 * together). The one exception is a percent-escape such as `%2F0x…`: its last
 * character is a hex digit but belongs to the link.
 */
export const ON_CHAIN_TX_HASH_RE = /(?<=^|[^0-9a-f]|%[0-9a-f]{2})0x[0-9a-f]{64}(?![0-9a-f])/i

/**
 * A Tron transaction hash (capture group 1): 64 hex characters without `0x`, so it never equals an
 * Ethereum one. Read from a tronscan.org link, wherever the link carries it, or from a bare hash,
 * the form it is stored in. On any other host 64 hex characters can be anything, a file id too.
 * Postgres reads the ledger by this same source: use only what both engines know.
 */
export const TRON_TX_HASH_RE =
  /^\s*(?:https:\/\/(?:[^/?#\\]*@)?(?:www\.)?tronscan\.org(?::[0-9]*)?[/?#](?:.*(?:[^0-9a-f]|%[0-9a-f]{2}))?|(?=[0-9a-f]{64}\s*$))([0-9a-f]{64})(?![0-9a-f])/i

/**
 * The transfer that a link or a hash names, on any chain a receipt may link to: the key of its claim.
 * The other explorers of the list write a hash as Ethereum does.
 *
 * `null` also (correctly) covers the synthetic audit markers `0xSIM…` / `0xMANUAL…`: their
 * prefixes are not hex. They reference no on-chain transfer and must never be registered.
 *
 * `null` does NOT mean "there is no transfer": a malformed hash (wrong length) gives null too. A
 * caller that skips the claim on null must refuse such input (`looksLikeMalformedTxHash`).
 */
export function extractTransferHash(raw: string | null | undefined): string | null {
  const value = raw ?? ''
  const hash = TRON_TX_HASH_RE.exec(value)?.[1] ?? ON_CHAIN_TX_HASH_RE.exec(value)?.[0]
  return hash?.toLowerCase() ?? null
}

/** The transfer that a typed hash or link names; null when it names none, or not clearly one. */
export function extractTypedTxHash(raw: string | null | undefined): string | null {
  return looksLikeMalformedTxHash(raw) ? null : extractTransferHash(raw)
}

/**
 * `extractTypedTxHash` for a field whose hash is an Ethereum one and may go to the on-chain check.
 * A Tron transfer is claimed, never verified, so a Tron link gives null here, with `0x` or without:
 * no path can record one transfer under two keys.
 */
export function extractOnChainTxHash(raw: string | null | undefined): string | null {
  const hash = extractTypedTxHash(raw)
  return hash?.startsWith('0x') ? hash : null
}

/** The text a browser reads from a link. */
function decodeEscapes(value: string): string {
  return value.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
    String.fromCharCode(parseInt(hex, 16)),
  )
}

/** The different 64-character hashes in a hash or an explorer link; a longer run is none. */
function shownHashes(value: string): string[] {
  return [
    ...new Set(
      decodeEscapes(value)
        .toLowerCase()
        .match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g),
    ),
  ]
}

/** A link to anything but an explorer: a file host signs its links with 64 hex characters too. */
function isOtherLink(value: string): boolean {
  return /^https:\/\//i.test(value) && !isExplorerUrl(value)
}

/** Does a browser open an explorer with this link, however the link is spelled? */
function opensExplorer(value: string): boolean {
  return [value, `https://${value}`].some((link) => {
    try {
      const host = new URL(link).hostname.replace(/^www\./, '').replace(/\.$/, '')
      return BLOCKCHAIN_EXPLORER_HOSTS.has(host)
    } catch {
      return false
    }
  })
}

/**
 * An explorer link in a spelling that `isExplorerUrl` and the ledger's SQL do not read. Without
 * `https://` it is a plain one only if the https link names the same hash.
 */
function isOddExplorerLink(value: string): boolean {
  if (!opensExplorer(value)) return false
  const https = value.replace(/^(?:https?:\/\/)?/i, 'https://')
  return !isExplorerUrl(https) || extractTransferHash(https) !== extractTransferHash(value)
}

/** Two transfers in one link: the page shows one of them, the claim could take the other. */
export function namesTwoTransfers(raw: string | null | undefined): boolean {
  const value = raw?.trim() ?? ''
  return !!extractTransferHash(value) && !isOtherLink(value) && shownHashes(value).length > 1
}

/**
 * Issue #1697: is `raw` an ATTEMPT at a transaction hash, or a link to a transaction, that names
 * no valid hash? `extractTransferHash` gives null for it, and null also means "a legitimate
 * receipt without a hash", so a caller that reads null as "nothing to claim" would store the
 * record with no claim. Deliberately narrow, the second kind must stay accepted: an address or a
 * token page (`0x` + 40 hex), a file, a bank's own link.
 *
 * The API refuses by it and the web forms warn by it, so it lives here once.
 */
export function looksLikeMalformedTxHash(raw: string | null | undefined): boolean {
  const value = raw?.trim()
  if (!value) return false
  // A browser drops a tab or a line break from a link and reads `\` as `/`, so it would open
  // another link than we read.
  if (/[\p{Cc}\\]/u.test(value) || isOddExplorerLink(value)) return true
  const hash = extractTransferHash(value)
  // Decoding can break the hash we read and complete another one, so the two must agree.
  if (hash) return !isOtherLink(value) && shownHashes(value).join() !== hash.slice(-64)
  const decoded = decodeEscapes(value)
  return (
    /^0x/i.test(decoded) ||
    // Longer than an address, so it was meant to be a hash.
    /0x[0-9a-f]{41}/i.test(decoded) ||
    /\/tx\/0x/i.test(decoded) ||
    // Tronscan's page is `/#/transaction/<hash>`.
    (isExplorerUrl(value) && /\/(?:tx|transaction)(?:[/?#]|$)/i.test(decoded))
  )
}

/**
 * task-salary-pay-amount — relative deviation above which a hand-entered paid
 * amount is worth warning about.
 *
 * 5%: comfortably above a real bank/exchange spread over the NBU reference rate
 * the expectation is derived from (typically 1-3%, occasionally ~4% for cash),
 * so an honest payment at the payer's own rate does NOT nag; and vastly below
 * the order-of-magnitude slip this exists to catch (300 typed instead of
 * 30 000 = 99% deviation). Deliberately a WARNING, never a block — the owner
 * may legitimately pay at a rate we have no way of knowing, and the payment
 * closes the obligation in full either way, so a hard gate would only teach
 * people to work around it.
 */
export const SALARY_PAID_AMOUNT_WARN_THRESHOLD = 0.05

/**
 * Relative deviation of an entered `paidAmount` from the rate-derived
 * expectation, or `null` when it is within tolerance / not comparable.
 *
 * Returns a fraction (0.99 = "differs by 99%") so the caller renders the
 * number in its own copy. Shared (not UI-local) because it is the pure,
 * unit-testable core of the typo guard — and because the SAME rule must hold
 * wherever a paid amount is entered next.
 */
export function salaryPaidAmountDeviation(
  paidAmount: number,
  expectedAmount: number,
  threshold: number = SALARY_PAID_AMOUNT_WARN_THRESHOLD,
): number | null {
  // Not comparable: no usable expectation (rates not loaded, zero/garbage
  // obligation) or no usable input yet — say nothing rather than cry wolf.
  if (!Number.isFinite(paidAmount) || !Number.isFinite(expectedAmount)) return null
  if (expectedAmount <= 0 || paidAmount <= 0) return null
  const deviation = Math.abs(paidAmount - expectedAmount) / expectedAmount
  return deviation > threshold ? deviation : null
}
