import { Injectable, Logger } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import { NOTIFICATION_TITLES, notificationTextPreview } from '@crm/shared'
import type { SessionUser } from '@crm/shared'
import { activeAdminIds } from '../common/active-admins'
import { errorName } from '../common/error-name'
import { DatabaseService } from '../database/database.service'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import { projects, transactionAuditLog, transactions } from '../database/schema'
import { InvoicesService } from '../invoices/invoices.service'
import { NotificationsService } from '../notifications/notifications.service'

/**
 * Post-write lifecycle of TransactionsService: money events → in-app
 * notifications, the creation audit row, and best-effort auto-invoice
 * generation. Collaborator extraction: depends only on NotificationsService,
 * DatabaseService and InvoicesService and NEVER on TransactionsService (no
 * cycle, no forwardRef — invoices/ imports nothing from here). Every method
 * is best-effort: a delivery failure is logged, never rethrown, so a
 * committed money write can't turn into a 500.
 */
@Injectable()
export class TransactionLifecycleService {
  private readonly logger = new Logger(TransactionLifecycleService.name)

  constructor(
    private readonly notifications: NotificationsService,
    private readonly db: DatabaseService,
    private readonly invoices: InvoicesService,
  ) {}

  /**
   * "Transaction added" — to the recipient of the money and to nobody else.
   *
   * Who does NOT get it and why (§10, "Money notifications are a disclosure"):
   *   - The SENDER. In the paired rows of a split (PAYOUT_DROP / PAYOUT_ADMIN) the
   *     sender is a counterparty, and the amount of the row is the other side's share.
   *     "The drop does not see the senior's share and vice versa" — the same perimeter as
   *     `mapTx(viewer)` (#381–#384).
   *   - The AUTHOR of the action. A toast confirms your own action, not the bell
   *     (§8.1); otherwise the inbox loses its value.
   *
   * Best-effort, like the audit next to it: the money row is already committed, and a
   * failed delivery of a notification has no right to turn it into a 500.
   */
  async notifyTransactionAdded(txId: string, currentUser: SessionUser | null): Promise<void> {
    try {
      const row = await this.db.db.query.transactions.findFirst({
        where: eq(transactions.id, txId),
      })
      if (!row) return
      const recipientId = row.receiverId
      if (!recipientId) return
      // A system event (the cron) has no actor, so there is nobody to exclude.
      if (currentUser !== null && recipientId === (currentUser.impersonatorId ?? currentUser.id)) {
        return
      }

      await this.notifications.create({
        userId: recipientId,
        type: 'TRANSACTION_ADDED',
        title: NOTIFICATION_TITLES.TRANSACTION_ADDED,
        subjectType: 'TRANSACTION',
        subjectId: row.id,
        data: {
          amount: row.amount,
          currency: row.currency,
          projectName: await this.loadProjectName(row.projectId),
        },
        // The event "this row was created" can arrive twice only as a repeat, and the
        // second time it says nothing new.
        dedupeKey: `TRANSACTION_ADDED:${row.id}`,
      })
    } catch (notifyErr) {
      this.logger.error(
        `notifyTransactionAdded: failed for transaction=${txId}: ${(notifyErr as Error).message}`,
        (notifyErr as Error).stack,
      )
    }
  }

  /**
   * Tells every active ADMIN that the monthly cron left people without a salary: once per month and
   * ADMIN, with the number and no names. Best-effort like the rest: the cron has logged the ids.
   */
  async notifySalaryAccrualFailed(month: string, count: number): Promise<void> {
    const logFailure = (notifyErr: unknown) =>
      this.logger.error(
        `notifySalaryAccrualFailed: failed for month=${month}${dbErrorLogSuffix(notifyErr)}`,
        safeErrorStack(notifyErr),
      )
    try {
      for (const userId of await activeAdminIds(this.db.db)) {
        try {
          await this.notifications.create({
            userId,
            type: 'SALARY_ACCRUAL_FAILED',
            title: NOTIFICATION_TITLES.SALARY_ACCRUAL_FAILED,
            data: { month, count },
            dedupeKey: `SALARY_ACCRUAL_FAILED:${month}`,
            link: '/finance',
          })
        } catch (notifyErr) {
          logFailure(notifyErr) // The next ADMIN is still told.
        }
      }
    } catch (notifyErr) {
      logFailure(notifyErr)
    }
  }

  /**
   * "Transaction status changed" — to the person whose money it is. Validation and
   * rejection (`validateTransaction`) is the only status change an employee WAITS for:
   * they submitted an income and do not know whether it was accepted, and there is
   * nowhere else to learn the reason of a rejection.
   */
  async notifyTransactionStatusChanged(
    txId: string,
    status: 'VALIDATED' | 'REJECTED',
    rejectionReason: string | null,
    currentUser: SessionUser,
    decidedAt: Date,
  ): Promise<void> {
    try {
      const row = await this.db.db.query.transactions.findFirst({
        where: eq(transactions.id, txId),
      })
      if (!row) return
      const recipientId = row.receiverId
      if (!recipientId) return
      if (recipientId === (currentUser.impersonatorId ?? currentUser.id)) return

      // SR-H-1 (round 1): the rejection reason travels as a preview, not in full — §10
      // ("the notification carries the gist and a link, the full text is read in the
      // CRM"), the same reason as for "the employee rejected". An empty preview = "no
      // reason given".
      const preview = rejectionReason === null ? null : notificationTextPreview(rejectionReason)
      await this.notifications.create({
        userId: recipientId,
        type: 'TRANSACTION_STATUS_CHANGED',
        title: NOTIFICATION_TITLES.TRANSACTION_STATUS_CHANGED,
        subjectType: 'TRANSACTION',
        subjectId: row.id,
        data: {
          amount: row.amount,
          currency: row.currency,
          status,
          rejectionReasonPreview: preview === '' ? null : preview,
        },
        // The status is a part of the key: a validation and a later rejection are two
        // different events about one row, and the second one must arrive.
        // The time of the decision too: a resubmitted income can be rejected again. Taken from the
        // write, because by now a resubmit may have cleared it on the row.
        dedupeKey: `TRANSACTION_STATUS_CHANGED:${row.id}:${status}:${decidedAt.toISOString()}`,
      })
    } catch (notifyErr) {
      this.logger.error(
        `notifyTransactionStatusChanged: failed for transaction=${txId}: ${(notifyErr as Error).message}`,
        (notifyErr as Error).stack,
      )
    }
  }

  /**
   * The project name is taken AT THE MOMENT of the event: a notification lives longer
   * than its object (§7.4), and a line about what happened must not become nameless when
   * the project is archived.
   *
   * ORCH-3 (fix-round 7): `companyName`, not `projects.name`. The "Awaiting decision"
   * screen calls the project by the company name (copy r2 on #667), and a popup about
   * money must use the same word. No fallback to `name`: `companyName` is NOT NULL in the
   * schema and `z.string().min(1)` on both `.insert(projects)` paths
   * (`create`/`createFromInterview`), so it is never empty; a fallback would be an
   * unreachable branch (an assumption of round 7).
   */
  async loadProjectName(projectId: string | null): Promise<string | null> {
    if (projectId === null) return null
    const project = await this.db.db.query.projects.findFirst({
      where: eq(projects.id, projectId),
      columns: { companyName: true },
    })
    return project?.companyName ?? null
  }

  /**
   * Fire-and-forget wrapper so a failing invoice generation (e.g. S3 outage)
   * does NOT roll back the underlying transaction state change. The PAID
   * status flip is the source of truth; the invoice is a derived artefact
   * that can always be re-generated (autoCreate is idempotent on
   * `invoice_document_id`).
   *
   * task-aggregate-invoice-per-payout: a third kind `PAYOUT` was added —
   * `payPayoutRequest` now fires one PAYOUT-trigger after the cascade
   * instead of N SENIOR_INCOME-triggers (one per linked income). The
   * SENIOR_INCOME branch is kept for legacy callers
   * (`PendingSettlementService.settleByAdmin`).
   */
  async safeAutoCreateInvoice(
    kind: 'SENIOR_INCOME' | 'SALARY' | 'PAYOUT',
    transactionId: string,
  ): Promise<void> {
    try {
      if (kind === 'SENIOR_INCOME') {
        await this.invoices.autoCreateForSeniorPayout(transactionId)
      } else if (kind === 'SALARY') {
        await this.invoices.autoCreateForSalary(transactionId)
      } else {
        await this.invoices.autoCreateForPayout(transactionId)
      }
    } catch (err) {
      this.logger.warn(
        `auto-create invoice failed for ${kind} tx=${transactionId} (${errorName(err)})`,
      )
    }
  }

  /**
   * task-notification-types-producers (position 6). The one point that the user paths of
   * creating a transaction call, and the salary cron too: exactly the seam that already existed
   * for the audit. `declareUsdtProjectIncome` does NOT call it. Spec §10 warns directly:
   * "Notification producers are quietly large… Five modules, and in each one must not break the
   * existing". Adding the call at every creation site would mean taking exactly that risk:
   * "update everywhere" loses one place. So there is one call here, and the creation sites only
   * got a new name to call.
   *
   * AFTER THE COMMIT and not inside the DB transaction. This is deliberate, and it is
   * the half of the rule the task allows ("or after its commit with an explicit
   * justification"). The justification: the requirement "a notification about an event
   * that did not happen is unacceptable" is met MORE STRONGLY than with an insert inside
   * the transaction, because only committed rows get here. The opposite, a notification
   * about an event that was rolled back, is structurally impossible. The callers are many
   * and each opens its own DB transaction, so one call after the commit fits them all.
   */
  async afterTransactionCreated(
    txId: string,
    created: { type: string; amount: string; currency: string },
    currentUser: SessionUser | null,
  ): Promise<void> {
    // SR-L-2 (security-review round 1): there may be no actor. The salary cron creates
    // rows on a schedule and has no session user. The two halves of this seam treat the
    // actor differently:
    //   - the action LOG is written about a person; without a person there is nothing to
    //     write into it (the row still has `createdBy`, the fallback admin);
    //   - the NOTIFICATION is addressed to the recipient of the money and does not depend
    //     on the actor: the actor is needed only so that a person is not told about their
    //     own action (§8.1). No actor means nobody to exclude.
    if (currentUser !== null) await this.recordCreationAudit(txId, created, currentUser)
    await this.notifyTransactionAdded(txId, currentUser)
  }

  /**
   * task-soft-delete-and-money-audit (AC5): "creation" — every primary
   * user-facing creation entry point (createAdminIncome / createSeniorIncome
   * / declareUsdtProjectIncome / createDropIncome / createExpense / createSalary
   * / createAdminTransfer / createManagerPayout)
   * calls this right after its `.insert(transactions)...returning()`.
   * Best-effort (mirrors AuditInterceptor's convention): a logging hiccup
   * must never turn a successful money-record creation into a 500 — the
   * primary insert has already committed by the time this runs.
   *
   * Deliberately NOT wired into every INTERNAL cascade insert (obligation
   * placeholders booked by `bookAdminObligations`, the monthly salary cron,
   * drop-payout cascade rows) — those are system-derived side-effects of an
   * already-audited primary action, not a second independent "creation" a
   * human decided to make.
   */
  private async recordCreationAudit(
    txId: string,
    created: { type: string; amount: string; currency: string },
    currentUser: SessionUser,
  ): Promise<void> {
    try {
      await this.db.db.insert(transactionAuditLog).values({
        actorId: currentUser.impersonatorId ?? currentUser.id,
        targetId: txId,
        action: 'CREATE',
        metadata: {
          type: created.type,
          amount: created.amount,
          currency: created.currency,
        },
      })
    } catch (auditErr) {
      this.logger.error(
        `recordCreationAudit: failed to persist audit record for transaction=${txId}: ${(auditErr as Error).message}`,
        (auditErr as Error).stack,
      )
    }
  }
}
