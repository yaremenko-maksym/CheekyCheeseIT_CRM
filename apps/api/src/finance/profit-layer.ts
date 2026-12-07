import type { ExpenseScope, Role } from '@crm/shared'

import { transactionTypeEnum } from '../database/schema'
import { isProfitCountable, type TransactionStatus } from './accepted-tx-status'
import { LEGACY_LAST_PERIOD_MONTH } from './period-month.util'

/**
 * Manager-role plan PR 6 (design §4.2): which transactions make up the profit layer. Income,
 * project expense and junior salary rows are the only profit-layer rows; a manager-settlement
 * expense is charged to the manager's `earned` too (design §4.6), with the same sign as a cost.
 * Payouts, IOUs, transfers and every row that closes an obligation are cash (PR 7b reads them);
 * everything else never counts for a manager.
 *
 * The SQL that sums the layer lives in `profit-layer-sql.ts` and is built from the lists here.
 */

export type TransactionType = (typeof transactionTypeEnum.enumValues)[number]

export type ProfitClass =
  'PROFIT_INCOME' | 'PROFIT_EXPENSE' | 'PROFIT_SALARY' | 'SETTLEMENT_EXPENSE' | 'CASH' | 'NEVER'

/** A type's class, or the row-level rule that decides it for the two shared types. */
export type ProfitTypeRule = ProfitClass | 'BY_EXPENSE_SCOPE' | 'BY_SALARY_RECEIVER'

/**
 * A `Record` over the enum (AC 4): a value added to `transaction_type` later breaks the build here
 * until someone classifies it. Types no writer emits today (`TOV_INCOME`, `SENIOR_INCOME_CRYPTO`)
 * stay out of profit until a writer that snapshots the shares exists; `ADMIN_INCOME_CASH` /
 * `ADMIN_INCOME_CRYPTO` are client income by the design's `ADMIN_INCOME*` and still need both
 * share snapshots to count (see `profit-layer-sql.ts`).
 */
export const PROFIT_TYPE_RULE: Readonly<Record<TransactionType, ProfitTypeRule>> = {
  ADMIN_INCOME: 'PROFIT_INCOME',
  SENIOR_INCOME: 'PROFIT_INCOME',
  DROP_INCOME: 'PROFIT_INCOME',
  ADMIN_INCOME_CASH: 'PROFIT_INCOME',
  ADMIN_INCOME_CRYPTO: 'PROFIT_INCOME',
  EXPENSE: 'BY_EXPENSE_SCOPE',
  SALARY: 'BY_SALARY_RECEIVER',
  ADMIN_TRANSFER: 'CASH',
  PAYOUT: 'CASH',
  PAYOUT_DROP: 'CASH',
  PAYOUT_CONFIRMED: 'CASH',
  SENIOR_PENDING_PAYOUT: 'CASH',
  DROP_PENDING_PAYOUT: 'CASH',
  SENIOR_PAID: 'CASH',
  PAYOUT_ADMIN: 'NEVER',
  TOV_INCOME: 'NEVER',
  SENIOR_INCOME_CRYPTO: 'NEVER',
  DIVIDEND_TO_ADMIN: 'NEVER',
  DIVIDEND_TAX: 'NEVER',
  COMPANY_DEPOSIT: 'NEVER',
  // PR 7a (design §4.5, §4.6): a payout to a manager moves `in hand`, never `earned`.
  MANAGER_PAYOUT: 'CASH',
}

/** An EXPENSE by its scope. No scope (a row written before PR 5c) reads as GENERAL, the same
 * default `resolveExpenseAttribution` gives an absent scope: such a row has no manager snapshot. */
export const EXPENSE_SCOPE_CLASS: Readonly<Record<ExpenseScope, ProfitClass>> = {
  PROJECT: 'PROFIT_EXPENSE',
  GENERAL: 'NEVER',
  MANAGER_SETTLEMENT: 'SETTLEMENT_EXPENSE',
}

/** What the classifier reads from one transaction row. */
export interface ProfitRowFacts {
  type: TransactionType
  expenseScope: ExpenseScope | null
  /** The receiver's current role; null when the row has no receiver or the user is gone. */
  receiverRole: Role | null
  /** The row's manager snapshot (PR 5a / 5c). */
  managerId: string | null
  /** The row is some `pending_obligations.closingTransactionId` (an IOU settled in place). */
  closesObligation: boolean
}

/** The types that carry a rule, for the SQL builder. */
export function typesWithRule(rule: ProfitTypeRule): TransactionType[] {
  return transactionTypeEnum.enumValues.filter((type) => PROFIT_TYPE_RULE[type] === rule)
}

/**
 * A SALARY is a junior salary when its receiver is a JUNIOR now, or when it carries a manager
 * snapshot: PR 5c writes one only on a junior's salary (and the ADMIN attribution edit only
 * there), so a later role change of the receiver does not move a booked cost out of the layer.
 */
function salaryClass(row: ProfitRowFacts): ProfitClass {
  return row.receiverRole === 'JUNIOR' || row.managerId !== null ? 'PROFIT_SALARY' : 'NEVER'
}

export function classifyRow(row: ProfitRowFacts): ProfitClass {
  // A settled IOU flips in place into an income-typed row: it is cash, never profit (design §4.2).
  if (row.closesObligation) return 'CASH'
  const rule = PROFIT_TYPE_RULE[row.type]
  if (rule === 'BY_EXPENSE_SCOPE') {
    return row.expenseScope === null ? 'NEVER' : EXPENSE_SCOPE_CLASS[row.expenseScope]
  }
  if (rule === 'BY_SALARY_RECEIVER') return salaryClass(row)
  return rule
}

/** The classes that make up a manager's `earned` (profit part, AC 3). */
export const EARNED_CLASSES: readonly ProfitClass[] = [
  'PROFIT_INCOME',
  'PROFIT_EXPENSE',
  'PROFIT_SALARY',
  'SETTLEMENT_EXPENSE',
]

/** What `isProfitRowCounted` reads from one transaction row. */
export interface ProfitCountFacts {
  status: TransactionStatus
  deletedAt: Date | null
  /** `YYYY-MM`; rows up to `LEGACY_LAST_PERIOD_MONTH` belong to the old model. */
  periodMonth: string
  managerId: string | null
  managerSharePercent: number | null
  seniorSharePercent: number | null
  dropSharePercent: number | null
}

/**
 * The TS twin of the row set that `managerEarnedSql` sums (`earnedRowIdsSql` in
 * `profit-layer-sql.ts`). The SQL is authoritative for sums; this predicate is pinned to it row by
 * row by the parity case in `profit-layer-parity.integration.spec.ts`.
 *
 * A row counts when it is of an `earned` class, `isProfitCountable` (accepted, not soft-deleted;
 * a PENDING junior salary waits for acceptance, owner decision D1 2026-12-06), of the new model's
 * period, an income with both share snapshots (a missing one is never read as 0%), and carries a
 * manager with a share. Project net profit (`projectNetProfitSql`) drops the manager conditions
 * and keeps only `PROFIT_INCOME` / `PROFIT_EXPENSE` rows that carry a project.
 */
export function isProfitRowCounted(cls: ProfitClass, row: ProfitCountFacts): boolean {
  if (!EARNED_CLASSES.includes(cls) || !isProfitCountable(row)) return false
  if (row.periodMonth <= LEGACY_LAST_PERIOD_MONTH) return false
  if (
    cls === 'PROFIT_INCOME' &&
    (row.seniorSharePercent === null || row.dropSharePercent === null)
  ) {
    return false
  }
  return row.managerId !== null && row.managerSharePercent !== null
}
