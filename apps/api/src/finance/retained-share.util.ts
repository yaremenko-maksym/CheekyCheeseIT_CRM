import { MONEY_SCALE } from '@crm/shared'
import { HttpStatus } from '@nestjs/common'
import { and, eq, isNull, ne, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { apiError } from '../common/api-error'
import * as schema from '../database/schema'
import { payoutRequests, pendingObligations, transactions } from '../database/schema'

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

/** One cent of the IOU currency (USDT) in minor units; rounding noise is about 1 unit per income. */
const RETAINED_DUST_TOLERANCE_MINOR = MONEY_SCALE / 100

/** The one "retained" rule: the payer of the income is the user the share belongs to. */
export function payerKeepsShare(
  payerId: string | null | undefined,
  creditorId: string | null | undefined,
): boolean {
  return payerId != null && payerId === creditorId
}

/**
 * SR-H-1 (PR #1594): the payer's own IOU is retained only up to what the payer actually kept
 * (`payout_requests.incomeAmount - payableAmount`, the figure `createPayoutRequest` stored). On a
 * legacy batch the IOU is sized from the live share, so it can be larger: that positive remainder
 * stays an ordinary open IOU. `keptAmount` null = no cap (retain the whole IOU).
 *
 * SO-1 (PR #1594): a shortfall under one cent is rounding dust, not a share change, and is
 * retained with the rest (no payable 0.000001 IOU). `exact` = the caller already applied that
 * tolerance once for its whole batch (`payerKeptBudgetMinor`): split at the kept amount exactly.
 */
export function splitPayerIou(
  iouAmount: number,
  keptAmount: number | null | undefined,
  exact = false,
): { retained: number; open: number } {
  if (keptAmount == null) return { retained: iouAmount, open: 0 }
  const iouMinor = Math.round(iouAmount * MONEY_SCALE)
  const keptMinor = Math.round(keptAmount * MONEY_SCALE)
  const retainedMinor =
    !exact && iouMinor - keptMinor < RETAINED_DUST_TOLERANCE_MINOR
      ? iouMinor
      : Math.min(iouMinor, Math.max(0, keptMinor))
  return { retained: retainedMinor / MONEY_SCALE, open: (iouMinor - retainedMinor) / MONEY_SCALE }
}

/**
 * SO-1 round 3 (PR #1594): the one-cent dust tolerance, applied ONCE for a batch of IOU groups
 * (total payer IOU `totalIouMinor`, total kept `keptMinor`). Null = the shortfall is dust: retain
 * every group whole. Otherwise the kept budget (clamped at 0) to spend over the groups with exact
 * splits, so the total left open is exactly total IOU − kept whatever the group order.
 */
export function payerKeptBudgetMinor(totalIouMinor: number, keptMinor: number): number | null {
  return totalIouMinor - keptMinor < RETAINED_DUST_TOLERANCE_MINOR ? null : Math.max(0, keptMinor)
}

/**
 * True for an IOU booked settled-by-retention (new rows), and for an OLD IOU booked open before
 * this fix whose creditor is the payer of its payout request. Dynamic, so no data migration. An open
 * IOU to the payer next to a retained sibling is the remainder `splitPayerIou` left open: payable.
 */
export function isRetainedShareIou(
  iou: { type: string; fundingSource: string | null },
  creditorId: string | null | undefined,
  payerId: string | null | undefined,
  hasRetainedSibling: boolean,
): boolean {
  if (iou.fundingSource === RETAINED_SHARE_FUNDING_SOURCE) return true
  return (
    COMPANY_IOU_TYPES.includes(iou.type) &&
    payerKeepsShare(payerId, creditorId) &&
    !hasRetainedSibling
  )
}

/**
 * The IOU row, its creditor and the payer of its payout request. The creditor is the obligation's,
 * then the IOU row's recipient / receiver; the payout link is the IOU row's, then the obligation's
 * own copy (it survives the settle reset of `transactions.payout_request_id`). `payout` is undefined
 * when no payout link is left (the payout request was deleted: FK ON DELETE SET NULL); null = no IOU.
 */
async function resolveIouPayer(db: Db, sourceTransactionId: string) {
  const iou = await db.query.transactions.findFirst({
    where: eq(transactions.id, sourceTransactionId),
    columns: {
      type: true,
      recipientId: true,
      receiverId: true,
      fundingSource: true,
      payoutRequestId: true,
    },
  })
  if (!iou) return null
  const obligation = await db.query.pendingObligations.findFirst({
    where: eq(pendingObligations.sourceTransactionId, sourceTransactionId),
    columns: { creditorUserId: true, payoutRequestId: true },
  })
  const creditorId = obligation?.creditorUserId ?? iou.recipientId ?? iou.receiverId
  const payoutRequestId = iou.payoutRequestId ?? obligation?.payoutRequestId ?? null
  const payout = payoutRequestId
    ? await db.query.payoutRequests.findFirst({
        where: eq(payoutRequests.id, payoutRequestId),
        columns: { id: true, seniorId: true, createdAt: true },
      })
    : undefined
  return { iou, creditorId, payout }
}

// SR-M-1 (owner decision 2026-12-06): git history before 2026-10-31 is one squashed commit, so the DROP_INCOME batch rule is provable in deployed code only from here on.
export const SENIOR_PAID_LIFT_CUTOFF = new Date('2026-11-01T00:00:00Z')

/**
 * Owner decision 2026-12-05 (follow-up to PR #1594, HIGH-1 of PR #443): true only on positive proof
 * that the IOU's payout request was paid by a senior who is not the IOU's creditor. A senior payer
 * kept only its own share (`createPayoutRequest` sizes `payable` from `seniorSharePercent` for every
 * non-DROP caller), so the creditor's share reached the company account inside the payable. The
 * payer kind is read from the stored batch: a DROP caller can link only `DROP_INCOME`, a senior only
 * `SENIOR_INCOME`. A DROP-paid payout stays false even when the creditor is another user (a project
 * whose drop changed), because a DROP payer kept the drop share. Fail-closed, unlike the retained
 * check: no IOU, no creditor, no payout link left, no payer recorded or no senior income linked = false.
 * SR-M-1 (owner decision 2026-12-06): a payout created before `SENIOR_PAID_LIFT_CUTOFF`, or with no
 * readable creation date, = false: an older batch cannot prove who paid.
 */
export async function isSeniorPaidIou(
  db: Db,
  sourceTransactionId: string | null,
): Promise<boolean> {
  if (!sourceTransactionId) return false
  const resolved = await resolveIouPayer(db, sourceTransactionId)
  const payout = resolved?.payout
  const creditorId = resolved?.creditorId
  if (!payout?.seniorId || !creditorId || payerKeepsShare(payout.seniorId, creditorId)) return false
  const createdAt: unknown = payout.createdAt
  const createdAfterCutoff =
    createdAt instanceof Date && createdAt.getTime() >= SENIOR_PAID_LIFT_CUTOFF.getTime()
  if (!createdAfterCutoff) return false
  const linked = await db.query.transactions.findMany({
    where: eq(transactions.payoutRequestId, payout.id),
    columns: { type: true },
  })
  return (
    linked.some((row) => row.type === 'SENIOR_INCOME') &&
    linked.every((row) => row.type !== 'DROP_INCOME')
  )
}

/**
 * Refuses to settle a retained-share IOU (payer and creditor resolved by `resolveIouPayer`).
 * Fail-open: when no payout link is left, the payer is unknown and the IOU keeps today's behaviour.
 */
export async function assertNotRetainedShareIou(
  db: Db,
  sourceTransactionId: string | null,
): Promise<void> {
  if (!sourceTransactionId) return
  const resolved = await resolveIouPayer(db, sourceTransactionId)
  if (!resolved) return
  const { iou, creditorId, payout } = resolved
  const sibling =
    payout && payerKeepsShare(payout.seniorId, creditorId)
      ? await db.query.transactions.findFirst({
          // SO-2: the remainder is tied to its retained sibling by an equal `created_at`. Invariant
          // this relies on: `bookCompanyObligations` inserts the retained row and its remainder in
          // the same DB transaction, and `created_at` defaults to now() = that transaction's start
          // time; an open IOU booked in any other transaction never matches. Compared in SQL: a JS
          // Date would drop the microseconds.
          where: and(
            eq(transactions.payoutRequestId, payout.id),
            eq(transactions.type, iou.type),
            // the payer is the creditor here (`payerKeepsShare`)
            eq(transactions.recipientId, payout.seniorId),
            eq(transactions.fundingSource, RETAINED_SHARE_FUNDING_SOURCE),
            ne(transactions.id, sourceTransactionId),
            // A soft-deleted retained row is not a sibling. The API refuses to delete a retained
            // row, so this matters only after a manual DB edit.
            isNull(transactions.deletedAt),
            sql`${transactions.createdAt} = (select created_at from ${transactions} where id = ${sourceTransactionId})`,
          ),
          columns: { id: true },
        })
      : undefined
  if (isRetainedShareIou(iou, creditorId, payout?.seniorId, sibling != null)) {
    throw apiError('FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE', HttpStatus.BAD_REQUEST)
  }
}
