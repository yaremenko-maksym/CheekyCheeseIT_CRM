import type { BalanceCurrency } from './balance.service'
import type { ExchangeRateResult, NbuCurrencyService } from './nbu-currency.service'
import { formatTransactionBusinessDate } from './transaction-date.util'

/** The `getRatesForDays` key of a row's business day (`YYYYMMDD`, Kyiv calendar). */
export function rateDayKey(txDate: Date): string {
  return formatTransactionBusinessDate(txDate).replace(/-/g, '')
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
export async function holdingRowRates<
  T extends { id: string; currency: string; txDate: Date | null },
>(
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
      return [tx, rateDayKey(tx.txDate)] as const
    })
  if (dayRows.length === 0) return new Map()
  const dayRates = await nbu.getRatesForDays(
    dayRows.map(([, day]) => day),
    live,
  )
  return new Map(dayRows.map(([tx, day]) => [tx, dayRates.get(day) ?? live]))
}

/**
 * PR #1606 review (SO-1): a figure is `stale` when a row IT reads (`counts`) was priced on a stale
 * or fallback rate, so a per-day stand-in never passes silently and a row another figure reads
 * never marks this one.
 */
export function pricedStale<T>(
  rows: readonly T[],
  counts: (tx: T) => boolean,
  rowRates: ReadonlyMap<T, ExchangeRateResult>,
): boolean {
  return rows.some((tx) => counts(tx) && rowRates.get(tx)?.stale === true)
}

/** SO-1 for a reader whose `rowRates` batch priced only the rows its figure reads. */
export function anyStale(rowRates: ReadonlyMap<unknown, ExchangeRateResult>): boolean {
  return [...rowRates.values()].some((rate) => rate.stale === true)
}
