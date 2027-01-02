import type { QueryClient } from '@tanstack/react-query'
import { getAxiosStatus } from '@/lib/axios-utils'
import { isUnknownOutcome, refreshRows } from '../row-writes'

/** Beside the rows (`refreshRows`): what else shows a payout or what its confirmation books. */
const PAYOUT_QUERIES = [
  'profile-transactions',
  'profile-total-earned',
  'payout-requests',
  'payout-request',
  'pending-obligations',
  'finance-summary',
  // The server writes the payout's invoice before it answers.
  'documents',
  'invoices',
  'notifications',
]

/**
 * Reads the payout screens again after a confirmation. Call it on a refusal too: it often means
 * that the payout has changed since it was loaded (560).
 */
export function refreshPayoutQueries(qc: QueryClient): void {
  refreshRows(qc)
  for (const key of PAYOUT_QUERIES) void qc.invalidateQueries({ queryKey: [key] })
}

/**
 * After a confirmation that did not land: refused, or without an answer, when it may have landed all
 * the same. Offline nothing was sent, so nothing has changed.
 */
export function refreshAfterFailedPayout(error: unknown, qc: QueryClient): void {
  if (isUnknownOutcome(error) || getAxiosStatus(error) !== undefined) refreshPayoutQueries(qc)
}
