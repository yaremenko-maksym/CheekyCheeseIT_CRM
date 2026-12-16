import { roundShareAmount } from '@crm/shared'
import { pendingObligations, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import {
  payerKeepsShare,
  RETAINED_SHARE_FUNDING_SOURCE,
  splitPayerIou,
} from './retained-share.util'
import { resolveTransactionDate } from './transaction-date.util'
import { incomeManagerSnapshot, type CashManagerSnapshot } from './cash-manager-snapshot.util'
import { resolveSoleAdmin } from './sole-admin'

/**
 * task-drop-share-override-and-receiver (D4). Book the obligations to
 * the project's senior and/or drop after project income lands somewhere other
 * than their own balance (admin-declared USDT income, or the senior slice of a
 * drop payout). Each obligation is a visible PENDING_PAYMENT IOU row PLUS a
 * pending_obligations row (creditor=<senior|drop>, sourceTransactionId=IOU),
 * later closed via settleByAdmin.
 *
 * Company-account removal S2 (design note D7): the debtor is the sole active
 * ADMIN (`debtorType='ADMIN'`, `debtorUserId` = `resolveSoleAdmin(dbtx).id`),
 * never the company. Zero or two-plus active ADMINs refuse with 409
 * `FINANCE_SOLE_ADMIN_REQUIRED` before any write, so the caller's whole
 * transaction rolls back. The visible pending row carries no sender, no sender
 * label and no funding marker (the shape S3a R1 leaves on historical IOUs): a
 * sender would debit the admin's holding before he has paid.
 *
 * Shared by BOTH the drop-payout cascade (task-drop-share-pending-parity:
 * since PR #443, BOTH the senior AND the drop IOU are booked here — the
 * drop's own slice is no longer paid directly via an instant PAYOUT_DROP)
 * and declareUsdtProjectIncome (both IOUs), so the IOU row shape never
 * drifts between the two booking paths.
 *
 *   - Senior IOU: booked only when a senior is supplied AND `senior.role !==
 *     'ADMIN'` (an admin partner is never owed via a company IOU).
 *   - Drop IOU:   booked only when a drop is supplied (project.dropId != null).
 *
 * Amounts are gross × effective share, rounded via `roundShareAmount` so they
 * match `computeDropDistribution` exactly. MUST run inside the caller's
 * `db.transaction` (dbtx) so income + obligations commit atomically
 * (anti-BIZ-02: never an income row without its obligations).
 */
export async function bookAdminObligations(
  dbtx: DrizzleTx,
  params: {
    incomeAmount: number
    projectId: string
    // task-drop-sees-own-obligations (security-review PR #523 round 1,
    // MED-4). `projects.companyName` AT BOOKING TIME — both callers
    // already have the project row loaded (they need `dropId`/`seniorId`
    // off it), so this is a pass-through, not an extra query. Stamped onto
    // `companyNameSnapshot` below so a later project rename can never
    // rewrite what a senior/drop reads as the history of money already
    // booked under the old name (see that column's doc in schema.ts).
    companyName: string
    createdBy: string
    payoutRequestId?: string | null
    txDate?: Date | undefined
    // manager-role plan PR 4: the IOUs' period. Admin USDT income: that income's period;
    // drop payout batch: the batch's latest income period (AC 2). Required, so a new caller
    // cannot forget it.
    periodMonth: string
    // manager-role plan PR 7a (design §4.4a): the manager snapshot of the income the IOUs are for
    // (admin USDT income: that income's; drop payout: the batch's, `batchManagerSnapshot`). Copied
    // onto every IOU row; never the project's current manager. Required, as `periodMonth` is.
    manager: CashManagerSnapshot
    // task-admin-income-drop-backfill: the income transaction this booking
    // was caused by, when the caller knows it — see the column comment on
    // `transactions.sourceIncomeTransactionId` in schema.ts for the full
    // reasoning (declareUsdtProjectIncome always passes it; the payout
    // cascade deliberately does not — no single source income to name).
    incomeTransactionId?: string | null
    // Owner decision 2026-12-05: the user who paid the income to the company (the payout request's
    // `seniorId`; the drop-payout cascade only). An IOU to that same user is for a share the payer
    // already kept, so it is booked settled-by-retention: status PAID, funding_source 'RETAINED',
    // obligation CANCELLED. It is never owed and never paid with money.
    payerId?: string | null
    // SR-H-1 (PR #1594): what the payer actually kept (`incomeAmount - payableAmount` of its payout
    // request; on the snapshot path, what is left of it after the earlier groups). The payer's IOU
    // is retained up to it and the positive remainder stays an ordinary open IOU (`splitPayerIou`).
    // Omitted = retain it whole.
    payerKeptAmount?: number | null
    // SO-1 round 3 (PR #1594): true = the caller applied the one-cent dust tolerance once for its
    // whole batch (`payerKeptBudgetMinor`), so this booking splits at `payerKeptAmount` exactly.
    payerKeptExact?: boolean
    senior?: {
      id: string
      role: string
      shareSnapshot: { value: number; source: 'PROJECT' | 'TEAM' | 'USER_DEFAULT' }
    } | null
    drop?: {
      id: string
      shareSnapshot: { value: number; source: 'PROJECT' | 'USER_DEFAULT' }
    } | null
    notePrefix?: string
  },
): Promise<{ seniorAmount: number | null; dropAmount: number | null; retainedAmount: number }> {
  // SO-4 (PR #1594): a split payer IOU books two rows; with a source income both would carry it and
  // clash on `uq_transactions_source_income_drop_link`. No caller passes both: fail before any write.
  if (params.payerId != null && params.incomeTransactionId != null) {
    throw new Error('bookAdminObligations: payerId and incomeTransactionId are mutually exclusive')
  }
  const { incomeAmount, projectId, companyName, createdBy, payoutRequestId, senior, drop } = params
  const incomeTransactionId = params.incomeTransactionId ?? null
  const notePrefix = params.notePrefix ?? 'Company owes'
  // SR-H-1 (PR #1158): never leave tx_date NULL. Without a caller date, the IOU is dated with
  // the Kyiv business day of now, the same fallback every other transaction writer uses.
  const txDate = params.txDate ?? resolveTransactionDate(null)
  let seniorAmount: number | null = null
  let dropAmount: number | null = null
  let retainedAmount = 0

  // The debtor (sole active ADMIN) is resolved lazily, once, before the first insert, so an income
  // that books nothing (ADMIN senior, no drop) never needs a sole admin. The resolver's FOR SHARE
  // lock is compatible with the callers' earlier FOR KEY SHARE / FOR SHARE locks (task file
  // "Concurrency design"); no caller locks the admin's row FOR UPDATE before this point.
  let debtorId: string | undefined

  // One IOU row + its obligation. Retained parts are booked closed (PAID / 'RETAINED', obligation
  // CANCELLED): never owed, never paid with money.
  const bookIou = async (
    creditorId: string,
    amount: number,
    retained: boolean,
    row: Omit<typeof transactions.$inferInsert, 'status' | 'fundingSource' | 'amount'>,
  ) => {
    debtorId ??= (await resolveSoleAdmin(dbtx)).id
    const [pendingRow] = await dbtx
      .insert(transactions)
      .values({
        ...row,
        status: retained ? 'PAID' : 'PENDING_PAYMENT',
        fundingSource: retained ? RETAINED_SHARE_FUNDING_SOURCE : null,
        amount: String(amount),
        // D7: no sender and no 'COMPANY' label; settle-by-admin stamps the payer.
        senderId: null,
        senderLabel: null,
      })
      .returning()
    if (pendingRow) {
      await dbtx.insert(pendingObligations).values({
        creditorUserId: creditorId,
        debtorType: 'ADMIN',
        debtorUserId: debtorId,
        sourceTransactionId: pendingRow.id,
        amount: String(amount),
        currency: 'USDT',
        status: retained ? 'CANCELLED' : 'PENDING',
        // task-settle-payout-link-lost (backlog 74/B-1): same payoutRequestId
        // the source IOU row gets — this column SURVIVES settleByAdmin's
        // reset of `transactions.payoutRequestId` on the flip (see the column
        // comment in schema.ts), so a payout's detail read can still resolve
        // this obligation after it is settled.
        payoutRequestId: payoutRequestId ?? null,
      })
    }
  }
  // The payer's own IOU is split into its retained part and an open remainder; any other is open.
  const bookShare = async (
    creditorId: string,
    amount: number,
    row: Omit<typeof transactions.$inferInsert, 'status' | 'fundingSource' | 'amount'>,
  ) => {
    if (!payerKeepsShare(params.payerId, creditorId)) {
      await bookIou(creditorId, amount, false, row)
      return
    }
    const { retained, open } = splitPayerIou(amount, params.payerKeptAmount, params.payerKeptExact)
    retainedAmount += retained
    await bookIou(creditorId, retained, true, row)
    if (open > 0) await bookIou(creditorId, open, false, row)
  }

  // Senior IOU — never for an ADMIN partner.
  if (senior && senior.role !== 'ADMIN') {
    seniorAmount = roundShareAmount(incomeAmount, senior.shareSnapshot.value)
    await bookShare(senior.id, seniorAmount, {
      type: 'SENIOR_PENDING_PAYOUT',
      currency: 'USDT',
      receiverId: senior.id,
      recipientId: senior.id,
      projectId,
      payoutRequestId: payoutRequestId ?? null,
      seniorSharePercent: senior.shareSnapshot.value,
      seniorSharePercentSource: senior.shareSnapshot.source,
      notes: `${notePrefix} — senior IOU (debtor=COMPANY)`,
      createdBy,
      sourceIncomeTransactionId: incomeTransactionId,
      companyNameSnapshot: companyName,
      txDate,
      periodMonth: params.periodMonth,
      ...incomeManagerSnapshot(params.manager),
    })
  }

  // Drop IOU — only when the project has a drop bound.
  if (drop) {
    dropAmount = roundShareAmount(incomeAmount, drop.shareSnapshot.value)
    await bookShare(drop.id, dropAmount, {
      type: 'DROP_PENDING_PAYOUT',
      currency: 'USDT',
      receiverId: drop.id,
      recipientId: drop.id,
      projectId,
      payoutRequestId: payoutRequestId ?? null,
      // security-review PR #443 (MED-B): a positive, permanent origin
      // marker — true ⟺ this call came from the drop-payout cascade
      // (applyPayoutPaidCascade passes payoutRequestId; the admin-USDT
      // declaration path, declareUsdtProjectIncome, never does). Captured
      // HERE from the caller's intent, not derived later from
      // payoutRequestId's live FK value — see the column comment in
      // schema.ts for why that distinction matters (ON DELETE SET NULL).
      dropCascadeOrigin: payoutRequestId != null,
      dropSharePercent: drop.shareSnapshot.value,
      dropSharePercentSource: drop.shareSnapshot.source,
      notes: `${notePrefix} — drop IOU (debtor=COMPANY)`,
      createdBy,
      sourceIncomeTransactionId: incomeTransactionId,
      companyNameSnapshot: companyName,
      txDate,
      periodMonth: params.periodMonth,
      ...incomeManagerSnapshot(params.manager),
    })
  }

  return { seniorAmount, dropAmount, retainedAmount }
}
