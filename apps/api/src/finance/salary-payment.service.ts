import { HttpStatus, Injectable, Logger, Optional } from '@nestjs/common'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { SalaryMonthGapReportDto, SessionUser } from '@crm/shared'
import {
  extractOnChainTxHash,
  receiptMandatoryError,
  selfPayError,
  transactionAmountError,
} from '@crm/shared'
import { apiError } from '../common/api-error'
import { zodErrorBadRequest } from '../common/zod-error-exception'
import { DatabaseService } from '../database/database.service'
import { withDeadlockRetry } from '../database/pg-errors'
import type { DrizzleTx } from '../database/types'
import { transactionAuditLog, transactions, users } from '../database/schema'
import { isStorableExchangeRate } from './exchange-rate.util'
import { isRegistryConflict, sameStoredTxDate } from './finance-predicates.util'
import {
  allowedCashPartySql,
  assertCashPartyAllowed,
  assertCashWriterRole,
  assertManagerCashPartyAllowed,
  assertManagerSalaryPayable,
  assertManagerRowInScope,
  managerPayKeepsReceipt,
  managerReceiptWriteGuard,
  resolveCashWriteTxDate,
  sameReceiptState,
} from './manager-cash-write.policy'
import { managerPayableSalaryScope, managerReadScope } from './manager-money-scope.util'
import { OnChainClaimService, type ReclaimRecord } from './onchain-claim.service'
import { consumeTxHash, normalizeOnChainTxHash, txHashOrRefuse, txHashRefusal } from './onchain-tx'
import { kyivPeriodMonth } from './period-month.util'
import {
  assertReceiptDocumentBindable,
  assertReceiptDocumentLive,
  lockStoredReceipt,
  replacedReceipt,
  rethrowReceiptAlreadyBound,
} from './receipt.util'
import { SalaryAccrualService } from './salary-accrual.service'
import { SalaryService } from './salary.service'
import { recordBackdate } from './transaction-date-audit.util'
import { formatTransactionBusinessDate, sourceBusinessDay } from './transaction-date.util'
import { TransactionLifecycleService } from './transaction-lifecycle.service'
import { assertTransactionWritable } from './transaction-visibility.util'

// The width of `transactions.notes`.
const TRANSACTION_NOTES_MAX = 1000

/**
 * Salary payment and accrual: the manual PENDING to PAID pay flow, the monthly
 * salary accrual the cron runs (`SalaryAccrualService`), and the ADMIN month
 * backfill that re-runs that same accrual. Depends on the database, the salary collaborator and the
 * transaction lifecycle; never on TransactionsService. `paySalary` returns the
 * paid row id; the facade performs the viewer-scoped read-back.
 */
@Injectable()
export class SalaryPaymentService {
  private readonly logger = new Logger(SalaryPaymentService.name)
  private readonly onChainClaim: OnChainClaimService
  private readonly accrual: SalaryAccrualService

  constructor(
    private readonly db: DatabaseService,
    private readonly salaryService: SalaryService,
    private readonly lifecycle: TransactionLifecycleService,
    // Optional so the facade's and the specs' hand-built instances keep working.
    @Optional() onChainClaim?: OnChainClaimService,
  ) {
    this.onChainClaim = onChainClaim ?? new OnChainClaimService(db)
    this.accrual = new SalaryAccrualService(db, salaryService, lifecycle, this.logger)
  }

  async paySalary(
    id: string,
    data: {
      // task-salary-pay-flow: the funding source + currency are chosen HERE (at
      // pay time), not at creation. The PENDING salary is a neutral reminder.
      // Company-account removal S2: the only source is ADMIN_PERSONAL; absent means the same.
      fundingSource?: 'ADMIN_PERSONAL' | undefined
      // For ADMIN_PERSONAL — whose personal account pays: an ADMIN for an ADMIN actor; for a MANAGER,
      // himself or an active ADMIN (D-PAYER).
      payerAdminId?: string | undefined
      currency: 'USDT' | 'USD' | 'EUR' | 'UAH'
      // task-salary-pay-amount: the amount ACTUALLY paid, in `currency`. When
      // omitted the row's own amount is carried over unchanged (legacy
      // behaviour — only the currency LABEL changed). Zod bounds it at the
      // boundary (positive, ≤ MAX_TRANSACTION_AMOUNT).
      paidAmount?: number | undefined
      txDate?: string | null | undefined
      backdateReason?: string | null | undefined
      txHash?: string | null | undefined
      // task-receipts-backend (#7): pay-time proof MANDATORY, currency-aware
      // (USDT → explorer-only). Zod enforces at the boundary.
      receiptDocumentId?: string | null | undefined
      receiptExternalUrl?: string | null | undefined
      notes?: string | null | undefined
    },
    currentUser: SessionUser,
  ) {
    // ADMIN, or a MANAGER paying a salary of `managerPayableSalaryScope` (a JUNIOR's or an HR's, or
    // any receiver's with his snapshot; owner 2026-12-20) from his own pocket or an active ADMIN's
    // (D-PAYER).
    assertCashWriterRole(currentUser)

    // A MANAGER's row carries `payableSalaryInScope` (the whole pay scope, the claim's predicate; fix
    // round 1, SR-M-1) and its receiver's role (`isManagerSalaryRow`), read with it.
    const isManager = currentUser.role === 'MANAGER'
    const tx = await this.db.db.query.transactions.findFirst({
      where: eq(transactions.id, id),
      with: { receiver: { columns: { role: true } } },
      ...(isManager
        ? {
            extras: {
              payableSalaryInScope: sql<boolean>`(${managerPayableSalaryScope(currentUser.id)})`.as(
                'payable_salary_in_scope',
              ),
              inManagerReads: sql<boolean>`(${managerReadScope(currentUser.id, false)})`.as(
                'in_manager_reads',
              ),
            },
          }
        : {}),
    })
    // A salary he paid leaves the pay scope but stays in his list with its status, so "not pending"
    // tells him nothing new. One paid by someone else and without the manager's snapshot is in
    // neither, and keeps the 403 below.
    if (
      tx &&
      'inManagerReads' in tx &&
      tx.inManagerReads === true &&
      tx.type === 'SALARY' &&
      tx.status !== 'PENDING' &&
      tx.deletedAt === null
    ) {
      throw apiError('FINANCE_TRANSACTION_NOT_PENDING', HttpStatus.BAD_REQUEST)
    }
    // SR-M-2: a MANAGER learns nothing about a row outside his scope, not even that it exists.
    assertManagerRowInScope(currentUser, tx)
    if (!tx) throw apiError('FINANCE_TRANSACTION_NOT_FOUND', HttpStatus.NOT_FOUND)
    // QA-MED-2 (fix round 4): his salary row is `isManagerSalaryRow` — the rows his DTO names the
    // payee on. A cron row of an archived project left his read scope (the read-back would 403
    // after the commit); a manual row has no project. A non-SALARY row keeps the 400 below.
    if (tx.type === 'SALARY') await assertManagerSalaryPayable(this.db.db, currentUser, tx)
    assertTransactionWritable(tx, currentUser)
    if (tx.type !== 'SALARY') throw apiError('FINANCE_PAY_SALARY_ONLY', HttpStatus.BAD_REQUEST)
    if (tx.status !== 'PENDING')
      throw apiError('FINANCE_TRANSACTION_NOT_PENDING', HttpStatus.BAD_REQUEST)

    // Issue #1697: an optional hash, but one that is given must be real, because it is claimed
    // below. After the status check, so a retry of a paid salary keeps its own answer.
    const typedHash = extractOnChainTxHash(data.txHash)
    if (data.txHash && !typedHash) {
      throw txHashRefusal(data.txHash, 'FINANCE_ETHEREUM_TX_HASH_INVALID')
    }

    // A salary payment can be entered later than it happened, but it cannot
    // predate the salary transaction itself. Keep the comparison at calendar-
    // day granularity because the UI submits a business date (YYYY-MM-DD).
    // SR-809-M-1 (PR #868): resolve an omitted/null date to now and validate
    // that effective day too, so omitting the field cannot bypass the bound.
    // Backlog 338: a NULL-txDate row floors on the KYIV day of createdAt.
    const sourceDate = sourceBusinessDay(tx)
    // Owner decision D-2, for both roles. An ADMIN may pay a planned salary ahead on the salary's
    // own day, the latest date the pay dialog offers (`latestSettleBusinessDay`).
    const paymentDate = resolveCashWriteTxDate(currentUser, data, {
      flow:
        currentUser.role === 'ADMIN' && data.txDate === sourceDate
          ? // Stryker disable next-line StringLiteral: the date policy only asks whether the flow is EXECUTED
            'PLANNED'
          : 'EXECUTED',
    })
    const paymentTxDate = paymentDate.txDate
    if (formatTransactionBusinessDate(paymentTxDate) < sourceDate) {
      throw apiError('FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION', HttpStatus.BAD_REQUEST)
    }

    // task-finance-fix-wave1 (E-1): refuse to PAY a salary whose receiver has
    // been dismissed. `assertTransactionWritable` above only knows about
    // `deletedAt`, and nothing else on this path reads the receiver at all — so
    // the PENDING rows the cron had already accumulated for archived employees
    // (before the query filter above existed) stayed payable with one click.
    // Same shape as the recipient barrier in manualConfirmPayout: fetch the
    // named user, refuse when `archivedAt` is set.
    //
    // This is the FAST gate (and the one whose message the operator sees). It is
    // not the whole guard: the same condition is re-asserted inside both write
    // paths below — see `salaryReceiverNotArchivedFilter` for why a pre-read on
    // its own is not enough (MED-3). No transaction is open here, so the base
    // connection is the right executor.
    await this.salaryService.assertSalaryReceiverNotArchived(this.db.db, tx.receiverId)

    // Owner decision 2026-12-08 (fix round 7, SO-1): a MANAGER's pay of a row carrying a receipt he
    // did not bind keeps it, and it meets the mandatory-receipt rule; a receipt he sends there is the
    // 409 `FINANCE_MANAGER_RECEIPT_CHANGED` (fix round 10), before any write. The claim below
    // re-asserts the receipt (`managerReceiptWriteGuard`).
    const keepReceipt =
      currentUser.role === 'MANAGER' &&
      (await managerPayKeepsReceipt(this.db.db, currentUser.id, id, data, tx)).keep
    // task-receipts-backend (#7): defense-in-depth mandatory-receipt re-check,
    // keyed on the chosen currency (USDT → explorer-only; else file/url). Validate
    // the doc binding for a non-USDT file receipt.
    const receiptErr = keepReceipt
      ? null
      : receiptMandatoryError(
          {
            receiptDocumentId: data.receiptDocumentId,
            receiptExternalUrl: data.receiptExternalUrl,
          },
          data.currency,
        )
    if (receiptErr) throw zodErrorBadRequest(receiptErr)
    if (data.receiptDocumentId) {
      await assertReceiptDocumentBindable(this.db.db, data.receiptDocumentId, currentUser)
    }
    // What this pay writes as the receipt: nothing when it keeps the row's own.
    const writtenReceipt = keepReceipt
      ? null
      : {
          receiptDocumentId: data.receiptDocumentId ?? null,
          receiptExternalUrl: data.receiptExternalUrl ?? null,
        }
    // Issue #1697: the pay dialog sends no hash field, only the receipt link, so the link's hash is
    // claimed too. One row holds one claim: a typed hash that names another transfer is refused.
    const linkHash = keepReceipt
      ? normalizeOnChainTxHash(tx.receiptExternalUrl)
      : txHashOrRefuse(data.receiptExternalUrl)
    if (typedHash && linkHash && typedHash !== linkHash) {
      throw apiError('FINANCE_TX_HASH_INVALID', HttpStatus.BAD_REQUEST)
    }
    const txHash = typedHash ?? linkHash

    // Resolve the sender from the payer (company-account removal S2: ADMIN_PERSONAL is the only
    // funding source, an absent one included). The payer defaults to the calling user; an ADMIN
    // actor's payer must be an ADMIN. The AMOUNT is never converted — only the currency LABEL
    // changes. No company balance impact → no lock / balance gate.
    const payerAdminId = data.payerAdminId ?? currentUser.id
    // D-PAYER: a MANAGER pays from his own pocket or names an active ADMIN (`allowedCashPartySql`).
    // No transaction is open yet; the claim below re-asserts the party (D-CLAIM).
    await assertManagerCashPartyAllowed(this.db.db, currentUser, payerAdminId)
    const payer = await this.db.db.query.users.findFirst({
      where: eq(users.id, payerAdminId),
    })
    // A MANAGER's payer was proved self-or-active-ADMIN above; an ADMIN actor's must be an ADMIN.
    if (!payer || (!isManager && payer.role !== 'ADMIN')) {
      throw apiError('FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN', HttpStatus.BAD_REQUEST)
    }
    // QA-LOW-2, same rule as `settleByAdmin` (F5): an archived ADMIN can no longer pay. Only an
    // ADMIN actor's explicit `payerAdminId` can name one; a MANAGER's payer is limited above.
    if (!isManager && payer.archivedAt) {
      throw apiError('FINANCE_PAYER_ADMIN_ARCHIVED', HttpStatus.BAD_REQUEST)
    }
    const senderId = payer.id
    const senderLabel = payer.displayName
    // Currency audit (LOW): SALARY has no fixed-currency obligation — unlike
    // settleByAdmin (which guards against currency mismatch with a
    // pending_obligation), SALARY rows carry no locked currency at creation
    // (the PENDING row is denomination-neutral). Any currency is valid here.
    const currency = data.currency

    // security-review round 2 (MED-1): friendly 400 BEFORE the DB CHECK
    // (ck_transactions_sender_ne_receiver) would reject the UPDATE below with
    // an opaque constraint-violation error. `tx.receiverId` was fixed at
    // SALARY creation and this method only re-checks `payer.role ===
    // 'ADMIN'` — never the RECEIVER's CURRENT role — so senderId===receiverId
    // would only be caught by the DB, not here, if that ever became possible.
    //
    // Verified NOT reachable today by reading (not assuming) both role-
    // mutation doors: `UsersService.changeRole` and `.adminUpdateUser` BOTH
    // explicitly refuse `role === 'ADMIN'` ("ADMIN pool is fixed") — so no
    // SALARY receiver (never ADMIN by construction — createSalary's
    // SALARY_ELIGIBLE_ROLES gate, both accrual crons filter role explicitly)
    // can ever become the same row as an ADMIN payer. Kept as defense-in-
    // depth anyway, same reasoning as the `confirmPayout` guard above: cheap,
    // and it stops relying on "the ADMIN pool is fixed" holding forever
    // across every future change to those two methods.
    const paySalarySelfPayErr = selfPayError(senderId, tx.receiverId)
    if (paySalarySelfPayErr) throw zodErrorBadRequest(paySalarySelfPayErr)

    // ── task-salary-pay-amount: the FACT of the payment vs the OBLIGATION ────
    //
    // `amount`/`currency` on the row become what ACTUALLY left the payer's
    // account (owner decision, 2026-08-05: a bank statement must reconcile
    // one-to-one), which may be denominated differently from the obligation the
    // salary was created with. The obligation is NOT overwritten — it is
    // snapshotted into original_amount / original_currency, with the effective
    // rate derived from the pair. Without that snapshot the USD reporting,
    // balances and the «projects unpaid this month» metric that are built on the
    // original denomination would silently lose their input.
    //
    // The payment CLOSES the obligation in full regardless of the figure (there
    // are no partial payments in this model), so nothing here compares the two
    // amounts or rejects a mismatch — the client warns about an implausible
    // deviation (salaryPaidAmountDeviation) precisely because the server, by
    // design, will not stop it.
    const obligationAmount = parseFloat(tx.amount)
    const paidAmountProvided = data.paidAmount !== undefined
    // Defense-in-depth: Zod already applies `transactionAmountError` at the
    // controller boundary. Re-checked here through the SAME function (one rule,
    // no drift) because this service method is also reachable from server-side
    // callers that never pass through Zod — a non-finite amount must never be
    // written to the row.
    //
    // security-review PR #485 (MED-1): this is also what stops an amount too
    // small for `numeric(18,6)` (`1e-7`) from being stored as `0.000000` — an
    // obligation closed in full by a payment recorded as zero.
    if (paidAmountProvided) {
      const amountError = transactionAmountError(data.paidAmount!)
      // task-i18n-stage4-task4: `transactionAmountError` now returns a
      // `zod.<CODE>` key (translated by `ZodExceptionFilter`/`translateZodError`
      // on the Zod-boundary path this same function backs). THIS call site is
      // the one server-side caller that never goes through Zod at all (see the
      // comment above) — without this translation, the raw key would leak into
      // the exception body verbatim instead of readable text.
      //
      // fix-round 2 (CR-M-2): routed through `zodErrorBadRequest` — the SAME
      // helper every other direct-throw call site in this file uses — instead
      // of re-implementing the `zod.<CODE>` → English-fallback lookup a third
      // time by hand. This also upgrades the body to the coded
      // `{ statusCode, code, message }` shape (was a plain string before),
      // which `extractBackendMessage` (`axios-utils.ts`, SR-M-4) now
      // recognizes and translates client-side.
      if (amountError) {
        throw zodErrorBadRequest(amountError)
      }
    }
    const paidAmount = paidAmountProvided ? data.paidAmount! : obligationAmount
    // Effective applied rate = paid / original (units of the paid currency per 1
    // unit of the original one). Derived, never client-supplied — see the column
    // comment in schema.ts. NULL when the obligation amount is unusable as a
    // divisor (should not happen: amounts are positive by schema).
    //
    // `Math.sign(x) === 1` is `x > 0` (false for 0, negatives and NaN). An unusable
    // obligation yields NaN, which `isStorableExchangeRate` below rejects through its own
    // `Number.isFinite` check, so the stored rate is NULL in that case.
    const rawExchangeRate: number =
      Number.isFinite(obligationAmount) && Math.sign(obligationAmount) === 1
        ? paidAmount / obligationAmount
        : Number.NaN
    // security-review PR #485 (related to MED-1) — an unrepresentable ratio is
    // recorded as NULL, never as a wrong number, and never as a refusal.
    //
    // An extreme pair of amounts can produce a ratio `numeric(18,8)` cannot
    // hold: at or above 1e10 Postgres rejects the write outright with a raw
    // «numeric field overflow» (a 500 that tells the user nothing), and below
    // 1e-8 it does something worse — stores a flat `0.00000000`, so the row
    // claims a rate of ZERO when the real one was merely tiny.
    //
    // Refusing the PAYMENT in those cases was the first instinct, and it is
    // wrong: it lets the width of a DERIVED convenience column veto a payment
    // whose two amounts are both perfectly storable (a test caught this
    // immediately — the smallest storable amount, 0.000001, against an ordinary
    // obligation produces a sub-resolution ratio), and it smuggles back in the
    // plausibility judgment this flow deliberately leaves to the client's
    // warning. The authoritative record is the PAIR (original_amount, amount) —
    // both written losslessly, both enough to re-derive the rate exactly. So
    // when the ratio cannot be recorded faithfully, the honest value is NULL
    // («not recorded»), and the write never reaches the column with a number
    // that would overflow it.
    const exchangeRate = isStorableExchangeRate(rawExchangeRate) ? rawExchangeRate.toFixed(8) : null

    // The payment's note is added to the salary's own, never put in its place. A MANAGER reads
    // `notes: null` on a salary (SR-M-6), so a refusal would name no reason he can see and tell the
    // length of the hidden note: a note of his that does not fit goes to the PAY entry, which
    // commits with his flip and which only an ADMIN reads.
    const joined = tx.notes && data.notes ? `${tx.notes} / ${data.notes}` : data.notes || tx.notes
    const fits = !joined || joined.length <= TRANSACTION_NOTES_MAX
    if (!fits && !isManager) throw zodErrorBadRequest('zod.TEXT_TOO_LONG')
    const notes = fits ? joined : tx.notes

    // task-salary-pay-flow: stamp txDate = the actual payment business date.
    // When legacy callers omit it, resolveTransactionDate preserves the old "now"
    // behaviour; the UI supplies the operator-selected calendar day.
    const paidSet = {
      status: 'PAID' as const,
      fundingSource: 'ADMIN_PERSONAL' as const,
      currency,
      // The FACT of the payment — written ONLY when the caller actually stated
      // one. An omitted `paidAmount` leaves `amount` completely untouched
      // (byte-for-byte the legacy behaviour), rather than rewriting the stored
      // numeric string with a re-serialised copy of itself.
      ...(paidAmountProvided ? { amount: String(paidAmount) } : {}),
      // …and the OBLIGATION it settled, snapshotted from the row as it stood a
      // moment ago. Stamped on EVERY pay (not only when the amount changed) so
      // the pair is uniform: a reader never has to guess whether a NULL means
      // "unchanged" or "unpaid through this flow".
      originalAmount: tx.amount,
      originalCurrency: tx.currency,
      exchangeRate,
      senderId,
      senderLabel,
      txHash,
      // task-receipts-backend (#7): stamp the pay-time proof on the row.
      ...writtenReceipt,
      notes,
      txDate: paymentTxDate,
      updatedAt: new Date(),
    }

    // SR-795-M-4 (PR #868): several fields in `paidSet` derive from the
    // pre-write salary snapshot. If an admin edits that PENDING salary between
    // the read and this payment, paying the stale snapshot would record a
    // different obligation than the one just changed. Bind every mutable source
    // field that is copied, derived from or checked against. The note is always
    // copied, with or without one of the payment's own. SR-H-2 (PR #1735): the
    // salary date is the floor of the payment date checked above.
    const paymentSnapshotPredicates = [
      eq(transactions.amount, tx.amount),
      eq(transactions.currency, tx.currency),
      sameStoredTxDate(tx.txDate),
      sql`${transactions.notes} IS NOT DISTINCT FROM ${tx.notes}`,
    ]
    // PR 7b + CR-H-2: a MANAGER's claim re-asserts the predicate of his gate above, so a receiver
    // archived or moved to another role, a re-snapshot or a project archive in between wins.
    // SO-6: his pay re-asserts the receipt he decided on, so an ADMIN's attach in between wins.
    const receiptGuard = managerReceiptWriteGuard(currentUser, tx)
    paymentSnapshotPredicates.push(
      ...(isManager ? [managerPayableSalaryScope(currentUser.id)] : []),
      ...(receiptGuard ? [receiptGuard] : []),
    )
    // D-CLAIM: a payer archived or demoted between the assert and the flip loses him the claim.
    const managerParty = isManager ? senderId : undefined
    if (managerParty) {
      paymentSnapshotPredicates.push(allowedCashPartySql(currentUser.id, managerParty))
    }

    // task-soft-delete-and-money-audit (AC5): the "оплата" entry. It records the receipt this pay
    // replaced (read in `flip`) and the one it wrote, so a kept receipt is never journaled as the
    // payer's (`receiptAttachActorSql`).
    let replaced = replacedReceipt(undefined, null)
    const payAudit = () => ({
      actorId: currentUser.impersonatorId ?? currentUser.id,
      targetId: id,
      action: 'PAY' as const,
      metadata: {
        type: 'SALARY',
        // task-salary-pay-amount: `amount` stays the field an auditor already
        // knows, now carrying the FACT that was paid; the obligation it
        // settled is recorded next to it so the audit trail alone answers
        // «what was owed and what actually went out».
        amount: paidAmountProvided ? String(paidAmount) : tx.amount,
        currency,
        originalAmount: tx.amount,
        originalCurrency: tx.currency,
        exchangeRate,
        fundingSource: paidSet.fundingSource,
        ...replaced,
        newDocId: writtenReceipt?.receiptDocumentId ?? null,
        newExtUrl: writtenReceipt?.receiptExternalUrl ?? null,
        // D-AUDIT: the paying manager, also under impersonation (D-READ keys on it).
        ...(isManager ? { payingManagerId: currentUser.id } : {}),
        ...(fits ? {} : { paymentNote: data.notes }),
      },
    })

    // Audit 2026-06-28 (#11): make the PENDING→PAID flip ATOMIC.
    // The pre-read status check above (line ~3495) is a TOCTOU window — two
    // concurrent paySalary calls both read PENDING and both flip + both fire
    // safeAutoCreateInvoice → a DUPLICATE invoice for one salary. Add the
    // status guard to the UPDATE itself and only fire the invoice when THIS call
    // actually performed the flip (exactly one row updated).
    //
    // security-review PR #456 (MED-1): also re-check deleted_at IS NULL —
    // a delete racing this pay must not leave a PAID+deleted row.
    let reclaimed: ReclaimRecord | null = null
    const flip = async (conn: DrizzleTx) => {
      replaced = replacedReceipt(await lockStoredReceipt(conn, id), writtenReceipt)
      const rows = await conn
        .update(transactions)
        .set(paidSet)
        .where(
          and(
            eq(transactions.id, id),
            eq(transactions.status, 'PENDING'),
            isNull(transactions.deletedAt),
            ...paymentSnapshotPredicates,
            // MED-3: the in-write archival re-assertion (`salaryReceiverNotArchivedFilter`).
            this.salaryService.salaryReceiverNotArchivedFilter(),
          ),
        )
        .returning({ id: transactions.id })
      // Owner decision 2026-12-08: a kept receipt's PAY entry commits with the flip; a lost
      // best-effort entry would let the kept link read as the payer's (`isManagerOwnReceipt`).
      // D-AUDIT: every MANAGER pay does the same (a kept receipt is a MANAGER-only case), since
      // his read scope of the row hangs on that entry's `payingManagerId`.
      if (rows.length === 1) {
        await assertReceiptDocumentLive(conn, data.receiptDocumentId)
        await recordBackdate(conn, id, currentUser, paymentDate)
      }
      if (isManager && rows.length === 1) await this.insertPayAudit(conn, payAudit(), false)
      // Issue #1697: the claim commits with the flip, after winning the row, so a payment that
      // lost or rolled back claims nothing.
      if (txHash && rows.length === 1) {
        const claim = await consumeTxHash(conn, {
          txHash,
          purpose: 'SALARY',
          referenceId: id,
          consumedByUserId: currentUser.id,
        })
        reclaimed = claim.reclaimedAfterRelease
          ? await this.onChainClaim.recordReclaimAfterRelease(conn, {
              path: 'paySalary',
              txHash,
              referenceId: id,
              actorId: currentUser.impersonatorId ?? currentUser.id,
            })
          : null
      }
      return rows
    }
    // The claim locks the payer's `users` row after the salary row, as the payout paths do.
    const flipped = await withDeadlockRetry(() => this.db.db.transaction(flip)).catch(
      async (err: unknown) => {
        if (isRegistryConflict(err)) {
          throw await this.onChainClaim.consumedRefusal(txHash, currentUser)
        }
        return rethrowReceiptAlreadyBound(err)
      },
    )
    if (flipped.length !== 1) {
      // A concurrent paySalary already flipped this row, a concurrent archive
      // of the receiver made the guard reject it, or an edit moved the
      // snapshot this payment was derived from. Any transaction has ended,
      // so the base connection is correct here.
      await this.throwPayClaimFailure(
        this.db.db,
        id,
        tx.receiverId,
        currentUser.role === 'MANAGER' ? tx : undefined,
        managerParty ? { actorId: currentUser.id, partyId: managerParty } : undefined,
      )
    }

    this.onChainClaim.logReclaimAfterRelease(reclaimed)

    // Trigger 2: invoice auto-create for SALARY → PAID transitions. Run AFTER the
    // flip commits (best-effort). Reached only when THIS call performed the flip
    // (the guard above throws on a lost race).
    await this.lifecycle.safeAutoCreateInvoice('SALARY', id)

    // The PAY entry, best-effort after the commit (`insertPayAudit`); a MANAGER's is in the flip.
    if (!isManager) await this.insertPayAudit(this.db.db, payAudit(), true)

    return { id }
  }

  /**
   * The PAY journal entry. Best-effort after the commit, like the invoice trigger: run outside the
   * flip, so a logging hiccup never turns a successful payment into a 500. Inside
   * the flip's transaction (`bestEffort` false) it fails the pay.
   */
  private async insertPayAudit(
    conn: DatabaseService['db'] | DrizzleTx,
    values: typeof transactionAuditLog.$inferInsert,
    bestEffort: boolean,
  ): Promise<void> {
    try {
      await conn.insert(transactionAuditLog).values(values)
    } catch (auditErr) {
      if (!bestEffort) throw auditErr
      this.logger.error(
        `paySalary: failed to persist audit record for transaction=${values.targetId}: ${(auditErr as Error).message}`,
        (auditErr as Error).stack,
      )
    }
  }

  /**
   * CR-M-1 (PR #868 fix round 1). The PENDING->PAID claim can match zero rows
   * for three different reasons, and calling them all
   * `FINANCE_TRANSACTION_NOT_PENDING` is a false statement for two of them: the
   * row IS pending, it is the snapshot that moved under us.
   *
   *   archived receiver            -> the archival assertion throws its own error
   *   gone / deleted / not PENDING -> FINANCE_TRANSACTION_NOT_PENDING
   *   still PENDING                -> by elimination only a snapshot predicate
   *                                   (amount / currency / salary date /
   *                                   note, SR-795-M-4, SR-H-2) can have rejected the write, so
   *                                   FINANCE_ROW_STATE_CHANGED_WHILE_EDITING —
   *                                   the code `AdminEditService` already uses
   *                                   for exactly this cause.
   *
   * A MANAGER's claim also re-asserts the receipt (SO-6): a row still PENDING whose receipt moved
   * from `managerReceipt` answers the 409 `FINANCE_MANAGER_RECEIPT_CHANGED` (fix round 9, CPY-M-2).
   *
   * D-CLAIM: a MANAGER's claim also re-asserts his payer; a payer no longer allowed is named first,
   * as the 403 `FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED`.
   *
   * Returns `never`: every branch throws.
   */
  private async throwPayClaimFailure(
    db: DatabaseService['db'] | DrizzleTx,
    id: string,
    receiverId: string | null,
    managerReceipt?: Parameters<typeof sameReceiptState>[0],
    managerParty?: { actorId: string; partyId: string },
  ): Promise<never> {
    if (managerParty) await assertCashPartyAllowed(db, managerParty.actorId, managerParty.partyId)

    // Unchanged behaviour: a racing archive is named first, by the assertion's
    // own error, rather than being folded into either code below.
    await this.salaryService.assertSalaryReceiverNotArchived(db, receiverId)

    const [fresh] = await db
      .select({
        status: transactions.status,
        deletedAt: transactions.deletedAt,
        receiptDocumentId: transactions.receiptDocumentId,
        receiptExternalUrl: transactions.receiptExternalUrl,
      })
      .from(transactions)
      .where(eq(transactions.id, id))

    if (!fresh || fresh.deletedAt !== null || fresh.status !== 'PENDING') {
      throw apiError('FINANCE_TRANSACTION_NOT_PENDING', HttpStatus.BAD_REQUEST)
    }
    if (managerReceipt && !sameReceiptState(managerReceipt, fresh)) {
      throw apiError('FINANCE_MANAGER_RECEIPT_CHANGED', HttpStatus.CONFLICT)
    }
    throw apiError('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', HttpStatus.BAD_REQUEST)
  }

  /** The month accrual (the cron, and the backfill below): `SalaryAccrualService` documents it. */
  createMonthlySalaries(month: string, actor?: SessionUser, cronDayStart?: Date): Promise<void> {
    return this.accrual.createMonthlySalaries(month, actor, cronDayStart)
  }

  /**
   * POST /api/finance/salary-month-backfill — ADMIN only. Dozapolnenie: closes
   * this month's gap for whoever `resolveSalaryMonthGap` says is missing and the
   * cron can accrue, by re-invoking `createMonthlySalaries` for
   * the EXACT SAME month — no separate insert logic, so the idempotency
   * guarantee (initialization marker + ON CONFLICT DO NOTHING) is inherited verbatim,
   * not re-implemented. Returns the POST-backfill gap so the caller sees
   * immediately whether anything is still missing (e.g. a per-employee DB
   * error the cron's own try/catch already logged). A person with reason
   * `MISSING_MONTHLY_SALARY` stays in `missing` after a backfill: the cron
   * never accrues a row without an amount (PR 5c owner decision).
   * Finished months only, by the Kyiv calendar.
   */
  async backfillSalaryMonth(
    currentUser: SessionUser,
    month: string,
  ): Promise<SalaryMonthGapReportDto> {
    if (currentUser.role !== 'ADMIN') {
      throw apiError('FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN', HttpStatus.FORBIDDEN)
    }
    if (month >= kyivPeriodMonth(new Date())) {
      throw apiError('FINANCE_SALARY_MONTH_NOT_FINISHED', HttpStatus.BAD_REQUEST)
    }
    // security-review HIGH-1: pass the REAL actor — see createMonthlySalaries's
    // docblock for why this differs from the cron's unaudited "any admin" call.
    await this.createMonthlySalaries(month, currentUser)
    return this.salaryService.resolveSalaryMonthGap(month)
  }
}
