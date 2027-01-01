import type { TransactionDto } from '@crm/shared'
import { canAttachReceipt } from './components/receipt-permissions'
import { isManagerAttributionRow } from './components/transaction-row/manager-attribution'
import { isValidateQueueRow } from './finance-search'

export type RowActionKey =
  | 'validate'
  | 'initiatePayout'
  | 'payPayout'
  | 'confirmPayout'
  | 'manualConfirm'
  | 'editRejected'
  | 'paySalary'
  | 'addSalaryPart'
  | 'settle'
  | 'adminEdit'
  | 'delete'
  | 'restore'
  | 'attachReceipt'
  | 'attribution'

export type RowActions = Record<RowActionKey, boolean>

/**
 * The row-action gates of §1.2, one place for the desktop row and the phone / tablet detail, so
 * the two surfaces never drift. UI gates only: the server re-checks every one. A deleted row (only
 * ADMIN with «Показати видалені» ever receives one) offers restore and nothing else.
 */
export function getRowActions(
  tx: TransactionDto,
  role: string,
  currentUserId: string | null | undefined,
): RowActions {
  const isAdmin = role === 'ADMIN'
  const isSenior = role === 'SENIOR'
  const isManager = role === 'MANAGER'
  // Former partner history §2: an ADMIN-era row is read-only, restore included.
  const live = !tx.deletedAt && !tx.adminPeriod
  const adminEdit =
    live &&
    isAdmin &&
    tx.type !== 'PAYOUT' &&
    tx.type !== 'PAYOUT_ADMIN' &&
    (tx.status === 'PENDING_PAYMENT' || !tx.payoutRequestId)
  return {
    // A DROP income has no action of its own; it is reached through the queue.
    validate: isAdmin && tx.type === 'SENIOR_INCOME' && isValidateQueueRow(tx),
    initiatePayout:
      live &&
      isSenior &&
      tx.type === 'SENIOR_INCOME' &&
      tx.status === 'VALIDATED' &&
      !tx.payoutRequestId &&
      !!currentUserId &&
      tx.receiverId === currentUserId,
    payPayout:
      live &&
      isSenior &&
      tx.type === 'PAYOUT' &&
      tx.status === 'PENDING_PAYMENT' &&
      !!tx.payoutRequestId &&
      !!currentUserId &&
      tx.senderId === currentUserId,
    // Owner decision 2026-12-15: a MANAGER confirms too, except where the row says no (#1721,
    // `canConfirmPayout: false`); a row without that flag keeps the action.
    confirmPayout:
      live &&
      (isAdmin || (isManager && tx.canConfirmPayout !== false)) &&
      tx.type === 'PAYOUT' &&
      tx.status === 'PENDING_PAYMENT',
    // For an ADMIN, and a payout request that is not paid yet. The way to it
    // stands in the detail only (owner decision 2026-12-27).
    manualConfirm:
      live &&
      isAdmin &&
      tx.type === 'PAYOUT' &&
      tx.status === 'PENDING_PAYMENT' &&
      !!tx.payoutRequestId,
    // Only the receiver corrects a rejected income.
    editRejected:
      live &&
      isSenior &&
      tx.type === 'SENIOR_INCOME' &&
      tx.status === 'REJECTED' &&
      !!currentUserId &&
      tx.receiverId === currentUserId,
    // Owner D-PAY-SCOPE (PR 7b fix round 5): for a MANAGER the button follows the receiver, it stands
    // on a salary row that names one.
    paySalary:
      live &&
      (isAdmin || (isManager && tx.receiverName !== null)) &&
      tx.type === 'SALARY' &&
      tx.status === 'PENDING',
    addSalaryPart: live && isAdmin && tx.type === 'SALARY',
    // The drop IOU has the same shape and endpoint as the senior one (ADR D5), so the same gate.
    // Manager-role plan PR 7b: a MANAGER settles a company IOU too, except where the row says no
    // (#1721, `canSettlePendingPayout: false`).
    settle:
      live &&
      (isAdmin || (isManager && tx.canSettlePendingPayout !== false)) &&
      (tx.type === 'SENIOR_PENDING_PAYOUT' || tx.type === 'DROP_PENDING_PAYOUT') &&
      tx.status === 'PENDING_PAYMENT',
    adminEdit,
    delete: adminEdit,
    restore: !!tx.deletedAt && !tx.adminPeriod && isAdmin,
    attachReceipt: live && canAttachReceipt(tx, currentUserId, role),
    attribution: live && isAdmin && isManagerAttributionRow(tx),
  }
}
