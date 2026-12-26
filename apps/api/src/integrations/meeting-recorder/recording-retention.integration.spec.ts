/**
 * Backlog 280 — meeting-recorder transcripts must not outlive their interview or the
 * retention period. Real Postgres.
 *
 * A purge is a tombstone (snapshot cleared, `purged_at` set), not a row delete: the
 * row is what makes ingest refuse a later revision of the same recording, so the last
 * case replays a webhook after the purge and checks the transcript stays gone.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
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
const CIPHERTEXT = 'recording-retention-spec-ciphertext'
const TRANSCRIPT_MARKER = 'candidate-private-transcript-e3-280'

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
  await pool.query('DELETE FROM meeting_recorder_audit_log WHERE connection_id = $1', [
    CONNECTION_ID,
  ])
  await pool.query('DELETE FROM recording_media_artifacts WHERE connection_id = $1', [
    CONNECTION_ID,
  ])
  await pool.query('DELETE FROM meeting_recorder_webhook_receipts WHERE connection_id = $1', [
    CONNECTION_ID,
  ])
  await pool.query('DELETE FROM interview_recordings WHERE connection_id = $1', [CONNECTION_ID])
  await pool.query('DELETE FROM meeting_recorder_connections WHERE id = $1', [CONNECTION_ID])
  await pool.query('DELETE FROM interviews WHERE id = $1', [INTERVIEW_ID])
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ADMIN_ID, SENIOR_ID]])
}

async function insertRecording(
  id: string,
  externalId: string,
  interviewId: string | null,
  ageMonths: number,
): Promise<void> {
  await pool.query(
    `INSERT INTO interview_recordings
       (id, interview_id, connection_id, external_recording_id, revision, source, title,
        started_at, matched_by, readiness, snapshot, last_event_at, created_at)
     VALUES ($1, $2, $3, $4, 1, $5, 'Retention spec', now(), $6, '{}'::jsonb, $7::jsonb, now(),
             now() - ($8::int * interval '1 month'))`,
    [
      id,
      interviewId,
      CONNECTION_ID,
      externalId,
      READY_FIXTURE.source,
      interviewId === null ? 'unmatched' : 'manual',
      JSON.stringify({ note: TRANSCRIPT_MARKER }),
      ageMonths,
    ],
  )
}

async function recordingRow(id: string) {
  const { rows } = await pool.query<{
    interview_id: string | null
    snapshot: unknown
    purged_at: Date | null
    revision: string
  }>(
    'SELECT interview_id, snapshot, purged_at, revision::text FROM interview_recordings WHERE id = $1',
    [id],
  )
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
      await pool.query(
        `INSERT INTO meeting_recorder_connections (id, name, enabled, signing_secret_ciphertext)
       VALUES ($1, 'Recording retention spec', true, $2)`,
        [CONNECTION_ID, CIPHERTEXT],
      )
    })

    afterAll(async () => {
      if (!pool) return
      await cleanup()
      await pool.end()
    }, 20_000)

    it('deleting an interview purges its recording, audits it and queues its media; a later revision does not restore it', async () => {
      await pool.query(
        `INSERT INTO interviews (id, senior_id, company_name, stage)
       VALUES ($1, $2, 'E3 280 Co', 'TECH_INTERVIEW')`,
        [INTERVIEW_ID, SENIOR_ID],
      )
      await insertRecording(LINKED_ID, LINKED_EXTERNAL_ID, INTERVIEW_ID, 0)
      await pool.query(
        `INSERT INTO recording_media_artifacts
         (id, connection_id, client_transfer_id, external_recording_id, role, filename,
          request_fingerprint, mime_type, bytes, storage_key, status)
       VALUES ($1, $2, 'transfer-e3-280', $3, 'tab-recording', 'e3.webm',
               'fingerprint-e3-280', 'video/webm', 5, $4, 'ready')`,
        [
          ARTIFACT_ID,
          CONNECTION_ID,
          LINKED_EXTERNAL_ID,
          `meeting-recordings/${CONNECTION_ID}/${ARTIFACT_ID}/current`,
        ],
      )

      // An ADMIN removes a card without the board access policy, so the third argument stays empty.
      const interviewsService = new InterviewsService(dbService, {} as ProjectsService, {} as never)
      await interviewsService.remove(INTERVIEW_ID, ADMIN)

      const interview = await pool.query('SELECT 1 FROM interviews WHERE id = $1', [INTERVIEW_ID])
      expect(interview.rowCount).toBe(0)
      const row = await recordingRow(LINKED_ID)
      expect(row?.snapshot).toEqual({})
      expect(row?.purged_at).toBeInstanceOf(Date)
      expect(row?.interview_id).toBeNull()
      expect(await purgeAudits(LINKED_ID)).toEqual([
        { actor_user_id: ADMIN_ID, metadata: { reason: 'interview-deleted' } },
      ])
      const artifact = await pool.query<{ status: string }>(
        'SELECT status FROM recording_media_artifacts WHERE id = $1',
        [ARTIFACT_ID],
      )
      expect(artifact.rows[0]?.status).toBe('purging')

      const recorder = new MeetingRecorderService(
        dbService,
        {} as MeetingRecorderSecretCryptoService,
        new MeetingRecorderMatcher(),
        { assertUpdateAccess: vi.fn() } as unknown as InterviewAccessPolicyService,
      )
      const unmatched = await recorder.listUnmatchedRecordings()
      expect(unmatched.map((r) => r.id)).not.toContain(LINKED_ID)

      // A higher revision arrives after the purge: the tombstone must hold.
      const replay = structuredClone(READY_FIXTURE)
      replay.id = 'event-e3-280-replay'
      replay.data.revision = 2
      await recorder.ingestWebhookEvent(CONNECTION_ID, replay, CIPHERTEXT)
      const after = await recordingRow(LINKED_ID)
      expect(after?.revision).toBe('2')
      expect(after?.snapshot).toEqual({})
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
      expect(old?.snapshot).toEqual({})
      expect(old?.purged_at).toBeInstanceOf(Date)
      expect(await purgeAudits(OLD_ID)).toEqual([
        { actor_user_id: null, metadata: { reason: 'retention' } },
      ])

      const fresh = await recordingRow(FRESH_ID)
      expect(fresh?.purged_at).toBeNull()
      expect(fresh?.snapshot).toEqual({ note: TRANSCRIPT_MARKER })
      expect(await purgeAudits(FRESH_ID)).toEqual([])

      // Idempotent: a second run finds nothing new for these rows and writes no second audit.
      await cron.purgeExpiredRecordings()
      expect(await purgeAudits(OLD_ID)).toHaveLength(1)
    })
  },
)
