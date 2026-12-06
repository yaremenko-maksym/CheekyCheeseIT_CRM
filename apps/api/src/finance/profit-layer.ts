import type { ExpenseScope, Role } from '@crm/shared'

import { transactionTypeEnum } from '../database/schema'
import { TX_STATUS_ACCEPTED, type TransactionStatus } from './accepted-tx-status'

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

/** The types whose rule is a fixed class, for the SQL builder. */
export function typesWithClass(cls: ProfitClass): TransactionType[] {
  return transactionTypeEnum.enumValues.filter((type) => PROFIT_TYPE_RULE[type] === cls)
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

/**
 * A row of an `earned` class counts while it is accepted and not soft-deleted
 * (`TX_STATUS_ACCEPTED`, the set behind `isProfitCountable`). A junior salary also counts while
 * PENDING: the salary cron and `createSalary` book it PENDING until paid, and design §4.2 counts
 * it when booked, not when paid.
 */
export function isProfitRowCounted(
  cls: ProfitClass,
  row: { status: TransactionStatus; deletedAt: Date | null },
): boolean {
  if (!EARNED_CLASSES.includes(cls) || row.deletedAt !== null) return false
  return TX_STATUS_ACCEPTED[row.status] || (cls === 'PROFIT_SALARY' && row.status === 'PENDING')
}
