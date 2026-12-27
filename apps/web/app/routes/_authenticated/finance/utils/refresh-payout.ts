import type { QueryClient } from '@tanstack/react-query'

/** Every loaded list and window that shows a payout or what its confirmation books. */
const PAYOUT_QUERIES = [
  'transactions',
  'transaction',
  'profile-transactions',
  'payout-requests',
  'payout-request',
  'pending-obligations',
  'finance-summary',
  'notifications',
]

/**
 * Reads the payout screens again after a confirmation. Call it on a refusal too: it often means
 * that the payout has changed since it was loaded (560).
 */
export function refreshPayoutQueries(qc: QueryClient): void {
  for (const key of PAYOUT_QUERIES) void qc.invalidateQueries({ queryKey: [key] })
}
