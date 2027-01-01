/**
 * Backlog 280 — meeting-recorder transcripts must not outlive their interview or the
 * retention period. Real Postgres.
 *
 * A purge is a tombstone (snapshot, title and meeting link cleared, `purged_at` set), not a row delete: the
 * row is what makes ingest refuse a later revision of the same recording, so the last
 * case replays a webhook after the purge and checks the transcript stays gone.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  MEETING_RECORDER_UNMATCHED_LIMIT,
  meetingRecorderWebhookEventSchema,
  type MeetingRecorderSnapshotEvent,
  type SessionUser,
} from '@crm/shared'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { DatabaseService } from '../../database/database.service'
import * as schema from '../../database/schema'
import type { InterviewAccessPolicyService } from '../../interviews/interview-access-policy.service'
import { InterviewsService } from '../../interviews/interviews.service'
import type { ProjectsService } from '../../projects/projects.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../../test/require-real-db'
import { RecordingMediaPurgeService } from './media/recording-media-purge.service'
import type { RecordingMediaStorageService } from './media/recording-media-storage.service'
import { RecordingMediaUploadService } from './media/recording-media-upload.service'
import { MeetingRecorderMatcher } from './meeting-recorder-matcher'
import {
  MEETING_RECORDER_RECORDING_RETENTION_MONTHS,
  MeetingRecorderRetentionCronService,
} from './meeting-recorder-retention.cron'
import type { MeetingRecorderSecretCryptoService } from './meeting-recorder-secret-crypto.service'
import { MeetingRecorderService } from './meeting-recorder.service'

const ADMIN_ID = 'e3280000-0000-4000-a000-000000000001'
const SENIOR_ID = 'e3280000-0000-4000-a000-000000000002'
const CONNECTION_ID = 'e3280000-0000-4000-a000-000000000003'
const INTERVIEW_ID = 'e3280000-0000-4000-a000-000000000004'
const LINKED_ID = 'e3280000-0000-4000-a000-000000000005'
const OLD_ID = 'e3280000-0000-4000-a000-000000000006'
const FRESH_ID = 'e3280000-0000-4000-a000-000000000007'
const ARTIFACT_ID = 'e3280000-0000-4000-a000-000000000008'
const FRESH_MEDIA_ID = 'e3280000-0000-4000-a000-000000000009'
const CLAIMED_MEDIA_ID = 'e3280000-0000-4000-a000-00000000000a'
const SECOND_CONNECTION_ID = 'e3280000-0000-4000-a000-00000000000b'
const COPY_ID = 'e3280000-0000-4000-a000-00000000000e'
/** The media API takes an id of this shape only; the webhook takes any string. */
const MEDIA_RECORDING_ID = 'recording_e3280000-0000-4000-a000-00000000000c'
const OTHER_MEDIA_RECORDING_ID = 'recording_e3280000-0000-4000-a000-00000000000d'
const CIPHERTEXT = 'recording-retention-spec-ciphertext'
const TRANSCRIPT_MARKER = 'candidate-private-transcript-e3-280'
const TITLE = 'Interview with a named candidate'
const MEETING_ID = 'e3-280-meeting'
const MEETING_URL = `https://meet.google.com/${MEETING_ID}`
const CLEARED = { snapshot: {}, title: '', meeting_id: null, meeting_url: null }
const CLEARED_MEDIA = { status: 'purging', filename: '', request_fingerprint: '' }

const ADMIN: SessionUser = {
  id: ADMIN_ID,
  email: 'e3-280-admin@test.spec',
  displayName: 'E3 280 Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}

const READY_FIXTURE = meetingRecorderWebhookEventSchema.parse(
  JSON.parse(
    readFileSync(join(__dirname, '__fixtures__', 'recording-ready-v1.json'), 'utf8'),
  ) as unknown,
) as MeetingRecorderSnapshotEvent
const LINKED_EXTERNAL_ID = READY_FIXTURE.data.recording.id

let pool: Pool
let dbService: DatabaseService

async function cleanup(): Promise<void> {
  const connections = [[CONNECTION_ID, SECOND_CONNECTION_ID]]
  for (const table of [
    'meeting_recorder_audit_log',
    'recording_media_artifacts',
    'meeting_recorder_webhook_receipts',
    'interview_recordings',
  ]) {
    await pool.query(`DELETE FROM ${table} WHERE connection_id = ANY($1::uuid[])`, connections)
  }
  await pool.query(
    'DELETE FROM meeting_recorder_connections WHERE id = ANY($1::uuid[])',
    connections,
  )
  await pool.query('DELETE FROM interviews WHERE id = $1', [INTERVIEW_ID])
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ADMIN_ID, SENIOR_ID]])
}

async function insertConnection(id: string): Promise<void> {
  await pool.query(
    `INSERT INTO meeting_recorder_connections (id, name, enabled, signing_secret_ciphertext)
     VALUES ($1, 'Recording retention spec', true, $2)`,
    [id, CIPHERTEXT],
  )
}

async function insertInterview(): Promise<void> {
  await pool.query(
    `INSERT INTO interviews (id, senior_id, company_name, stage)
     VALUES ($1, $2, 'E3 280 Co', 'TECH_INTERVIEW')`,
    [INTERVIEW_ID, SENIOR_ID],
  )
}

function newRecorder(): MeetingRecorderService {
  return new MeetingRecorderService(
    dbService,
    {} as MeetingRecorderSecretCryptoService,
    new MeetingRecorderMatcher(),
    { assertUpdateAccess: vi.fn() } as unknown as InterviewAccessPolicyService,
  )
}

async function insertRecording(
  id: string,
  externalId: string,
  interviewId: string | null,
  ageMonths: number,
  connectionId = CONNECTION_ID,
): Promise<void> {
  await pool.query(
    `INSERT INTO interview_recordings
       (id, interview_id, connection_id, external_recording_id, revision, source, title,
        started_at, matched_by, readiness, snapshot, last_event_at, created_at,
        meeting_id, meeting_url)
     VALUES ($1, $2, $3, $4, 1, $5, $9, now(), $6,
             '{"complete": true, "release": "complete", "pending": []}'::jsonb, $7::jsonb, now(),
             now() - ($8::int * interval '1 month'), $10, $11)`,
    [
      id,
      interviewId,
      connectionId,
      externalId,
      READY_FIXTURE.source,
      interviewId === null ? 'unmatched' : 'manual',
      JSON.stringify({ note: TRANSCRIPT_MARKER }),
      ageMonths,
      TITLE,
      MEETING_ID,
      MEETING_URL,
    ],
  )
}

async function recordingRow(id: string) {
  const { rows } = await pool.query<{
    interview_id: string | null
    snapshot: unknown
    title: string
    meeting_id: string | null
    meeting_url: string | null
    purged_at: Date | null
    revision: string
  }>(
    `SELECT interview_id, snapshot, title, meeting_id, meeting_url, purged_at, revision::text
     FROM interview_recordings WHERE id = $1`,
    [id],
  )
  return rows[0]
}

async function insertMedia(id: string, externalId: string, ageMonths: number): Promise<void> {
  await pool.query(
    `INSERT INTO recording_media_artifacts
       (id, connection_id, client_transfer_id, external_recording_id, role, filename,
        request_fingerprint, mime_type, bytes, storage_key, status, created_at)
     VALUES ($1::uuid, $2, $1::uuid::text, $3, 'tab-recording', 'candidate-name.webm',
             'fingerprint-e3-280', 'video/webm', 5, $4, 'ready',
             now() - ($5::int * interval '1 month'))`,
    [id, CONNECTION_ID, externalId, `meeting-recordings/${CONNECTION_ID}/${id}/current`, ageMonths],
  )
}

async function mediaRow(id: string) {
  const { rows } = await pool.query<{
    status: string
    filename: string
    request_fingerprint: string
  }>('SELECT status, filename, request_fingerprint FROM recording_media_artifacts WHERE id = $1', [
    id,
  ])
  return rows[0]
}

async function purgeAudits(id: string) {
  const { rows } = await pool.query<{ actor_user_id: string | null; metadata: unknown }>(
    `SELECT actor_user_id, metadata FROM meeting_recorder_audit_log
     WHERE action = 'recording-purged' AND interview_recording_id = $1`,
    [id],
  )
  return rows
}

describe.skipIf(!hasDatabaseUrl())(
  'Recording purge and retention (backlog 280) — real Postgres',
  () => {
    beforeAll(async () => {
      await assertRealDbSchema([
        { table: 'interview_recordings', column: 'purged_at' },
        { table: 'meeting_recorder_audit_log', column: 'metadata' },
        { table: 'recording_media_artifacts', column: 'status' },
      ])
      pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
      dbService = Object.create(DatabaseService.prototype) as DatabaseService
      Object.assign(dbService, { db: drizzle(pool, { schema }) })
    }, 20_000)

    beforeEach(async () => {
      await cleanup()
      await pool.query(
        `INSERT INTO users (id, email, display_name, role, locale) VALUES
         ($1, 'e3-280-admin@test.spec', 'E3 280 Admin', 'ADMIN', 'en'),
         ($2, 'e3-280-senior@test.spec', 'E3 280 Senior', 'SENIOR', 'en')`,
        [ADMIN_ID, SENIOR_ID],
      )
      await insertConnection(CONNECTION_ID)
    })

    afterAll(async () => {
      if (!pool) return
      await cleanup()
      await pool.end()
    }, 20_000)

    it('deleting an interview purges its recording, audits it and queues its media; a later revision does not restore it', async () => {
      await insertInterview()
      await insertRecording(LINKED_ID, LINKED_EXTERNAL_ID, INTERVIEW_ID, 0)
      await insertMedia(ARTIFACT_ID, LINKED_EXTERNAL_ID, 0)

      // An ADMIN removes a card without the board access policy, so the third argument stays empty.
      const interviewsService = new InterviewsService(dbService, {} as ProjectsService, {} as never)
      await interviewsService.remove(INTERVIEW_ID, ADMIN)

      const interview = await pool.query('SELECT 1 FROM interviews WHERE id = $1', [INTERVIEW_ID])
      expect(interview.rowCount).toBe(0)
      const row = await recordingRow(LINKED_ID)
      expect(row).toEqual(expect.objectContaining(CLEARED))
      expect(row?.purged_at).toBeInstanceOf(Date)
      expect(row?.interview_id).toBeNull()
      expect(await purgeAudits(LINKED_ID)).toEqual([
        { actor_user_id: ADMIN_ID, metadata: { reason: 'interview-deleted' } },
      ])
      expect(await mediaRow(ARTIFACT_ID)).toEqual(CLEARED_MEDIA)

      const recorder = newRecorder()
      const unmatched = await recorder.listUnmatchedRecordings()
      expect(unmatched.map((r) => r.id)).not.toContain(LINKED_ID)

      // A higher revision arrives after the purge: the tombstone must hold.
      const replay = structuredClone(READY_FIXTURE)
      replay.id = 'event-e3-280-replay'
      replay.data.revision = 2
      await recorder.ingestWebhookEvent(CONNECTION_ID, replay, CIPHERTEXT)
      const after = await recordingRow(LINKED_ID)
      expect(after?.revision).toBe('2')
      expect(after).toEqual(expect.objectContaining(CLEARED))
      expect(JSON.stringify(after)).not.toContain(TRANSCRIPT_MARKER)
    })

    it('the retention cron purges a recording older than the period and keeps a newer one', async () => {
      await insertRecording(
        OLD_ID,
        'e3-280-old',
        null,
        MEETING_RECORDER_RECORDING_RETENTION_MONTHS + 1,
      )
      await insertRecording(
        FRESH_ID,
        'e3-280-fresh',
        null,
        MEETING_RECORDER_RECORDING_RETENTION_MONTHS - 1,
      )

      const cron = new MeetingRecorderRetentionCronService(dbService)
      const result = await cron.purgeExpiredRecordings()

      expect(result.purged).toBeGreaterThanOrEqual(1)
      expect(result.failedBatches).toBe(0)
      const old = await recordingRow(OLD_ID)
      expect(old).toEqual(expect.objectContaining(CLEARED))
      expect(old?.purged_at).toBeInstanceOf(Date)
      expect(await purgeAudits(OLD_ID)).toEqual([
        { actor_user_id: null, metadata: { reason: 'retention' } },
      ])

      const fresh = await recordingRow(FRESH_ID)
      expect(fresh?.purged_at).toBeNull()
      expect(fresh).toMatchObject({
        snapshot: { note: TRANSCRIPT_MARKER },
        title: TITLE,
        meeting_id: MEETING_ID,
        meeting_url: MEETING_URL,
      })
      expect(await purgeAudits(FRESH_ID)).toEqual([])

      // Idempotent: a second run finds nothing new for these rows and writes no second audit.
      await cron.purgeExpiredRecordings()
      expect(await purgeAudits(OLD_ID)).toHaveLength(1)
    })

    it('a fresh linked recording with a start date of 1970 stays: the clock of the recorder decides nothing', async () => {
      await insertInterview()
      await insertRecording(LINKED_ID, LINKED_EXTERNAL_ID, INTERVIEW_ID, 0)
      await pool.query(`UPDATE interview_recordings SET started_at = 'epoch' WHERE id = $1`, [
        LINKED_ID,
      ])

      await new MeetingRecorderRetentionCronService(dbService).purgeExpiredRecordings()

      expect(await recordingRow(LINKED_ID)).toMatchObject({
        interview_id: INTERVIEW_ID,
        snapshot: { note: TRANSCRIPT_MARKER },
        title: TITLE,
        purged_at: null,
      })
      expect(await purgeAudits(LINKED_ID)).toEqual([])
    })

    it('a purged recording sent again through a second connection stays purged; another one is accepted', async () => {
      await insertConnection(SECOND_CONNECTION_ID)
      await insertInterview()
      await insertRecording(LINKED_ID, MEDIA_RECORDING_ID, INTERVIEW_ID, 0)
      const interviewsService = new InterviewsService(dbService, {} as ProjectsService, {} as never)
      await interviewsService.remove(INTERVIEW_ID, ADMIN)

      const storage = { begin: vi.fn().mockResolvedValue('e3-280-provider-upload') }
      const uploads = new RecordingMediaUploadService(
        dbService,
        storage as unknown as RecordingMediaStorageService,
      )
      const upload = (recordingId: string) =>
        uploads.create(SECOND_CONNECTION_ID, {
          clientTransferId: `transfer-${recordingId}`,
          recordingId,
          artifact: {
            role: 'tab-recording',
            filename: 'candidate-name.webm',
            mimeType: 'video/webm',
            bytes: 5,
          },
        })
      const send = (recordingId: string, revision: number, source = READY_FIXTURE.source) => {
        const event = structuredClone(READY_FIXTURE)
        event.id = `event-${recordingId}-${revision}`
        event.source = source
        event.data.recording.id = recordingId
        event.data.revision = revision
        return newRecorder().ingestWebhookEvent(SECOND_CONNECTION_ID, event, CIPHERTEXT)
      }
      const received = async () => {
        const { rows } = await pool.query<{ external_recording_id: string }>(
          'SELECT external_recording_id FROM interview_recordings WHERE connection_id = $1',
          [SECOND_CONNECTION_ID],
        )
        return rows.map((row) => row.external_recording_id)
      }

      const media = async () => {
        const { rows } = await pool.query<{ status: string; filename: string }>(
          'SELECT status, filename FROM recording_media_artifacts WHERE connection_id = $1',
          [SECOND_CONNECTION_ID],
        )
        return rows
      }

      // Before the first event the connection has no source to compare, so the file is accepted.
      await upload(MEDIA_RECORDING_ID)
      expect(await media()).toEqual([{ status: 'uploading', filename: 'candidate-name.webm' }])

      // The first event also pairs the connection with the recorder; the second finds it paired.
      await send(MEDIA_RECORDING_ID, 1)
      expect(await media()).toEqual([{ status: 'purging', filename: '' }])
      await send(MEDIA_RECORDING_ID, 2)
      expect(await received()).toEqual([])
      storage.begin.mockClear()
      await expect(upload(MEDIA_RECORDING_ID)).rejects.toMatchObject({
        status: 410,
        response: { code: 'MEDIA_RECORDING_PURGED' },
      })
      expect(storage.begin).not.toHaveBeenCalled()

      await send(OTHER_MEDIA_RECORDING_ID, 1)
      expect(await received()).toEqual([OTHER_MEDIA_RECORDING_ID])
      await expect(upload(OTHER_MEDIA_RECORDING_ID)).resolves.toMatchObject({ state: 'uploading' })

      // Another recorder may use the same id: the contract takes any string.
      await pool.query(
        'UPDATE meeting_recorder_connections SET expected_source = NULL WHERE id = $1',
        [SECOND_CONNECTION_ID],
      )
      await send(MEDIA_RECORDING_ID, 3, 'urn:meeting-recorder:destination:another_producer')
      expect(await received()).toContain(MEDIA_RECORDING_ID)
    })

    it('media without a recording expires by the same period and its file is removed', async () => {
      const old = MEETING_RECORDER_RECORDING_RETENTION_MONTHS + 1
      await insertMedia(ARTIFACT_ID, 'e3-280-orphan-old', old)
      await insertMedia(FRESH_MEDIA_ID, 'e3-280-orphan-fresh', old - 2)
      await insertMedia(CLAIMED_MEDIA_ID, 'e3-280-claimed', old)
      await insertRecording(FRESH_ID, 'e3-280-claimed', null, 0)

      const cron = new MeetingRecorderRetentionCronService(dbService)
      const result = await cron.purgeExpiredOrphanMedia()

      expect(result.purged).toBeGreaterThanOrEqual(1)
      expect(result.failedBatches).toBe(0)
      expect(await mediaRow(ARTIFACT_ID)).toEqual(CLEARED_MEDIA)
      const kept = {
        status: 'ready',
        filename: 'candidate-name.webm',
        request_fingerprint: 'fingerprint-e3-280',
      }
      expect(await mediaRow(FRESH_MEDIA_ID)).toEqual(kept)
      expect(await mediaRow(CLAIMED_MEDIA_ID)).toEqual(kept)

      const deleteObject = vi.fn().mockResolvedValue(undefined)
      await new RecordingMediaPurgeService(dbService, {
        delete: deleteObject,
      } as never).retryPendingPurges()

      expect(deleteObject).toHaveBeenCalledWith(
        `meeting-recordings/${CONNECTION_ID}/${ARTIFACT_ID}/current`,
      )
      expect((await mediaRow(ARTIFACT_ID))?.status).toBe('purged')
      const { rows } = await pool.query(
        `SELECT interview_recording_id FROM meeting_recorder_audit_log
         WHERE action = 'media-purged' AND connection_id = $1`,
        [CONNECTION_ID],
      )
      expect(rows).toEqual([{ interview_recording_id: null }])
    })

    it('deleting an interview purges every copy linked to it, whatever connection brought it', async () => {
      await insertConnection(SECOND_CONNECTION_ID)
      await insertInterview()
      await insertRecording(LINKED_ID, LINKED_EXTERNAL_ID, INTERVIEW_ID, 0)
      await insertRecording(COPY_ID, LINKED_EXTERNAL_ID, INTERVIEW_ID, 0, SECOND_CONNECTION_ID)

      const interviewsService = new InterviewsService(dbService, {} as ProjectsService, {} as never)
      await interviewsService.remove(INTERVIEW_ID, ADMIN)

      for (const id of [LINKED_ID, COPY_ID]) {
        const row = await recordingRow(id)
        expect(row).toEqual(expect.objectContaining(CLEARED))
        expect(row?.purged_at).toBeInstanceOf(Date)
      }
    })

    it('an unlinked copy stays in the unmatched list, where an ADMIN can purge it', async () => {
      await insertConnection(SECOND_CONNECTION_ID)
      await insertInterview()
      await insertRecording(LINKED_ID, LINKED_EXTERNAL_ID, INTERVIEW_ID, 0)
      await insertRecording(COPY_ID, LINKED_EXTERNAL_ID, null, 0, SECOND_CONNECTION_ID)
      const interviewsService = new InterviewsService(dbService, {} as ProjectsService, {} as never)
      await interviewsService.remove(INTERVIEW_ID, ADMIN)
      const unmatchedIds = async () =>
        (await newRecorder().listUnmatchedRecordings()).map((row) => row.id)

      expect(await unmatchedIds()).toContain(COPY_ID)
      const purge = new RecordingMediaPurgeService(dbService, {} as RecordingMediaStorageService)
      expect(await purge.purgeRecording(COPY_ID, ADMIN_ID)).toEqual({ state: 'purged' })

      expect(await recordingRow(COPY_ID)).toEqual(expect.objectContaining(CLEARED))
      expect(await unmatchedIds()).not.toContain(COPY_ID)
    })

    it('the unmatched list stops one past its limit, newest first, ties by id', async () => {
      // One shared `created_at`, ahead of any row another spec left behind.
      await pool.query(
        `INSERT INTO interview_recordings
           (connection_id, external_recording_id, revision, source, title, started_at,
            matched_by, readiness, snapshot, last_event_at, created_at)
         SELECT $1, 'e3-280-list-' || n, 1, $2, 'List', now(), 'unmatched',
                '{"complete": true, "release": "complete", "pending": []}'::jsonb,
                '{}'::jsonb, now(), date_trunc('second', now()) + interval '1 day'
         FROM generate_series(1, $3::int) AS n`,
        [CONNECTION_ID, READY_FIXTURE.source, MEETING_RECORDER_UNMATCHED_LIMIT + 2],
      )
      const { rows } = await pool.query<{ id: string }>(
        'SELECT id FROM interview_recordings WHERE connection_id = $1 ORDER BY id DESC',
        [CONNECTION_ID],
      )
      const recorder = new MeetingRecorderService(
        dbService,
        {} as MeetingRecorderSecretCryptoService,
        new MeetingRecorderMatcher(),
        {} as InterviewAccessPolicyService,
      )

      const listed = await recorder.listUnmatchedRecordings()

      expect(listed.map((row) => row.id)).toEqual(
        rows.slice(0, MEETING_RECORDER_UNMATCHED_LIMIT + 1).map((row) => row.id),
      )
    })
  },
)
