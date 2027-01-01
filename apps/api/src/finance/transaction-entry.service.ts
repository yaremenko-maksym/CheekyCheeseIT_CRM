import { ForbiddenException, HttpStatus, Injectable } from '@nestjs/common'
import { and, eq, isNull } from 'drizzle-orm'
import type { ExpenseCategory, ExpenseScope, SessionUser } from '@crm/shared'
import { receiptMandatoryError, SALARY_ELIGIBLE_ROLES, selfPayError } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockUserRowsFirst } from '../common/lock-order'
import { zodErrorBadRequest } from '../common/zod-error-exception'
import { DatabaseService } from '../database/database.service'
import { uniqueViolationConstraint } from '../database/pg-errors'
import {
  salaryMonthInitializations,
  transactionAuditLog,
  transactions,
  users,
  type User,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { resolveExpenseAttribution } from './expense-attribution.util'
import { resolveJuniorSalaryAttribution } from './junior-salary-attribution.util'
import {
  assertReceiptDocumentBindable,
  assertReceiptDocumentLive,
  receiptAlreadyBound,
} from './receipt.util'
import { txHashOrRefuse } from './onchain-tx'
import {
  assertSalaryCreationIntent,
  assertSalaryReplayTargetLive,
  buildSalaryCreationIntent,
} from './salary-creation-intent'
import {
  assertAdminOnlyCash,
  assertCashPartyAllowed,
  assertCashWriterRole,
  assertManagerCashParty,
  assertManagerCashScope,
  assertManagerOwnReplay,
  assertManagerPeriodOpen,
  assertManagerProjectLive,
  assertManagerSalaryReceiver,
  resolveCashWriteTxDate,
} from './manager-cash-write.policy'
import { kyivPeriodMonth, LEGACY_LAST_PERIOD_MONTH, withPeriodMonth } from './period-month.util'
import { findTransactionCreateReplay, isLockedRefusal } from './transaction-create-replay'
import { recordBackdate } from './transaction-date-audit.util'
import { TransactionLifecycleService } from './transaction-lifecycle.service'

/** Who may receive a new salary: an existing, active person of a salaried role. */
function assertSalaryReceiver(receiver: Pick<User, 'role' | 'archivedAt'> | undefined): void {
  if (!receiver) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
  // Defense-in-depth: explicit ADMIN barrier first (security-MED #222).
  // SALARY_ELIGIBLE_ROLES allow-list check follows as the general gate.
  if (receiver.role === 'ADMIN') {
    throw apiError('FINANCE_ADMIN_NO_SALARY', HttpStatus.BAD_REQUEST)
  }
  if (!(SALARY_ELIGIBLE_ROLES as ReadonlyArray<string>).includes(receiver.role)) {
    throw apiError('FINANCE_SALARY_ROLE_NOT_ELIGIBLE', HttpStatus.BAD_REQUEST)
  }
  if (receiver.archivedAt) {
    throw apiError('FINANCE_SALARY_RECEIVER_ARCHIVED', HttpStatus.BAD_REQUEST)
  }
}

/**
 * Manual transaction entry: the EXPENSE, SALARY and ADMIN_TRANSFER write paths
 * with their RBAC gates, receipt checks and after-create lifecycle hook. Depends on the database and the transaction
 * lifecycle; never on TransactionsService. Each method returns the created (or
 * replayed) row id; the facade performs the viewer-scoped read-back.
 *
 * A create that its own transaction refuses (`HttpException`) looks its key up once more: a twin may have
 * committed while this request waited for a lock, and then the answer is that row, not the refusal.
 */
@Injectable()
export class TransactionEntryService {
  constructor(
    private readonly db: DatabaseService,
    private readonly lifecycle: TransactionLifecycleService,
  ) {}

  async createExpense(
    data: {
      idempotencyKey: string
      amount: number
      currency: string
      category: string
      notes?: string | null
      receiptDocumentId?: string | null | undefined
      receiptExternalUrl?: string | null | undefined
      txDate?: string | null | undefined
      backdateReason?: string | null | undefined
      // Company-account removal S2: only ADMIN_PERSONAL parses, and it changes nothing (the row
      // stores NULL, the payer pays, currency as given) — same as an absent one.
      fundingSource?: 'ADMIN_PERSONAL' | undefined
      // Manager-role plan PR 5c, AC 4 (design §4.5). Absent scope = GENERAL, absent category = OTHER.
      expenseCategory?: ExpenseCategory | undefined
      expenseScope?: ExpenseScope | undefined
      projectId?: string | undefined
      managerId?: string | undefined
      // D-EXP: whose personal account paid; absent = the caller.
      payerAdminId?: string | undefined
    },
    currentUser: SessionUser,
  ) {
    // Zod `.uuid()` admits upper case; a session id and every stored id are the lower-case uuid.
    // Normalised once here so the self checks, the attribution, the cash policy and the replay
    // intent all compare one value (SR3 LOW-1 / LOW-2).
    data = {
      ...data,
      managerId: data.managerId?.toLowerCase(),
      payerAdminId: data.payerAdminId?.toLowerCase(),
    }
    // ADMIN, or (PR 7b / D-EXP) a MANAGER on a PROJECT expense of his own snapshot or a
    // MANAGER_SETTLEMENT expense naming himself. senderId = payerAdminId ?? currentUser.id
    // (payerAdminId: MANAGER only, SP-5).
    assertCashWriterRole(currentUser)
    // GENERAL (also an absent scope) and another manager's settlement are ADMIN only.
    assertAdminOnlyCash(
      currentUser,
      !(
        data.expenseScope === 'PROJECT' ||
        (data.expenseScope === 'MANAGER_SETTLEMENT' && data.managerId === currentUser.id)
      ),
    )
    // SP-5 (owner decision 2026-12-15): naming the payer is MANAGER-only; an ADMIN always pays
    // from himself (BIZ-06). Before the replay lookup, so a replay never masks the refusal.
    if (currentUser.role === 'ADMIN' && (data.payerAdminId ?? currentUser.id) !== currentUser.id) {
      throw apiError('FINANCE_EXPENSE_PAYER_MUST_BE_SELF', HttpStatus.FORBIDDEN)
    }

    // task-receipts-backend (review round 1, MED-2): defense-in-depth mandatory-
    // receipt re-check on the service, not only in Zod at the controller
    // boundary, keyed on the supplied currency (USDT → explorer-only; else file/url).
    const expenseReceiptErr = receiptMandatoryError(
      { receiptDocumentId: data.receiptDocumentId, receiptExternalUrl: data.receiptExternalUrl },
      data.currency,
    )
    if (expenseReceiptErr) throw zodErrorBadRequest(expenseReceiptErr)
    txHashOrRefuse(data.receiptExternalUrl)

    // HIGH-1: validate receipt ownership + category before writing FK
    if (data.receiptDocumentId) {
      await assertReceiptDocumentBindable(this.db.db, data.receiptDocumentId, currentUser)
    }

    // Company-account removal S2: an expense is paid by a person — the named payer or the caller;
    // currency as supplied, funding_source NULL (the company-funded path is gone).
    const currency = data.currency as 'USDT' | 'USD' | 'EUR' | 'UAH'
    const senderId = data.payerAdminId ?? currentUser.id

    const dateDecision = resolveCashWriteTxDate(currentUser, data)
    const values = withPeriodMonth({
      type: 'EXPENSE' as const,
      idempotencyKey: data.idempotencyKey,
      status: 'PAID' as const,
      amount: String(data.amount),
      currency,
      senderId,
      senderLabel: null,
      receiverLabel: data.category,
      notes: data.notes ?? null,
      receiptDocumentId: data.receiptDocumentId ?? null,
      receiptExternalUrl: data.receiptExternalUrl ?? null,
      fundingSource: null,
      txDate: dateDecision.txDate,
      createdBy: currentUser.id,
    })

    // Only the scope fields reach the attribution; it re-checks they match the scope.
    const scopeInput = {
      expenseScope: data.expenseScope,
      projectId: data.projectId,
      managerId: data.managerId,
    }

    // Last before the write: a replay skips none of the checks above.
    const findReplay = (db: DatabaseService['db'] | DrizzleTx = this.db.db) =>
      findTransactionCreateReplay(db, 'EXPENSE', data.idempotencyKey, currentUser, {
        amount: data.amount,
        currency,
        // SR-M-1: the payer is part of the intent.
        senderId,
        receiverLabel: data.category,
        // A historical company-funded row (funding COMPANY_ACCOUNT) under this key is another intent.
        fundingSource: null,
        expenseCategory: data.expenseCategory ?? 'OTHER',
        expenseScope: data.expenseScope ?? 'GENERAL',
        projectId: data.projectId ?? null,
        // Only a settlement submits it; a PROJECT expense stores the project's own snapshot.
        managerId: data.managerId,
        notes: data.notes ?? null,
        receiptDocumentId: data.receiptDocumentId ?? null,
        receiptExternalUrl: data.receiptExternalUrl ?? null,
        txDate: data.txDate,
      })
    const replay = await findReplay()
    if (replay) return { id: replay.id }

    // PR 5c reads the attribution on the insert's own transaction.
    let created: { txId: string; row: typeof values & { expenseCategory: ExpenseCategory } }
    try {
      created = await this.db.db.transaction(async (dbtx) => {
        // D-EXP: a named payer is the caller or an allowed ADMIN (an ADMIN can name only himself).
        if (data.payerAdminId !== undefined) {
          await lockUserRowsFirst(dbtx, [[data.payerAdminId, 'share']])
          await assertCashPartyAllowed(dbtx, currentUser.id, data.payerAdminId)
        }
        // PR 7b, SR-M-2: a MANAGER gets the scope 403 for an unknown or archived project before
        // the attribution could answer 404, then writes only the snapshot this insert stamps.
        // A settlement (D-EXP, himself only) names no project.
        const isManager = currentUser.role === 'MANAGER'
        if (isManager && data.expenseScope === 'PROJECT') {
          await assertManagerProjectLive(dbtx, data.projectId ?? null)
        }
        const attribution = await resolveExpenseAttribution(dbtx, scopeInput)
        assertManagerCashScope(currentUser, [
          { managerId: attribution.managerId, periodMonth: values.periodMonth },
        ])
        const expenseRow = {
          ...values,
          expenseCategory: data.expenseCategory ?? ('OTHER' as const),
          ...attribution,
        }
        const [tx] = await dbtx.insert(transactions).values(expenseRow).returning()
        await assertReceiptDocumentLive(dbtx, data.receiptDocumentId)
        await recordBackdate(dbtx, tx!.id, currentUser, dateDecision)
        return { txId: tx!.id, row: expenseRow }
      })
    } catch (err) {
      const constraint = uniqueViolationConstraint(err)
      if (
        isLockedRefusal(err) ||
        constraint === 'uq_transactions_expense_idempotency_key' ||
        constraint === 'uq_transactions_receipt_document_id'
      ) {
        const winner = await findReplay()
        if (winner) return { id: winner.id }
      }
      if (constraint === 'uq_transactions_receipt_document_id') throw receiptAlreadyBound()
      throw err
    }
    const { txId, row } = created

    await this.lifecycle.afterTransactionCreated(txId, row, currentUser)
    return { id: txId }
  }

  // ── Create SALARY ─────────────────────────────────────────────────────────

  async createSalary(
    data: {
      receiverId: string
      amount: number
      currency?: string
      salaryMonth: string
      idempotencyKey: string
      notes?: string | null | undefined
      txDate?: string | null | undefined
      backdateReason?: string | null | undefined
    },
    currentUser: SessionUser,
  ) {
    // ADMIN or MANAGER. task-salary-no-admin-receiver (security-MED #222): ADMIN cannot receive
    // SALARY — their income comes via admin shares (ADMIN_INCOME / PAYOUT). The
    // allow-list covers every salaried role: JUNIOR, HR (salaried
    // employees), SENIOR and DROP (project-based contractors who may also
    // receive a flat salary).
    // Owner 2026-12-20: a MANAGER records the salary of any active JUNIOR or HR but himself
    // (`assertManagerSalaryReceiver`: before the reads below, and again inside the write).
    assertCashWriterRole(currentUser)

    const creationIntent = buildSalaryCreationIntent(data)
    // PR 7b, AC 6: resolved before any write so a refused date leaves nothing behind. The row is a
    // PENDING reminder, so an ADMIN may date it ahead (D-2); a MANAGER keeps the executed rule.
    const dateDecision = resolveCashWriteTxDate(currentUser, data, {
      flow:
        currentUser.role === 'ADMIN'
          ? // Stryker disable next-line StringLiteral: the date policy only asks whether the flow is EXECUTED
            'PLANNED'
          : 'EXECUTED',
    })

    // One key represents one manual salary-part intent. The public schema
    // requires it, and the DB CHECK below rejects any MANUAL SALARY write that
    // bypasses the controller without one. This read handles sequential replay;
    // the partial unique index closes the concurrent race.
    const replay = await this.db.db.query.transactions.findFirst({
      where: and(
        eq(transactions.type, 'SALARY'),
        eq(transactions.idempotencyKey, data.idempotencyKey),
      ),
    })
    if (replay) {
      assertManagerOwnReplay(currentUser, replay)
      // SR-795-L-2: the key may belong to a part that has since been deleted.
      // Answering 200 with its id names a row every read path hides.
      assertSalaryReplayTargetLive(replay)
      // SR-795-M-2 (PR #868): a replay is honoured only for the same request.
      assertSalaryCreationIntent(replay, creationIntent)
      return { id: replay.id }
    }

    // SR-M-2: a MANAGER gets the scope 403 before the not-found / role / archived answers below,
    // so they tell him nothing about a person outside his scope. Re-checked inside the write.
    await assertManagerSalaryReceiver(this.db.db, currentUser, data.receiverId, data.salaryMonth)

    const receiver = await this.db.db.query.users.findFirst({
      where: eq(users.id, data.receiverId),
    })
    // task-finance-fix-wave1 (E-1). Why a salary refuses an archived receiver,
    // and how to decide whether the next money path should:
    //
    //   The question is whether the write CREATES an entitlement that has not
    //   been EARNED yet, or merely RECORDS one that already has been. A monthly
    //   salary is the first kind — it accrues against a period of employment,
    //   and a dismissed person will not work it. Refuse.
    //
    //   Writes that record something ALREADY earned must NOT grow this barrier,
    //   even when they insert brand-new rows addressed to a person by name. The
    //   live counter-example is `bookAdminObligations` (~:4370, the shared
    //   engine under payPayoutRequest / manualConfirmPayout): it inserts NEW
    //   SENIOR_PENDING_PAYOUT / DROP_PENDING_PAYOUT rows whose `receiverId` IS
    //   the senior or the drop — and that is their share of income the company
    //   has already received. Refusing there would strand money that is owed.
    //   Dismissal stops future accrual; it forfeits nothing already earned.
    //
    //   And where does PAYING a salary fall? On neither side cleanly — saying so
    //   is the point. A PENDING salary row is a reminder, not a debit (see the
    //   next comment down: no funding source, no balance impact until
    //   `paySalary`), so one such row can mean two different things: a month the
    //   person really worked before being dismissed — earned, owed — or a month
    //   the cron minted AFTER the dismissal for work nobody did, which is the
    //   defect this task fixed. The row carries nothing that tells those apart.
    //   `paySalary` therefore refuses on the same barrier, and NOT as a deduction
    //   from the rule above: it is a deliberate stop-loss on an irreversible
    //   outward payment. Refusing costs nothing unrecoverable — the row stays
    //   PENDING and becomes payable the moment an ADMIN un-archives someone
    //   dismissed by mistake — while a wrong payment cannot be un-paid. The
    //   deeper question this exposes (the barrier reads the receiver's CURRENT
    //   state, not the period being paid for, so un-archiving makes every
    //   accumulated month payable at once) is with the owner as review-round-2
    //   MED-2, and is deliberately NOT settled in code here.
    //
    // Two corrections' worth of history, kept because it is cheaper than
    // repeating them. Round 2: this comment named `manualConfirmPayout` as the
    // precedent — it is not one, it never reads receiver archival. Round 3: the
    // replacement said "new accrual to a NAMED person → refuse", which reads
    // like an executable test and, applied literally, catches exactly the
    // `bookAdminObligations` rows above. The paths that do refuse are
    // createAdminIncome / declareUsdtProjectIncome / confirmPayout, and their
    // reason is adjacent rather than identical: a booking needs an ACTIVE ADMIN
    // as its party. So decide with the entitlement question above — do not
    // pattern-match against this list, and do not treat either sentence as a
    // predicate you can evaluate mechanically.
    assertSalaryReceiver(receiver)

    // task-salary-pay-flow: a manually-created salary is a NEUTRAL PENDING
    // reminder — it does NOT pick a funding source and is NOT a debit. The payer
    // and the actual payment currency are decided LATER, at pay time
    // (paySalary). senderId/fundingSource stay null until then; the currency is
    // the nominal of the reminder (default USD). No advisory lock / balance gate.
    const currency: 'USDT' | 'USD' | 'EUR' | 'UAH' = (data.currency ?? 'USD') as
      'USDT' | 'USD' | 'EUR' | 'UAH'

    // A SALARY transaction is one concrete salary part. Operators may record
    // several parts for the same employee/month; the AUTOMATIC monthly
    // component is the one that is idempotent, and `salary_month_initializations`
    // is what makes it so.
    //
    // SR-795-M-1 / owner decision D-3: claiming that marker is no longer the
    // cron's exclusive business. The first part recorded for a receiver/month
    // claims it, whoever records it — so when an operator enters the month's
    // salary by hand (a newly configured employee, or any month the cron has not
    // reached), the cron on the 1st and the Backfill button both see the month
    // as accounted for and skip it. Before this, both minted a SECOND payable
    // salary for the same person and month, with nothing in the UI or the API
    // mentioning the first one; manual QA measured it on a real stack.
    //
    // Claimed for EVERY receiver, not only the cron-eligible ones. Re-deriving
    // "is this receiver cron-eligible" here would be a third copy of the
    // predicate the gap resolver and the cron closure already share (the defect
    // CR-795-M-7 is about), and for a receiver the cron never visits — SENIOR,
    // DROP — the marker is simply a row nothing reads.
    //
    // Note what claiming does NOT do: a later DELETE of this part does not
    // release the marker, so the month stays accounted for and nobody is paid
    // for it until a replacement part is recorded. That is the same rule
    // already in force for an automatic row (see `createMonthlySalaries` and
    // the month-edit evidence query, both of which count soft-deleted rows on
    // purpose): deleting a salary is an audit event, not permission for cron to
    // resurrect it. Releasing on delete for MANUAL parts only would make the
    // two origins follow opposite rules on one table and reopen a narrower form
    // of the double payment this task fixes. Owner-ratified on PR #1102
    // (SPEC-L-1) rather than assumed — it is a money path, and the cost of
    // being wrong is a month nobody is paid for.
    //
    // The rule is "a delete is not a release", NOT "the marker is never
    // released": `admin-edit.service` DOES release it on a salary-month change,
    // and only when no remaining row still accounts for the old month
    // (`oldMonthEvidence`). That release is bookkeeping for a month that
    // genuinely no longer has a part — the opposite situation from a delete,
    // where the part's absence is itself the audit record.
    //
    // Both writes share ONE transaction: a claimed marker with no salary row
    // behind it would suppress the month's automatic accrual for nothing.
    let tx: typeof transactions.$inferSelect
    try {
      tx = await this.db.db.transaction(async (dbtx) => {
        // The receiver as checked above, held until the commit. PR 7b: a MANAGER's own rule goes
        // first, as it does before the transaction.
        const [locked] = await lockUserRowsFirst(dbtx, [[data.receiverId, 'share']])
        await assertManagerSalaryReceiver(dbtx, currentUser, data.receiverId, data.salaryMonth)
        assertSalaryReceiver(locked)
        await dbtx
          .insert(salaryMonthInitializations)
          .values({
            receiverId: data.receiverId,
            salaryMonth: data.salaryMonth,
            // Mirrors adminDeleteTransaction / createMonthlySalaries: under
            // impersonation the REAL operator is recorded, never the target.
            initializedBy: currentUser.impersonatorId ?? currentUser.id,
          })
          .onConflictDoNothing({
            target: [salaryMonthInitializations.receiverId, salaryMonthInitializations.salaryMonth],
          })
          .returning({ id: salaryMonthInitializations.id })

        // An already-claimed month is the normal multipart case (cron ran, or
        // this is the second part): nothing to do, the part is still recorded.
        // PR 5c, AC 1: the junior's manager snapshot for that salary month (none for HR). It never
        // decides a MANAGER's right to record the salary (owner 2026-12-20), only whose profit it is.
        const attribution = await resolveJuniorSalaryAttribution(
          dbtx,
          data.receiverId,
          data.salaryMonth,
        )
        const [created] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'SALARY' as const,
              status: 'PENDING' as const,
              amount: String(data.amount),
              currency,
              senderId: null,
              senderLabel: 'CheekyCheeseIT',
              receiverId: data.receiverId,
              salaryMonth: data.salaryMonth,
              salaryOrigin: 'MANUAL',
              salaryCreationIntent: creationIntent,
              idempotencyKey: data.idempotencyKey,
              notes: data.notes ?? null,
              fundingSource: null,
              txDate: dateDecision.txDate,
              createdBy: currentUser.id,
              ...attribution,
            }),
          )
          .returning()
        await recordBackdate(dbtx, created!.id, currentUser, dateDecision)
        return created!
      })
    } catch (err) {
      if (
        isLockedRefusal(err) ||
        uniqueViolationConstraint(err) === 'uq_transactions_salary_idempotency_key'
      ) {
        const committed = await this.db.db.query.transactions.findFirst({
          where: and(
            eq(transactions.type, 'SALARY'),
            eq(transactions.idempotencyKey, data.idempotencyKey),
          ),
        })
        if (committed) {
          assertManagerOwnReplay(currentUser, committed)
          // SR-795-L-2 — same reasoning as the pre-insert lookup above.
          assertSalaryReplayTargetLive(committed)
          assertSalaryCreationIntent(committed, creationIntent)
          return { id: committed.id }
        }
      }
      throw err
    }

    await this.lifecycle.afterTransactionCreated(tx.id, tx, currentUser)
    return { id: tx.id }
  }

  // ── Create ADMIN_TRANSFER ─────────────────────────────────────────────────

  async createAdminTransfer(
    data: {
      idempotencyKey: string
      senderId?: string | undefined
      receiverId: string
      amount: number
      currency?: string | undefined
      // task-receipts-backend (#8): receipt MANDATORY, currency-aware (default
      // USDT → explorer-only). Zod enforces at the boundary; re-checked below.
      receiptDocumentId?: string | null | undefined
      receiptExternalUrl?: string | null | undefined
      notes?: string | null | undefined
      txDate?: string | null | undefined
      backdateReason?: string | null | undefined
    },
    currentUser: SessionUser,
  ) {
    // ADMIN, or (PR 7b) a MANAGER handing cash over to an ADMIN. An ADMIN may also pay a MANAGER.
    assertCashWriterRole(currentUser)
    // PR 7b: a MANAGER names no one but himself as the sender (refused, not silently replaced).
    if (data.senderId !== undefined) assertManagerCashParty(currentUser, data.senderId)

    // BIZ-06: ADMIN callers ALWAYS send from themselves — they cannot debit a
    // partner by supplying senderId=partnerB.id. The supplied senderId is
    // ignored on purpose (the "ADMIN transfers from self" contract); the retired
    // recorder role's explicit-senderId booking was deleted, not folded.
    const effectiveSenderId = currentUser.id

    const receiver = await this.db.db.query.users.findFirst({
      where: eq(users.id, data.receiverId),
    })
    // PR 7b: a MANAGER hands cash to an ADMIN only (plan AC 7: a refusal of his role, 403). SO-2:
    // an unknown receiver is the same refusal, so the answer does not reveal whether an id exists.
    if (currentUser.role === 'MANAGER' && receiver?.role !== 'ADMIN') {
      throw apiError('FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN', HttpStatus.FORBIDDEN)
    }
    if (!receiver) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
    if (receiver.role !== 'ADMIN') {
      // SPEC-H-1: an ADMIN -> MANAGER transfer is PAID at once; any other receiver stays a 400.
      if (receiver.role !== 'MANAGER') {
        throw apiError('FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN', HttpStatus.BAD_REQUEST)
      }
    }
    // task-sender-receiver-invariant (backlog A-2): friendly 400 BEFORE the
    // DB CHECK (ck_transactions_sender_ne_receiver) would reject the insert
    // below with an opaque constraint-violation error. Shared with every
    // other write path via `selfPayError` — one rule, not five copies.
    // fix-round 2 (COPY-M-12): no third argument — the default coded message
    // (`SENDER_RECEIVER_SAME`, translated through `zodErrorBadRequest` below)
    // replaces the literal `'Cannot transfer to yourself'` this call used to
    // pass, so this refusal reads the SAME sentence in the SAME language as
    // every other self-pay check, instead of an untranslated English literal.
    const transferSelfPayErr = selfPayError(effectiveSenderId, receiver.id)
    if (transferSelfPayErr) throw zodErrorBadRequest(transferSelfPayErr)
    // task-archived-user-completeness (AC3). RECEIVER only — the asymmetry is
    // the whole point. In the HOLDING model an ADMIN_TRANSFER credits the
    // receiver (`received` in getSummary), i.e. it puts more company money into
    // that partner's hands. Doing that to a departed partner is a NEW
    // placement, not the settlement of anything. The SENDER side is the mirror
    // image and is deliberately left unguarded: an archived admin transferring
    // out is a departed partner handing back what they still hold, which is
    // exactly the settlement half this task must not break.
    //
    // Unreachable today for the same four reasons spelled out on the former dividend
    // path (removed in company-account removal S2) — an archived ADMIN cannot
    // be produced through the API. Kept as a lock on a door that does not
    // exist yet, not as dead code.
    //
    // Read the former dividend path's comment (git history) before relaxing this one: an ADMIN
    // partner has NO `pending_obligations` row (that table's only writer
    // stamps a senior or a drop, never an admin), so their accumulated share
    // exists solely as a derived HOLDING balance. With this guard the archived
    // RECEIVER side is closed on every admin-crediting path at once — fine
    // while archived admins cannot exist, and a thing a "deactivate partner"
    // feature has to solve with a settlement path rather than by deleting
    // these lines.
    if (receiver.archivedAt) {
      throw apiError('FINANCE_TRANSFER_RECEIVER_ARCHIVED', HttpStatus.BAD_REQUEST)
    }

    // task-receipts-backend (#8): mandatory receipt, currency-aware (default
    // USDT → explorer-only). Defense-in-depth over Zod; validate the doc binding
    // for a non-USDT file receipt.
    const transferCurrency = data.currency ?? 'USDT'
    const receiptErr = receiptMandatoryError(
      { receiptDocumentId: data.receiptDocumentId, receiptExternalUrl: data.receiptExternalUrl },
      transferCurrency,
    )
    if (receiptErr) throw zodErrorBadRequest(receiptErr)
    txHashOrRefuse(data.receiptExternalUrl)
    if (data.receiptDocumentId) {
      await assertReceiptDocumentBindable(this.db.db, data.receiptDocumentId, currentUser)
    }
    const dateDecision = resolveCashWriteTxDate(currentUser, data)
    const { txDate } = dateDecision
    // SO-1: a MANAGER handover dated in a legacy period is refused before the insert.
    assertManagerPeriodOpen(currentUser, kyivPeriodMonth(txDate))

    // Last before the write: a replay skips none of the checks above.
    const findReplay = () =>
      findTransactionCreateReplay(this.db.db, 'ADMIN_TRANSFER', data.idempotencyKey, currentUser, {
        amount: data.amount,
        currency: transferCurrency as 'USDT' | 'USD' | 'EUR' | 'UAH',
        receiverId: data.receiverId,
        notes: data.notes ?? null,
        receiptDocumentId: data.receiptDocumentId ?? null,
        receiptExternalUrl: data.receiptExternalUrl ?? null,
        txDate: data.txDate,
      })
    const replay = await findReplay()
    if (replay) return { id: replay.id }

    let tx: typeof transactions.$inferSelect | undefined
    try {
      ;[tx] = await this.db.db.transaction(async (dbtx) => {
        // The receiver as checked above, held until the commit: an ADMIN's row is PAID at once.
        const [locked] = await lockUserRowsFirst(dbtx, [[receiver.id, 'share']])
        if (locked?.role !== receiver.role) {
          throw apiError('FINANCE_TRANSFER_RECIPIENT_MUST_BE_ADMIN', HttpStatus.BAD_REQUEST)
        }
        if (locked.archivedAt) {
          throw apiError('FINANCE_TRANSFER_RECEIVER_ARCHIVED', HttpStatus.BAD_REQUEST)
        }
        const rows = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'ADMIN_TRANSFER',
              idempotencyKey: data.idempotencyKey,
              // PR 7b, AC 8: a MANAGER handover moves nothing until the receiving ADMIN confirms it.
              status: currentUser.role === 'MANAGER' ? 'PENDING' : 'PAID',
              amount: String(data.amount),
              currency: transferCurrency as 'USDT' | 'USD' | 'EUR' | 'UAH',
              senderId: effectiveSenderId,
              receiverId: data.receiverId,
              receiptDocumentId: data.receiptDocumentId ?? null,
              receiptExternalUrl: data.receiptExternalUrl ?? null,
              notes: data.notes ?? null,
              txDate,
              createdBy: currentUser.id,
            }),
          )
          .returning()
        await assertReceiptDocumentLive(dbtx, data.receiptDocumentId)
        await recordBackdate(dbtx, rows[0]!.id, currentUser, dateDecision)
        return rows
      })
    } catch (err) {
      const constraint = uniqueViolationConstraint(err)
      if (
        isLockedRefusal(err) ||
        constraint === 'uq_transactions_admin_transfer_idempotency_key' ||
        constraint === 'uq_transactions_receipt_document_id'
      ) {
        const winner = await findReplay()
        if (winner) return { id: winner.id }
      }
      if (constraint === 'uq_transactions_receipt_document_id') throw receiptAlreadyBound()
      throw err
    }

    await this.lifecycle.afterTransactionCreated(tx!.id, tx!, currentUser)
    return { id: tx!.id }
  }

  // ── Create MANAGER_PAYOUT ─────────────────────────────────────────────────

  /**
   * Manager-role plan PR 7b part 3 (AC 7): an ADMIN pays a MANAGER his share. ADMIN only, in the
   * service body as well as on the route. The recipient row is locked `FOR SHARE` for the check
   * and the insert, so a concurrent archive or role change of that manager commits before or
   * after this booking, never between the check and the row (`## Concurrency design` of the PR).
   * Backlog 529: the key replays the first row. The partial unique index
   * `uq_transactions_manager_payout_idempotency_key` holds it; the read before the write is the fast path.
   */
  async createManagerPayout(
    data: {
      idempotencyKey: string
      receiverId: string
      amount: number
      currency?: string | undefined
      receiptDocumentId?: string | null | undefined
      receiptExternalUrl?: string | null | undefined
      notes?: string | null | undefined
      txDate?: string | null | undefined
      backdateReason?: string | null | undefined
    },
    currentUser: SessionUser,
  ): Promise<{ id: string }> {
    if (currentUser.role !== 'ADMIN') throw new ForbiddenException()
    const currency = data.currency ?? 'USDT'
    const receiptErr = receiptMandatoryError(
      { receiptDocumentId: data.receiptDocumentId, receiptExternalUrl: data.receiptExternalUrl },
      currency,
    )
    if (receiptErr) throw zodErrorBadRequest(receiptErr)
    txHashOrRefuse(data.receiptExternalUrl)
    const dateDecision = resolveCashWriteTxDate(currentUser, data)
    const { txDate } = dateDecision
    // `in hand` starts in December 2026: a payout dated earlier would land in the legacy HOLDING.
    if (kyivPeriodMonth(txDate) <= LEGACY_LAST_PERIOD_MONTH) {
      throw apiError('FINANCE_MANAGER_PAYOUT_LEGACY_PERIOD', HttpStatus.BAD_REQUEST)
    }
    if (data.receiptDocumentId) {
      await assertReceiptDocumentBindable(this.db.db, data.receiptDocumentId, currentUser)
    }

    // Last before the write: a replay skips none of the checks above.
    const findReplay = () =>
      findTransactionCreateReplay(this.db.db, 'MANAGER_PAYOUT', data.idempotencyKey, currentUser, {
        amount: data.amount,
        currency: currency as 'USDT' | 'USD' | 'EUR' | 'UAH',
        receiverId: data.receiverId,
        notes: data.notes ?? null,
        receiptDocumentId: data.receiptDocumentId ?? null,
        receiptExternalUrl: data.receiptExternalUrl ?? null,
        txDate: data.txDate,
      })
    const replay = await findReplay()
    if (replay) return { id: replay.id }

    let tx: typeof transactions.$inferSelect
    try {
      tx = await this.db.db.transaction(async (dbtx) => {
        const [receiver] = await dbtx
          .select({ role: users.role, archivedAt: users.archivedAt })
          .from(users)
          .where(eq(users.id, data.receiverId))
          .for('share')
        if (!receiver) throw apiError('USER_NOT_FOUND', HttpStatus.NOT_FOUND)
        if (receiver.role !== 'MANAGER') {
          throw apiError('FINANCE_MANAGER_PAYOUT_RECIPIENT_NOT_MANAGER', HttpStatus.BAD_REQUEST)
        }
        if (receiver.archivedAt) {
          throw apiError('FINANCE_TRANSFER_RECEIVER_ARCHIVED', HttpStatus.BAD_REQUEST)
        }
        const [row] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'MANAGER_PAYOUT',
              idempotencyKey: data.idempotencyKey,
              status: 'PAID',
              amount: String(data.amount),
              currency: currency as 'USDT' | 'USD' | 'EUR' | 'UAH',
              senderId: currentUser.id,
              receiverId: data.receiverId,
              receiptDocumentId: data.receiptDocumentId ?? null,
              receiptExternalUrl: data.receiptExternalUrl ?? null,
              notes: data.notes ?? null,
              txDate,
              createdBy: currentUser.id,
            }),
          )
          .returning()
        await assertReceiptDocumentLive(dbtx, data.receiptDocumentId)
        await recordBackdate(dbtx, row!.id, currentUser, dateDecision)
        return row!
      })
    } catch (err) {
      const constraint = uniqueViolationConstraint(err)
      if (
        isLockedRefusal(err) ||
        constraint === 'uq_transactions_manager_payout_idempotency_key' ||
        constraint === 'uq_transactions_receipt_document_id'
      ) {
        const winner = await findReplay()
        if (winner) return { id: winner.id }
      }
      if (constraint === 'uq_transactions_receipt_document_id') throw receiptAlreadyBound()
      throw err
    }

    await this.lifecycle.afterTransactionCreated(tx.id, tx, currentUser)
    return { id: tx.id }
  }

  /**
   * PR 7b, AC 8: the receiving ADMIN confirms a MANAGER handover (PENDING → PAID). One
   * conditional UPDATE is the whole check: a row that is not a pending handover to this ADMIN,
   * or is gone, answers the same 409 — no existence oracle, and a second confirm cannot double it.
   */
  async confirmHandover(id: string, currentUser: SessionUser): Promise<void> {
    if (currentUser.role !== 'ADMIN') throw new ForbiddenException()
    const actorId = currentUser.impersonatorId ?? currentUser.id
    const now = new Date()
    await this.db.db.transaction(async (dbtx) => {
      const [row] = await dbtx
        .update(transactions)
        .set({ status: 'PAID', validatedBy: actorId, validatedAt: now, updatedAt: now })
        .where(
          and(
            eq(transactions.id, id),
            eq(transactions.type, 'ADMIN_TRANSFER'),
            eq(transactions.status, 'PENDING'),
            eq(transactions.receiverId, currentUser.id),
            isNull(transactions.deletedAt),
          ),
        )
        .returning({ amount: transactions.amount, currency: transactions.currency })
      if (!row) throw apiError('FINANCE_HANDOVER_NOT_PENDING', HttpStatus.CONFLICT)
      await dbtx.insert(transactionAuditLog).values({
        actorId,
        targetId: id,
        action: 'CONFIRM_HANDOVER',
        metadata: { type: 'ADMIN_TRANSFER', amount: row.amount, currency: row.currency },
      })
    })
  }
}
