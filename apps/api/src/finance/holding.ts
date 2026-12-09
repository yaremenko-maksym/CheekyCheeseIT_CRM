import { MONEY_SCALE } from '@crm/shared'
import { and, eq, gte, isNull, lte, or } from 'drizzle-orm'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { convertToBase, type BalanceCurrency } from './balance.service'
import type { ExchangeRateResult, NbuCurrencyService } from './nbu-currency.service'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'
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

/**
 * Manager-role plan PR 8 (design §4.6 currency): the NBU rate of each counted non-USD row's own
 * business day, in ONE batch of distinct days; the caller's live rate is handed over so the
 * prefetch never asks NBU for today again. USD / USDT need no rate (the peg is an identity).
 * A NULL txDate is a broken invariant (backlog 338): fail loud, never price it at another day.
 * PR 7b part 3 (AC 9): every per-day figure reads this one batch. `target` is the currency the
 * caller converts INTO (`BalanceService` takes one); a row needs a rate unless `convertToBase`
 * is the identity for its pair (same currency, or the USD / USDT peg).
 */
export async function holdingRowRates<T extends Pick<HoldingRow, 'id' | 'currency' | 'txDate'>>(
  rows: readonly T[],
  counts: (tx: T) => boolean,
  nbu: Pick<NbuCurrencyService, 'getRatesForDays'>,
  live: ExchangeRateResult,
  caller: string,
  target: BalanceCurrency = 'USD',
): Promise<Map<T, ExchangeRateResult>> {
  const pegged = (c: string) => c === 'USD' || c === 'USDT'
  const needsRate = (c: string) => c !== target && !(pegged(c) && pegged(target))
  const dayRows = rows
    .filter((tx) => needsRate(tx.currency) && counts(tx))
    .map((tx) => {
      if (!tx.txDate) throw new Error(`${caller}: transaction ${tx.id} has a NULL tx_date`)
      return [tx, formatTransactionBusinessDate(tx.txDate).replace(/-/g, '')] as const
    })
  if (dayRows.length === 0) return new Map()
  const dayRates = await nbu.getRatesForDays(
    dayRows.map(([, day]) => day),
    live,
  )
  return new Map(dayRows.map(([tx, day]) => [tx, dayRates.get(day) ?? live]))
}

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
    stale: rows.some((tx) => countsForHolding(tx, userId) && rowRates.get(tx)?.stale === true),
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

/**
 * Private: callers use `computeInHand` / `computeLegacyHolding` only (plan PR 7b "Interfaces";
 * `holding.spec.ts` asserts no other caller). Read-only: one SELECT, no lock.
 */
async function computeHolding(
  db: HoldingDb,
  rates: HoldingRates,
  range: { userId: string; periodFrom?: string; periodTo?: string },
): Promise<Money> {
  const { userId, periodFrom, periodTo } = range
  const rows: HoldingRow[] = await db
    .select({
      id: transactions.id,
      type: transactions.type,
      amount: transactions.amount,
      currency: transactions.currency,
      senderId: transactions.senderId,
      receiverId: transactions.receiverId,
      fundingSource: transactions.fundingSource,
      txDate: transactions.txDate,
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
  const rowRates = await holdingRowRates(
    rows,
    (tx) => countsForHolding(tx, userId),
    rates.nbu,
    rates.live,
    'computeHolding',
  )
  const { balance, stale } = holdingBalance(rows, userId, rowRates, rates.live)
  return { usd: balance, stale }
}

/** `in hand` (design §4.6): his HOLDING over periods `>= '2026-12'`. */
export function computeInHand(db: HoldingDb, userId: string, rates: HoldingRates): Promise<Money> {
  return computeHolding(db, rates, { userId, periodFrom: FIRST_IN_HAND_PERIOD_MONTH })
}

/** The legacy HOLDING (design §6, PR 9 consumes it): periods `<= '2026-11'`. */
export function computeLegacyHolding(
  db: HoldingDb,
  userId: string,
  rates: HoldingRates,
): Promise<Money> {
  return computeHolding(db, rates, { userId, periodTo: LEGACY_LAST_PERIOD_MONTH })
}
