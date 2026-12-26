/**
 * The monthly salary accrual: one PENDING SALARY per HR and per JUNIOR on an active project, claimed
 * per receiver and month. Built by `SalaryPaymentService`, which hands it its own collaborators
 * and logger; the cron and the ADMIN backfill reach it through that service.
 */

import type { Logger } from '@nestjs/common'
import { and, eq, isNull, notExists } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import { notifications, salaryMonthInitializations, transactions, users } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { resolveJuniorSalaryAttribution } from './junior-salary-attribution.util'
import { withPeriodMonth } from './period-month.util'
import { isAutomaticSalaryComponent } from './salary-origin'
import type { SalaryService } from './salary.service'
import { resolveTransactionDate } from './transaction-date.util'
import type { TransactionLifecycleService } from './transaction-lifecycle.service'

type AutomaticSalary = {
  amount: string
  projectId?: string
  /** PR 5c, AC 2: juniors only; HR rows carry no flag (null). */
  salaryOverrideConflict?: boolean
}

export class SalaryAccrualService {
  constructor(
    private readonly db: DatabaseService,
    private readonly salaryService: SalaryService,
    private readonly lifecycle: TransactionLifecycleService,
    private readonly logger: Logger,
  ) {}

  /**
   * @param actor security-review HIGH-1: OMITTED for the CRON caller
   *   (`SalaryCronService`) — no human decided THIS specific run, so
   *   `createdBy` falls back to an arbitrary admin (deliberate, pre-existing
   *   choice — Audit 2026-06-28 #7) and NOTHING is written to
   *   `transactionAuditLog`, matching `recordCreationAudit`'s own documented
   *   scope ("system-derived side-effects... not a second independent
   *   creation a human decided to make"). PASSED by `backfillSalaryMonth` —
   *   an ADMIN clicking a button IS a human decision: every row THIS call
   *   actually inserts (not a row that already existed — `ON CONFLICT DO
   *   NOTHING` returns zero rows for those) is attributed to that real actor
   *   and gets a `transactionAuditLog` CREATE entry, exactly like every other
   *   user-facing creation entry point (`TransactionEntryService.createSalary` etc.).
   *   CR-M-1: it also limits the run to people who worked in `month`, exactly whom the gap list
   *   (`resolveSalaryMonthGap`) shows that ADMIN; the cron checks only that the account is not
   *   younger than `month`.
   * @param cronDayStart passed by the CRON only: the start of the day whose ticks retry each
   *   other. A salary one of them created and an ADMIN then moved to another month is not
   *   created again. An ADMIN backfill omits it and may still fill the freed month.
   */
  async createMonthlySalaries(month: string, actor?: SessionUser, cronDayStart?: Date) {
    const workedOnly = !!actor
    // Create PENDING salary for HR
    const hrAccountantReceivers = await this.salaryService.resolveHrAccountantSalaryReceivers(month)

    // Resolve WHO creates these rows (`createdBy`).
    //
    // Audit 2026-06-28 (#7): resolve ANY admin (was hardcoded to MAKSYM_ID). On a
    // prod DB whose admin ids differ from the dev seed, the MAKSYM_ID lookup
    // returned undefined → the cron silently returned, creating ZERO salary
    // reminders every month with no signal. If no admin exists at all, log an
    // error so the misconfiguration surfaces instead of failing silently.
    // security-review HIGH-1: this "any admin, no orderBy" fallback stays
    // EXACTLY as-is for the cron path (no `actor`) — see the method docblock.
    let actorId: string
    if (actor) {
      // security-review pattern (mirrors adminDeleteTransaction /
      // recordCreationAudit): under impersonation, attribute to the REAL
      // admin operator, never the impersonated target.
      actorId = actor.impersonatorId ?? actor.id
    } else {
      const admin = await this.db.db.query.users.findFirst({
        where: eq(users.role, 'ADMIN'),
      })
      if (!admin) {
        this.logger.error(
          'createMonthlySalaries: no ADMIN user found — cannot create salary reminders (skipping)',
        )
        return
      }
      actorId = admin.id
    }

    const createAutomaticSalary = async (
      receiverId: string,
      /** Backlog 505: what to book, read by the transaction that books it. */
      readNow: (dbtx: DrizzleTx) => Promise<AutomaticSalary | undefined>,
    ): Promise<{ id: string; amount: string } | null> =>
      this.db.db.transaction(async (dbtx) => {
        // Claim the month's automatic component, independently of the salary
        // ledger. Whoever claims first owns the month: since owner decision D-3
        // (SR-795-M-1) a MANUAL part claims this marker too, and a month it
        // already holds makes this insert a no-op — which is exactly how cron
        // comes to skip a month an operator has already recorded by hand.
        const claimed = await dbtx
          .insert(salaryMonthInitializations)
          .values({
            receiverId,
            salaryMonth: month,
            initializedBy: actorId,
          })
          .onConflictDoNothing({
            target: [salaryMonthInitializations.receiverId, salaryMonthInitializations.salaryMonth],
          })
          .returning({ id: salaryMonthInitializations.id })
        if (!claimed[0]) return null

        // Before this feature salary_origin did not exist. A legacy row for the
        // receiver/month is therefore the automatic component already created.
        // Read the raw table intentionally: a soft-deleted automatic salary must
        // not be resurrected by a later cron run.
        const existingAutomatic = await dbtx.query.transactions.findFirst({
          where: and(
            eq(transactions.type, 'SALARY'),
            eq(transactions.receiverId, receiverId),
            eq(transactions.salaryMonth, month),
            // CR-795-M-7: one shared fragment — see salary-origin.ts.
            isAutomaticSalaryComponent(),
          ),
          columns: { id: true },
        })
        if (existingAutomatic) return null

        // Read after the claim: the claim waits for an edit that is freeing this month. The claim
        // is released again, so the month stays open for an ADMIN backfill.
        const claimId = claimed[0].id
        const releaseMonth = async (): Promise<null> => {
          await dbtx
            .delete(salaryMonthInitializations)
            .where(eq(salaryMonthInitializations.id, claimId))
          return null
        }
        if (cronDayStart) {
          const moved = await this.salaryService.movedSalaryReceiverIds(dbtx, month, cronDayStart)
          if (moved.has(receiverId)) return releaseMonth()
        }

        // Backlog 505, CD-2: the list of receivers was read when the run started. Someone archived,
        // moved or given another salary since then is booked as they are now, or not at all.
        const values = await readNow(dbtx)
        if (!values) return releaseMonth()

        // PR 5c, AC 1: the junior's manager at their user default, read on this transaction;
        // HR and every legacy month get the empty snapshot.
        // Backlog 505, CD-1: no lock on the memberships or the project. Nothing re-snapshots a
        // booked salary, so a change that commits between this read and the insert leaves the same
        // row as the same change made right after the insert.
        const attribution = await resolveJuniorSalaryAttribution(dbtx, receiverId, month)
        const [inserted] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'SALARY',
              status: 'PENDING',
              amount: values.amount,
              currency: 'USD',
              senderId: null,
              senderLabel: 'CheekyCheeseIT',
              receiverId,
              ...(values.projectId ? { projectId: values.projectId } : {}),
              salaryMonth: month,
              salaryOrigin: 'CRON',
              fundingSource: null,
              createdBy: actorId,
              // SR-H-1 (PR #1158): never NULL — the Kyiv business day of the cron run.
              txDate: resolveTransactionDate(null),
              ...attribution,
              salaryOverrideConflict: values.salaryOverrideConflict ?? null,
            }),
          )
          .returning({ id: transactions.id })
        return inserted ? { id: inserted.id, amount: values.amount } : null
      })

    const hrAccountantFailures: string[] = []
    for (const emp of hrAccountantReceivers) {
      try {
        const created = await createAutomaticSalary(emp.id, async (dbtx) => {
          const [now] = await this.salaryService.resolveHrAccountantSalaryReceivers(month, {
            dbtx,
            receiverId: emp.id,
          })
          return now && { amount: now.monthlySalary }
        })
        if (created) {
          await this.lifecycle.afterTransactionCreated(
            created.id,
            { type: 'SALARY', amount: created.amount, currency: 'USD' },
            actor ?? null,
          )
        }
      } catch (err: unknown) {
        this.logger.error(
          `createMonthlySalaries: failed for employee ${emp.id} month=${month}${dbErrorLogSuffix(err)}`,
          safeErrorStack(err),
        )
        hrAccountantFailures.push(emp.id)
      }
    }
    if (hrAccountantFailures.length > 0) {
      this.logger.error(
        `createMonthlySalaries: ${hrAccountantFailures.length} HR salary(ies) failed for month=${month}. Failed employee ids: ${hrAccountantFailures.join(', ')}`,
      )
    }

    // Create PENDING salary for JUNIORs on active projects.
    const { receivers: juniorReceivers, withoutSalary } =
      await this.salaryService.resolveJuniorSalaryPopulation(month, undefined, workedOnly)
    // SO2-1 / SR-L-3 (PR #1598): a junior with no resolvable amount gets no row (owner decision
    // 2026-12-06). The gap report lists them for an ADMIN who opens it; the skip is logged too.
    // Ids only: logs are not a PII sink.
    // Repeats on every run (cron and each ADMIN backfill) by design: it reads no salary rows.
    for (const jr of withoutSalary) {
      this.logger.warn(
        `createMonthlySalaries: no resolvable monthly salary for junior ${jr.id} month=${month} — MISSING_MONTHLY_SALARY`,
      )
    }

    const juniorFailures: string[] = []
    for (const jr of juniorReceivers) {
      try {
        const created = await createAutomaticSalary(jr.id, async (dbtx) => {
          const {
            receivers: [now],
          } = await this.salaryService.resolveJuniorSalaryPopulation(
            month,
            { dbtx, receiverId: jr.id },
            workedOnly,
          )
          return now && { ...now, amount: now.monthlySalary }
        })
        if (created) {
          await this.lifecycle.afterTransactionCreated(
            created.id,
            { type: 'SALARY', amount: created.amount, currency: 'USD' },
            actor ?? null,
          )
        }
      } catch (err: unknown) {
        this.logger.error(
          `createMonthlySalaries: failed for junior ${jr.id} project=${jr.projectId} month=${month}${dbErrorLogSuffix(err)}`,
          safeErrorStack(err),
        )
        juniorFailures.push(jr.id)
      }
    }
    if (juniorFailures.length > 0) {
      this.logger.error(
        `createMonthlySalaries: ${juniorFailures.length} JUNIOR salary(ies) failed for month=${month}. Failed employee ids: ${juniorFailures.join(', ')}`,
      )
    }

    if (cronDayStart) {
      try {
        await this.notifyMissedReceivers(month)
      } catch (err) {
        // The salaries are there: the cron must not report this as a failed accrual.
        this.logger.error(
          `createMonthlySalaries: the check for missed notifications failed for month=${month}${dbErrorLogSuffix(err)}`,
          safeErrorStack(err),
        )
      }
    }
  }

  /**
   * The receiver's notification is written after the salary commits, so it can fail alone, and no
   * later run would create that salary again. The cron therefore looks for unpaid salaries of the
   * month without one. There is no invoice to repeat: an invoice is made when a salary is paid.
   */
  private async notifyMissedReceivers(month: string): Promise<void> {
    const missed = await this.db.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(
        and(
          eq(transactions.type, 'SALARY'),
          eq(transactions.salaryMonth, month),
          eq(transactions.salaryOrigin, 'CRON'),
          eq(transactions.status, 'PENDING'),
          isNull(transactions.deletedAt),
          notExists(
            this.db.db
              .select(
                // Stryker disable next-line ObjectLiteral: NOT EXISTS asks only whether a row is there, never what it selects, and Postgres accepts an empty select list, so `select({})` asks the same question
                { id: notifications.id },
              )
              .from(notifications)
              .where(
                and(
                  eq(notifications.userId, transactions.receiverId),
                  eq(notifications.type, 'TRANSACTION_ADDED'),
                  eq(notifications.subjectId, transactions.id),
                ),
              ),
          ),
        ),
      )
    for (const { id } of missed) await this.lifecycle.notifyTransactionAdded(id, null)
  }
}
