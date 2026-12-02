import { and, eq, inArray } from 'drizzle-orm'
import { kyivDayOf } from '@crm/shared'
import { transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'

/**
 * `transactions.periodMonth` (manager-role design §4.1): the profit / cash period of a row,
 * `YYYY-MM` in Europe/Kyiv, written once at insert. A settlement or a date edit never moves
 * it; only an ADMIN edit across the cutoff does. The backfill
 * (`drizzle/manual/2026-12-02_transactions_period_month.sql`) applies the same rules in SQL.
 */

/** Last month of the legacy model; the new model starts the month after (design §4.1). */
export const LEGACY_LAST_PERIOD_MONTH = '2026-11'

/** Income types a payout request batches (`createPayoutRequest` links only these). */
export const BATCH_INCOME_TYPES = ['SENIOR_INCOME', 'DROP_INCOME'] as const

/** A row's period inputs as stored: an old-image row may still hold no period. */
export interface PeriodSourceRow {
  periodMonth: string | null
  txDate: Date
}

export function kyivPeriodMonth(at: Date): string {
  return kyivDayOf(at).slice(0, 7)
}

/** AC 1: SALARY takes its `salaryMonth`; every other row the Kyiv month of its `txDate`. */
export function periodMonthAtInsert(row: {
  type: string
  salaryMonth?: string | null | undefined
  txDate: Date
}): string {
  if (row.type === 'SALARY' && row.salaryMonth) return row.salaryMonth
  return kyivPeriodMonth(row.txDate)
}

type TransactionInsert = typeof transactions.$inferInsert

/** The insert values of a non-batch writer, with their AC 1 `periodMonth` added. The
 * constraint keeps a literal `type` / `status` literal, as `.values()` needs. */
export function withPeriodMonth<
  T extends Partial<TransactionInsert> & Pick<TransactionInsert, 'type' | 'txDate'>,
>(row: T): T & { periodMonth: string } {
  return { ...row, periodMonth: periodMonthAtInsert(row) }
}

function storedOrTxDatePeriod(row: PeriodSourceRow): string {
  return row.periodMonth ?? kyivPeriodMonth(row.txDate)
}

/**
 * AC 2: the latest period among a payout batch's incomes. An income still without a period
 * (written by the previous image during a deploy) counts by its Kyiv `txDate` month, the
 * value the backfill gives it. An empty batch takes `fallback`'s period.
 */
export function latestIncomePeriodMonth(
  incomes: readonly PeriodSourceRow[],
  fallback: PeriodSourceRow,
): string {
  if (incomes.length === 0) return storedOrTxDatePeriod(fallback)
  return incomes.map(storedOrTxDatePeriod).reduce((a, b) => (b > a ? b : a))
}

/** AC 2 for a writer that holds only the payout request id: reads the batch's incomes. */
export async function batchIncomePeriodMonth(
  dbtx: DrizzleTx,
  payoutRequestId: string | null,
  fallback: PeriodSourceRow,
): Promise<string> {
  if (!payoutRequestId) return storedOrTxDatePeriod(fallback)
  const incomes = await dbtx
    .select({ periodMonth: transactions.periodMonth, txDate: transactions.txDate })
    .from(transactions)
    .where(
      and(
        eq(transactions.payoutRequestId, payoutRequestId),
        inArray(transactions.type, [...BATCH_INCOME_TYPES]),
      ),
    )
  return latestIncomePeriodMonth(incomes, fallback)
}

const isNewModel = (period: string): boolean => period > LEGACY_LAST_PERIOD_MONTH

/**
 * AC 3 / plan PR 4 scope: an ADMIN edit moves the period only when the edit carries the row
 * across the cutoff. Old and new sides are both taken from the row's own date inputs (SALARY:
 * `salaryMonth`; else `txDate`), never from the stored period: a November IOU settled in
 * December holds a December `txDate`, and a December-to-December date edit must keep its
 * `2026-11`.
 */
export function periodMonthEditPatch(
  before: { type: string; salaryMonth: string | null; txDate: Date },
  change: { salaryMonth?: string | undefined; txDate?: Date | undefined },
): { periodMonth?: string } {
  const after = {
    type: before.type,
    salaryMonth: change.salaryMonth ?? before.salaryMonth,
    txDate: change.txDate ?? before.txDate,
  }
  const oldPeriod = periodMonthAtInsert(before)
  const newPeriod = periodMonthAtInsert(after)
  return isNewModel(oldPeriod) === isNewModel(newPeriod) ? {} : { periodMonth: newPeriod }
}
