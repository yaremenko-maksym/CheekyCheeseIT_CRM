import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { dbErrorLogSuffix, safeErrorStack } from '../../database/pg-errors'
import { and, asc, gt, isNull, lt } from 'drizzle-orm'

import { DatabaseService } from '../../database/database.service'
import { interviewRecordings, meetingRecorderWebhookReceipts } from '../../database/schema'
import { purgeRecordingsInTx } from './media/recording-media-purge.service'

export const MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS = 30
const RETENTION_MS = MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS * 24 * 60 * 60 * 1000

export function meetingRecorderReceiptRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - RETENTION_MS)
}

/**
 * How long a recording snapshot (transcript, notes, analysis: candidate personal
 * data) is kept, counted from when the recording first arrived (`created_at`).
 * Owner decision on backlog 280: 12 months. LEGAL MUST CONFIRM this period before
 * it is relied on; change it only here.
 */
export const MEETING_RECORDER_RECORDING_RETENTION_MONTHS = 12

/** Rows per purge transaction: bounds lock time and the size of one audit insert. */
export const MEETING_RECORDER_RECORDING_PURGE_BATCH = 500

/** `null` when no valid cutoff can be computed: the caller then purges nothing. */
export function meetingRecorderRecordingRetentionCutoff(now: Date): Date | null {
  const cutoff = new Date(now.getTime())
  cutoff.setUTCMonth(cutoff.getUTCMonth() - MEETING_RECORDER_RECORDING_RETENTION_MONTHS)
  return Number.isFinite(cutoff.getTime()) ? cutoff : null
}

export interface RecordingRetentionResult {
  purged: number
  batches: number
  failedBatches: number
}

@Injectable()
export class MeetingRecorderRetentionCronService {
  private readonly logger = new Logger(MeetingRecorderRetentionCronService.name)

  constructor(private readonly db: DatabaseService) {}

  @Cron('45 3 * * *')
  async handleRetention(): Promise<void> {
    try {
      const deleted = await this.purgeExpiredReceipts()
      this.logger.log(`Meeting Recorder receipt retention: deleted ${deleted} row(s)`)
    } catch (error: unknown) {
      this.logger.error(
        `Meeting Recorder receipt retention cron failed; will retry next cycle${dbErrorLogSuffix(error)}`,
        safeErrorStack(error),
      )
    }
  }

  async purgeExpiredReceipts(now: Date = new Date()): Promise<number> {
    const cutoff = meetingRecorderReceiptRetentionCutoff(now)
    // Stryker disable next-line ObjectLiteral: only deleted.length is consumed; the selected RETURNING columns cannot change the number of rows deleted, and query shape is verified only by real Postgres
    const returningProjection = { id: meetingRecorderWebhookReceipts.id }
    const deleted = await this.db.db
      .delete(meetingRecorderWebhookReceipts)
      .where(lt(meetingRecorderWebhookReceipts.receivedAt, cutoff))
      .returning(returningProjection)
    return deleted.length
  }

  @Cron('15 4 * * *')
  async handleRecordingRetention(): Promise<void> {
    try {
      const result = await this.purgeExpiredRecordings()
      this.logger.log(
        `Meeting Recorder recording retention: purged ${result.purged} recording(s) in ${result.batches} batch(es), ${result.failedBatches} failed batch(es)`,
      )
    } catch (error: unknown) {
      this.logger.error(
        `Meeting Recorder recording retention cron failed; will retry next cycle${dbErrorLogSuffix(error)}`,
        safeErrorStack(error),
      )
    }
  }

  /**
   * Tombstones every unpurged recording (matched or unmatched) older than the
   * retention period, in keyset batches on the primary key (`id > cursor`, never
   * OFFSET), one transaction per batch. A failed batch is logged and skipped; the
   * next run picks it up again. Media objects are removed afterwards by
   * `RecordingMediaPurgeService.retryPendingPurges`.
   */
  async purgeExpiredRecordings(now: Date = new Date()): Promise<RecordingRetentionResult> {
    const result: RecordingRetentionResult = { purged: 0, batches: 0, failedBatches: 0 }
    const cutoff = meetingRecorderRecordingRetentionCutoff(now)
    if (cutoff === null) {
      this.logger.error('Meeting Recorder recording retention: no valid cutoff; purged nothing')
      return result
    }

    let cursor: string | null = null
    for (;;) {
      const batch: Array<{ id: string }> = await this.db.db
        .select({ id: interviewRecordings.id })
        .from(interviewRecordings)
        .where(
          and(
            isNull(interviewRecordings.purgedAt),
            lt(interviewRecordings.createdAt, cutoff),
            cursor === null ? undefined : gt(interviewRecordings.id, cursor),
          ),
        )
        .orderBy(asc(interviewRecordings.id))
        .limit(MEETING_RECORDER_RECORDING_PURGE_BATCH)
      if (batch.length === 0) break

      result.batches++
      const ids = batch.map((row) => row.id)
      try {
        const purged = await this.db.db.transaction((tx) =>
          purgeRecordingsInTx(tx, ids, { actorUserId: null, now, reason: 'retention' }),
        )
        result.purged += purged.purgedIds.length
      } catch (error: unknown) {
        result.failedBatches++
        this.logger.error(
          `Meeting Recorder recording retention: batch of ${ids.length} failed; skipped until next cycle${dbErrorLogSuffix(error)}`,
          safeErrorStack(error),
        )
      }

      const last = ids.at(-1)
      if (last === undefined || batch.length < MEETING_RECORDER_RECORDING_PURGE_BATCH) break
      cursor = last
    }
    return result
  }
}
