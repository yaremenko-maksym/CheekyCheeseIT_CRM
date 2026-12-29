import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { and, eq, gte, inArray, isNull, max } from 'drizzle-orm'
import { errorName } from '../common/error-name'
import { DatabaseService } from '../database/database.service'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import { nonDeletedTransactions, transactionAuditLog } from '../database/schema'
import { TelemetryErrorsService } from '../telemetry/telemetry-errors.service'
import { TransactionLifecycleService } from './transaction-lifecycle.service'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
/** The payment may still be printing its own invoice. */
const PRINT_GRACE_MS = 10 * MINUTE_MS
/** Bounds the attempts for a row that can never be printed. */
const RETRY_WINDOW_MS = 72 * HOUR_MS
/**
 * After the window each run of one day reports the row again (up to 8 lines), so a missed run loses
 * nothing. If the API is down for that whole day, the row is never reported.
 */
const REPORT_WINDOW_MS = 24 * HOUR_MS

/**
 * Prints the invoice a payment could not: it is created after the payment commits, and a
 * failure there (storage, PDF) is only logged. The print itself skips a row that has an invoice.
 * The payment's own journal entry says that an invoice is due and since when. Imported rows, plain
 * incomes and shares that only a payout or an income edit closed have none, and a later edit of the
 * row writes another action.
 */
@Injectable()
export class InvoiceRetryCronService {
  private readonly logger = new Logger(InvoiceRetryCronService.name)

  constructor(
    private readonly db: DatabaseService,
    private readonly lifecycle: TransactionLifecycleService,
    private readonly telemetry: TelemetryErrorsService,
  ) {}

  @Cron('25 */3 * * *')
  async handleMissingInvoices(): Promise<void> {
    try {
      const rows = await this.paidWithoutInvoice(Date.now())
      for (const { id, type, age } of rows) {
        if (age >= RETRY_WINDOW_MS) this.giveUp(id, type)
        else if (age >= PRINT_GRACE_MS) await this.lifecycle.safeAutoCreateInvoice(type, id)
      }
    } catch (err: unknown) {
      this.logger.error(
        `Cannot look for missing invoices${dbErrorLogSuffix(err)}`,
        safeErrorStack(err),
      )
    }
  }

  private async paidWithoutInvoice(now: number) {
    const paidAt = max(transactionAuditLog.createdAt)
    const rows = await this.db.db
      .select({ id: nonDeletedTransactions.id, type: nonDeletedTransactions.type, paidAt })
      .from(transactionAuditLog)
      .innerJoin(
        nonDeletedTransactions,
        eq(nonDeletedTransactions.id, transactionAuditLog.targetId),
      )
      .where(
        and(
          inArray(transactionAuditLog.action, ['PAY', 'PAYOUT_SETTLED']),
          gte(transactionAuditLog.createdAt, new Date(now - RETRY_WINDOW_MS - REPORT_WINDOW_MS)),
          eq(nonDeletedTransactions.status, 'PAID'),
          isNull(nonDeletedTransactions.invoiceDocumentId),
        ),
      )
      .groupBy(nonDeletedTransactions.id, nonDeletedTransactions.type)
    return rows.flatMap(({ id, type, paidAt: at }) =>
      at && (type === 'PAYOUT' || type === 'SALARY' || type === 'SENIOR_INCOME')
        ? [{ id, type, age: now - at.getTime() }]
        : // Stryker disable next-line ArrayDeclaration: equivalent, the caller skips an entry without an age
          [],
    )
  }

  private giveUp(id: string, type: string): void {
    this.logger.error(`No invoice 3 days after the payment, no more tries: ${type} tx=${id}`)
    void this.telemetry
      .recordError({
        source: 'API',
        message: 'No invoice 3 days after the payment, no more tries',
        route: '/api/invoices',
        meta: { type },
      })
      .catch((err: unknown) => {
        this.logger.error(`Telemetry rejected a missing invoice (${errorName(err)})`)
      })
  }
}
