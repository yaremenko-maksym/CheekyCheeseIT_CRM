import type { PendingItemOrUnknown } from '@crm/shared'

/**
 * One proposal, not one subject: a new proposal for the same project or person is another row, so it
 * meets neither the open form nor the dismissal of the one before. A contract has no approval.
 */
export const pendingItemKey = (item: PendingItemOrUnknown): string =>
  'approvalId' in item && item.approvalId ? item.approvalId : `${item.kind}:${item.subjectId}`
