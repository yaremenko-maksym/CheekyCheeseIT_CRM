import { ForbiddenException, HttpStatus, Injectable, Optional } from '@nestjs/common'
import { and, desc, eq, isNull, ne } from 'drizzle-orm'
import { extractOnChainTxHash, selfPayError, type SessionUser } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockUserRowsFirst } from '../common/lock-order'
import { zodErrorBadRequest } from '../common/zod-error-exception'
import { DatabaseService } from '../database/database.service'
import { uniqueViolationConstraint, withDeadlockRetry } from '../database/pg-errors'
import { payoutRequests, transactionAuditLog, transactions, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { TransactionLifecycleService } from './transaction-lifecycle.service'
import { OnChainClaimService, type ReclaimRecord } from './onchain-claim.service'
import {
  consumeTxHash,
  findConsumedTxHash,
  normalizeOnChainTxHash,
  txHashRefusal,
} from './onchain-tx'
import {
  CLAIMED_REQUEST_COLUMNS,
  bookPayoutCredit,
  recordPayoutBackdate,
  settleRequestLedger,
} from './payout-settlement-steps.util'
import { resolveTransactionDateWithPolicy } from './transaction-date-policy'
import {
  assertCashWriterRole,
  assertManagerCashPartyAllowed,
  assertManagerPayoutInScope,
  managerClaimPredicates,
} from './manager-cash-write.policy'
import { formatTransactionBusinessDate, sourceBusinessDay } from './transaction-date.util'
import { assertTransactionWritable } from './transaction-visibility.util'

/** D-PAYER: an ADMIN credits an active ADMIN only. Asked before the transaction and again in it. */
function assertActiveAdminRecipient(
  recipient: Pick<typeof users.$inferSelect, 'role' | 'archivedAt'> | undefined,
): void {
  if (recipient?.role !== 'ADMIN') {
    throw apiError('FINANCE_RECIPIENT_MUST_BE_ADMIN', HttpStatus.BAD_REQUEST)
  }
  if (recipient.archivedAt) {
    throw apiError('FINANCE_RECIPIENT_ADMIN_ARCHIVED', HttpStatus.BAD_REQUEST)
  }
}

/**
 * ADMIN review of income rows and manual payout confirmation:
 * `validateTransaction` (validate / reject a PENDING SENIOR_INCOME or DROP_INCOME)
 * and `confirmPayout` (flip a PENDING_PAYMENT PAYOUT to PAID and credit the chosen
 * admin with a PAYOUT_CONFIRMED row). Depends on the database and the lifecycle
 * (status-change notification) collaborator; never on TransactionsService. The
 * viewer-scoped read-back stays on the facade: `validateTransaction` resolves
 * once the write committed, and `confirmPayout` receives the facade's `readBack`
 * and returns whatever it produced for the PAYOUT and the new credit row.
 */
@Injectable()
export class PayoutConfirmationService {
  private readonly onChainClaim: OnChainClaimService

  constructor(
    private readonly db: DatabaseService,
    private readonly lifecycle: TransactionLifecycleService,
    // Optional so the facade's and the specs' hand-built instances keep working; the
    // fallback needs only the database (its audit writes run on the caller's dbtx).
    @Optional() onChainClaim?: OnChainClaimService,
  ) {
    this.onChainClaim = onChainClaim ?? new OnChainClaimService(db)
  }

  async validateTransaction(
    id: string,
    action: 'validate' | 'reject',
    rejectionReason: string | null | undefined,
    currentUser: SessionUser,
  ): Promise<void> {
    if (currentUser.role !== 'ADMIN') {
      throw new ForbiddenException()
    }

    const tx = await this.db.db.query.transactions.findFirst({
      where: eq(transactions.id, id),
    })
    if (!tx) throw apiError('FINANCE_TRANSACTION_NOT_FOUND', HttpStatus.NOT_FOUND)
    assertTransactionWritable(tx, currentUser)
    // Drop role - phase 2: validate also handles DROP_INCOME with the same
    // shape — flip to VALIDATED + create payout_request + insert placeholder
    // PAYOUT row. The drop-specific distribution math lives in
    // `payPayoutRequest` (drop branch) — at validate time we only book a
    // payable that represents what the wallet owner will transfer off-platform
    // (= income * (1 - share/100), using dropSharePercent for DROP_INCOME).
    if (tx.type !== 'SENIOR_INCOME' && tx.type !== 'DROP_INCOME') {
      throw apiError('FINANCE_VALIDATE_WRONG_TYPE', HttpStatus.BAD_REQUEST)
    }
    // AC4: idempotency. The action is only valid on PENDING rows — a second
    // click after a successful validate would otherwise create a duplicate
    // PAYOUT row. We throw rather than silently no-op so the UI can show
    // a clear error to the ADMIN (vs. pretending it worked twice).
    if (tx.status !== 'PENDING')
      throw apiError('FINANCE_TRANSACTION_NOT_PENDING', HttpStatus.BAD_REQUEST)

    // The checks above read the row outside the write, so the UPDATE repeats them: a decision or a
    // delete that committed in between wins.
    const stillPending = and(
      eq(transactions.id, id),
      eq(transactions.status, 'PENDING'),
      isNull(transactions.deletedAt),
    )
    // The journal takes these from the row the UPDATE wrote: an amount edit may have committed since.
    const decided = {
      type: transactions.type,
      amount: transactions.amount,
      currency: transactions.currency,
    }

    // task-soft-delete-and-money-audit (AC5): "проверка и отклонение" —
    // written INSIDE the same transaction as the status flip so a
    // validate/reject can never happen without its journal entry.
    const effectiveActorId = currentUser.impersonatorId ?? currentUser.id

    const now = new Date()

    if (action === 'validate') {
      // task-drop-payout-company-account: SENIOR_INCOME and DROP_INCOME now share
      // the SAME validate semantics — validate ONLY flips status to VALIDATED. No
      // payout_request and no PAYOUT row are created here. The recipient (SENIOR
      // or DROP) later bundles their VALIDATED incomes into a single payout via
      // POST /api/payout-requests (createPayoutRequest). Previously DROP_INCOME
      // auto-created a payout_request + placeholder PAYOUT at validate time (a
      // legacy of the removed payment-channel flow) — that diverged from the
      // senior path and could double-book a payout against the same income. Both
      // paths are now identical, removing that drift.
      await this.db.db.transaction(async (dbtx) => {
        // security-review PR #456 (MED-1): re-assert deleted_at IS NULL inside
        // the write + check the affected row count (delete↔validate TOCTOU).
        // MED-2: `validatedBy` stamps the REAL operator (effectiveActorId),
        // never the impersonated target — consistent with the audit-log row
        // written right below for the same action.
        const updated = await dbtx
          .update(transactions)
          .set({
            status: 'VALIDATED',
            validatedBy: effectiveActorId,
            validatedAt: now,
            updatedAt: now,
          })
          .where(stillPending)
          .returning({ ...decided, receiptExternalUrl: transactions.receiptExternalUrl })
        const [row] = updated
        if (!row) throw await this.lostDecisionRefusal(dbtx, id)
        const { receiptExternalUrl, ...validated } = row
        // Issue #1721: another record may have claimed the transfer after this income was entered.
        // Read from the row just locked, so a receipt change that committed first is seen.
        const txHash = normalizeOnChainTxHash(receiptExternalUrl)
        const holder = txHash && (await findConsumedTxHash(dbtx, txHash))
        // Another income on the same transfer is accepted; the ADMIN was warned (#1721).
        if (holder && holder.purpose !== 'ADMIN_INCOME') {
          throw await this.onChainClaim.consumedRefusal(txHash, currentUser, dbtx)
        }

        await dbtx.insert(transactionAuditLog).values({
          actorId: effectiveActorId,
          targetId: id,
          action: 'VALIDATE',
          metadata: validated,
        })
      })

      // task-salary-company-account: junior salaries no longer depend on
      // validated senior/drop income (LOCKED removed) — nothing to unlock here.

      // Позиция 6: получатель дохода ЖДЁТ этого перехода. После коммита —
      // строка уже проверена, и уведомление не может опередить факт.
      await this.lifecycle.notifyTransactionStatusChanged(id, 'VALIDATED', null, currentUser, now)
    } else {
      if (!rejectionReason)
        throw apiError('FINANCE_REJECTION_REASON_REQUIRED', HttpStatus.BAD_REQUEST)
      await this.db.db.transaction(async (dbtx) => {
        // security-review PR #456 (MED-1 / MED-2): same pair of fixes as the
        // validate branch above.
        const updated = await dbtx
          .update(transactions)
          .set({
            status: 'REJECTED',
            validatedBy: effectiveActorId,
            validatedAt: now,
            rejectionReason,
            updatedAt: now,
          })
          .where(stillPending)
          .returning(decided)
        const [rejected] = updated
        if (!rejected) throw await this.lostDecisionRefusal(dbtx, id)

        await dbtx.insert(transactionAuditLog).values({
          actorId: effectiveActorId,
          targetId: id,
          action: 'REJECT',
          metadata: { ...rejected, rejectionReason },
        })
      })

      // Позиция 6: отказ без причины сотруднику бесполезен, а узнать её иначе
      // неоткуда — причина едет в данных записи, а не в её заголовке.
      await this.lifecycle.notifyTransactionStatusChanged(
        id,
        'REJECTED',
        rejectionReason,
        currentUser,
        now,
      )
    }
  }

  /** Why a validate or a reject matched no row: the income was deleted, or decided by another call. */
  private async lostDecisionRefusal(dbtx: DrizzleTx, id: string) {
    const [row] = await dbtx
      .select({ deletedAt: transactions.deletedAt })
      .from(transactions)
      .where(eq(transactions.id, id))
      .limit(1)
    return row && !row.deletedAt
      ? apiError('FINANCE_TRANSACTION_NOT_PENDING', HttpStatus.BAD_REQUEST)
      : apiError('FINANCE_TRANSACTION_DELETED_RESTORE_FIRST', HttpStatus.BAD_REQUEST)
  }

  // ── Manual payout confirmation (Drop role - phase 3, spec §8.4) ──────────
  //
  // ADMIN confirms a previously created PAYOUT actually landed on a
  // specific admin partner (Maksym/Kostya) off-platform. It is the manual
  // alternative to `payPayoutRequest`: a PAYOUT is settled by one of the two,
  // and each books one PAYOUT_CONFIRMED credit.
  //
  // Effects (single DB transaction):
  //   1) The PAYOUT row flips PENDING_PAYMENT → PAID. `validatedBy` +
  //      `validatedAt` are set on the PAYOUT row so the audit trail mirrors
  //      SENIOR_INCOME validation semantics.
  //   2) A fresh PAYOUT_CONFIRMED row is inserted in PAID:
  //      - `receiverId` + `recipientId` = chosen ADMIN (recipientId mirrors
  //        the phase-2 PAYOUT_DROP pattern for explicit "money landed here"
  //        attribution).
  //      - `amount` / `currency` / `projectId` mirror the PAYOUT row.
  //      - `senderId` is NULL and `senderLabel` names the method (S2, D9):
  //        the requester's only debit stays the PAYOUT row itself.
  //      - `payoutRequestId` is copied so reporting can group the auto-split
  //        rows with this manual confirmation under one umbrella.
  //      - `notes` records who confirmed + when, for the audit trail.
  //
  // Validation:
  //   - RBAC: ADMIN, or the MANAGER of the payout's snapshot. Anyone else → 403.
  //   - PAYOUT row must exist, type = PAYOUT, status = PENDING_PAYMENT.
  //   - `recipientAdminId` must exist. ADMIN actor: role = ADMIN, NOT archived.
  //     MANAGER actor (D-PAYOUT): himself or an allowed ADMIN, checked before the existence
  //     lookup (an unknown id is the 403, never the 400) and again in the write tx.
  //
  // Idempotency:
  //   - A second click on an already-PAID PAYOUT throws 400 («Already
  //     confirmed»). This is enforced by the status check on the PAYOUT row —
  //     once it's PAID the predicate fails before any insert runs, so we can
  //     never double-credit an admin.
  async confirmPayout<T>(
    payoutTxId: string,
    recipientAdminId: string,
    currentUser: SessionUser,
    options: {
      method?: 'CRYPTO' | 'CASH'
      txHash?: string | null
      txDate?: string | null
      // SR-809-H-1 / D-2: travels with txDate. ADMIN (the only roles
      // this method admits) may exceed the backdating window with a stated
      // reason, which is recorded on the audit trail below.
      backdateReason?: string | null
    } = {},
    readBack: (id: string) => Promise<T>,
  ): Promise<{ payout: T; confirmed: T | null }> {
    // Manager-role plan PR 7b: ADMIN, or the MANAGER of this payout's post-cutoff snapshot.
    // D-PAYOUT: a MANAGER's recipient (himself or an allowed ADMIN) is checked before the
    // recipient lookup and re-asserted in the write tx.
    assertCashWriterRole(currentUser)

    // Drop role - phase 4 refactor (task-drop-phase4-refactor-remove-tov.md
    // AC4). PAYOUT_CONFIRMED rows now carry an explicit payment method:
    // CRYPTO (default — txHash required) or CASH (no on-chain hash). Cash
    // path covers manual confirmations where the senior settled with the
    // partner via fiat / hand-off; crypto path keeps the legacy contract.
    const method = options.method ?? 'CRYPTO'
    const txHashRaw = options.txHash?.trim() ?? ''
    if (method === 'CRYPTO' && txHashRaw.length < 10) {
      throw apiError('FINANCE_CRYPTO_TX_HASH_TOO_SHORT', HttpStatus.BAD_REQUEST)
    }
    // OD-HASH (owner decision 2026-12-17, F2 / SR-M-1): a CRYPTO confirmation spends a real
    // transfer, so the input must BE one. The normalised hash is what is stored and claimed.
    const recordedTxHash = method === 'CRYPTO' ? extractOnChainTxHash(txHashRaw) : null
    if (method === 'CRYPTO' && !recordedTxHash) {
      throw txHashRefusal(txHashRaw, 'FINANCE_ETHEREUM_TX_HASH_INVALID')
    }

    const payoutTx = await this.db.db.query.transactions.findFirst({
      where: eq(transactions.id, payoutTxId),
    })
    // SR-M-2, SR-H-1, CR-L-7: a MANAGER hears the scope 403 before any not-found / type / status
    // answer, so he learns nothing about a row outside his scope, not even that it exists.
    await assertManagerPayoutInScope(this.db.db, currentUser, payoutTx)
    if (!payoutTx) throw apiError('FINANCE_TRANSACTION_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (payoutTx.type !== 'PAYOUT') {
      throw apiError('FINANCE_CONFIRM_PAYOUT_ONLY', HttpStatus.BAD_REQUEST)
    }
    // Idempotency guard. Once PAYOUT has flipped to PAID a second confirm
    // would either no-op or duplicate the PAYOUT_CONFIRMED row depending on
    // which side races; throw early so the UI can show «уже подтверждено».
    if (payoutTx.status !== 'PENDING_PAYMENT') {
      throw apiError('FINANCE_PAYOUT_NOT_PENDING_PAYMENT', HttpStatus.BAD_REQUEST)
    }
    // SR-809-M-1 (PR #868): resolve once so validation and persistence use
    // the same instant. Omitting the date means "now", and that effective
    // date is still subject to the source lower bound.
    const now = new Date()
    // SR-809-H-1 / owner decision D-2: the chosen date also passes the shared
    // server-side policy. EXECUTED — a confirmation records a payment that has
    // already happened, so it is never dated ahead of today.
    const dateDecision = resolveTransactionDateWithPolicy(options.txDate, {
      role: currentUser.role,
      flow: 'EXECUTED',
      backdateReason: options.backdateReason,
      now,
    })
    const confirmationTxDate = dateDecision.txDate
    // Backlog 338: a NULL-txDate PAYOUT floors on the KYIV day of createdAt.
    const payoutSourceDate = sourceBusinessDay(payoutTx)
    if (formatTransactionBusinessDate(confirmationTxDate) < payoutSourceDate) {
      throw apiError('FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION', HttpStatus.BAD_REQUEST)
    }

    // D-PAYOUT (fix round 1): a MANAGER's party is checked before the existence lookup, so an
    // unknown id answers 403 NOT_ALLOWED like any other refused party, never the 400 NOT_FOUND.
    // ADMIN: no read. Re-asserted on the write transaction below.
    await assertManagerCashPartyAllowed(this.db.db, currentUser, recipientAdminId)
    const recipient = await this.db.db.query.users.findFirst({
      where: eq(users.id, recipientAdminId),
    })
    if (!recipient) throw apiError('FINANCE_RECIPIENT_ADMIN_NOT_FOUND', HttpStatus.BAD_REQUEST)
    // D-PAYER: an ADMIN actor keeps the ADMIN-recipient rules. A MANAGER's recipient is
    // proved (himself or an active, non-demoted ADMIN) by the allowed-party assert above and
    // again in the write transaction below, so an archived / former / non-ADMIN party answers 403.
    if (currentUser.role !== 'MANAGER') assertActiveAdminRecipient(recipient)
    // task-sender-receiver-invariant (backlog A-2): defense-in-depth. Not
    // reachable today — `payoutTx.senderId` is the SENIOR/DROP who requested
    // the payout and `recipient` must resolve to an ADMIN or the acting
    // MANAGER — but a requester must never be credited his own payout. The
    // credit row no longer copies the requester (S2, D9), so this check is the
    // only place that compares the two.
    const confirmSelfPayErr = selfPayError(payoutTx.senderId, recipient.id)
    if (confirmSelfPayErr) throw zodErrorBadRequest(confirmSelfPayErr)

    // security-review PR #456 round 2 (MED-3): under impersonation, attribute
    // `validatedBy` (and the note) to the REAL operator, never
    // the impersonated target — same rule `adminDeleteTransaction` and
    // `validateTransaction` already apply to their own `*By` columns. This was
    // the second of the two raw-`currentUser.id` sites the review found
    // (pending-settlement.service.ts's `settleByAdmin` was the first).
    const effectiveActorId = currentUser.impersonatorId ?? currentUser.id

    const confirmationNote = `Manual payout confirmation by ${effectiveActorId} at ${now.toISOString()} (method=${method})`

    // OD-HASH fast-fail, after every other guard (a refused confirmation answers as before):
    // a transfer another record already spent, or one a PAID request already carries (legacy,
    // unclaimed), answers 400 before any write. Advisory only — the claim inside the
    // transaction below is the authoritative guard.
    if (recordedTxHash) {
      if (await findConsumedTxHash(this.db.db, recordedTxHash)) {
        throw await this.onChainClaim.consumedRefusal(recordedTxHash, currentUser)
      }
      const paidWithHash = await this.db.db.query.payoutRequests.findFirst({
        where: and(
          eq(payoutRequests.txHash, recordedTxHash),
          eq(payoutRequests.status, 'PAID'),
          ...(payoutTx.payoutRequestId ? [ne(payoutRequests.id, payoutTx.payoutRequestId)] : []),
        ),
        columns: { id: true },
      })
      if (paidWithHash) {
        throw apiError('FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT', HttpStatus.BAD_REQUEST)
      }
    }

    let reclaimed: ReclaimRecord | null = null
    try {
      const confirm = async (dbtx: DrizzleTx): Promise<void> => {
        // D-PAYOUT: on the write transaction, before the claim, so nothing is written for a
        // party that is not allowed. The lock holds the role and the archive state until the commit.
        const [locked] = await lockUserRowsFirst(dbtx, [[recipientAdminId, 'share']])
        if (currentUser.role !== 'MANAGER') assertActiveAdminRecipient(locked)
        await assertManagerCashPartyAllowed(dbtx, currentUser, recipientAdminId)
        // BIZ-02 (HIGH): atomic claim — flip PAYOUT→PAID ONLY when the row is
        // still PENDING_PAYMENT (conditional UPDATE with WHERE status predicate).
        // The UPDATE takes a row-level lock and re-evaluates the predicate
        // against the committed row, so exactly ONE concurrent caller wins.
        // If zero rows are returned the row was already claimed by a concurrent
        // winner → throw before any INSERT runs, preventing a double credit.
        const claimed = await dbtx
          .update(transactions)
          .set({
            status: 'PAID',
            validatedBy: effectiveActorId,
            validatedAt: now,
            txDate: confirmationTxDate,
            updatedAt: now,
            ...(recordedTxHash ? { txHash: recordedTxHash } : {}),
          })
          .where(
            and(
              eq(transactions.id, payoutTxId),
              eq(transactions.status, 'PENDING_PAYMENT'),
              // PR 7b + CR-H-2: a re-snapshot racing a MANAGER's confirmation loses him the claim.
              ...managerClaimPredicates(
                currentUser.role === 'MANAGER' ? currentUser.id : undefined,
              ),
            ),
          )
          .returning({ id: transactions.id })

        if (claimed.length === 0) {
          // The row was already confirmed by a concurrent call — bail out before
          // inserting a PAYOUT_CONFIRMED so no double credit occurs.
          throw apiError('FINANCE_PAYOUT_NOT_PENDING_PAYMENT', HttpStatus.BAD_REQUEST)
        }

        // OD-HASH: claim the transfer on this transaction, after winning the row (a losing
        // concurrent confirmation of the SAME payout claims nothing) and before any credit.
        // The partial unique index on active claims decides a race between two payouts.
        if (recordedTxHash) {
          const claimReferenceId = payoutTx.payoutRequestId ?? payoutTx.id
          const claim = await consumeTxHash(dbtx, {
            txHash: recordedTxHash,
            purpose: 'PAYOUT',
            referenceId: claimReferenceId,
            consumedByUserId: currentUser.id,
          })
          reclaimed = claim.reclaimedAfterRelease
            ? await this.onChainClaim.recordReclaimAfterRelease(dbtx, {
                path: 'confirmPayout',
                txHash: recordedTxHash,
                referenceId: claimReferenceId,
                actorId: effectiveActorId,
              })
            : null
        }

        // A PAYOUT without a request (legacy): there is no batch to settle, so the confirmation is
        // the backdate audit row and the credit alone.
        if (!payoutTx.payoutRequestId) {
          await recordPayoutBackdate(dbtx, payoutTxId, currentUser, dateDecision)
          await bookPayoutCredit(
            dbtx,
            { ...payoutTx, txHash: recordedTxHash, txDate: confirmationTxDate },
            {
              creditMethod: method,
              recipientId: recipient.id,
              auditNote: confirmationNote,
              currentUser,
            },
          )
          return
        }

        // BIZ-02 cross-path (HIGH): flip the linked payout_request PENDING→PAID in the SAME
        // transaction, so `payPayoutRequest` / `manualConfirmPayout` cannot settle it again.
        // This guarded update decides who books the request's ledger effects: 0 rows means the
        // request is already settled, so the whole confirmation rolls back (A1-4, #1696).
        const [settledRequest] = await dbtx
          .update(payoutRequests)
          // OD-HASH: a CRYPTO confirmation stamps the transfer on the request too, so the
          // `uq_payout_requests_txhash_paid` backstop sees it like a settled payout.
          .set({
            status: 'PAID',
            updatedAt: now,
            ...(recordedTxHash ? { txHash: recordedTxHash } : {}),
          })
          .where(
            and(
              eq(payoutRequests.id, payoutTx.payoutRequestId),
              eq(payoutRequests.status, 'PENDING'),
            ),
          )
          .returning(CLAIMED_REQUEST_COLUMNS)
        if (!settledRequest) {
          throw apiError('FINANCE_PAYOUT_NOT_PENDING_PAYMENT', HttpStatus.BAD_REQUEST)
        }

        // The same ledger steps as the request path (#1696): incomes PAID, the credit, the audit
        // row, the drop-project obligations. No sender address: nothing here read the chain.
        await settleRequestLedger(dbtx, this.db.db, {
          req: settledRequest,
          recipientId: recipient.id,
          creditMethod: method,
          effectiveTxHash: recordedTxHash,
          onChainFromAddress: null,
          auditNote: confirmationNote,
          txDate: options.txDate,
          dateDecision,
          payoutSourceTxDate: payoutTx.txDate,
          currentUser,
        })
      }
      // SR-M-2: the settlement cascade locks the payout request before the PAYOUT row, this path
      // the other way round, so Postgres may kill either transaction with 40P01.
      await withDeadlockRetry(() => this.db.db.transaction(confirm))
    } catch (err) {
      // S2 (plan §5 S2 item 4): a credit row for this request already exists —
      // `payPayoutRequest`'s cascade settled it concurrently. Same answer as a
      // lost claim, never a 500.
      const constraint = uniqueViolationConstraint(err)
      if (constraint === 'uq_transactions_payout_confirmed_per_request') {
        throw apiError('FINANCE_PAYOUT_NOT_PENDING_PAYMENT', HttpStatus.BAD_REQUEST)
      }
      // OD-HASH: the claim above lost a race — another record spent this transfer first.
      if (
        constraint === 'uq_consumed_tx_hashes_active_tx_hash' ||
        constraint === 'uq_consumed_tx_hashes_tx_hash'
      ) {
        throw await this.onChainClaim.consumedRefusal(recordedTxHash, currentUser)
      }
      if (constraint === 'uq_payout_requests_txhash_paid') {
        throw apiError('FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT', HttpStatus.BAD_REQUEST)
      }
      throw err
    }

    this.onChainClaim.logReclaimAfterRelease(reclaimed)

    // Post-commit, like the request path: one invoice per settled request, best-effort. A bare
    // PAYOUT has no batch to invoice.
    if (payoutTx.payoutRequestId) {
      await this.lifecycle.safeAutoCreateInvoice('PAYOUT', payoutTxId)
    }

    // Return both rows so the UI can update the table in a single round-trip:
    // the now-PAID PAYOUT and the freshly created credit row.
    const updatedPayout = await readBack(payoutTxId)
    // Build the WHERE predicate conditionally: payoutRequestId is nullable, and
    // passing '' (empty string) for a UUID column causes Postgres to throw
    // "invalid input syntax for type uuid". Filter on it only when present.
    const confirmedRowWhere = payoutTx.payoutRequestId
      ? and(
          eq(transactions.type, 'PAYOUT_CONFIRMED'),
          eq(transactions.payoutRequestId, payoutTx.payoutRequestId),
          eq(transactions.receiverId, recipient.id),
          eq(transactions.notes, confirmationNote),
        )
      : and(
          eq(transactions.type, 'PAYOUT_CONFIRMED'),
          eq(transactions.receiverId, recipient.id),
          eq(transactions.notes, confirmationNote),
        )
    const confirmedRow = await this.db.db.query.transactions.findFirst({
      where: confirmedRowWhere,
      orderBy: [desc(transactions.createdAt)],
    })
    const confirmed = confirmedRow ? await readBack(confirmedRow.id) : null

    return { payout: updatedPayout, confirmed }
  }
}
