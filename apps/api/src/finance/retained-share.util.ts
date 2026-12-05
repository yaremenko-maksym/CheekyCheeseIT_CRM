import { HttpStatus } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { apiError } from '../common/api-error'
import * as schema from '../database/schema'
import { payoutRequests, transactions } from '../database/schema'

type Db = NodePgDatabase<typeof schema>

/**
 * Owner decision 2026-12-05 (follow-up to PR #1592): a drop-project payer keeps its own share
 * before it transfers the rest to the company (`createPayoutRequest`: payable = gross × (1 − kept%)),
 * yet the payout cascade still books a company IOU for that same share. Such an IOU is a
 * bookkeeping record only. It is booked settled-by-retention and is never paid with money from any
 * funding source. Every other IOU keeps today's behaviour.
 *
 * `transactions.funding_source` value (an existing varchar column, no DDL) that marks an IOU as
 * settled by retention.
 */
export const RETAINED_SHARE_FUNDING_SOURCE = 'RETAINED'

const COMPANY_IOU_TYPES: readonly string[] = ['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT']

/** The one "retained" rule: the payer of the income is the user the share belongs to. */
export function payerKeepsShare(
  payerId: string | null | undefined,
  creditorId: string | null | undefined,
): boolean {
  return payerId != null && payerId === creditorId
}

/**
 * True for an IOU booked settled-by-retention (new rows), and for an OLD IOU booked open before
 * this fix whose recipient is the payer of its payout request. Dynamic, so no data migration.
 */
export function isRetainedShareIou(
  iou: { type: string; recipientId: string | null; fundingSource: string | null },
  payerId: string | null | undefined,
): boolean {
  if (iou.fundingSource === RETAINED_SHARE_FUNDING_SOURCE) return true
  return COMPANY_IOU_TYPES.includes(iou.type) && payerKeepsShare(payerId, iou.recipientId)
}

/**
 * Refuses to settle a retained-share IOU. `obligationPayoutRequestId` is the obligation's own copy
 * of the payout link, which survives the reset of `transactions.payout_request_id`. When neither
 * link is left (the payout request was deleted: FK ON DELETE SET NULL), the payer is unknown and
 * the IOU keeps today's behaviour.
 */
export async function assertNotRetainedShareIou(
  db: Db,
  sourceTransactionId: string | null,
  obligationPayoutRequestId: string | null = null,
): Promise<void> {
  if (!sourceTransactionId) return
  const iou = await db.query.transactions.findFirst({
    where: eq(transactions.id, sourceTransactionId),
    columns: { type: true, recipientId: true, fundingSource: true, payoutRequestId: true },
  })
  if (!iou) return
  const payoutRequestId = obligationPayoutRequestId ?? iou.payoutRequestId
  const payout = payoutRequestId
    ? await db.query.payoutRequests.findFirst({
        where: eq(payoutRequests.id, payoutRequestId),
        columns: { seniorId: true },
      })
    : undefined
  if (isRetainedShareIou(iou, payout?.seniorId)) {
    throw apiError('FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE', HttpStatus.BAD_REQUEST)
  }
}
