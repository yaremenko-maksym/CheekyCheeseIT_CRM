import { HttpStatus } from '@nestjs/common'

import { apiError } from '../common/api-error'
import { transactions } from '../database/schema'
import { NO_MANAGER } from './manager-share-snapshot.util'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'

/**
 * Manager-role plan PR 7a (design §4.4a): cash rows and IOUs carry the manager snapshot of the
 * income they were written for, never the project's current manager. These helpers are shared
 * by every cash writer, the batch checks and the backfill SQL
 * (`2026-12-07_cash_manager_snapshot_backfill.sql` mirrors `batchManagerSnapshot`).
 */

/** The three manager snapshot columns of a `transactions` row, as stored (the source unparsed). */
export interface CashManagerSnapshot {
  managerId: string | null
  managerSharePercent: number | null
  managerSharePercentSource: string | null
}

/** One income's snapshot, ready to spread into the cash row written for it. */
export function incomeManagerSnapshot(income: CashManagerSnapshot): CashManagerSnapshot {
  return {
    managerId: income.managerId,
    managerSharePercent: income.managerSharePercent,
    managerSharePercentSource: income.managerSharePercentSource,
  }
}

/**
 * The snapshot of a batch row (PAYOUT, PAYOUT_CONFIRMED, the drop-payout IOUs). The manager is the
 * one every income in the batch names, and only when every income is after the cutoff (a batch of
 * the old model has no manager, design §4.4a); otherwise the row has none (ADMIN only). The share
 * is kept only when every income has the same one.
 */
export function batchManagerSnapshot(
  incomes: readonly (CashManagerSnapshot & { periodMonth: string })[],
): CashManagerSnapshot {
  const first = incomes[0]
  if (!first?.managerId) return NO_MANAGER
  const oneManager = incomes.every(
    (income) =>
      income.managerId === first.managerId && income.periodMonth > LEGACY_LAST_PERIOD_MONTH,
  )
  if (!oneManager) return NO_MANAGER
  const sameShare = incomes.every(
    (income) =>
      income.managerSharePercent === first.managerSharePercent &&
      income.managerSharePercentSource === first.managerSharePercentSource,
  )
  return sameShare
    ? incomeManagerSnapshot(first)
    : { managerId: first.managerId, managerSharePercent: null, managerSharePercentSource: null }
}

/** The snapshot columns, to spread into a `select` of the incomes `batchManagerSnapshot` reads. */
export const CASH_MANAGER_COLUMNS = {
  managerId: transactions.managerId,
  managerSharePercent: transactions.managerSharePercent,
  managerSharePercentSource: transactions.managerSharePercentSource,
}

/** AC 2 (design §4.4a): a payout batch never mixes income of both sides of the cutoff. */
export function assertBatchOnOneSideOfCutoff(incomes: readonly { periodMonth: string }[]): void {
  const legacy = incomes.some((income) => income.periodMonth <= LEGACY_LAST_PERIOD_MONTH)
  const current = incomes.some((income) => income.periodMonth > LEGACY_LAST_PERIOD_MONTH)
  if (legacy && current) {
    throw apiError('FINANCE_PAYOUT_MIXED_CUTOFF_PERIODS', HttpStatus.BAD_REQUEST)
  }
}

/**
 * AC 3 (design §4.4a): who may write cash for a batch. ADMIN always; a MANAGER only when every
 * income in the batch is after the cutoff and carries his own row snapshot (never the project's
 * current manager): the same batch `batchManagerSnapshot` names him on (CR-M-1). A pre-cutoff or
 * mixed batch is ADMIN only; anyone else never. PR 7b wires it into the MANAGER cash write paths
 * and gives its refusal an error code.
 */
export function canWriteBatchCash(
  viewer: { id: string; role: string },
  incomes: readonly { managerId: string | null; periodMonth: string }[],
): boolean {
  if (viewer.role === 'ADMIN') return true
  if (viewer.role !== 'MANAGER' || incomes.length === 0) return false
  return incomes.every(
    (income) => income.managerId === viewer.id && income.periodMonth > LEGACY_LAST_PERIOD_MONTH,
  )
}
