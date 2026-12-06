import { HttpStatus } from '@nestjs/common'
import { and, eq, inArray, isNull } from 'drizzle-orm'

import { apiError } from '../common/api-error'
import { pendingObligations, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import type { CashManagerSnapshot } from './cash-manager-snapshot.util'

/**
 * The income types `bookCompanyObligations` books IOUs for (`sourceIncomeTransactionId`).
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
 * the same snapshot in the same transaction. They must all be unsettled: a settled IOU is history,
 * so the edit is refused instead (400) and nothing is written.
 *
 * Returns the ids to rewrite, or `null` when the edited row is itself an IOU (some
 * `pending_obligations` row points at it, e.g. a SENIOR_PENDING_PAYOUT settled in place into a
 * SENIOR_INCOME): an IOU keeps the snapshot of the income it was booked for, so the caller skips
 * the re-snapshot entirely.
 *
 * Only `sourceIncomeTransactionId` links an editable income to cash rows: an income in a payout
 * request (`payoutRequestId`) cannot be edited at all (`FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN`).
 *
 * Locks: `pending_obligations` of the IOUs first, then the IOU rows, both before the caller locks
 * the income row: the order `settleByCompany` takes (obligation, then its IOU), so the two never
 * wait on each other in a cycle. Call it before the income's own row lock.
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
    .select({ status: transactions.status })
    .from(transactions)
    .where(inArray(transactions.id, ids))
    .for('update')
  const settled =
    obligations.some((row) => row.status !== 'PENDING') ||
    rows.some((row) => row.status !== 'PENDING_PAYMENT')
  if (settled) throw apiError('FINANCE_EDIT_INCOME_CASH_SETTLED', HttpStatus.BAD_REQUEST)
  return ids
}

/** Writes the income's new snapshot onto the rows `lockIncomeCashRowsForResnapshot` locked. */
export async function resnapshotIncomeCashRows(
  dbtx: DrizzleTx,
  ids: readonly string[],
  snapshot: CashManagerSnapshot,
): Promise<void> {
  if (ids.length === 0) return
  await dbtx
    .update(transactions)
    .set({
      managerId: snapshot.managerId,
      managerSharePercent: snapshot.managerSharePercent,
      managerSharePercentSource: snapshot.managerSharePercentSource,
      updatedAt: new Date(),
    })
    .where(inArray(transactions.id, [...ids]))
}
