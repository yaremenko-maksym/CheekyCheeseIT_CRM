import { HttpStatus } from '@nestjs/common'
import { and, eq, or } from 'drizzle-orm'
import type { ManualPayoutMethod, SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import type { DatabaseService } from '../database/database.service'
import { payoutRequests, transactionAuditLog, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { incomeManagerSnapshot } from './cash-manager-snapshot.util'
import { PAID_INCOME_TX_COLUMNS, applyDropProjectPayout } from './payout-settlement-drop.util'
import { backdateAuditRow } from './transaction-date-audit.util'
import type { ResolvedTransactionDate } from './transaction-date-policy'
import { formatTransactionBusinessDate } from './transaction-date.util'

// The ledger steps of a settled payout, shared by the request path
// (`PayoutSettlementService.applyPayoutPaidCascade`) and the per-row confirmation
// (`PayoutConfirmationService.confirmPayout`), so both leave the same state (#1696).
// Everything here runs on the CALLER's transaction and writes only to the database: the callers
// wrap it in `withDeadlockRetry`, so the whole block can run more than once.

// S2 (company-account removal, D9): every payout lands with the sole ADMIN `A`.
// No path writes a funding marker on the PAYOUT row any more (`fundingSource`
// stays null); the credit is ONE `PAYOUT_CONFIRMED` row, booked below. `CRYPTO`
// labels the on-chain path, the manual methods label themselves.
export type PayoutCreditMethod = 'CRYPTO' | ManualPayoutMethod

// The PAYOUT row as the settlement reads it back after stamping it PAID: the
// source of every field the credit row copies (plan §5 S2 item 3).
const PAYOUT_CREDIT_COLUMNS = {
  id: transactions.id,
  amount: transactions.amount,
  currency: transactions.currency,
  projectId: transactions.projectId,
  payoutRequestId: transactions.payoutRequestId,
  periodMonth: transactions.periodMonth,
  managerId: transactions.managerId,
  managerSharePercent: transactions.managerSharePercent,
  managerSharePercentSource: transactions.managerSharePercentSource,
  txHash: transactions.txHash,
  txDate: transactions.txDate,
}

type PayoutCreditSource = Pick<
  typeof transactions.$inferSelect,
  Exclude<keyof typeof PAYOUT_CREDIT_COLUMNS, 'id'>
>

/**
 * What a caller's PENDING→PAID claim of the request returns. The amounts come from the claimed
 * row itself, so only the transaction that won the claim can book anything from them.
 */
export const CLAIMED_REQUEST_COLUMNS = {
  id: payoutRequests.id,
  incomeAmount: payoutRequests.incomeAmount,
  payableAmount: payoutRequests.payableAmount,
  seniorId: payoutRequests.seniorId,
}

/**
 * ── S2 (D9, round 3 H6/H7): the ONE credit row for a payout. Empty sender: the requester's only
 * debit stays the PAYOUT row. Every ledger field is copied from the stamped PAYOUT row.
 * `uq_transactions_payout_confirmed_per_request` backstops a second credit of one request (each
 * caller maps it to its own answer).
 */
export async function bookPayoutCredit(
  dbtx: DrizzleTx,
  payoutRow: PayoutCreditSource,
  credit: {
    creditMethod: PayoutCreditMethod
    recipientId: string
    auditNote: string | null
    currentUser: SessionUser
  },
): Promise<void> {
  await dbtx.insert(transactions).values({
    type: 'PAYOUT_CONFIRMED',
    status: 'PAID',
    amount: payoutRow.amount,
    currency: payoutRow.currency,
    senderId: null,
    senderLabel: `PAYOUT_METHOD:${credit.creditMethod}`,
    receiverId: credit.recipientId,
    recipientId: credit.recipientId,
    projectId: payoutRow.projectId,
    payoutRequestId: payoutRow.payoutRequestId,
    periodMonth: payoutRow.periodMonth,
    ...incomeManagerSnapshot(payoutRow),
    txHash: payoutRow.txHash,
    txDate: payoutRow.txDate,
    ...(credit.auditNote ? { notes: credit.auditNote } : {}),
    createdBy: credit.currentUser.id,
  })
}

/**
 * CR-M-1 / SR-809-L-3 / D-2: an out-of-window backdate carries its justification as its OWN
 * TX_DATE_BACKDATED row, in the same transaction as the date it justifies. Called after the
 * caller's claim, which admits exactly one caller, so it is written once per settlement.
 */
export async function recordPayoutBackdate(
  dbtx: DrizzleTx,
  payoutTxId: string,
  currentUser: SessionUser,
  dateDecision: ResolvedTransactionDate | undefined,
): Promise<void> {
  if (!dateDecision?.backdateReason) return
  await dbtx.insert(transactionAuditLog).values(
    backdateAuditRow({
      targetId: payoutTxId,
      actor: currentUser,
      txDate: dateDecision.txDate,
      backdateReason: dateDecision.backdateReason,
    }),
  )
}

export interface PayoutRequestSettlement {
  /** The request row this transaction just claimed (`CLAIMED_REQUEST_COLUMNS`). */
  req: Pick<typeof payoutRequests.$inferSelect, keyof typeof CLAIMED_REQUEST_COLUMNS>
  /** Who receives the credit. */
  recipientId: string
  creditMethod: PayoutCreditMethod
  /** Null only for a confirmation without an on-chain transfer. */
  effectiveTxHash: string | null
  onChainFromAddress: string | null
  auditNote: string | null
  /** The payment date as the operator sent it. */
  txDate: string | null | undefined
  /** The date that lands on the PAYOUT row. Undefined: the row keeps its own date. */
  dateDecision: ResolvedTransactionDate | undefined
  /** The date the PAYOUT row carried before this settlement. */
  payoutSourceTxDate: Date | null
  currentUser: SessionUser
}

/**
 * Every ledger effect of settling one payout request: the bundled incomes and the PAYOUT row PAID,
 * the one credit, the PAYOUT_SETTLED audit row, and the pending obligations of a drop project.
 *
 * Precondition: the caller's own guarded PENDING→PAID update of `payout_requests` on this `dbtx`
 * returned exactly `req`. A caller that claimed nothing must not call this.
 *
 * `db` is the BASE connection (see `applyDropProjectPayout`). Returns the PAYOUT row id, the anchor
 * of the invoice the caller creates after its commit.
 */
export async function settleRequestLedger(
  dbtx: DrizzleTx,
  db: DatabaseService['db'],
  settlement: PayoutRequestSettlement,
): Promise<string> {
  const {
    req,
    recipientId,
    creditMethod,
    effectiveTxHash,
    onChainFromAddress,
    auditNote,
    txDate,
    dateDecision,
    payoutSourceTxDate,
    currentUser,
  } = settlement
  const requestId = req.id
  const paymentTxDate = dateDecision?.txDate

  // SR-809-L-3: the audit trail used to carry the NEW date only, while the
  // PAYOUT row's own date is overwritten at pay time — so the override was
  // not reconstructable from the trail. Record both ends of it. `null` means
  // "the row carried no business date before", which is different from
  // "no override happened" (then neither key is written at all).
  //
  // Discriminated on `dateDecision` itself rather than on `paymentTxDate`,
  // which is derived from it: "was a date decided" is the actual question,
  // and asking it directly lets the compiler narrow the type, so the
  // optional chaining this used to need on `backdateReason` is gone. That
  // `?.` was dead either way — inside this branch a decision provably
  // exists — and dead defensiveness is worse than none: it reads as if the
  // undefined case were reachable and nothing can test that it is not.
  const dateOverrideAudit =
    dateDecision === undefined
      ? {}
      : {
          txDateBefore: payoutSourceTxDate
            ? formatTransactionBusinessDate(payoutSourceTxDate)
            : null,
          txDateAfter: formatTransactionBusinessDate(dateDecision.txDate),
          // SR-809-L-3 / D-2: present only when the policy actually
          // consumed a reason — i.e. an ADMIN dated this
          // payment beyond the backdating window.
          ...(dateDecision.backdateReason ? { backdateReason: dateDecision.backdateReason } : {}),
        }

  // Mark linked SENIOR_INCOME transactions as PAID
  await dbtx
    .update(transactions)
    .set({
      status: 'PAID',
      updatedAt: new Date(),
    })
    .where(eq(transactions.payoutRequestId, requestId))

  // Re-fetch the linked incomes for the drop-vs-senior routing below.
  // task-aggregate-invoice-per-payout: the per-income invoice trigger that
  // used to live here has been replaced by a single PAYOUT-trigger fired
  // AFTER the PAYOUT row flips to PAID (see below) — one invoice that
  // aggregates all linked SENIOR_INCOME / DROP_INCOME rows.
  // Drop role - phase 2: DROP_INCOME is included so drop-projects flow
  // through the same aggregation.
  const paidIncomeTxs = await dbtx
    .select(PAID_INCOME_TX_COLUMNS)
    .from(transactions)
    .where(
      and(
        eq(transactions.payoutRequestId, requestId),
        or(eq(transactions.type, 'SENIOR_INCOME'), eq(transactions.type, 'DROP_INCOME')),
      ),
    )

  // Mark the placeholder PAYOUT row (created at createPayoutRequest time)
  // as PAID + attach the txHash. We don't INSERT a fresh PAYOUT here — the
  // row already exists with status PENDING_PAYMENT so the SENIOR could see
  // the payout in the table before paying it.
  //
  // S2: `fundingSource` is written null on every path (no company marker);
  // the credit is the PAYOUT_CONFIRMED row booked after the two branches
  // join. RETURNING reads the stamped row back for it.
  //
  // BIZ-02 defense-in-depth (HIGH-1 fix): the payout_requests atomic claim
  // above is the PRIMARY race guard — the loser bails there before any
  // ledger write. The PAYOUT row UPDATE below is intentionally idempotent:
  // if the row was already flipped (confirmPayout flips it in its own claim,
  // before it gets here), we fall through to a SELECT to recover the
  // existing id. NO throw here — an aggressive throw broke legitimate
  // payPayoutRequest / manualConfirmPayout flows where the first bulk UPDATE
  // (status='PAID' WHERE payoutRequestId=...) had already flipped the PAYOUT
  // row before this targeted UPDATE ran, causing 28 integration failures.
  // Lock order (HIGH-2, corrected by SR-M-2): the request path locks the payout request first
  // and the PAYOUT row second; confirmPayout locks them the other way round. The two can
  // therefore still deadlock; `withDeadlockRetry` around both transactions handles it.
  const payoutUpdated = await dbtx
    .update(transactions)
    .set({
      status: 'PAID',
      txHash: effectiveTxHash,
      // task-onchain-payment-integrity: recorded on-chain sender (audit).
      txFromAddress: onChainFromAddress,
      fundingSource: null,
      ...(paymentTxDate ? { txDate: paymentTxDate } : {}),
      updatedAt: new Date(),
      ...(auditNote ? { notes: auditNote } : {}),
    })
    .where(
      and(
        eq(transactions.payoutRequestId, requestId),
        eq(transactions.type, 'PAYOUT'),
        eq(transactions.status, 'PENDING_PAYMENT'),
      ),
    )
    .returning(PAYOUT_CREDIT_COLUMNS)

  // Idempotent fallback — the NORMAL path (plan §5 S2 item 3): the bulk
  // "Mark linked SENIOR_INCOME" UPDATE above (no type filter) already
  // flipped the PAYOUT row to PAID but did NOT set txHash / sender / date /
  // notes, so the targeted update returned 0 rows. Write those fields now.
  let payoutRow: (typeof payoutUpdated)[number]
  if (payoutUpdated.length > 0) {
    payoutRow = payoutUpdated[0]!
  } else {
    // Patch the missing fields on the already-PAID PAYOUT row.
    await dbtx
      .update(transactions)
      .set({
        txHash: effectiveTxHash,
        txFromAddress: onChainFromAddress,
        fundingSource: null,
        ...(paymentTxDate ? { txDate: paymentTxDate } : {}),
        updatedAt: new Date(),
        ...(auditNote ? { notes: auditNote } : {}),
      })
      .where(and(eq(transactions.payoutRequestId, requestId), eq(transactions.type, 'PAYOUT')))
    const existing = await dbtx
      .select(PAYOUT_CREDIT_COLUMNS)
      .from(transactions)
      .where(and(eq(transactions.payoutRequestId, requestId), eq(transactions.type, 'PAYOUT')))
      .limit(1)
    if (existing.length === 0) {
      throw apiError('FINANCE_PAYOUT_TRANSACTION_NOT_FOUND_FOR_REQUEST', HttpStatus.BAD_REQUEST)
    }
    payoutRow = existing[0]!
  }

  // The credit is booked after the branches join, so it runs on the normal path too.
  await bookPayoutCredit(dbtx, payoutRow, { creditMethod, recipientId, auditNote, currentUser })

  // ── AUDIT (task-onchain-payment-integrity): who settled this payout,
  // with which on-chain transfer, and WHO SENT that transfer. Written in
  // the same transaction as the credit, so the trail cannot drift from the
  // ledger. The sender is audit data, not a gate (exchange withdrawals) —
  // this row is what an investigator reads when a settlement looks odd.
  await dbtx.insert(transactionAuditLog).values({
    actorId: currentUser.impersonatorId ?? currentUser.id,
    targetId: payoutRow.id,
    action: 'PAYOUT_SETTLED',
    metadata: {
      payoutRequestId: requestId,
      txHash: effectiveTxHash,
      txFromAddress: onChainFromAddress,
      payoutMethod: creditMethod,
      payableAmount: req.payableAmount,
      ...(auditNote ? { note: auditNote } : {}),
      ...(txDate ? { txDate } : {}),
      ...dateOverrideAudit,
    },
  })

  // CR-M-1: the reason is in the PAYOUT_SETTLED metadata above too, but a search on
  // TX_DATE_BACKDATED must find settlement backdates like every other writer's.
  await recordPayoutBackdate(dbtx, payoutRow.id, currentUser, dateDecision)

  // Drop role - phase 2 (AC3): drop-project routing + pending IOUs
  // (senior + drop) — extracted to payout-settlement-drop.util.ts. Runs in
  // THIS transaction (`dbtx`); senior-projects write nothing here.
  await applyDropProjectPayout(dbtx, db, req, paidIncomeTxs, currentUser, requestId, paymentTxDate)

  return payoutRow.id
}
