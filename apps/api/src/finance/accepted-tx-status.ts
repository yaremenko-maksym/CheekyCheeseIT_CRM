import { transactionStatusEnum } from '../database/schema'

export type TransactionStatus = (typeof transactionStatusEnum.enumValues)[number]

/**
 * Which `transaction_status` values mean "accepted" (manager-role design §4.2): an
 * income row counts from the moment ADMIN validated it, or from creation when ADMIN
 * booked it already PAID, and stops counting if rejected or soft-deleted.
 *
 * Traced from the status writers (evidence per transition in the PR body of
 * manager-role plan PR 4):
 * - PENDING: a SENIOR_INCOME / DROP_INCOME awaiting validation (also a resubmit
 *   after REJECTED). Not accepted.
 * - VALIDATED: `validateTransaction` approved it. Accepted.
 * - PENDING_PAYMENT: `createPayoutRequest` linked a VALIDATED income to a payout
 *   request. Still accepted.
 * - PAID: the payout cascade paid a linked income, or an ADMIN writer booked the
 *   row PAID at insert. Accepted.
 * - REJECTED: `validateTransaction` refused it. Not accepted.
 * - LOCKED, PENDING_CASH_CONFIRM: no current writer sets either. Not accepted, so a
 *   row that somehow holds one never reaches the profit layer silently.
 *
 * A `Record` over the enum: a value added to the enum later breaks the build here
 * until someone classifies it.
 */
export const TX_STATUS_ACCEPTED: Readonly<Record<TransactionStatus, boolean>> = {
  PENDING: false,
  VALIDATED: true,
  PENDING_PAYMENT: true,
  REJECTED: false,
  PAID: true,
  LOCKED: false,
  PENDING_CASH_CONFIRM: false,
}

export const ACCEPTED_TX_STATUSES: readonly TransactionStatus[] =
  transactionStatusEnum.enumValues.filter((status) => TX_STATUS_ACCEPTED[status])

/** Accepted and not soft-deleted. Not safe alone for profit: `PENDING_PAYMENT` is also held by
 * `SENIOR_PENDING_PAYOUT` / `DROP_PENDING_PAYOUT` IOUs and unpaid `PAYOUT` rows, which are not
 * income. Use it for profit only
 * with the row-type classification (profit / cash / never) that PR 6 adds. */
export function isProfitCountable(row: {
  status: TransactionStatus
  deletedAt: Date | null
}): boolean {
  return row.deletedAt === null && TX_STATUS_ACCEPTED[row.status]
}
