import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import { DocumentsReconciliationService } from './documents-reconciliation.service'

/** Sundays, off-peak, away from the 03:xx and 04:xx retention jobs. */
export const ORPHAN_REPORT_CRON = '20 5 * * 0'

/**
 * Weekly report of stored files that no row refers to, for example a signed invoice left by a crash
 * between its upload and its commit. It never deletes: an ADMIN does, through
 * `POST /api/documents/reconcile-orphans`.
 */
@Injectable()
export class DocumentsReconciliationCronService {
  private readonly logger = new Logger(DocumentsReconciliationCronService.name)

  constructor(private readonly reconciliation: DocumentsReconciliationService) {}

  @Cron(ORPHAN_REPORT_CRON)
  async reportOrphans(): Promise<void> {
    try {
      const { orphans, orphanBytes } = await this.reconciliation.reconcileOrphans({ dryRun: true })
      if (orphans.length === 0) return
      this.logger.warn(
        `${orphans.length} stored file(s) without a row, ${orphanBytes} bytes: ` +
          'an ADMIN can remove them with POST /api/documents/reconcile-orphans',
      )
    } catch (err: unknown) {
      // Not rethrown: an unhandled rejection in a @Cron handler stops the scheduler.
      this.logger.error(
        `Weekly check for stored files without a row failed${dbErrorLogSuffix(err)}`,
        safeErrorStack(err),
      )
    }
  }
}
