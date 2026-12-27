import { HttpException, HttpStatus, Injectable, Optional } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { receiptMandatoryError } from '@crm/shared'
import { apiError } from '../common/api-error'
import { lockUserRowsFirst } from '../common/lock-order'
import { zodErrorBadRequest } from '../common/zod-error-exception'
import { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import {
  isUniqueViolation,
  uniqueViolationConstraint,
  withDeadlockRetry,
} from '../database/pg-errors'
import { projects, transactionAuditLog, transactions, users } from '../database/schema'
import { assertProjectActive } from '../projects/project-status.util'
import { incomeManagerSnapshot } from './cash-manager-snapshot.util'
import { OnChainClaimService, type ReclaimRecord } from './onchain-claim.service'
import { consumeTxHash, findConsumedTxHash, txHashOrRefuse } from './onchain-tx'
import {
  assertCashWriterRole,
  assertManagerCashScope,
  assertManagerProjectInScope,
  assertManagerProjectLive,
} from './manager-cash-write.policy'
import { bookAdminObligations } from './admin-obligations.util'
import { resolveDropShare } from './drop-share-resolver'
import { assertShareSumWithin100 } from './drop-distribution.util'
import {
  assertReceiptDocumentBindable,
  assertReceiptDocumentLive,
  receiptAlreadyBound,
} from './receipt.util'
import { resolveSeniorShareSnapshot } from './senior-share-snapshot.util'
import { backdateAuditRow } from './transaction-date-audit.util'
import { findTransactionCreateReplay } from './transaction-create-replay'
import { resolveTransactionDateWithPolicy } from './transaction-date-policy'
import { TransactionLifecycleService } from './transaction-lifecycle.service'
import { kyivPeriodMonth, periodMonthAtInsert, withPeriodMonth } from './period-month.util'
import { resolveManagerShareSnapshot } from './manager-share-snapshot.util'
import {
  NO_DROP_CUT,
  NO_SENIOR_CUT,
  owesSeniorCut,
  shareSnapshotColumns,
} from './income-share-snapshot.util'

/**
 * The ADMIN-named income receiver rule (both income routes): any active ADMIN, or the
 * project's own active MANAGER (owner 2026-12-10 — the cash lands in his hands, so his holding
 * rises; the row's manager-share snapshot is unaffected). Any other MANAGER gets
 * FINANCE_INCOME_RECEIVER_NOT_ALLOWED; every other refusal keeps the historical
 * FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN.
 *
 * D-INCOME: a MANAGER actor (both routes; naming himself takes the self path, never this rule) may
 * name only an active partner — an ADMIN not archived and not demoted (`admin_until IS NULL`,
 * the `allowedCashPartySql` rule); anyone else, or an unknown user, is 403
 * FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED.
 */
function namedIncomeReceiver(
  receiver:
    { id: string; role: string; archivedAt: Date | null; adminUntil: string | null } | undefined,
  projectManagerId: string | null,
  actorRole: SessionUser['role'],
): string {
  if (actorRole === 'MANAGER') {
    if (receiver?.role === 'ADMIN' && !receiver.archivedAt && !receiver.adminUntil) {
      return receiver.id
    }
    throw apiError('FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED', HttpStatus.FORBIDDEN)
  }
  if (receiver?.role === 'ADMIN' && !receiver.archivedAt) return receiver.id
  if (receiver?.role === 'MANAGER') {
    if (!receiver.archivedAt && receiver.id === projectManagerId) return receiver.id
    throw apiError('FINANCE_INCOME_RECEIVER_NOT_ALLOWED', HttpStatus.BAD_REQUEST)
  }
  throw apiError('FINANCE_INCOME_RECEIVER_MUST_BE_ACTIVE_ADMIN', HttpStatus.BAD_REQUEST)
}

const isShareSumRefusal = (err: unknown): boolean =>
  err instanceof HttpException &&
  (err.getResponse() as { code?: unknown }).code === 'FINANCE_SHARES_SUM_EXCEEDS_100'

/**
 * Admin income recording: the ADMIN_INCOME write paths (`createAdminIncome` for
 * FOP/GIG projects, `declareUsdtProjectIncome` for USDT-payment projects) with
 * their RBAC gates, idempotency and company-obligation booking. Depends on the
 * database and the transaction lifecycle; never on TransactionsService. Both methods return the
 * created (or replayed) row id; the facade performs the viewer-scoped read-back.
 */
@Injectable()
export class AdminIncomeService {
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

  /** OD-HASH (owner decision 2026-12-17): EVERY admin income spends the on-chain transfer its
   * receipt cites, so one transfer can never back an income AND a payout (or two incomes). Runs
   * on the insert's own transaction right after the insert: the partial unique index on the
   * active claims, not the fast-fail pre-check, is what decides a race. A null hash (no
   * receipt link, or a link that is not a transfer) claims nothing. Returns what the caller
   * logs after the commit (`logReclaimAfterRelease`). */
  private async claimIncomeTxHash(
    dbtx: DrizzleTx,
    path: 'createAdminIncome' | 'declareUsdtProjectIncome',
    txHash: string | null,
    referenceId: string,
    currentUser: SessionUser,
  ): Promise<ReclaimRecord | null> {
    if (!txHash) return null
    const claim = await consumeTxHash(dbtx, {
      txHash,
      purpose: 'ADMIN_INCOME',
      referenceId,
      consumedByUserId: currentUser.id,
    })
    if (!claim.reclaimedAfterRelease) return null
    return this.onChainClaim.recordReclaimAfterRelease(dbtx, {
      path,
      txHash,
      referenceId,
      actorId: currentUser.impersonatorId ?? currentUser.id,
    })
  }

  /** Fast-fail, outside the transaction: a transfer another row already spent answers 400
   * before any write. Advisory only — `claimIncomeTxHash` is the authoritative guard. */
  private async assertIncomeTxHashUnspent(
    txHash: string | null,
    currentUser: SessionUser,
  ): Promise<void> {
    if (txHash && (await findConsumedTxHash(this.db.db, txHash))) {
      throw await this.onChainClaim.consumedRefusal(txHash, currentUser)
    }
  }

  /** PR 7b: a MANAGER writes an income only on a live project whose snapshot (stamped by this
   * insert, read on its own transaction) is his, in the new period. ADMIN: no-op. */
  private async assertManagerIncomeScope(
    dbtx: DrizzleTx,
    currentUser: SessionUser,
    projectId: string,
    managerShare: { managerId: string | null },
    txDate: Date,
  ): Promise<void> {
    if (currentUser.role !== 'MANAGER') return
    await assertManagerProjectLive(dbtx, projectId)
    assertManagerCashScope(currentUser, [
      { managerId: managerShare.managerId, periodMonth: kyivPeriodMonth(txDate) },
    ])
  }

  /**
   * The pre-transaction fast 400 for an ADMIN-named receiver: the same rule as the locked
   * re-check (`resolveNamedIncomeReceiver`), on unlocked reads, so a refused receiver opens no
   * transaction. Returns the receiver id the insert books.
   */
  private async checkNamedIncomeReceiver(
    receiverId: string,
    projectManagerId: string | null,
    actorRole: SessionUser['role'],
  ): Promise<string> {
    const receiver = await this.db.db.query.users.findFirst({
      where: eq(users.id, receiverId),
    })
    return namedIncomeReceiver(receiver, projectManagerId, actorRole)
  }

  /**
   * #1622 Concurrency design: the binding receiver check, run by `lockIncomeRows` inside the insert's own
   * transaction, before `resolveManagerShareSnapshot`. Lock order: the named receiver's `users`
   * row `FOR SHARE`, then the income's `projects` row `FOR SHARE` (users before projects, as the
   * other MANAGER write paths order them). Until commit, neither the receiver's role / archive
   * nor the project's `managerId` / `status` can change, so a MANAGER receiver is booked only while he is
   * the project's active manager, and the share snapshot reads the same locked project row.
   */
  private async resolveNamedIncomeReceiver(
    dbtx: DrizzleTx,
    receiverId: string,
    projectId: string,
    actorRole: SessionUser['role'],
  ): Promise<string> {
    const [receiver] = await dbtx
      .select({
        id: users.id,
        role: users.role,
        archivedAt: users.archivedAt,
        adminUntil: users.adminUntil,
      })
      .from(users)
      .where(eq(users.id, receiverId))
      .for('share')
    // SR-L-1: the pre-transaction status guard read the project unlocked; re-run the same
    // guard (same codes) on the locked row, before the receiver rule, as the pre-check orders them.
    const project = assertProjectActive(
      (
        await dbtx
          .select({ managerId: projects.managerId, status: projects.status })
          .from(projects)
          .where(eq(projects.id, projectId))
          .for('share')
      )[0],
    )
    return namedIncomeReceiver(receiver, project.managerId, actorRole)
  }

  /**
   * First statement of the insert's transaction: every `users` row the income references `FOR SHARE`,
   * in one ascending id order, then the project (`lock-order.ts`; a person's archive takes them in the
   * same order). The checks made before the transaction run again on the locked rows: the named
   * receiver's rule, and `assertProjectActive` with or without one. A MANAGER who receives the money
   * himself is among the locked people, so `assertManagerIncomeScope` reads his state under the lock.
   */
  private async lockIncomeRows(
    dbtx: DrizzleTx,
    project: Pick<typeof projects.$inferSelect, 'id' | 'seniorId' | 'dropId' | 'managerId'>,
    receiverId: string,
    namedReceiverId: string | null,
    currentUser: SessionUser,
  ): Promise<void> {
    const people = [
      receiverId,
      currentUser.id,
      currentUser.impersonatorId,
      project.seniorId,
      project.dropId,
      project.managerId,
    ]
    await lockUserRowsFirst(
      dbtx,
      people.flatMap((id) => (id ? [[id, 'share'] as const] : [])),
    )
    if (namedReceiverId) {
      await this.resolveNamedIncomeReceiver(dbtx, namedReceiverId, project.id, currentUser.role)
      return
    }
    const [locked] = await dbtx
      .select({ status: projects.status })
      .from(projects)
      .where(eq(projects.id, project.id))
      .for('share')
    assertProjectActive(locked)
  }

  async createAdminIncome(
    data: {
      idempotencyKey: string
      projectId: string
      amount: number
      currency: string
      receiptDocumentId?: string | null | undefined
      receiptExternalUrl?: string | null | undefined
      notes?: string | null | undefined
      txDate?: string | null | undefined
      // SR-809-H-1 / D-2: travels with txDate. Consumed only when an
      // ADMIN dates this row beyond the 31-day window, and then
      // written to the audit log next to the row it justifies.
      backdateReason?: string | null | undefined
      // task-admin-income-unified: REPLACES the old `fundingSource` toggle.
      // Same contract as `declareUsdtProjectIncome`'s `receiverId` — an active
      // ADMIN's uuid credits THAT admin personally (company-account removal S2: the
      // shared-pool sentinel is gone). Absent → legacy default (see below).
      receiverId?: string | undefined
    },
    currentUser: SessionUser,
  ) {
    // ADMIN, or (PR 7b) a MANAGER on his own snapshot; the project must be the caller's own
    // (seniorId === self).
    assertCashWriterRole(currentUser)
    // D-INCOME: a MANAGER names himself or an active ADMIN; that rule runs with the named-receiver
    // check below (pre-check, then under lock).
    // SO-2: an unknown project answers a MANAGER the same 403 as another manager's.
    await assertManagerProjectInScope(this.db.db, currentUser, data.projectId)

    // task-project-draft-status (Д2): fused fetch+status guard — a DRAFT or
    // REJECTED project must never accrue income. See project-status.util.ts's
    // own doc for why this is one call, not a fetch followed by a separate
    // check.
    const project = assertProjectActive(
      // Stryker disable next-line ObjectLiteral: the `where` SHAPE is unobservable
      // from this file's mocked unit specs — they stub `query.projects.findFirst`
      // to return a canned row regardless of what `where` it is called with (same
      // structural limit `income-compliance.unit.spec.ts` documents for
      // `transactions.findMany`). A gutted `{}` here would fetch an ARBITRARY
      // project instead of `data.projectId`'s — caught by this entry point's own
      // RBAC/ownership integration spec (multiple seeded projects, asserts on the
      // SPECIFIC one), not observable from a mocked unit double.
      await this.db.db.query.projects.findFirst({
        where: eq(projects.id, data.projectId),
      }),
    )

    if (project.seniorId !== currentUser.id) {
      throw apiError('FINANCE_INCOME_OWN_PROJECTS_ONLY', HttpStatus.FORBIDDEN)
    }
    const projectOwnerId = currentUser.id

    // task-admin-income-unified (§2, owner decision 2026-08-12). WHO gets
    // credited is a SEPARATE choice from project eligibility above. Company-account removal S2:
    // every admin income credits a person, so funding_source is always NULL.
    const fundingSource = null
    let receiverId: string
    // #1622: set only for an ADMIN-named receiver, re-checked under lock in the transaction.
    let namedReceiverId: string | null = null
    if (
      data.receiverId === undefined ||
      (currentUser.role === 'MANAGER' && data.receiverId.toLowerCase() === currentUser.id)
    ) {
      // Legacy default — unchanged behaviour: credit the project's owner. A MANAGER naming
      // himself lands here too: he is the project's owner. An ADMIN naming himself does not: the
      // named path locks his row and the project and re-runs the receiver rule (CR-H-1).
      receiverId = projectOwnerId
    } else {
      // A specific admin, or this project's own manager (owner 2026-12-10). A MANAGER actor:
      // an active ADMIN only (D-INCOME).
      receiverId = await this.checkNamedIncomeReceiver(
        data.receiverId,
        project.managerId,
        currentUser.role,
      )
      namedReceiverId = receiverId
    }

    // task-admin-income-unified (was task-admin-income-payment-type-guard —
    // the owner rewrote the task 2026-08-12 mid-implementation from "add a
    // check" to "remove the choice that needed checking": the web dialog no
    // longer offers a separate USDT form the caller could pick wrong, it
    // decides `createAdminIncome` vs `declareUsdtProjectIncome` itself from
    // `project.paymentType`). This throw is what remains of the original
    // fix — AC4's invariant, now enforced as defense-in-depth: the UI cannot
    // reach this branch for a USDT project (it always routes to
    // `declareUsdtProjectIncome` instead), but nothing stops a direct API
    // call from trying, and a USDT-payment project books obligations to its
    // senior/drop ONLY through `declareUsdtProjectIncome`
    // (`bookAdminObligations` runs inside THAT transaction; this path never
    // calls it) — that gap is exactly what happened in prod (GamingTec,
    // 4708.69 USDT, no drop share). Gated on `project.paymentType`, not on
    // `data.currency`/`receiverId` — only a project whose OWN payment type is
    // USDT is rejected.
    if (project.paymentType === 'USDT') {
      throw apiError('FINANCE_USDT_PROJECT_WRONG_INCOME_ROUTE', HttpStatus.BAD_REQUEST)
    }
    // Manager-role plan PR 5b (AC 3): this path books no drop cut, so on a project with a
    // drop it refuses — the drop declares the income (createDropIncome) and the drop's
    // share is booked from it. Refused for every period, not only the new one: a backdated
    // income without the drop's share is the same gap.
    if (project.dropId) {
      throw apiError('FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN', HttpStatus.BAD_REQUEST)
    }

    // task-receipts-backend (review round 1, MED-2): defense-in-depth mandatory-
    // receipt re-check on the service, not only in Zod at the controller
    // boundary, keyed on the supplied currency (USDT → explorer-only; else file/url).
    const adminIncomeReceiptErr = receiptMandatoryError(
      { receiptDocumentId: data.receiptDocumentId, receiptExternalUrl: data.receiptExternalUrl },
      data.currency,
    )
    if (adminIncomeReceiptErr) throw zodErrorBadRequest(adminIncomeReceiptErr)

    // HIGH-1: validate receipt ownership + category before writing FK
    if (data.receiptDocumentId) {
      await assertReceiptDocumentBindable(this.db.db, data.receiptDocumentId, currentUser)
    }

    const currency = data.currency as 'USDT' | 'USD' | 'EUR' | 'UAH'

    // OD-HASH (owner decision 2026-12-17): both writers RECORD the hash on the row and CLAIM it
    // in the registry, personal income included — a transfer backs exactly one record.
    const onChainTxHash = txHashOrRefuse(data.receiptExternalUrl)

    // SR-809-H-1 / owner decision D-2: ONE server-side policy decides whether
    // this business date is allowed at all, BEFORE a transaction is opened —
    // EXECUTED, because an income records money already received, so it may be
    // backdated inside the window but never dated into the future. An
    // ADMIN may exceed the window only with a reason, which comes
    // back here and is written to the audit log alongside the row.
    const dateDecision = resolveTransactionDateWithPolicy(data.txDate, {
      role: currentUser.role,
      flow: 'EXECUTED',
      backdateReason: data.backdateReason,
    })

    // Last before the write: a replay skips none of the checks above.
    const findReplay = () =>
      findTransactionCreateReplay(this.db.db, 'ADMIN_INCOME', data.idempotencyKey, currentUser, {
        amount: data.amount,
        currency,
        projectId: data.projectId,
        receiverId,
        fundingSource,
        notes: data.notes ?? null,
        receiptDocumentId: data.receiptDocumentId ?? null,
        receiptExternalUrl: data.receiptExternalUrl ?? null,
        txDate: data.txDate,
      })
    const replay = await findReplay()
    if (replay) return { id: replay.id }
    try {
      await this.assertIncomeTxHashUnspent(onChainTxHash, currentUser)
    } catch (err) {
      // A concurrent request with this key may have committed (and claimed) since the lookup
      // above: it is a replay, not a spent transfer.
      const winner = await findReplay()
      if (winner) return { id: winner.id }
      throw err
    }

    let tx: typeof transactions.$inferSelect
    let reclaimed: ReclaimRecord | null = null
    try {
      const book = async (dbtx: DrizzleTx) => {
        await this.lockIncomeRows(dbtx, project, receiverId, namedReceiverId, currentUser)
        // Manager-role plan PR 5a (AC 2): resolved on the insert's own transaction (#1578).
        const managerShare = await resolveManagerShareSnapshot(dbtx, project.id)
        await this.assertManagerIncomeScope(
          dbtx,
          currentUser,
          project.id,
          managerShare,
          dateDecision.txDate,
        )
        // PR 5b (AC 1): the project's senior is the calling ADMIN and it has no drop (refused
        // above), so the company books no cut: both snapshots are 0 from the new period on.
        const shareSnapshots = await shareSnapshotColumns(
          kyivPeriodMonth(dateDecision.txDate),
          {},
          async () => ({ senior: NO_SENIOR_CUT, drop: NO_DROP_CUT }),
        )
        const [inserted] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'ADMIN_INCOME',
              idempotencyKey: data.idempotencyKey,
              status: 'PAID',
              amount: String(data.amount),
              currency,
              senderId: null,
              senderLabel: project.companyName,
              receiverId,
              projectId: data.projectId,
              ...shareSnapshots,
              ...managerShare,
              receiptDocumentId: data.receiptDocumentId ?? null,
              receiptExternalUrl: data.receiptExternalUrl ?? null,
              txHash: onChainTxHash,
              notes: data.notes ?? null,
              fundingSource,
              txDate: dateDecision.txDate,
              createdBy: currentUser.id,
            }),
          )
          .returning()
        await assertReceiptDocumentLive(dbtx, data.receiptDocumentId)
        reclaimed = await this.claimIncomeTxHash(
          dbtx,
          'createAdminIncome',
          onChainTxHash,
          inserted!.id,
          currentUser,
        )

        // SR-809-L-3 / D-2: the justification for an out-of-window backdate is
        // written in the SAME transaction as the row it describes, so the two
        // cannot come apart. Non-null only when the policy actually consumed a
        // reason — an ordinary in-window date writes nothing.
        if (dateDecision.backdateReason) {
          await dbtx.insert(transactionAuditLog).values(
            backdateAuditRow({
              targetId: inserted!.id,
              actor: currentUser,
              txDate: dateDecision.txDate,
              backdateReason: dateDecision.backdateReason,
            }),
          )
        }

        return inserted!
      }
      // `book` locks the people before the project, as their archives do. The retry covers a manager
      // assigned since the project was read above: a foreign key locks them after the project.
      tx = await withDeadlockRetry(() => this.db.db.transaction(book))
    } catch (err) {
      const constraint = uniqueViolationConstraint(err)
      if (
        constraint === 'uq_transactions_admin_income_idempotency_key' ||
        constraint === 'uq_transactions_receipt_document_id'
      ) {
        const winner = await findReplay()
        if (winner) return { id: winner.id }
      }
      if (constraint === 'uq_transactions_receipt_document_id') throw receiptAlreadyBound()
      // Every other unique violation answers as a consumed hash, as before Task 1.1: for
      // `uq_consumed_tx_hashes_active_tx_hash` (a race on the claim above) that is the fact.
      if (isUniqueViolation(err)) {
        throw await this.onChainClaim.consumedRefusal(onChainTxHash, currentUser)
      }
      throw err
    }

    this.onChainClaim.logReclaimAfterRelease(reclaimed)
    await this.lifecycle.afterTransactionCreated(tx.id, tx, currentUser)
    return { id: tx.id }
  }

  /**
   * The project's senior and drop with the cuts the company owes them from a USDT income, read on `db`;
   * 400 when the two shares pass 100. `seniorCut` is null when it owes none: an ADMIN senior, or a
   * manager-owned project (PR 5b, owner decision 2026-12-03).
   */
  private async readIncomeCuts(
    db: DatabaseService['db'] | DrizzleTx,
    project: typeof projects.$inferSelect,
  ) {
    const senior = project.seniorId
      ? await db.query.users.findFirst({ where: eq(users.id, project.seniorId) })
      : null
    const drop = project.dropId
      ? await db.query.users.findFirst({ where: eq(users.id, project.dropId) })
      : null
    const seniorCut =
      senior && owesSeniorCut(project, senior)
        ? await resolveSeniorShareSnapshot(
            db,
            { seniorSharePercentOverride: project.seniorSharePercentOverride },
            { id: senior.id, seniorSharePercent: senior.seniorSharePercent },
          )
        : null
    const dropSnapshot = drop
      ? resolveDropShare(
          { dropSharePercentOverride: project.dropSharePercentOverride },
          { dropSharePercent: drop.dropSharePercent },
        )
      : null
    assertShareSumWithin100(seniorCut?.value ?? 0, dropSnapshot?.value ?? 0)
    return { senior, seniorCut, drop, dropSnapshot }
  }

  /**
   * task-drop-share-override-and-receiver (D3). An ADMIN declares USDT project
   * income on a USDT-payment project. The gross amount lands on the chosen
   * receiver (a person's personal balance; company-account removal S2: no shared pool); the
   * company then books obligations to the project's senior (unless the senior is
   * an ADMIN) and drop (if bound). The income row itself is an ADMIN_INCOME
   * (adopt-before-extend — identical money semantics), created immediately PAID.
   *
   * Income row + both obligation blocks commit in ONE db.transaction so an
   * income can never exist without its obligations (anti-BIZ-02).
   *
   * RBAC: ADMIN, or (PR 7b) a MANAGER on his own snapshot, receiving the money himself or naming
   * an active partner (D-INCOME fix round 1). Enforced by the controller @Roles, re-checked here.
   */
  async declareUsdtProjectIncome(
    data: {
      projectId: string
      amount: number
      receiverId: string
      // Security-review PR #367 (MED-1): client-generated UUID, REQUIRED (Zod
      // enforces it in createUsdtIncomeSchema). Mirrors the dividend BIZ-19
      // (MED-2) idempotency contract 1:1 — see the early-SELECT / 23505 catch
      // below and uq_transactions_admin_income_idempotency_key.
      idempotencyKey: string
      // task-receipts-backend (#4): receipt is MANDATORY and (USDT income)
      // explorer-only. Zod enforces this at the controller; re-checked below for
      // defense-in-depth.
      receiptDocumentId?: string | null | undefined
      receiptExternalUrl?: string | null | undefined
      notes?: string | null | undefined
      txDate?: string | null | undefined
      // SR-809-H-1 / D-2: travels with txDate. Consumed only when an
      // ADMIN dates this row beyond the 31-day window, and then
      // written to the audit log next to the row it justifies.
      backdateReason?: string | null | undefined
    },
    currentUser: SessionUser,
  ) {
    // ADMIN, or (PR 7b) a MANAGER on his own snapshot. Owner decision 2026-12-15 (D2 override):
    // the #1639 self-pin is gone; a MANAGER receives himself or names an active partner, checked
    // with the named receiver below (pre-check, then under lock).
    assertCashWriterRole(currentUser)

    // PR #367 (MED-1): a double-submit or a network retry carries the SAME key: return the
    // existing row, book nothing again. Both income routes share the key and the replay rules
    // (backlog 530/531), so a retry that lands here after the project turned USDT is compared with
    // the row the other route wrote. Plain SELECT: the race where two submits both miss it is
    // caught by the partial unique index (23505) at the tail of this method.
    const findReplay = () =>
      findTransactionCreateReplay(this.db.db, 'ADMIN_INCOME', data.idempotencyKey, currentUser, {
        amount: data.amount,
        currency: 'USDT',
        projectId: data.projectId,
        receiverId: data.receiverId,
        fundingSource: null,
        notes: data.notes ?? null,
        receiptDocumentId: data.receiptDocumentId ?? null,
        receiptExternalUrl: data.receiptExternalUrl ?? null,
        txDate: data.txDate,
      })
    const replay = await findReplay()
    if (replay) return { id: replay.id }
    // SO-2: an unknown or another manager's project (a non-USDT one included) answers a MANAGER
    // the scope 403, before the receipt / project-status / payment-type answers below.
    await assertManagerProjectInScope(this.db.db, currentUser, data.projectId)

    // task-receipts-backend (#4) defense-in-depth: re-validate the mandatory
    // receipt (USDT → explorer-only) on the service, not only in Zod. Runs AFTER
    // the idempotency short-circuit so a genuine retry still returns the existing
    // row; a NEW declaration must carry a valid explorer link. A file receipt is
    // rejected for USDT before it can be bound.
    const receiptErr = receiptMandatoryError(
      { receiptDocumentId: data.receiptDocumentId, receiptExternalUrl: data.receiptExternalUrl },
      'USDT',
    )
    if (receiptErr) throw zodErrorBadRequest(receiptErr)

    // task-project-draft-status (Д2): fused fetch+status guard.
    const project = assertProjectActive(
      // Stryker disable next-line ObjectLiteral: the `where` SHAPE is unobservable
      // from this file's mocked unit specs — they stub `query.projects.findFirst`
      // to return a canned row regardless of what `where` it is called with (same
      // structural limit `income-compliance.unit.spec.ts` documents for
      // `transactions.findMany`). A gutted `{}` here would fetch an ARBITRARY
      // project instead of `data.projectId`'s — caught by this entry point's own
      // RBAC/ownership integration spec (multiple seeded projects, asserts on the
      // SPECIFIC one), not observable from a mocked unit double.
      await this.db.db.query.projects.findFirst({
        where: eq(projects.id, data.projectId),
      }),
    )
    // Gate: this flow is ONLY for USDT-payment projects (D2). FOP/GIG income is
    // declared by the SENIOR/DROP themselves via createSeniorIncome/DropIncome.
    if (project.paymentType !== 'USDT') {
      throw apiError('FINANCE_USDT_INCOME_PROJECT_TYPE_MISMATCH', HttpStatus.BAD_REQUEST)
    }

    // Resolve the receiver (company-account removal S2: always a person, funding NULL): a MANAGER
    // naming himself is credited personally; otherwise the named receiver rule decides.
    const fundingSource = null
    let receiverId: string
    // #1622: set only for an ADMIN-named receiver, re-checked under lock in the transaction.
    let namedReceiverId: string | null = null
    if (currentUser.role === 'MANAGER' && data.receiverId.toLowerCase() === currentUser.id) {
      // PR 7b: a MANAGER receiving himself needs no named check (it admits only an active ADMIN
      // for him). An ADMIN naming himself keeps the named path, as on createAdminIncome.
      receiverId = currentUser.id
    } else {
      receiverId = await this.checkNamedIncomeReceiver(
        data.receiverId,
        project.managerId,
        currentUser.role,
      )
      namedReceiverId = receiverId
    }

    // SR-809-H-1 / owner decision D-2: ONE server-side policy decides whether
    // this business date is allowed at all, BEFORE a transaction is opened —
    // EXECUTED, because an income records money already received, so it may be
    // backdated inside the window but never dated into the future. An
    // ADMIN may exceed the window only with a reason, which comes
    // back here and is written to the audit log alongside the row.
    const dateDecision = resolveTransactionDateWithPolicy(data.txDate, {
      role: currentUser.role,
      flow: 'EXECUTED',
      backdateReason: data.backdateReason,
    })

    // OD-HASH: the explorer link is the on-chain evidence for this income — record the hash
    // it points at on the row (MED-1) AND claim it, so the transfer backs exactly one record.
    const onChainTxHash = txHashOrRefuse(data.receiptExternalUrl)
    // Audit H (F2): the same share rule as the drop payout path, before any write. A replay of a
    // row that already committed under this key still answers with that row.
    try {
      await this.readIncomeCuts(this.db.db, project)
    } catch (err) {
      const committed = await findReplay()
      if (committed) return { id: committed.id }
      throw err
    }
    try {
      await this.assertIncomeTxHashUnspent(onChainTxHash, currentUser)
    } catch (err) {
      // A concurrent submit with this key may have committed (and claimed) since the early
      // replay lookup: answer it as the replay, not as a spent transfer.
      const committed = await findReplay()
      if (committed) return { id: committed.id }
      throw err
    }

    let txId: string
    let reclaimed: ReclaimRecord | null = null
    try {
      const book = async (dbtx: DrizzleTx) => {
        await this.lockIncomeRows(dbtx, project, receiverId, namedReceiverId, currentUser)
        // Manager-role plan PR 5a (AC 2): resolved on the insert's own transaction (#1578).
        const managerShare = await resolveManagerShareSnapshot(dbtx, project.id)
        await this.assertManagerIncomeScope(
          dbtx,
          currentUser,
          project.id,
          managerShare,
          dateDecision.txDate,
        )
        // #1982: the cuts are read again behind the locks, on every attempt; the locked project exists.
        const live = await dbtx.query.projects.findFirst({ where: eq(projects.id, project.id) })
        const { senior, seniorCut, drop, dropSnapshot } = await this.readIncomeCuts(
          dbtx,
          live ?? project,
        )
        // PR 5b (AC 1): the cuts this income books, snapshotted on the income itself.
        const shareSnapshots = await shareSnapshotColumns(
          kyivPeriodMonth(dateDecision.txDate),
          {},
          async () => ({ senior: seniorCut ?? NO_SENIOR_CUT, drop: dropSnapshot ?? NO_DROP_CUT }),
        )
        const [tx] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'ADMIN_INCOME',
              status: 'PAID',
              amount: String(data.amount),
              currency: 'USDT',
              senderId: null,
              senderLabel: project.companyName,
              receiverId,
              projectId: data.projectId,
              ...shareSnapshots,
              ...managerShare,
              fundingSource,
              // PR #367 (MED-1): persist the key so uq_transactions_admin_income_
              // idempotency_key enforces single-income-per-key as a DB-level backstop
              // for concurrent submits that slip past the early-SELECT above.
              idempotencyKey: data.idempotencyKey,
              // task-receipts-backend (#4): explorer link (USDT). USDT is
              // explorer-only, so receiptDocumentId is always null here.
              receiptDocumentId: data.receiptDocumentId ?? null,
              receiptExternalUrl: data.receiptExternalUrl ?? null,
              txHash: onChainTxHash,
              notes: data.notes ?? null,
              txDate: dateDecision.txDate,
              createdBy: currentUser.id,
            }),
          )
          .returning()
        reclaimed = await this.claimIncomeTxHash(
          dbtx,
          'declareUsdtProjectIncome',
          onChainTxHash,
          tx!.id,
          currentUser,
        )

        // SR-809-L-3 / D-2 — same rule as createAdminIncome above: the
        // justification for an out-of-window backdate commits with the row.
        if (dateDecision.backdateReason) {
          await dbtx.insert(transactionAuditLog).values(
            backdateAuditRow({
              targetId: tx!.id,
              actor: currentUser,
              txDate: dateDecision.txDate,
              backdateReason: dateDecision.backdateReason,
            }),
          )
        }

        await bookAdminObligations(dbtx, {
          incomeAmount: data.amount,
          projectId: data.projectId,
          companyName: project.companyName,
          createdBy: currentUser.id,
          txDate: tx!.txDate,
          // manager-role plan PR 4: the IOUs share this income's period.
          periodMonth: periodMonthAtInsert(tx!),
          // PR 7a: the IOUs copy this income's own manager snapshot.
          manager: incomeManagerSnapshot(tx!),
          // task-admin-income-drop-backfill: this row's own id — the ONE call
          // site that always knows its source income (it just inserted it, in
          // this same db transaction). Lets a future query answer "does this
          // income already have a booked share?" without guessing by
          // project+amount+time.
          incomeTransactionId: tx!.id,
          // PR 5b: a senior IOU only for the cut the company owes — none for an ADMIN
          // senior or on a manager-owned project (owner decision 2026-12-03).
          senior:
            senior && seniorCut
              ? { id: senior.id, role: senior.role, shareSnapshot: seniorCut }
              : null,
          drop: drop && dropSnapshot ? { id: drop.id, shareSnapshot: dropSnapshot } : null,
          notePrefix: 'USDT income',
        })

        return tx!.id
      }
      // `book` locks the people before the project, as their archives do. The retry covers those locked
      // after it: a senior, drop or manager assigned since the project was read above (the foreign keys of
      // the income and its obligations), and the sole ADMIN who owes the obligations (`resolveSoleAdmin`)
      // when a MANAGER declares.
      txId = await withDeadlockRetry(() => this.db.db.transaction(book))
    } catch (err) {
      // PR #367 (MED-1 race): two concurrent submits with the SAME key both miss
      // the early-SELECT (it runs outside any lock); A commits, B's insert hits
      // uq_transactions_admin_income_idempotency_key (23505). Drizzle rolls the
      // whole transaction back — NO partial income and NO orphan obligations —
      // then rethrows. Re-read the committed winner on a FRESH connection (the
      // aborted dbtx is unusable) and return it: idempotent response, not a 500.
      if (isUniqueViolation(err)) {
        const committed = await findReplay()
        if (committed) return { id: committed.id }
        // MED-1: no row for this key ⇒ the 23505 came from the OTHER unique
        // index in this transaction — `uq_consumed_tx_hashes_active_tx_hash`, i.e. the
        // receipt link points at a transfer already spent elsewhere (a payout, a
        // deposit or another income). Clean 400, never a 500.
        throw await this.onChainClaim.consumedRefusal(onChainTxHash, currentUser)
      }
      // The shares passed 100 since the check above: a replay answers here as it does there.
      if (isShareSumRefusal(err)) {
        const committed = await findReplay()
        if (committed) return { id: committed.id }
      }
      throw err
    }

    this.onChainClaim.logReclaimAfterRelease(reclaimed)
    return { id: txId }
  }
}
