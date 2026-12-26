import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import { SalaryService } from './salary.service'
import { TransactionLifecycleService } from './transaction-lifecycle.service'
import { TransactionsService } from './transactions.service'
import { previousSalaryMonthKey } from './salary-month.util'

/** Start of the 1st of the current month, on the same local clock as `previousSalaryMonthKey`. */
function cronDayStart(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1)
}

@Injectable()
export class SalaryCronService {
  private readonly logger = new Logger(SalaryCronService.name)

  constructor(
    private readonly txService: TransactionsService,
    private readonly salaryService: SalaryService,
    private readonly lifecycle: TransactionLifecycleService,
  ) {}

  /**
   * Creates salaries for the PREVIOUS month: hourly from 00:00 to 02:00 on the 1st, then the
   * last attempt at 03:00 (`handleLastAttempt`).
   *
   * Each later tick is the retry of the one before it. `createMonthlySalaries` is idempotent, so
   * it only fills what is missing: one receiver whose insert failed, or everyone when a whole
   * run failed or the api was down. The hours stay early because `txDate` is the Kyiv business
   * day of the run: in prod (UTC) the last tick is 05:00 in Kyiv, still the 1st.
   *
   * SEC-01 hardening (2026-07-03):
   *   - The entire body is wrapped in try/catch so that any unexpected error
   *     (e.g. DB connection drop, partial failure inside createMonthlySalaries)
   *     is caught, logged with context, and does NOT propagate as an unhandled
   *     rejection. An unhandled rejection in a @Cron handler silently aborts the
   *     job scheduler without any observable signal in prod.
   *   - Per-row resilience (individual employee failures not aborting the whole
   *     cycle) is handled inside createMonthlySalaries via ON CONFLICT DO NOTHING
   *     + the indexed partial-unique constraint. This outer catch is the last-resort
   *     safety net for errors we didn't anticipate.
   */
  @Cron('0 0-2 1 * *')
  async handleMonthlySalaries(): Promise<void> {
    // task-salary-month-gap-and-status (HIGH-2): shared with
    // TransactionsService.getSalaryMonthGapReport's default — see
    // salary-month.util.ts for why this must be the ONE place this
    // computation lives.
    const month = previousSalaryMonthKey()
    this.logger.log(`Creating monthly salary transactions for ${month}`)
    try {
      await this.txService.createMonthlySalaries(month, undefined, cronDayStart())
      this.logger.log(`Monthly salary transactions done for ${month}`)
    } catch (err: unknown) {
      this.logger.error(
        `createMonthlySalaries failed for month ${month} — retried only by the remaining ticks of the 1st${dbErrorLogSuffix(err)}`,
        safeErrorStack(err),
      )
      // Do NOT rethrow: an unhandled rejection in a @Cron handler terminates the
      // job silently. The error is already logged above for observability.
    }
  }

  /**
   * The last attempt. Whoever still has no salary after it needs an ADMIN: it logs their ids once
   * and sends every active ADMIN one notification with their number.
   */
  @Cron('0 3 1 * *')
  async handleLastAttempt(): Promise<void> {
    await this.handleMonthlySalaries()
    const month = previousSalaryMonthKey()
    try {
      const failed = await this.salaryService.resolveFailedSalaryReceiverIds(month, cronDayStart())
      if (failed.length === 0) return
      this.logger.error(
        `${failed.length} monthly salary(ies) for ${month} still missing after the last attempt; run POST /api/finance/salary-month-backfill. Receiver ids: ${failed.join(', ')}`,
      )
      await this.lifecycle.notifySalaryAccrualFailed(month, failed.length)
    } catch (err: unknown) {
      this.logger.error(
        `Cannot check the monthly salaries for ${month} after the last attempt${dbErrorLogSuffix(err)}`,
        safeErrorStack(err),
      )
    }
  }
}
