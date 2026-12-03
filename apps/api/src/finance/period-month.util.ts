import { kyivDayOf } from '@crm/shared'
import { transactions } from '../database/schema'

/**
 * `transactions.periodMonth` (manager-role design §4.1): the profit / cash period of a row,
 * `YYYY-MM` in Europe/Kyiv, written once at insert. A settlement or a date edit never moves
 * it; only an ADMIN edit across the cutoff does. The backfill
 * (`drizzle/manual/2026-12-02_transactions_period_month.sql`) applies the same rules in SQL.
 */

/** Last month of the legacy model; the new model starts the month after (design §4.1). */
export const LEGACY_LAST_PERIOD_MONTH = '2026-11'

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

/** AC 2: the latest period among a payout batch's incomes. An empty batch has none: the
 * caller decides. */
export function latestIncomePeriodMonth(
  incomes: readonly { periodMonth: string }[],
): string | undefined {
  let latest: string | undefined
  for (const { periodMonth } of incomes) {
    if (
      latest === undefined ||
      // `YYYY-MM` compares lexically in calendar order.
      // Stryker disable next-line EqualityOperator: equivalent — on a tie `>=` writes the same string.
      periodMonth > latest
    ) {
      latest = periodMonth
    }
  }
  return latest
}

/**
 * AC 3 / plan PR 4 scope: an ADMIN edit moves the period only when the edit carries the row
 * across the cutoff. Old and new sides are both taken from the row's own date inputs (SALARY:
 * `salaryMonth`; else `txDate`), never from the stored period: a November IOU settled in
 * December holds a December `txDate`, and a December-to-December date edit must keep its
 * `2026-11`.
 *
 * SO-6: the patch moves only the edited row. An `ADMIN_INCOME` moved across the cutoff does
 * not re-stamp the company IOUs booked from it, and an income does not re-stamp its paid
 * batch (owner Q2, 2026-12-02): each IOU and batch row keeps the period it was written with.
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
  const crossesCutoff =
    oldPeriod > LEGACY_LAST_PERIOD_MONTH !== newPeriod > LEGACY_LAST_PERIOD_MONTH
  return crossesCutoff ? { periodMonth: newPeriod } : {}
}
