import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Cron } from '@nestjs/schedule'
import type { Env } from '../config/env'
import { DatabaseService } from '../database/database.service'
import { dbErrorLogSuffix, safeErrorStack } from '../database/pg-errors'
import {
  purgeClosedTickCycles,
  purgeFinishedWork,
  purgeUnclaimedAvailabilityWork,
  vacancyRetentionEnabled,
} from './retention'
import {
  type SweepResult,
  VACANCY_RETENTION_FAILURE_MARKER,
  purgeRetiredOpportunities,
} from './store/opportunity-purge'

/**
 * 04:43 daily (CR-M-6). 43 is prime, so no `*\/N` schedule (the 5- and 10-minute crons, the
 * `5-59/10` relevance pass) lands on it, and no fixed-minute job uses it (04:15 action log, 04:25
 * generations, 04:30 media reconciliation, :17 and :37 hourly).
 */
export const VACANCY_RETENTION_CRON = '43 4 * * *'

export { VACANCY_RETENTION_FAILURE_MARKER }

/** Grep-able marker of a failed housekeeping purge (finished work, tick cycles, unclaimed availability work). */
export const HOUSEKEEPING_PURGE_FAILURE_MARKER = 'job_sourcing_housekeeping_purge_failed'

/**
 * The daily vacancy sweep (owner 2026-11-25): removes every sourced opportunity past
 * `VACANCY_RETENTION_DAYS` by publication date (`UNPROVEN_VACANCY_RETENTION_DAYS` when only sources
 * that cannot prove a closure still list it, owner 2026-12-27), and any CLOSED/EXPIRED one a closer
 * left behind (closures purge inline; this is the safety net). Bounded per tick by the sweep's batch
 * limits. Never rethrows: a failure is logged with a grep-able marker and retried next night.
 * Off while `VACANCY_RETENTION_ENABLED` is false (SR-M-3).
 *
 * The same nightly slot then runs three housekeeping purges, each in its own try/catch and NOT
 * gated by `VACANCY_RETENTION_ENABLED` (that switch covers vacancies only): finished dirty work of
 * deleted records and vacancies past 30 days (backlog 470; first, because a work row keeps its cycle),
 * tick cycles past 30 days (backlog 343(ii)) and unclaimed `AVAILABILITY:*` dirty work past
 * 14 days while `JOB_AVAILABILITY_RECONCILE_ENABLED` is off (backlog 347 item 2; both owner
 * 2026-12-15). See `retention.ts`.
 */
@Injectable()
export class VacancyRetentionCronService {
  private readonly logger = new Logger(VacancyRetentionCronService.name)

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Optional() @Inject(ConfigService) private readonly config?: ConfigService<Env, true>,
  ) {}

  @Cron(VACANCY_RETENTION_CRON)
  async handleRetention(): Promise<void> {
    await this.vacancySweep()
    await this.housekeeping('finished work rows', () => purgeFinishedWork(this.db.db))
    await this.housekeeping('tick cycles', () => purgeClosedTickCycles(this.db.db))
    await this.housekeeping('unclaimed availability work', () =>
      // The same reading as JobAvailabilityReconciliationCronService: anything but `true` is off.
      purgeUnclaimedAvailabilityWork(
        this.db.db,
        // Stryker disable next-line ObjectLiteral,BooleanLiteral: `infer` only narrows the type; the runtime value is the same.
        this.config?.get('JOB_AVAILABILITY_RECONCILE_ENABLED', { infer: true }) === true,
      ),
    )
  }

  /** One purge; logs its count including zero and never rethrows (a @Cron rejection kills the scheduler). */
  private async housekeeping(what: string, purge: () => Promise<number>): Promise<void> {
    try {
      this.logger.log(`Job sourcing retention: purged ${await purge()} ${what}`)
    } catch (error: unknown) {
      this.logger.error(
        `${HOUSEKEEPING_PURGE_FAILURE_MARKER} Job sourcing retention of ${what} failed; will retry next cycle${dbErrorLogSuffix(error)}`,
        safeErrorStack(error),
      )
    }
  }

  private async vacancySweep(): Promise<void> {
    if (!vacancyRetentionEnabled()) {
      this.logger.log('Vacancy retention: VACANCY_RETENTION_ENABLED is false; nothing removed')
      return
    }
    try {
      const r = await this.purge()
      // Logged including zero, so a silent success is not mistaken for a job that never ran.
      this.logger.log(
        `Vacancy retention: deleted ${r.deleted}, tombstoned ${r.tombstoned}, skipped ${r.skipped}, ` +
          `failed ${r.failed} opportunity(ies); ${r.records} unlinked record(s), ${r.blobs} text blob(s)`,
      )
    } catch (error: unknown) {
      this.logger.error(
        `${VACANCY_RETENTION_FAILURE_MARKER} Vacancy retention cron failed; will retry next cycle${dbErrorLogSuffix(error)}`,
        safeErrorStack(error),
      )
    }
  }

  purge(): Promise<SweepResult> {
    return purgeRetiredOpportunities(this.db.db, {
      // One row's failure: the sweep goes on; the row is retried next night.
      onError: (kind, id, error) =>
        this.logger.error(
          `${VACANCY_RETENTION_FAILURE_MARKER} Vacancy retention skipped ${kind} ${id}; will retry next cycle${dbErrorLogSuffix(error)}`,
          safeErrorStack(error),
        ),
    })
  }
}
