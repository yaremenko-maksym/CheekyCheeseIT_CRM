import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'

import { apiError } from '../../../common/api-error'
import { DatabaseService } from '../../../database/database.service'
import type { DrizzleTx } from '../../../database/types'
import {
  interviewRecordings,
  interviews,
  meetingRecorderAuditLog,
  meetingRecorderConnections,
  recordingMediaArtifacts,
  recordingMediaUploads,
} from '../../../database/schema'
import {
  RECORDING_MEDIA_COMPLETION_LEASE_MS,
  RECORDING_MEDIA_PURGE_RETRY_LIMIT,
} from './recording-media-constants'
import { RecordingMediaStorageService } from './recording-media-storage.service'

type PurgeArtifact = Pick<
  typeof recordingMediaArtifacts.$inferSelect,
  'id' | 'connectionId' | 'externalRecordingId' | 'storageKey'
>

export type RecordingPurgeReason = 'interview-deleted' | 'retention'

export interface PurgeRecordingsOptions {
  /** The acting user, or `null` for a system job (the retention cron). */
  actorUserId: string | null
  now: Date
  /** Audit-only context; omitted for the ADMIN purge endpoint, as before. */
  reason?: RecordingPurgeReason
  /** Purge only the rows still linked to this interview once they are locked. */
  linkedToInterviewId?: string
}

export interface PurgeRecordingsResult {
  /** Every requested recording in scope that exists, already-purged ones included. */
  recordings: Array<{ id: string; connectionId: string; externalRecordingId: string }>
  /** Ids newly tombstoned by this call (each got one `recording-purged` audit row). */
  purgedIds: string[]
  /** Media marked `purging`; the caller or the retry cron removes the objects. */
  artifacts: PurgeArtifact[]
}

const EMPTY_PURGE: PurgeRecordingsResult = { recordings: [], purgedIds: [], artifacts: [] }

/** `title` is NOT NULL; the empty string is a title the recorder may send as well. */
const CLEARED_RECORDING = { snapshot: {}, title: '', meetingId: null, meetingUrl: null }

/** The request fingerprint goes with the file name: it is a hash made from that name. */
const PURGING_ARTIFACT = { status: 'purging', filename: '', requestFingerprint: '' }

/**
 * Whether a recording this connection does not have yet was purged under another connection.
 *
 * Source and id together: the webhook contract takes any string as the id, so the id alone could
 * refuse a different recording. The rows are locked and `purgedAt` is read after the wait, not
 * filtered in SQL: a purge that has not committed yet would be missed by the filter.
 */
export async function isPurgedInAnotherConnection(
  tx: DrizzleTx,
  source: string,
  externalRecordingId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ purgedAt: interviewRecordings.purgedAt })
    .from(interviewRecordings)
    .where(
      and(
        eq(interviewRecordings.source, source),
        eq(interviewRecordings.externalRecordingId, externalRecordingId),
      ),
    )
    .orderBy(asc(interviewRecordings.id))
    .for('share')
  return rows.some((row) => row.purgedAt !== null)
}

/** Marks the media of these recordings for deletion; the caller holds the lock of their connections. */
export async function markMediaPurging(
  tx: DrizzleTx,
  recordings: ReadonlyArray<{ connectionId: string; externalRecordingId: string }>,
): Promise<PurgeArtifact[]> {
  return tx
    .update(recordingMediaArtifacts)
    .set(PURGING_ARTIFACT)
    .where(
      and(
        or(
          ...recordings.map((row) =>
            and(
              eq(recordingMediaArtifacts.connectionId, row.connectionId),
              eq(recordingMediaArtifacts.externalRecordingId, row.externalRecordingId),
            ),
          ),
        ),
        ne(recordingMediaArtifacts.status, 'purged'),
      ),
    )
    .returning({
      id: recordingMediaArtifacts.id,
      connectionId: recordingMediaArtifacts.connectionId,
      externalRecordingId: recordingMediaArtifacts.externalRecordingId,
      storageKey: recordingMediaArtifacts.storageKey,
    })
}

/**
 * Purge recordings inside the caller's transaction (backlog 280).
 *
 * A purge is a tombstone, not a row delete: the snapshot (transcript, notes,
 * analysis) is cleared and `purgedAt` is set. The title, the meeting link with its id
 * and the media file names with their hashes go too, because they can name the candidate (owner decision,
 * 2026-12-27); nothing reads them on a purged row. The row must survive because
 * ingest refuses later revisions of a purged recording only by finding it
 * (`ingestSnapshot`, `existing?.purgedAt`) and media upload checks the same
 * tombstone; a deleted row would let the next webhook revision re-create the
 * transcript. A second connection of the same recorder has no such row of its own and asks
 * `isPurgedInAnotherConnection`. Media is only marked `purging` here; object deletion happens
 * after commit (`cleanupArtifact`, or the `retryPendingPurges` cron).
 *
 * Lock order matches media create/complete: connection rows, then recording rows. The
 * connection is taken `FOR NO KEY UPDATE`, like every other holder: it excludes them all, but
 * not the `FOR KEY SHARE` of a foreign key check. `linkRecording` holds the recording while its
 * audit insert takes that one, so `FOR UPDATE` here would deadlock with it (CR-M-1, PR #1698).
 */
export async function purgeRecordingsInTx(
  tx: DrizzleTx,
  recordingIds: readonly string[],
  options: PurgeRecordingsOptions,
): Promise<PurgeRecordingsResult> {
  const ids = [...new Set(recordingIds)]
  if (ids.length === 0) return EMPTY_PURGE

  // Connection is immutable for a recording. Read it without locking, then
  // take the same connection lock as media create/complete before the row lock.
  const locators = await tx
    .select({ connectionId: interviewRecordings.connectionId })
    .from(interviewRecordings)
    .where(inArray(interviewRecordings.id, ids))
  const connectionIds = [...new Set(locators.map((row) => row.connectionId))].sort()
  if (connectionIds.length === 0) return EMPTY_PURGE

  await tx
    .select({ id: meetingRecorderConnections.id })
    .from(meetingRecorderConnections)
    .where(inArray(meetingRecorderConnections.id, connectionIds))
    .orderBy(asc(meetingRecorderConnections.id))
    .for('no key update')

  const { actorUserId, now, reason, linkedToInterviewId } = options
  const locked = await tx
    .select({
      id: interviewRecordings.id,
      interviewId: interviewRecordings.interviewId,
      connectionId: interviewRecordings.connectionId,
      externalRecordingId: interviewRecordings.externalRecordingId,
    })
    .from(interviewRecordings)
    .where(inArray(interviewRecordings.id, ids))
    .orderBy(asc(interviewRecordings.id))
    .for('update')
  // Decided on the locked row: a recording unlinked or relinked before this lock stays whole.
  const recordings = locked
    .filter((row) => linkedToInterviewId === undefined || row.interviewId === linkedToInterviewId)
    .map(({ id, connectionId, externalRecordingId }) => ({ id, connectionId, externalRecordingId }))
  if (recordings.length === 0) return EMPTY_PURGE

  const purged = await tx
    .update(interviewRecordings)
    .set({ ...CLEARED_RECORDING, purgedAt: now, updatedAt: now })
    .where(
      and(
        inArray(
          interviewRecordings.id,
          recordings.map((row) => row.id),
        ),
        isNull(interviewRecordings.purgedAt),
      ),
    )
    .returning({ id: interviewRecordings.id, connectionId: interviewRecordings.connectionId })
  if (purged.length > 0) {
    // Ids only, never snapshot content.
    await tx.insert(meetingRecorderAuditLog).values(
      purged.map((row) => ({
        action: 'recording-purged' as const,
        actorUserId,
        connectionId: row.connectionId,
        interviewRecordingId: row.id,
        ...(reason === undefined ? {} : { metadata: { reason } }),
      })),
    )
  }

  const artifacts = await markMediaPurging(tx, recordings)

  return { recordings, purgedIds: purged.map((row) => row.id), artifacts }
}

/**
 * Purge every recording linked to an interview that is about to be deleted
 * (owner decision on backlog 280). Call it in the delete transaction, before the
 * interview row goes: the FK is `ON DELETE SET NULL`, so afterwards the link is lost
 * and the transcript would land in the ADMIN unmatched queue instead.
 *
 * The card itself is locked `FOR UPDATE` before the linked ids are read. Every writer that links
 * a recording to it holds the card until it commits (`linkRecording` `FOR NO KEY UPDATE`, the
 * auto-match `FOR KEY SHARE`), so a link is either visible to the read or never made (CR-H-3,
 * PR #1698). The caller already holds the senior's board, so this only upgrades its own lock.
 */
export async function purgeInterviewRecordingsInTx(
  tx: DrizzleTx,
  interviewId: string,
  actorUserId: string,
  now: Date = new Date(),
): Promise<PurgeRecordingsResult> {
  await tx
    .select({ id: interviews.id })
    .from(interviews)
    .where(eq(interviews.id, interviewId))
    .for('update')
  const linked = await tx
    .select({ id: interviewRecordings.id })
    .from(interviewRecordings)
    .where(eq(interviewRecordings.interviewId, interviewId))
  return purgeRecordingsInTx(
    tx,
    linked.map((row) => row.id),
    { actorUserId, now, reason: 'interview-deleted', linkedToInterviewId: interviewId },
  )
}

/**
 * Media uploaded before `cutoff` that no recording row ever claimed: an upload can start before
 * the recording's webhook arrives, and that webhook may never come.
 */
export function expiredOrphanMedia(cutoff: Date): SQL | undefined {
  return and(
    lt(recordingMediaArtifacts.createdAt, cutoff),
    notInArray(recordingMediaArtifacts.status, ['purging', 'purged']),
    sql`not exists (select 1 from ${interviewRecordings} where ${interviewRecordings.connectionId} = ${recordingMediaArtifacts.connectionId} and ${interviewRecordings.externalRecordingId} = ${recordingMediaArtifacts.externalRecordingId})`,
  )
}

/**
 * Marks expired orphan media `purging`; `retryPendingPurges` removes the files. The connections
 * are locked first, like every other writer here: ingest creates a recording under that lock, so
 * media that found its recording in the meantime is seen by the UPDATE and left alone.
 */
export async function purgeOrphanMediaInTx(
  tx: DrizzleTx,
  artifacts: ReadonlyArray<Pick<PurgeArtifact, 'id' | 'connectionId'>>,
  cutoff: Date,
): Promise<number> {
  await tx
    .select({ id: meetingRecorderConnections.id })
    .from(meetingRecorderConnections)
    .where(
      inArray(meetingRecorderConnections.id, [
        ...new Set(artifacts.map((row) => row.connectionId)),
      ]),
    )
    .orderBy(asc(meetingRecorderConnections.id))
    .for('no key update')
  const marked = await tx
    .update(recordingMediaArtifacts)
    .set(PURGING_ARTIFACT)
    .where(
      and(
        inArray(
          recordingMediaArtifacts.id,
          artifacts.map((row) => row.id),
        ),
        expiredOrphanMedia(cutoff),
      ),
    )
    .returning({ id: recordingMediaArtifacts.id })
  return marked.length
}

@Injectable()
export class RecordingMediaPurgeService {
  private readonly logger = new Logger(RecordingMediaPurgeService.name)
  /** The artifact the last full retry batch ended at. In memory: a restart starts over. */
  private retryCursor: string | null = null

  constructor(
    private readonly db: DatabaseService,
    private readonly storage: RecordingMediaStorageService,
  ) {}

  async purgeRecording(
    recordingId: string,
    actorUserId: string,
  ): Promise<{ state: 'purged' | 'purging' }> {
    const now = new Date()
    const request = await this.db.db.transaction(async (tx) => {
      const { recordings, artifacts } = await purgeRecordingsInTx(tx, [recordingId], {
        actorUserId,
        now,
      })
      const recording = recordings[0]
      if (!recording) {
        throw apiError('MEETING_RECORDER_RECORDING_NOT_FOUND', HttpStatus.NOT_FOUND)
      }
      return { recording, artifacts }
    })

    let pending = false
    for (const artifact of request.artifacts) {
      try {
        if (!(await this.cleanupArtifact(artifact, request.recording.id, now))) pending = true
      } catch (error) {
        pending = true
        this.logger.error(
          `Meeting Recorder media purge failed for artifact ${artifact.id}; will retry`,
          error instanceof Error ? error.stack : String(error),
        )
      }
    }
    return { state: pending ? 'purging' : 'purged' }
  }

  /**
   * Cleanup is idempotent: provider work completes before the durable state moves
   * from `purging` to `purged`. A failure therefore leaves a retry marker behind.
   * `recordingId` is null for media that never had a recording row.
   */
  async cleanupArtifact(
    artifact: PurgeArtifact,
    recordingId: string | null,
    now: Date = new Date(),
  ): Promise<boolean> {
    const attempts = await this.db.db
      .select({
        id: recordingMediaUploads.id,
        storageKey: recordingMediaUploads.storageKey,
        storageUploadId: recordingMediaUploads.storageUploadId,
        status: recordingMediaUploads.status,
        updatedAt: recordingMediaUploads.updatedAt,
      })
      .from(recordingMediaUploads)
      .where(eq(recordingMediaUploads.artifactId, artifact.id))

    const completionCutoff = new Date(now.getTime() - RECORDING_MEDIA_COMPLETION_LEASE_MS)
    if (
      attempts.some(
        (attempt) => attempt.status === 'completing' && attempt.updatedAt > completionCutoff,
      )
    ) {
      return false
    }

    const keys = new Set([artifact.storageKey, ...attempts.map((attempt) => attempt.storageKey)])
    const ownedPrefix = `meeting-recordings/${artifact.connectionId}/${artifact.id}/`
    for (const key of keys) {
      if (!key.startsWith(ownedPrefix)) throw new Error('Unsafe media purge key')
    }

    for (const attempt of attempts) {
      if (attempt.status === 'ready') continue
      try {
        // UploadPart presigns are capabilities for one multipart UploadId. Abort
        // that session before deleting objects; a late/in-flight part can no
        // longer be completed after the provider has invalidated the UploadId.
        await this.storage.abort(attempt.storageKey, attempt.storageUploadId)
      } catch (error) {
        // GONE is equivalent evidence: the multipart capability is already dead.
        if (!(error instanceof HttpException) || error.getStatus() !== HttpStatus.GONE) throw error
      }
    }
    for (const key of keys) await this.storage.delete(key)

    await this.db.db.transaction(async (tx) => {
      // The recording first, like `purgeRecordingsInTx`: the audit insert below checks its foreign
      // key on this row, and taking that lock last deadlocks with a delete that holds the recording
      // and waits for the artifact (CR-M-2, PR #1698). `FOR KEY SHARE` is the very lock that check
      // takes and the weakest one a purge's `FOR UPDATE` excludes.
      if (recordingId !== null) {
        await tx
          .select({ id: interviewRecordings.id })
          .from(interviewRecordings)
          .where(eq(interviewRecordings.id, recordingId))
          .for('key share')
      }
      // Then the artifact, then its uploads: the order of every other media transaction.
      const transitioned = await tx
        .update(recordingMediaArtifacts)
        .set({ status: 'purged' })
        .where(
          and(
            eq(recordingMediaArtifacts.id, artifact.id),
            eq(recordingMediaArtifacts.status, 'purging'),
          ),
        )
        .returning({ id: recordingMediaArtifacts.id })
      if (transitioned.length === 0) return
      await tx
        .update(recordingMediaUploads)
        .set({ status: 'aborted', updatedAt: now })
        .where(eq(recordingMediaUploads.artifactId, artifact.id))
      await tx.insert(meetingRecorderAuditLog).values({
        action: 'media-purged',
        actorUserId: null,
        connectionId: artifact.connectionId,
        interviewRecordingId: recordingId,
        metadata: { artifactId: artifact.id },
      })
    })
    return true
  }

  /**
   * Each run takes the next batch in id order, and the run after the last batch starts over. So
   * artifacts that keep failing never hide the others: with N pending, one full pass takes
   * ceil(N / limit) runs.
   */
  async retryPendingPurges(now: Date = new Date()): Promise<number> {
    const purgingAfter = (id: string | null) =>
      and(
        eq(recordingMediaArtifacts.status, 'purging'),
        id === null ? undefined : gt(recordingMediaArtifacts.id, id),
      )
    const pending = await this.db.db
      .select({
        id: recordingMediaArtifacts.id,
        connectionId: recordingMediaArtifacts.connectionId,
        externalRecordingId: recordingMediaArtifacts.externalRecordingId,
        storageKey: recordingMediaArtifacts.storageKey,
      })
      .from(recordingMediaArtifacts)
      .where(purgingAfter(this.retryCursor))
      .orderBy(asc(recordingMediaArtifacts.id))
      .limit(RECORDING_MEDIA_PURGE_RETRY_LIMIT)

    // Moved before the work, so a run that throws half-way does not pin the next one to this batch.
    this.retryCursor = pending[RECORDING_MEDIA_PURGE_RETRY_LIMIT - 1]?.id ?? null

    let completed = 0
    for (const artifact of pending) {
      // Only for the audit row. `purging` is final, so the file goes with or without a recording.
      const [recording] = await this.db.db
        .select({ id: interviewRecordings.id })
        .from(interviewRecordings)
        .where(
          and(
            eq(interviewRecordings.connectionId, artifact.connectionId),
            eq(interviewRecordings.externalRecordingId, artifact.externalRecordingId),
          ),
        )
        .limit(1)
      try {
        if (await this.cleanupArtifact(artifact, recording?.id ?? null, now)) completed++
      } catch (error) {
        this.logger.error(
          `Meeting Recorder media purge retry failed for artifact ${artifact.id}`,
          error instanceof Error ? error.stack : String(error),
        )
      }
    }

    if (completed > 0) {
      this.logger.log(`Meeting Recorder media purge retry: completed ${completed} artifact(s)`)
    }

    // After the work and its log line: a count that fails must not cost this batch either.
    if (this.retryCursor !== null) {
      const left = await this.db.db.$count(recordingMediaArtifacts, purgingAfter(this.retryCursor))
      if (left > 0) {
        this.logger.log(
          `Meeting Recorder media purge retry: limit of ${RECORDING_MEDIA_PURGE_RETRY_LIMIT} reached, ${left} left for the next run`,
        )
      } else {
        this.retryCursor = null
      }
    }
    return completed
  }

  // One run at a time: with slow storage a batch can take longer than five minutes, and a second
  // run would double the storage calls and move the cursor under the first.
  @Cron('*/5 * * * *', { waitForCompletion: true })
  async retryPendingPurgesOnSchedule(): Promise<void> {
    try {
      await this.retryPendingPurges()
    } catch (error) {
      this.logger.error(
        'Meeting Recorder media purge retry scan failed; will retry',
        error instanceof Error ? error.stack : String(error),
      )
    }
  }
}
