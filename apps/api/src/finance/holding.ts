import { MONEY_SCALE, kyivDayOf, type LegacyLateRow } from '@crm/shared'
import { and, eq, gte, isNull, lte, or } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { convertToBase, type BalanceCurrency } from './balance.service'
import type { ExchangeRateResult, NbuCurrencyService } from './nbu-currency.service'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
import { holdingRowRates, pricedStale } from './row-day-rates'
import { formatTransactionBusinessDate } from './transaction-date.util'

/**
 * HOLDING (design §4.6): the cash a user holds = Σ money received by him − Σ money paid by him,
 * over PAID rows. ONE definition of the received and paid sets, read by the admin summary
 * (`SummaryService.getSummary`, admin balances) and by `in hand` / the legacy figure below
 * (manager-role plan PR 7b part 2). Do not copy the sets anywhere else.
 */

/** The fields the sets and the per-day rate read. */
export interface HoldingRow {
  id: string
  type: string
  amount: string
  currency: string
  senderId: string | null
  receiverId: string | null
  fundingSource: string | null
  txDate: Date | null
}

/**
 * Received: one of these types with `receiverId = userId`. ADMIN_INCOME routed to the company
 * account (`fundingSource = 'COMPANY_ACCOUNT'`) went into the shared pool, not his hand.
 * PR 7b part 2 (AC 1) adds `MANAGER_PAYOUT`; an ADMIN -> MANAGER transfer is an
 * `ADMIN_TRANSFER` he receives.
 */
export function creditsHolding(tx: HoldingRow, userId: string): boolean {
  return (
    tx.receiverId === userId &&
    (tx.type === 'PAYOUT_ADMIN' ||
      (tx.type === 'ADMIN_INCOME' && tx.fundingSource !== 'COMPANY_ACCOUNT') ||
      tx.type === 'ADMIN_TRANSFER' ||
      tx.type === 'PAYOUT_CONFIRMED' ||
      tx.type === 'MANAGER_PAYOUT')
  )
}

/**
 * Paid: ANY row he sent (salary, IOU settle, expense, handover, …). A MANAGER handover is
 * booked PENDING and only the receiving ADMIN's confirm makes it PAID, so an unconfirmed one
 * moves nothing (the PAID filter of every reader).
 */
export function debitsHolding(tx: HoldingRow, userId: string): boolean {
  return tx.senderId === userId
}

export function countsForHolding(tx: HoldingRow, userId: string): boolean {
  return creditsHolding(tx, userId) || debitsHolding(tx, userId)
}

// The per-day rate batch lives in `row-day-rates.ts` (it needs no `convertToBase`, so
// `BalanceService` can import it without an import cycle back into this module).
export { holdingRowRates }

/** Received − paid for `userId` in USD, scaled-integer per row; `stale` when a counted row was
 * priced on a stale or fallback per-day rate. */
export function holdingBalance<T extends HoldingRow>(
  rows: readonly T[],
  userId: string,
  rowRates: ReadonlyMap<T, ExchangeRateResult>,
  live: ExchangeRateResult,
): { balance: number; stale: boolean } {
  const scaled = (tx: T): number =>
    Math.round(
      convertToBase(
        parseFloat(tx.amount),
        tx.currency as BalanceCurrency,
        'USD',
        rowRates.get(tx) ?? live,
      ) * MONEY_SCALE,
    )
  const receivedScaled = rows
    .filter((tx) => creditsHolding(tx, userId))
    .reduce((sum, tx) => sum + scaled(tx), 0)
  const sentScaled = rows
    .filter((tx) => debitsHolding(tx, userId))
    .reduce((sum, tx) => sum + scaled(tx), 0)
  return {
    balance: (receivedScaled - sentScaled) / MONEY_SCALE,
    stale: pricedStale(rows, (tx) => countsForHolding(tx, userId), rowRates),
  }
}

/** A HOLDING figure in USD. `stale`: a row was priced on a stale or fallback NBU rate. */
export interface Money {
  usd: number
  stale: boolean
}

/** The per-day rate source and the caller's live rate (one batch per read). */
export interface HoldingRates {
  nbu: Pick<NbuCurrencyService, 'getRatesForDays'>
  live: ExchangeRateResult
}

type HoldingDb = DatabaseService['db'] | DrizzleTx

/** First period of the new model: the month after `LEGACY_LAST_PERIOD_MONTH` (design §4.1). */
export const FIRST_IN_HAND_PERIOD_MONTH = '2026-12'

/** The legacy HOLDING plus the late rows in it (design §6.7, manager-role plan PR 9a). */
export interface LegacyHolding extends Money {
  lateRows: LegacyLateRow[]
}

/** A holding row with the two fields that decide whether it landed late. */
type HoldingDetailRow = HoldingRow & { periodMonth: string; createdAt: Date }

/** The first business day of the new model; a legacy row dated or booked from it on is late. */
const FIRST_IN_HAND_DAY = `${FIRST_IN_HAND_PERIOD_MONTH}-01`

/**
 * Design §6.7: a legacy row (`periodMonth <= '2026-11'`) whose business day or booking day (Kyiv)
 * is on or after 2026-12-01: the HR salary paid around 2026-12-05, a late confirmation, an IOU
 * settled later. Built from the rows and the per-day rates the legacy figure itself read, so
 * every listed row moves the figure: `usd` is its signed effect on `userId`'s HOLDING.
 */
export function lateLegacyRows(
  rows: readonly HoldingDetailRow[],
  userId: string,
  rowRates: ReadonlyMap<HoldingRow, ExchangeRateResult>,
  live: ExchangeRateResult,
): LegacyLateRow[] {
  return rows.flatMap((tx) => {
    const sign = (creditsHolding(tx, userId) ? 1 : 0) - (debitsHolding(tx, userId) ? 1 : 0)
    if (sign === 0 || !tx.txDate) return []
    const txDay = formatTransactionBusinessDate(tx.txDate)
    if (txDay < FIRST_IN_HAND_DAY && kyivDayOf(tx.createdAt) < FIRST_IN_HAND_DAY) return []
    const { balance } = holdingBalance([tx], userId, rowRates, live)
    return [
      {
        transactionId: tx.id,
        userId,
        type: tx.type,
        periodMonth: tx.periodMonth,
        txDate: txDay,
        amount: tx.amount,
        currency: tx.currency,
        usd: balance,
      },
    ]
  })
}

/**
 * Private: callers use `computeInHand` / `computeLegacyHolding` only (plan PR 7b "Interfaces";
 * `holding.spec.ts` asserts no other caller). Read-only: one SELECT, no lock.
 */
async function computeHolding(
  db: HoldingDb,
  rates: HoldingRates,
  range: { userId: string; periodFrom?: string; periodTo?: string },
): Promise<{
  money: Money
  rows: HoldingDetailRow[]
  rowRates: Map<HoldingRow, ExchangeRateResult>
}> {
  const { userId, periodFrom, periodTo } = range
  const rows: HoldingDetailRow[] = await db
    .select({
      id: transactions.id,
      type: transactions.type,
      amount: transactions.amount,
      currency: transactions.currency,
      senderId: transactions.senderId,
      receiverId: transactions.receiverId,
      fundingSource: transactions.fundingSource,
      txDate: transactions.txDate,
      periodMonth: transactions.periodMonth,
      createdAt: transactions.createdAt,
    })
    .from(transactions)
    .where(
      and(
        isNull(transactions.deletedAt),
        eq(transactions.status, 'PAID'),
        or(eq(transactions.senderId, userId), eq(transactions.receiverId, userId)),
        periodFrom === undefined ? undefined : gte(transactions.periodMonth, periodFrom),
        periodTo === undefined ? undefined : lte(transactions.periodMonth, periodTo),
      ),
    )
  const rowRates = await holdingRowRates<HoldingRow>(
    rows,
    (tx) => countsForHolding(tx, userId),
    rates.nbu,
    rates.live,
    'computeHolding',
  )
  const { balance, stale } = holdingBalance(rows, userId, rowRates, rates.live)
  return { money: { usd: balance, stale }, rows, rowRates }
}

/** `in hand` (design §4.6): his HOLDING over periods `>= '2026-12'`. */
export async function computeInHand(
  db: HoldingDb,
  userId: string,
  rates: HoldingRates,
): Promise<Money> {
  return (await computeHolding(db, rates, { userId, periodFrom: FIRST_IN_HAND_PERIOD_MONTH })).money
}

/** The legacy HOLDING (design §6, PR 9 consumes it): periods `<= '2026-11'`, with its late rows. */
export async function computeLegacyHolding(
  db: HoldingDb,
  userId: string,
  rates: HoldingRates,
): Promise<LegacyHolding> {
  const { money, rows, rowRates } = await computeHolding(db, rates, {
    userId,
    periodTo: LEGACY_LAST_PERIOD_MONTH,
  })
  return { ...money, lateRows: lateLegacyRows(rows, userId, rowRates, rates.live) }
}
