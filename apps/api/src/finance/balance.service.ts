/**
 * Drop role - phase 4 (refactor — task-drop-phase4-refactor-remove-tov.md).
 *
 * Personal-balance infrastructure for the post-refactor payment channels.
 * Balances are derived on-demand from the unified `transactions` ledger and
 * the auxiliary `pending_obligations` table. NO stored balance columns; the
 * ledger is the single source of truth.
 *
 * Multi-currency: each balance method accepts a `currency` (default 'USD').
 * Rows in other currencies are converted to the requested base through
 * `NbuCurrencyService` rates. USDT is pegged 1:1 to USD; UAH/EUR convert via
 * NBU. The conversion is intentionally simple — one snapshot of "today's"
 * rate is applied to every row regardless of the historical txDate.
 *
 * Removed in the refactor (AC3): the `getTOVBalance` aggregate + matching
 * `/api/balances/tov` endpoint. The corporate ТОВ flow has been removed
 * end-to-end, so there is no longer a balance to aggregate.
 *
 * Parallel to legacy `TransactionsService.getSummary`. Both services read
 * the same ledger and stay independent: getSummary keeps its
 * `PAYOUT_ADMIN + ADMIN_INCOME + ADMIN_TRANSFER + PAYOUT_CONFIRMED` map,
 * BalanceService reads only the Phase 4 personal-credit types.
 */
import { HttpStatus, Injectable } from '@nestjs/common'
import { and, eq } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
// C-4 (mega-audit wave 2, AC9/AC10): scaled-integer accumulation — the SAME
// technique `getSummary`/`computeDropAggregate` use (transactions.service.ts)
// "to avoid JS float accumulation errors". This file's own docstring calls
// itself parallel to `getSummary`; it should not diverge on HOW it adds when
// both are summing the same PAID-row ledger. MONEY_SCALE imported from
// @crm/shared, not redeclared, per AC10.
import { MONEY_SCALE } from '@crm/shared'
import { apiError } from '../common/api-error'
import { DatabaseService } from '../database/database.service'
// security-review PR #456 round 2: full-ledger scans read the
// `nonDeletedTransactions` VIEW, not the raw table — see schema.ts. No
// balance method here has an "ADMIN sees it anyway" branch, so the view
// covers every read in this file.
import { nonDeletedTransactions, pendingObligations, users } from '../database/schema'
import { NbuCurrencyService, type ExchangeRateResult } from './nbu-currency.service'
import { anyStale, holdingRowRates } from './row-day-rates'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'

export type BalanceCurrency = 'USDT' | 'USD' | 'EUR' | 'UAH'

export interface BalanceResult {
  balance: number
  currency: BalanceCurrency
  breakdown: Record<string, number>
  /** PR #1606 review (SO-1): a summed row was converted at a stale or fallback NBU rate. */
  stale: boolean
}

export interface PendingObligationsFilter {
  creditorUserId?: string
  status?: 'PENDING' | 'PAID' | 'CANCELLED'
}

/**
 * Pure converter from an arbitrary (amount, currency) → the target base. Kept
 * private to the module but extracted as a free function so the unit tests
 * can call it directly without standing up the full service.
 */
export function convertToBase(
  amount: number,
  fromCurrency: BalanceCurrency,
  toCurrency: BalanceCurrency,
  rates: ExchangeRateResult,
): number {
  if (fromCurrency === toCurrency) return amount
  // USD ⇄ USDT are pegged 1:1 (NBU returns usdtUah === usdUah). Short-circuit
  // the pair to a BYTE-EXACT identity so the prod USDT/USD ledger never picks up
  // sub-cent float drift from the UAH round-trip below (audit 2026-06-28 #4 —
  // a `× usdUah / usdUah` round-trip is NOT guaranteed identity in IEEE-754).
  // Any fix that shifts the partner HOLDING balances is wrong; this guard pins
  // the peg pair to a no-op.
  if (
    (fromCurrency === 'USD' || fromCurrency === 'USDT') &&
    (toCurrency === 'USD' || toCurrency === 'USDT')
  ) {
    return amount
  }
  // First, normalize to UAH via the NBU rate, then to the target currency.
  // USDT is pegged 1:1 to USD so its UAH rate matches usdUah.
  const usdUah = parseFloat(rates.usdUah)
  const eurUah = parseFloat(rates.eurUah)
  // NOTE: these guards are UNREACHABLE for USD↔USDT (the peg short-circuit
  // above returns before this point). They only fire for a genuine EUR/UAH
  // conversion with a broken NBU feed — at which point returning the raw
  // `amount` would silently produce a wrong total in the base currency.
  // Throwing loudly is safer: a rate outage on non-USD/USDT rows should
  // surface as an error, not as a silent mis-total in the finance ledger.
  if (!Number.isFinite(usdUah) || usdUah <= 0)
    throw new Error(
      `convertToBase: NBU rate unavailable for ${fromCurrency}→${toCurrency} (usdUah=${rates.usdUah}, eurUah=${rates.eurUah})`,
    )
  if (!Number.isFinite(eurUah) || eurUah <= 0)
    throw new Error(
      `convertToBase: NBU rate unavailable for ${fromCurrency}→${toCurrency} (usdUah=${rates.usdUah}, eurUah=${rates.eurUah})`,
    )

  const inUah = (() => {
    if (fromCurrency === 'UAH') return amount
    if (fromCurrency === 'USD' || fromCurrency === 'USDT') return amount * usdUah
    if (fromCurrency === 'EUR') return amount * eurUah
    return amount
  })()

  if (toCurrency === 'UAH') return inUah
  if (toCurrency === 'USD' || toCurrency === 'USDT') return inUah / usdUah
  if (toCurrency === 'EUR') return inUah / eurUah
  return inUah
}

/** A non-deleted ledger row the balance readers scan. */
type LedgerRow = typeof nonDeletedTransactions.$inferSelect

/**
 * Manager-role plan PR 7b part 3 (AC 9, rest): `amount` of `tx` in `currency`, at the NBU rate
 * of the row's own business day (`rowRates`, one `holdingRowRates` batch per read); a row
 * absent from the map (the pair is an identity) converts at the read's live rate.
 */
function toTarget(
  tx: LedgerRow,
  amount: number,
  currency: BalanceCurrency,
  rowRates: ReadonlyMap<LedgerRow, ExchangeRateResult>,
  live: ExchangeRateResult,
): number {
  return convertToBase(amount, tx.currency as BalanceCurrency, currency, rowRates.get(tx) ?? live)
}

/** Roles `getTotalEarned` has a branch for; every other role is refused. */
const TOTAL_EARNED_ROLES: ReadonlySet<SessionUser['role']> = new Set([
  'JUNIOR',
  'HR',
  'SENIOR',
  'DROP',
  'ADMIN',
  'MANAGER',
])

@Injectable()
export class BalanceService {
  constructor(
    private readonly db: DatabaseService,
    private readonly nbu: NbuCurrencyService,
  ) {}

  /**
   * Personal admin balance — sum of ADMIN_INCOME attributed to that admin via
   * `recipientId` (falling back to `receiverId` for compatibility with rows
   * authored before the recipient pointer was added), plus DIVIDEND_TO_ADMIN
   * credit, minus EXPENSE rows where the admin is sender.
   *
   * C-2 (mega-audit wave 2, AC5/AC6): this method used to sum
   * `ADMIN_INCOME_CASH` / `ADMIN_INCOME_CRYPTO` — two "Phase 4-B" types that
   * NO write path in this codebase has ever created (`createAdminIncome`
   * always writes the type `ADMIN_INCOME`; the CASH/CRYPTO enum values exist
   * on the schema as not-yet-emitted future infrastructure — see the comment
   * on `transactionTypeEnum` in schema.ts). A direct call to
   * `GET /api/balances/admin/:adminId` therefore always returned
   * "dividends − expenses", silently omitting every admin's real income.
   * The endpoint has zero live callers (`apps.web`'s `api.getAdminBalance` is
   * defined but never invoked — grep confirmed, see the PR description), so
   * this was dormant rather than user-visible, but per the audit's own
   * standard a machine that LOOKS like it works and doesn't must be fixed or
   * clearly marked, not left as "may be useful".
   *
   * Fix (AC5 option a): sum the type that IS actually created — `ADMIN_INCOME`
   * — with the SAME company-pool exclusion `getSummary`'s `adminBalances`
   * already applies (transactions.service.ts, `receivedScaled` filter,
   * "ADMIN_INCOME routed to the company account… went into the shared pool,
   * NOT the admin's personal balance"): a row with
   * `fundingSource==='COMPANY_ACCOUNT'` is pool money, not this admin's
   * personal credit, so it is excluded here too. This method still does NOT
   * replicate `getSummary`'s full HOLDING model (PAYOUT_ADMIN /
   * ADMIN_TRANSFER / PAYOUT_CONFIRMED / debiting EVERY sent transaction type)
   * — that is a materially different, broader metric belonging to the legacy
   * company-wide summary, not this narrower Phase 4 personal-credit balance
   * (see this file's module docstring: "BalanceService reads only the Phase 4
   * personal-credit types"). Conflating the two would change what this
   * endpoint MEANS, not just fix what it counts.
   *
   * Why recipientId-first: the recipientId column was added in Phase 2 and
   * Phase 4-A flows always populate it. We still honour receiverId for
   * compatibility — a payment channel migration can route the actual user
   * via either column without invalidating older rows.
   *
   * Review round 2 (MED, code-review) — re-verified the `fundingSource`
   * exclusion means the SAME thing here as in `getSummary`, and that nothing
   * else was lost:
   *   - `getSummary`'s comment reads verbatim "ADMIN_INCOME routed to the
   *     company account (fundingSource='COMPANY_ACCOUNT') went into the
   *     shared pool, NOT the admin's personal balance — exclude it here.
   *     Legacy/admin-personal ADMIN_INCOME (NULL funding) still credits the
   *     admin as before." — identical semantics to the exclusion below.
   *   - `DIVIDEND_TO_ADMIN` (dividends) and `EXPENSE` (expenses, debit) carry
   *     NO `fundingSource` condition in either this method or `getSummary` —
   *     the C-2 diff touches ONLY the income branch; dividends/expenses are
   *     untouched, not narrowed, not lost.
   */
  async getAdminBalance(
    adminId: string,
    currency: BalanceCurrency = 'USD',
  ): Promise<BalanceResult> {
    const rates = await this.nbu.getRates()
    // security-review PR #456 round 2: sourced from the `nonDeletedTransactions`
    // VIEW — a deleted row structurally cannot appear in this ledger scan (see
    // schema.ts's doc on the view for why this replaced the hand-written
    // `isNull(transactions.deletedAt)` filter).
    const allTxs = await this.db.db.select().from(nonDeletedTransactions)

    // Which figure a row feeds for this admin; `null` = the row is not read.
    const bucket = (tx: LedgerRow): 'income' | 'dividends' | 'expenses' | null => {
      const recipient = tx.recipientId ?? tx.receiverId
      if (
        tx.type === 'ADMIN_INCOME' &&
        recipient === adminId &&
        tx.fundingSource !== 'COMPANY_ACCOUNT'
      )
        return 'income'
      if (tx.type === 'DIVIDEND_TO_ADMIN' && recipient === adminId) return 'dividends'
      // BIZ-12: EXPENSE is only a real cash debit once PAID. A PENDING/REJECTED
      // EXPENSE represents an intent that hasn't cleared yet; counting it early
      // would understate the admin's available balance.
      if (tx.type === 'EXPENSE' && tx.senderId === adminId && tx.status === 'PAID')
        return 'expenses'
      return null
    }
    const rowRates = await holdingRowRates(
      allTxs,
      (tx) => bucket(tx) !== null,
      this.nbu,
      rates,
      'getAdminBalance',
      currency,
    )

    // C-4 (AC9/AC10): scaled-integer accumulation instead of float `+=`.
    const scaled = { income: 0, dividends: 0, expenses: 0 }
    for (const tx of allTxs) {
      const key = bucket(tx)
      const amt = parseFloat(tx.amount)
      if (key === null || !Number.isFinite(amt)) continue
      scaled[key] += Math.round(toTarget(tx, amt, currency, rowRates, rates) * MONEY_SCALE)
    }

    const income = scaled.income / MONEY_SCALE
    const dividends = scaled.dividends / MONEY_SCALE
    const expenses = scaled.expenses / MONEY_SCALE
    const balance = (scaled.income + scaled.dividends - scaled.expenses) / MONEY_SCALE
    return {
      balance,
      currency,
      breakdown: {
        income,
        dividends,
        expenses,
      },
      stale: anyStale(rowRates),
    }
  }

  /**
   * Personal senior balance — sum of SENIOR_INCOME_CRYPTO + SENIOR_PAID
   * credited to that senior, minus EXPENSE rows where the senior is sender.
   *
   * Critical: SENIOR_PENDING_PAYOUT is deliberately *not* counted. It opens
   * an obligation row but the cash hasn't moved yet. Only the closing
   * SENIOR_PAID row credits the senior's real balance.
   */
  async getSeniorBalance(
    seniorId: string,
    currency: BalanceCurrency = 'USD',
  ): Promise<BalanceResult> {
    const rates = await this.nbu.getRates()
    // security-review PR #456 round 2: sourced from the `nonDeletedTransactions`
    // VIEW — a deleted row structurally cannot appear in this ledger scan (see
    // schema.ts's doc on the view for why this replaced the hand-written
    // `isNull(transactions.deletedAt)` filter).
    const allTxs = await this.db.db.select().from(nonDeletedTransactions)

    // Which figure a row feeds for this senior; `null` = the row is not read.
    const bucket = (tx: LedgerRow): 'crypto' | 'paid' | 'platform' | 'expenses' | null => {
      const recipient = tx.recipientId ?? tx.receiverId
      if (tx.type === 'SENIOR_INCOME_CRYPTO' && recipient === seniorId) return 'crypto'
      if (tx.type === 'SENIOR_PAID' && recipient === seniorId) return 'paid'
      if (tx.type === 'SENIOR_INCOME' && tx.status === 'PAID' && recipient === seniorId)
        return 'platform'
      // BIZ-12: mirror the admin-balance guard — only debit settled EXPENSEs.
      if (tx.type === 'EXPENSE' && tx.senderId === seniorId && tx.status === 'PAID')
        // Stryker disable next-line StringLiteral: the accumulation loop's final else is the expenses bucket, so any non-null key here lands there and the literal is unobservable
        return 'expenses'
      return null
    }
    const rowRates = await holdingRowRates(
      allTxs,
      (tx) => bucket(tx) !== null,
      this.nbu,
      rates,
      'getSeniorBalance',
      currency,
    )

    // C-4 (AC9/AC10): scaled-integer accumulation instead of float `+=`.
    let cryptoIncomeScaled = 0
    let paidIncomeScaled = 0
    let platformIncomeScaled = 0
    let expensesScaled = 0
    for (const tx of allTxs) {
      const key = bucket(tx)
      const amt = parseFloat(tx.amount)
      if (key === null || !Number.isFinite(amt)) continue
      const converted = toTarget(tx, amt, currency, rowRates, rates)
      if (key === 'crypto') {
        cryptoIncomeScaled += Math.round(converted * MONEY_SCALE)
      } else if (key === 'paid') {
        paidIncomeScaled += Math.round(converted * MONEY_SCALE)
      } else if (key === 'platform') {
        // Audit 2026-06-28 (#10): SENIOR_INCOME is the senior's REAL platform
        // earnings (the only senior-credit type actually emitted today — the
        // SENIOR_PAID / SENIOR_INCOME_CRYPTO branches above are never produced in
        // the current data). It was previously ignored, so a senior's balance
        // omitted their actual income. Count PAID SENIOR_INCOME, consistent with
        // getTotalEarned.income. The never-emitted branches are kept untouched so
        // there is no double-count (SENIOR_INCOME is a distinct type).
        //
        // BIZ-04 (MED): Two semantics for SENIOR_INCOME.amount:
        //   seniorSharePercent NOT NULL → row created by createSeniorIncome with
        //     GROSS project income; the senior's cut = amount × (pct / 100).
        //   seniorSharePercent NULL → row created by settleByCompany, which already
        //     writes the NET senior share directly; use amount as-is (no multiply).
        // Mirrors the authoritative getSeniorSummary pattern (transactions.service.ts)
        // but guards NULL explicitly to avoid applying 26% to already-net rows.
        const share =
          tx.seniorSharePercent !== null ? converted * (tx.seniorSharePercent / 100) : converted
        platformIncomeScaled += Math.round(share * MONEY_SCALE)
      } else {
        expensesScaled += Math.round(converted * MONEY_SCALE)
      }
    }

    const cryptoIncome = cryptoIncomeScaled / MONEY_SCALE
    const paidIncome = paidIncomeScaled / MONEY_SCALE
    const platformIncome = platformIncomeScaled / MONEY_SCALE
    const expenses = expensesScaled / MONEY_SCALE
    const balance =
      (cryptoIncomeScaled + paidIncomeScaled + platformIncomeScaled - expensesScaled) / MONEY_SCALE
    return {
      balance,
      currency,
      breakdown: {
        crypto_income: cryptoIncome,
        paid_income: paidIncome,
        platform_income: platformIncome,
        expenses,
      },
      stale: anyStale(rowRates),
    }
  }

  /**
   * Lifetime «всего заработано с нами» — the cumulative amount the COMPANY has
   * actually PAID this user across the whole history, surfaced on the employee
   * profile «Финансы» tab for ADMIN viewers.
   *
   * Definition (task-profile-earned-balance, USER-confirmed): the accumulated
   * money that the company *actually paid out* to this user. We therefore sum
   * only PAID transaction rows where the user is the REAL money recipient,
   * mapped per the user's role:
   *
   *   - JUNIOR / HR → SALARY rows (status=PAID, receiverId=user).
   *     Salary is the only channel the company pays these roles.
   *   - SENIOR → PAID SENIOR_INCOME only (the share the senior earned through
   *     the platform; recipient = receiverId ?? senderId for legacy rows).
   *     Consistent with getSeniorBalance.paidIncome — only money the platform
   *     confirmed as received by this senior. Phase 4-B types (SENIOR_PAID /
   *     SENIOR_INCOME_CRYPTO) are NOT counted here: they have not been emitted
   *     in the current data and belong to a separate payout channel; adding them
   *     to totalEarned would double-count once that channel lands.
   *   - DROP → PAID PAYOUT_DROP (drop's distribution share, net of the sending
   *     leg — see C-1 below) PLUS PAID DROP_INCOME where recipient/receiver =
   *     drop (income that landed on the drop account).
   *   - ADMIN → PAID PAYOUT_ADMIN / DIVIDEND_TO_ADMIN / ADMIN_INCOME_CASH /
   *     ADMIN_INCOME_CRYPTO where recipient = admin. (Admins are not a profile
   *     target for this metric per the task, but supporting them keeps the
   *     resolver total — no role silently returns a wrong 0.)
   *   - MANAGER → the ADMIN types above of periods <= '2026-11' when he is a
   *     former admin partner (`adminUntil` set), plus PAID MANAGER_PAYOUT of
   *     periods after '2026-11' where recipient = him (manager-role plan PR 9a).
   *
   * Multi-currency rows are converted to `currency` (default USD) via NBU rates,
   * mirroring getAdminBalance / getSeniorBalance. `breakdown` exposes the
   * per-source split so the UI can show "salary" vs "payout" if desired.
   *
   */
  async getTotalEarned(
    targetUserId: string,
    currency: BalanceCurrency = 'USD',
  ): Promise<{
    userId: string
    role: SessionUser['role']
    totalEarned: number
    currency: BalanceCurrency
    breakdown: Record<string, number>
    stale: boolean
  }> {
    const target = await this.db.db.query.users.findFirst({
      where: eq(users.id, targetUserId),
    })
    if (!target) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    const role = target.role as SessionUser['role']
    // Default-deny (manager-role plan PR 2): a role without its own branch below (any later role)
    // is refused, never reported as a silent 0.
    if (!TOTAL_EARNED_ROLES.has(role))
      throw apiError('FORBIDDEN_INSUFFICIENT_ROLE', HttpStatus.FORBIDDEN)

    const rates = await this.nbu.getRates()
    // security-review PR #456 round 2: sourced from the `nonDeletedTransactions`
    // VIEW — a deleted row structurally cannot appear in this ledger scan (see
    // schema.ts's doc on the view for why this replaced the hand-written
    // `isNull(transactions.deletedAt)` filter).
    const allTxs = await this.db.db.select().from(nonDeletedTransactions)

    // Only money that has actually moved counts — PAID is the single gate.
    const paidTxs = allTxs.filter((tx) => tx.status === 'PAID')

    // C-4 (AC9/AC10): accumulate in scaled integers (breakdownScaled), convert
    // to float only once at read time — same technique as every other reader
    // in this file after the C-4 fix, and as getSummary/computeDropAggregate
    // in transactions.service.ts.
    const breakdownScaled: Record<string, number> = {}

    const add = (key: string, amount: number) => {
      breakdownScaled[key] = (breakdownScaled[key] ?? 0) + Math.round(amount * MONEY_SCALE)
    }

    // The (breakdown key, factor on the converted amount) entries a PAID row adds for this
    // user's role; [] = the row is not read (so it is never priced either).
    const entries = (tx: LedgerRow): Array<readonly [string, number]> => {
      const recipient = tx.recipientId ?? tx.receiverId
      const out: Array<readonly [string, number]> = []
      if (role === 'JUNIOR' || role === 'HR') {
        // Company pays these roles only via SALARY.
        if (tx.type === 'SALARY' && tx.receiverId === targetUserId) out.push(['salary', 1])
      } else if (role === 'SENIOR') {
        // Only PAID SENIOR_INCOME counts — consistent with getSeniorBalance.paidIncome.
        // Phase 4-B types (SENIOR_PAID, SENIOR_INCOME_CRYPTO) are excluded: they
        // belong to a separate payout channel and would double-count once emitted.
        if (
          tx.type === 'SENIOR_INCOME' &&
          (tx.receiverId === targetUserId ||
            (tx.receiverId == null && tx.senderId === targetUserId))
        ) {
          // BIZ-04 (MED): two-semantic rule — same as getSeniorBalance:
          //   seniorSharePercent NOT NULL → GROSS row (createSeniorIncome); apply pct.
          //   seniorSharePercent NULL → NET row (settleByCompany); use amount as-is.
          out.push(['income', tx.seniorSharePercent !== null ? tx.seniorSharePercent / 100 : 1])
        }
      } else if (role === 'DROP') {
        if (tx.type === 'PAYOUT_DROP') {
          // C-1 (mega-audit wave 2, AC1/AC2): parity with computeDropAggregate
          // (transactions.service.ts) — `received − sent`, not just `received`.
          // A self-referential row (senderId === receiverId === this drop —
          // bad/legacy data per the owner's ruling) must net to ZERO here
          // exactly as it already does in computeDropAggregate, not silently
          // credit the drop twice. The new debit leg (`tx.senderId ===
          // targetUserId`) is a structural no-op for every legitimate row —
          // the only write path that creates PAYOUT_DROP (settleByCompany's
          // flip-in-place, pending-settlement.service.ts) stamps senderId as
          // either `null` (COMPANY_ACCOUNT funding) or the id of the ADMIN who
          // funded an ADMIN_PERSONAL settle (validated `payer.role ===
          // 'ADMIN'`) — never the drop's own id, because DROP is RBAC-distinct
          // from ADMIN. Verified by `git grep "'PAYOUT_DROP'"` across
          // apps/api/src — the ONLY type-assignment site is
          // pending-settlement.service.ts:773.
          //
          // Review round 2 (LOW, security-review): the credit leg now reads
          // `tx.receiverId` directly — NOT the shared `recipient` var
          // (`recipientId ?? receiverId`) used elsewhere in this function.
          // computeDropAggregate's credit leg keys ONLY on `receiverId`
          // (transactions.service.ts:1190); before this line the two readers
          // agreed only because the sole PAYOUT_DROP writer happens to stamp
          // recipientId === receiverId on every row it creates
          // (bookCompanyObligations, transactions.service.ts:4387-4388) — a
          // coincidence, not a guarantee. A future writer that populated only
          // one of the two columns would silently reopen the exact
          // disagreement C-1 closes. Reading the SAME column both readers key
          // on removes that dependency on writer behaviour entirely.
          if (tx.receiverId === targetUserId) out.push(['payout', 1])
          if (tx.senderId === targetUserId) out.push(['payout', -1])
        } else if (
          tx.type === 'DROP_INCOME' &&
          recipient === targetUserId &&
          // Audit 2026-06-28 (#2): the normal-flow gross DROP_INCOME is created
          // with senderId = null (external client; see createDropIncome) and the
          // drop's REAL slice is the linked PAYOUT_DROP — so counting BOTH the
          // gross AND the slice double-counts the drop's income. Count gross
          // DROP_INCOME ONLY when it is a DIRECT payment to the drop (senderId set
          // — e.g. Сергей's GamingTec admin→drop comp), where there is no linked
          // PAYOUT_DROP slice and the income would otherwise be lost.
          tx.senderId != null
        ) {
          out.push(['income', 1])
        }
      } else if (
        // Stryker disable next-line ConditionalExpression: equivalent mutant: TOTAL_EARNED_ROLES refuses every role without a branch above, so only ADMIN and MANAGER reach this test
        role === 'ADMIN' ||
        role === 'MANAGER'
      ) {
        const adminIncome =
          (tx.type === 'PAYOUT_ADMIN' ||
            tx.type === 'DIVIDEND_TO_ADMIN' ||
            tx.type === 'ADMIN_INCOME_CASH' ||
            tx.type === 'ADMIN_INCOME_CRYPTO') &&
          recipient === targetUserId
        // Manager-role plan PR 9a (AC 4): a former admin partner keeps the admin earnings of the
        // legacy periods only; after the cutoff a MANAGER is paid by MANAGER_PAYOUT, so no row is
        // counted on both sides of it.
        const legacy = tx.periodMonth <= LEGACY_LAST_PERIOD_MONTH
        if (adminIncome && (role === 'ADMIN' || (target.adminUntil !== null && legacy))) {
          out.push(['admin_income', 1])
        }
        if (
          role === 'MANAGER' &&
          tx.type === 'MANAGER_PAYOUT' &&
          recipient === targetUserId &&
          !legacy
        ) {
          out.push(['manager_payout', 1])
        }
      }
      return out
    }
    const rowRates = await holdingRowRates(
      paidTxs,
      (tx) => entries(tx).length > 0,
      this.nbu,
      rates,
      'getTotalEarned',
      currency,
    )

    for (const tx of paidTxs) {
      const amt = parseFloat(tx.amount)
      if (!Number.isFinite(amt)) continue
      for (const [key, factor] of entries(tx)) {
        add(key, toTarget(tx, amt, currency, rowRates, rates) * factor)
      }
    }

    const totalEarnedScaled = Object.values(breakdownScaled).reduce((sum, v) => sum + v, 0)
    const totalEarned = totalEarnedScaled / MONEY_SCALE
    const breakdown: Record<string, number> = Object.fromEntries(
      Object.entries(breakdownScaled).map(([key, scaled]) => [key, scaled / MONEY_SCALE]),
    )

    return {
      userId: targetUserId,
      role,
      totalEarned,
      currency,
      breakdown,
      stale: anyStale(rowRates),
    }
  }

  /**
   * Direct read from `pending_obligations`. Caller filters via optional
   * `creditorUserId` and `status`. Returned rows are mapped to the wire
   * shape (`PendingObligationDto`) — `amount` stays a numeric string to
   * avoid float drift in the API layer.
   */
  async getPendingObligations(filter: PendingObligationsFilter = {}) {
    // Filter conjuncts. drizzle's `and()` accepts an array; we build it
    // dynamically so unfiltered callers (admin/accountant pages) get every
    // row in one query.
    const conjuncts: Array<ReturnType<typeof eq>> = []
    if (filter.creditorUserId) {
      conjuncts.push(eq(pendingObligations.creditorUserId, filter.creditorUserId))
    }
    if (filter.status) {
      conjuncts.push(eq(pendingObligations.status, filter.status))
    }

    const rows = await this.db.db.query.pendingObligations.findMany({
      ...(conjuncts.length > 0 && { where: and(...conjuncts) }),
      orderBy: (table, { desc }) => [desc(table.createdAt)],
    })

    return rows.map((row) => ({
      id: row.id,
      creditorUserId: row.creditorUserId,
      debtorType: row.debtorType,
      debtorUserId: row.debtorUserId,
      sourceTransactionId: row.sourceTransactionId,
      closingTransactionId: row.closingTransactionId,
      amount: row.amount,
      currency: row.currency,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }))
  }

  // ── RBAC helpers ──────────────────────────────────────────────────────────

  /**
   * /api/balances/admin/:id — ADMIN can read only their OWN balance breakdown.
   * Other roles are forbidden.
   *
   * SEC-13 fix: the previous implementation allowed any ADMIN to read another
   * admin's personal balance breakdown (cashIncome / cryptoIncome / dividends /
   * expenses). This is an information-disclosure gap — one partner should not
   * freely inspect the other's ledger split. (The retired oversight role's
   * any-admin read was deleted with it, not folded into ADMIN.)
   *
   * /crm/stats (formerly /crm/finance) only requests the calling admin's own
   * balance; the fetch is keyed by the viewer's id, so this change does not
   * break the stats page.
   */
  assertCanReadAdminBalance(viewer: SessionUser, targetAdminId: string): void {
    if (viewer.role === 'ADMIN' && viewer.id === targetAdminId) return
    throw apiError('FINANCE_ADMIN_BALANCE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }

  /**
   * /api/balances/senior/:id — SENIOR can read only their own; ADMIN can read
   * any. JUNIOR / HR / DROP forbidden.
   */
  assertCanReadSeniorBalance(viewer: SessionUser, targetSeniorId: string): void {
    if (viewer.role === 'ADMIN') return
    if (viewer.role === 'SENIOR' && viewer.id === targetSeniorId) return
    throw apiError('FINANCE_SENIOR_BALANCE_FORBIDDEN', HttpStatus.FORBIDDEN)
  }

  /**
   * /api/balances/total-earned/:id — the lifetime «всего заработано» metric is
   * a privileged financial figure: only ADMIN may read it, for
   * ANY target user. Every other role (incl. the target viewing their own
   * profile, and SENIOR/JUNIOR/HR/DROP) is forbidden — the figure is never
   * surfaced to non-privileged viewers (AC2/AC3). No self-view exception by
   * design: the metric exists for finance oversight, not self-reporting.
   */
  assertCanReadTotalEarned(viewer: SessionUser): void {
    if (viewer.role === 'ADMIN') return
    throw apiError('FINANCE_TOTAL_EARNED_FORBIDDEN', HttpStatus.FORBIDDEN)
  }

  /**
   * /api/pending-obligations — SENIOR sees only `creditor=self`; ADMIN sees
   * all. The controller forces creditorUserId=self for the
   * SENIOR caller before delegating here.
   */
  assertCanListPendingObligations(viewer: SessionUser): void {
    if (viewer.role !== 'ADMIN' && viewer.role !== 'SENIOR') {
      throw apiError('FINANCE_PENDING_OBLIGATIONS_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
  }
}
