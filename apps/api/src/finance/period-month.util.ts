import { kyivDayOf } from '@crm/shared'
import { and, eq, inArray, type SQL } from 'drizzle-orm'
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

/** A stored non-SALARY row's period (a SALARY row takes its `salary_month`, backfill step a);
 * a row the previous image wrote without one counts by its Kyiv `txDate` month. That is the
 * backfill's value for a non-batch row only: a batch row (PAYOUT, PAYOUT_CONFIRMED) takes its
 * batch's latest income period (`confirmationPeriodMonth`). */
export function storedPeriodMonth(row: PeriodSourceRow): string {
  return row.periodMonth ?? kyivPeriodMonth(row.txDate)
}

/**
 * AC 2: the latest period among a payout batch's incomes. An income still without a period
 * (written by the previous image during a deploy) counts by its Kyiv `txDate` month, the
 * value the backfill gives it. An empty batch has none: the caller decides.
 */
export function latestIncomePeriodMonth(incomes: readonly PeriodSourceRow[]): string | undefined {
  let latest: string | undefined
  for (const income of incomes) {
    const period = storedPeriodMonth(income)
    if (
      latest === undefined ||
      // `YYYY-MM` compares lexically in calendar order.
      // Stryker disable next-line EqualityOperator: equivalent — on a tie `>=` writes the same string.
      period > latest
    ) {
      latest = period
    }
  }
  return latest
}

/** The incomes a payout request batches, as `latestIncomePeriodMonth` reads them at request
 * and settle time and as backfill step c groups them: any status, soft-deleted or not. Step c
 * also drops incomes linked to a pending obligation (as its source or closing row). That filter
 * removes no income of a request: a linked SENIOR_INCOME is an IOU settled in place (source and
 * closing row are the same row) or a pre-ADR settle row, and both carry no `payoutRequestId`
 * (`settleObligationInTx` clears it on the flip; the old settle inserted it null), so neither
 * belongs to a request. Both sets match. */
export function payoutRequestIncomesWhere(payoutRequestId: string): SQL | undefined {
  return and(
    eq(transactions.payoutRequestId, payoutRequestId),
    inArray(transactions.type, ['SENIOR_INCOME', 'DROP_INCOME']),
  )
}

/**
 * AC 2, CR-H-1: the period of a manual payout confirmation. A PAYOUT stamped at request time
 * passes its period on. A PAYOUT the previous image wrote without one (a deploy window) takes
 * its batch's latest income period, the value backfill step c gives that PAYOUT, so both rows
 * of the batch land in one period. A batch without incomes (or a PAYOUT without a request)
 * takes the Kyiv month of the confirmation date, which the claim also writes to the PAYOUT's
 * `txDate` (backfill step f). No IOU of the request exists yet: the request is unpaid, and
 * `bookCompanyObligations` runs only when it is paid.
 */
export async function confirmationPeriodMonth(
  dbtx: DrizzleTx,
  payout: { periodMonth: string | null; payoutRequestId: string | null },
  confirmationTxDate: Date,
): Promise<string> {
  if (payout.periodMonth) return payout.periodMonth
  const batchPeriod = payout.payoutRequestId
    ? latestIncomePeriodMonth(
        await dbtx
          .select({ periodMonth: transactions.periodMonth, txDate: transactions.txDate })
          .from(transactions)
          .where(payoutRequestIncomesWhere(payout.payoutRequestId)),
      )
    : undefined
  return batchPeriod ?? kyivPeriodMonth(confirmationTxDate)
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
