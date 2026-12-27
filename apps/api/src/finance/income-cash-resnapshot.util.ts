import { HttpStatus } from '@nestjs/common'
import { and, eq, inArray, isNull } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { pendingObligations, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import type { CashManagerSnapshot } from './cash-manager-snapshot.util'
import { RETAINED_SHARE_FUNDING_SOURCE } from './retained-share.util'

/**
 * The income types `bookAdminObligations` books IOUs for (`sourceIncomeTransactionId`).
 * SALARY and a PROJECT EXPENSE also re-snapshot, but no IOU ever points at them: no lock needed.
 */
const INCOME_CASH_SOURCE_TYPES: ReadonlySet<string> = new Set([
  'SENIOR_INCOME',
  'DROP_INCOME',
  'ADMIN_INCOME',
])

export function hasIncomeCashRows(type: string): boolean {
  return INCOME_CASH_SOURCE_TYPES.has(type)
}

/**
 * Manager-role plan PR 7a, AC 6 (PR 5a AC 4): when an ADMIN edit re-snapshots an income's manager,
 * the IOUs booked from that income (`sourceIncomeTransactionId`, the admin USDT declaration) take
 * the same snapshot in the same transaction. An IOU that real money touched is history, so the
 * edit is refused instead (400) and nothing is written: its obligation is `PAID` (a settle or a
 * payout closed it), the row itself is `PAID` by anything but retention, or the row carries a
 * `settled_amount` (SR-M-1 / SO2-1): the edit-cascade revert reopens a settled IOU to
 * `PENDING_PAYMENT` / obligation `PENDING` but keeps that settle accumulator, so statuses alone
 * would read it as unpaid. Record-only rows take the new snapshot like a pending one: a
 * retained-share IOU (booked `PAID` / funding source `RETAINED`, obligation `CANCELLED`, never paid
 * with money, `settled_amount` null: neither the booking nor the prod retained close writes it) and
 * a `CANCELLED` obligation (CR-M-2 / SO1-4).
 *
 * Returns the ids to rewrite, or `null` when the edited row is itself an IOU (some
 * `pending_obligations` row points at it, e.g. a SENIOR_PENDING_PAYOUT settled in place into a
 * SENIOR_INCOME): an IOU keeps the snapshot of the income it was booked for, so the caller skips
 * the re-snapshot entirely.
 *
 * Only `sourceIncomeTransactionId` links an editable income to cash rows: an income in a payout
 * request (`payoutRequestId`) cannot be edited at all (`FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN`).
 *
 * Locks: `pending_obligations` of the IOUs first, then the IOU rows: the order `settleByAdmin`
 * takes (obligation, then its IOU), and settle never locks the source income, so the two never
 * wait on each other in a cycle. Where the income's own row lock sits depends on the edit path:
 * a cascade edit already holds it (`loadCascadeSnapshot` with `forUpdate`), a plain edit takes it
 * right after this call (`AdminEditService`). A plain edit must not take it before: a cascade edit
 * locks the IOU obligations first, then the income.
 */
export async function lockIncomeCashRowsForResnapshot(
  dbtx: DrizzleTx,
  incomeId: string,
): Promise<string[] | null> {
  const ownObligation = await dbtx
    .select({ id: pendingObligations.id })
    .from(pendingObligations)
    .where(eq(pendingObligations.sourceTransactionId, incomeId))
    .limit(1)
  if (ownObligation.length > 0) return null
  const linked = await dbtx
    .select({ id: transactions.id })
    .from(transactions)
    .where(
      and(eq(transactions.sourceIncomeTransactionId, incomeId), isNull(transactions.deletedAt)),
    )
  const ids = linked.map((row) => row.id)
  if (ids.length === 0) return ids
  const obligations = await dbtx
    .select({ status: pendingObligations.status })
    .from(pendingObligations)
    .where(inArray(pendingObligations.sourceTransactionId, ids))
    .for('update')
  const rows = await dbtx
    .select({
      status: transactions.status,
      fundingSource: transactions.fundingSource,
      settledAmount: transactions.settledAmount,
    })
    .from(transactions)
    .where(inArray(transactions.id, ids))
    .for('update')
  const moneyMoved =
    obligations.some((row) => row.status === 'PAID') ||
    rows.some(
      (row) =>
        row.settledAmount !== null ||
        (row.status === 'PAID' && row.fundingSource !== RETAINED_SHARE_FUNDING_SOURCE),
    )
  if (moneyMoved) throw apiError('FINANCE_EDIT_INCOME_CASH_SETTLED', HttpStatus.BAD_REQUEST)
  return ids
}

/**
 * Writes the income's new snapshot onto the rows `lockIncomeCashRowsForResnapshot` locked, and its
 * new period when the edit moved it (SO1-1): an IOU's period is its income's (`periodMonthAtInsert`
 * at booking), so a manager who sees the income after the move sees its IOUs too.
 */
export async function resnapshotIncomeCashRows(
  dbtx: DrizzleTx,
  ids: readonly string[],
  snapshot: CashManagerSnapshot,
  periodMonth?: string,
): Promise<void> {
  if (ids.length === 0) return
  await dbtx
    .update(transactions)
    .set({
      managerId: snapshot.managerId,
      managerSharePercent: snapshot.managerSharePercent,
      managerSharePercentSource: snapshot.managerSharePercentSource,
      ...(periodMonth && { periodMonth }),
      updatedAt: new Date(),
    })
    .where(inArray(transactions.id, [...ids]))
}
