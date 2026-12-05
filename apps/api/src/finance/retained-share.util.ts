/**
 * Owner decision 2026-12-05: `transactions.funding_source` value that marks an IOU as settled by
 * retention — the payer of the income kept this share before paying the company, so the IOU is a
 * bookkeeping record only and is never paid with money.
 */
export const RETAINED_SHARE_FUNDING_SOURCE = 'RETAINED'
