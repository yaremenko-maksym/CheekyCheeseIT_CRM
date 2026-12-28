import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { dbErrorLogSuffix, safeErrorStack } from '../../database/pg-errors'
import { and, asc, gt, isNull, lt } from 'drizzle-orm'

import { DatabaseService } from '../../database/database.service'
import {
  interviewRecordings,
  meetingRecorderWebhookReceipts,
  recordingMediaArtifacts,
} from '../../database/schema'
import {
  expiredOrphanMedia,
  purgeOrphanMediaInTx,
  purgeRecordingsInTx,
} from './media/recording-media-purge.service'

export const MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS = 30
const RETENTION_MS = MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS * 24 * 60 * 60 * 1000

export function meetingRecorderReceiptRetentionCutoff(now: Date): Date {
  return new Date(now.getTime() - RETENTION_MS)
}

/**
 * How long a recording snapshot (transcript, notes, analysis: candidate personal
 * data) is kept, counted from the day it reached us (`created_at`, our clock). The recorder's
 * `started_at` never decides a deletion: a wrong clock there would purge a fresh recording.
 * Owner decision on backlog 280, confirmed 2026-12-27: 12 months. Change it only here.
 */
export const MEETING_RECORDER_RECORDING_RETENTION_MONTHS = 12

/** Rows per purge transaction: bounds lock time and the size of one audit insert. */
export const MEETING_RECORDER_RECORDING_PURGE_BATCH = 500

/**
 * `null` when no valid cutoff can be computed: the caller then purges nothing.
 *
 * A day the target month does not have becomes that month's last day: 29 February minus 12
 * months is 28 February, never 1 March, which would purge a day early (CR-L-1, PR #1698).
 */
export function meetingRecorderRecordingRetentionCutoff(now: Date): Date | null {
  const cutoff = new Date(now.getTime())
  cutoff.setUTCMonth(cutoff.getUTCMonth() - MEETING_RECORDER_RECORDING_RETENTION_MONTHS)
  // Day 0 is the last day of the month before the one it rolled into.
  if (cutoff.getUTCDate() !== now.getUTCDate()) cutoff.setUTCDate(0)
  return Number.isFinite(cutoff.getTime()) ? cutoff : null
}

export interface RecordingRetentionResult {
  purged: number
  batches: number
  failedBatches: number
  /** Still unpurged after the one-by-one retry of their batch. */
  failedRecordings: number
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
        `Meeting Recorder recording retention: purged ${result.purged} recording(s) in ${result.batches} batch(es), ${result.failedBatches} failed batch(es), ${result.failedRecordings} recording(s) still failed`,
      )
    } catch (error: unknown) {
      this.logger.error(
        `Meeting Recorder recording retention cron failed; will retry next cycle${dbErrorLogSuffix(error)}`,
        safeErrorStack(error),
      )
    }
    try {
      const { purged, failedBatches } = await this.purgeExpiredOrphanMedia()
      this.logger.log(
        `Meeting Recorder media retention: expired ${purged} file(s) without a recording, ${failedBatches} failed batch(es)`,
      )
    } catch (error: unknown) {
      this.logger.error(
        `Meeting Recorder media retention cron failed; will retry next cycle${dbErrorLogSuffix(error)}`,
        safeErrorStack(error),
      )
    }
  }

  /**
   * Tombstones every unpurged recording (matched or unmatched) older than the
   * retention period, in keyset batches on the primary key (`id > cursor`, never
   * OFFSET), one transaction per batch. A batch that fails is retried one recording at a
   * time, so a single bad row cannot keep the other 499 past their period every night; a row
   * that still fails is left for the next run. The log carries counts, never a recording id
   * (owner decision, 2026-12-27): the rows left over are the unpurged ones past the cutoff.
   * Media objects are removed afterwards by `RecordingMediaPurgeService.retryPendingPurges`.
   */
  async purgeExpiredRecordings(now: Date = new Date()): Promise<RecordingRetentionResult> {
    const result: RecordingRetentionResult = {
      purged: 0,
      batches: 0,
      failedBatches: 0,
      failedRecordings: 0,
    }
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
        result.purged += await this.purgeForRetention(ids, now)
      } catch (error: unknown) {
        result.failedBatches++
        this.logger.error(
          `Meeting Recorder recording retention: batch of ${ids.length} failed; retrying one by one${dbErrorLogSuffix(error)}`,
          safeErrorStack(error),
        )
        for (const id of ids) {
          try {
            result.purged += await this.purgeForRetention([id], now)
          } catch (rowError: unknown) {
            result.failedRecordings++
            this.logger.error(
              `Meeting Recorder recording retention: 1 recording failed; will retry next cycle${dbErrorLogSuffix(rowError)}`,
              safeErrorStack(rowError),
            )
          }
        }
      }

      if (batch.length < MEETING_RECORDER_RECORDING_PURGE_BATCH) break
      cursor = ids.at(-1)!
    }
    return result
  }

  /**
   * Expires media that has no recording row, by the same period from its upload. Without this it
   * would stay for good: a recording purge reaches media only through the recording. Keyset
   * batches as above. A failed batch waits for the next night, not for a one-by-one retry: the
   * UPDATE writes constants, so no single row can fail it.
   */
  async purgeExpiredOrphanMedia(
    now: Date = new Date(),
  ): Promise<{ purged: number; failedBatches: number }> {
    const result = { purged: 0, failedBatches: 0 }
    const cutoff = meetingRecorderRecordingRetentionCutoff(now)
    if (cutoff === null) {
      this.logger.error('Meeting Recorder media retention: no valid cutoff; expired nothing')
      return result
    }

    let cursor: string | null = null
    for (;;) {
      const batch: Array<{ id: string; connectionId: string }> = await this.db.db
        .select({
          id: recordingMediaArtifacts.id,
          connectionId: recordingMediaArtifacts.connectionId,
        })
        .from(recordingMediaArtifacts)
        .where(
          and(
            expiredOrphanMedia(cutoff),
            cursor === null ? undefined : gt(recordingMediaArtifacts.id, cursor),
          ),
        )
        .orderBy(asc(recordingMediaArtifacts.id))
        .limit(MEETING_RECORDER_RECORDING_PURGE_BATCH)
      if (batch.length === 0) break

      try {
        result.purged += await this.db.db.transaction((tx) =>
          purgeOrphanMediaInTx(tx, batch, cutoff),
        )
      } catch (error: unknown) {
        result.failedBatches++
        this.logger.error(
          `Meeting Recorder media retention: batch of ${batch.length} failed; will retry next cycle${dbErrorLogSuffix(error)}`,
          safeErrorStack(error),
        )
      }

      if (batch.length < MEETING_RECORDER_RECORDING_PURGE_BATCH) break
      cursor = batch.at(-1)!.id
    }
    return result
  }

  /** One transaction; returns how many of `ids` it newly purged. */
  private async purgeForRetention(ids: string[], now: Date): Promise<number> {
    const { purgedIds } = await this.db.db.transaction((tx) =>
      purgeRecordingsInTx(tx, ids, { actorUserId: null, now, reason: 'retention' }),
    )
    return purgedIds.length
  }
}
