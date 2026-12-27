import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { and, eq, gte, isNotNull, isNull, lte, or } from 'drizzle-orm'
import { DatabaseService } from '../database/database.service'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import { nonDeletedTransactions } from '../database/schema'
import { TransactionLifecycleService } from './transaction-lifecycle.service'

const MINUTE_MS = 60_000
/** The payment that just changed the row may still be printing its own invoice. */
const PRINT_GRACE_MS = 10 * MINUTE_MS
/** Bounds the attempts for a row that can never be printed. */
const RETRY_WINDOW_MS = 3 * 24 * 60 * MINUTE_MS

/**
 * Prints the invoice a payment could not: it is created after the payment commits, and a
 * failure there (storage, PDF) is only logged. The print itself skips a row that has an invoice.
 */
@Injectable()
export class InvoiceRetryCronService {
  private readonly logger = new Logger(InvoiceRetryCronService.name)

  constructor(
    private readonly db: DatabaseService,
    private readonly lifecycle: TransactionLifecycleService,
  ) {}

  @Cron('25 */3 * * *')
  async handleMissingInvoices(): Promise<void> {
    const now = Date.now()
    try {
      const rows = await this.db.db
        .select({ id: nonDeletedTransactions.id, type: nonDeletedTransactions.type })
        .from(nonDeletedTransactions)
        .where(
          and(
            eq(nonDeletedTransactions.status, 'PAID'),
            isNull(nonDeletedTransactions.invoiceDocumentId),
            gte(nonDeletedTransactions.updatedAt, new Date(now - RETRY_WINDOW_MS)),
            lte(nonDeletedTransactions.updatedAt, new Date(now - PRINT_GRACE_MS)),
            // Both marks are written by the payment, so an imported row stays without an invoice.
            or(
              and(
                eq(nonDeletedTransactions.type, 'PAYOUT'),
                isNotNull(nonDeletedTransactions.payoutRequestId),
              ),
              and(
                eq(nonDeletedTransactions.type, 'SALARY'),
                isNotNull(nonDeletedTransactions.originalAmount),
              ),
            ),
          ),
        )
      for (const row of rows) {
        await this.lifecycle.safeAutoCreateInvoice(
          row.type === 'PAYOUT' ? 'PAYOUT' : 'SALARY',
          row.id,
        )
      }
      if (rows.length > 0) this.logger.log(`Tried again to print ${rows.length} missing invoice(s)`)
    } catch (err: unknown) {
      this.logger.error(
        `Cannot look for missing invoices${dbErrorLogSuffix(err)}`,
        safeErrorStack(err),
      )
    }
  }
}
