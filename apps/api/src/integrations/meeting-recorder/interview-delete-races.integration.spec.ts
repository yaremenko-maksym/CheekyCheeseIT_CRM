/**
 * Deleting an interview against a concurrent link change or webhook (PR #1698, CR-H-1,
 * CR-H-2, CR-M-1). Two real sessions through the real services, on a real Postgres.
 *
 * The purge is irreversible, so it may only take a recording that is still linked to the
 * deleted card once its row is locked; and every recording that is linked at that point must go,
 * never land in the unmatched queue. A third, raw session holds one row to stage each order,
 * and every step waits until Postgres reports the queue it needs. No case relies on a sleep.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  meetingRecorderWebhookEventSchema,
  sanitizeMeetingRecorderRecording,
  type MeetingRecorderSnapshotEvent,
  type SessionUser,
} from '@crm/shared'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { DatabaseService } from '../../database/database.service'
import * as schema from '../../database/schema'
import { InterviewAccessPolicyService } from '../../interviews/interview-access-policy.service'
import { InterviewsService } from '../../interviews/interviews.service'
import type { ProjectsService } from '../../projects/projects.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../../test/require-real-db'
import { MeetingRecorderMatcher } from './meeting-recorder-matcher'
import type { MeetingRecorderSecretCryptoService } from './meeting-recorder-secret-crypto.service'
import { MeetingRecorderService } from './meeting-recorder.service'

const DELETER_ID = 'e3480000-0000-4000-a000-000000000001'
const LINKER_ID = 'e3480000-0000-4000-a000-000000000002'
const SENIOR_ID = 'e3480000-0000-4000-a000-000000000003'
const OTHER_SENIOR_ID = 'e3480000-0000-4000-a000-000000000004'
const USER_IDS = [DELETER_ID, LINKER_ID, SENIOR_ID, OTHER_SENIOR_ID]
const CONNECTION_ID = 'e3480000-0000-4000-a000-000000000005'
const CARD_ID = 'e3480000-0000-4000-a000-000000000006'
const OTHER_CARD_ID = 'e3480000-0000-4000-a000-000000000007'
const RECORDING_ID = 'e3480000-0000-4000-a000-000000000008'
const ARTIFACT_ID = 'e3480000-0000-4000-a000-000000000009'
const EXTERNAL_ID = 'interview-delete-races-recording'
const CIPHERTEXT = 'interview-delete-races-ciphertext'
/** Names the services' sessions, so another spec's blocked backend is never counted here. */
const APP_NAME = 'interview-delete-races-spec'
const AUTO_MATCH_KEY = 'MEETING_RECORDER_AUTO_MATCH_ENABLED'
const autoMatchOriginal = process.env[AUTO_MATCH_KEY]

const admin = (id: string): SessionUser => ({
  id,
  email: `${id}@test.spec`,
  displayName: 'Delete races admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
})

const READY_FIXTURE = meetingRecorderWebhookEventSchema.parse(
  JSON.parse(
    readFileSync(join(__dirname, '__fixtures__', 'recording-ready-v1.json'), 'utf8'),
  ) as unknown,
) as MeetingRecorderSnapshotEvent
const SNAPSHOT = sanitizeMeetingRecorderRecording(READY_FIXTURE.data.recording)

describe.skipIf(!hasDatabaseUrl())('Interview delete races (PR #1698) — real Postgres', () => {
  let services: Pool
  let raw: Pool
  let interviewsService: InterviewsService
  let recorder: MeetingRecorderService

  async function cleanup(): Promise<void> {
    for (const table of [
      'meeting_recorder_audit_log',
      'recording_media_artifacts',
      'meeting_recorder_webhook_receipts',
      'interview_recordings',
    ]) {
      await raw.query(`DELETE FROM ${table} WHERE connection_id = $1`, [CONNECTION_ID])
    }
    await raw.query('DELETE FROM meeting_recorder_connections WHERE id = $1', [CONNECTION_ID])
    await raw.query('DELETE FROM interviews WHERE senior_id = ANY($1::uuid[])', [USER_IDS])
    await raw.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [USER_IDS])
  }

  /** Resolves once `count` of the services' sessions wait for a lock; bounded, so it can fail. */
  async function untilQueued(count: number): Promise<void> {
    const deadline = Date.now() + 20_000
    while (Date.now() < deadline) {
      const { rows } = await raw.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND application_name = $1
            AND cardinality(pg_blocking_pids(pid)) > 0`,
        [APP_NAME],
      )
      if (rows[0]!.n >= count) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error(`${count} session(s) never queued behind a lock`)
  }

  /** Runs `body` while a raw transaction holds whatever `statement` locked. */
  async function whileHolding(
    statement: string,
    params: unknown[],
    body: (release: () => Promise<void>) => Promise<void>,
  ): Promise<void> {
    const client: PoolClient = await raw.connect()
    let held = true
    const release = async () => {
      if (!held) return
      held = false
      await client.query('ROLLBACK')
    }
    try {
      await client.query('BEGIN')
      await client.query(statement, params)
      await body(release)
    } finally {
      await release()
      client.release()
    }
  }

  const deleteCard = () => interviewsService.remove(CARD_ID, admin(DELETER_ID))
  const link = (interviewId: string | null) =>
    recorder.linkRecording(RECORDING_ID, { interviewId }, admin(LINKER_ID))

  async function recordingRow(externalId = EXTERNAL_ID) {
    const { rows } = await raw.query<{
      interview_id: string | null
      matched_by: string
      snapshot: unknown
      purged: boolean
    }>(
      `SELECT interview_id, matched_by, snapshot, purged_at IS NOT NULL AS purged
         FROM interview_recordings WHERE connection_id = $1 AND external_recording_id = $2`,
      [CONNECTION_ID, externalId],
    )
    return rows[0]
  }

  async function purgeAudits(): Promise<number> {
    const { rows } = await raw.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM meeting_recorder_audit_log
        WHERE connection_id = $1 AND action = 'recording-purged'`,
      [CONNECTION_ID],
    )
    return rows[0]!.n
  }

  async function expectSurvivedWhole(interviewId: string | null): Promise<void> {
    expect(await recordingRow()).toMatchObject({
      interview_id: interviewId,
      snapshot: SNAPSHOT,
      purged: false,
    })
    expect(await purgeAudits()).toBe(0)
    const media = await raw.query<{ status: string }>(
      'SELECT status FROM recording_media_artifacts WHERE id = $1',
      [ARTIFACT_ID],
    )
    expect(media.rows[0]?.status).toBe('ready')
    const card = await raw.query('SELECT 1 FROM interviews WHERE id = $1', [CARD_ID])
    expect(card.rowCount).toBe(0)
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'interview_recordings', column: 'purged_at' }])
    raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
    services = new Pool({
      connectionString: process.env['DATABASE_URL'],
      application_name: APP_NAME,
    })
    const db = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(db, { db: drizzle(services, { schema }) })
    const access = new InterviewAccessPolicyService(db)
    interviewsService = new InterviewsService(db, {} as ProjectsService, access)
    recorder = new MeetingRecorderService(
      db,
      {} as MeetingRecorderSecretCryptoService,
      new MeetingRecorderMatcher(),
      access,
    )
    process.env[AUTO_MATCH_KEY] = 'true'
  }, 20_000)

  beforeEach(async () => {
    await cleanup()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role, locale) VALUES
         ($1, 'delete-races-1@test.spec', 'Deleter', 'ADMIN', 'en'),
         ($2, 'delete-races-2@test.spec', 'Linker', 'ADMIN', 'en'),
         ($3, 'delete-races-3@test.spec', 'Senior', 'SENIOR', 'en'),
         ($4, 'delete-races-4@test.spec', 'Other senior', 'SENIOR', 'en')`,
      USER_IDS,
    )
    await raw.query(
      `INSERT INTO meeting_recorder_connections (id, name, enabled, signing_secret_ciphertext)
       VALUES ($1, 'Interview delete races', true, $2)`,
      [CONNECTION_ID, CIPHERTEXT],
    )
    await raw.query(
      `INSERT INTO interviews
         (id, senior_id, company_name, stage, call_url, scheduled_at, match_key_changed_at)
       VALUES
         ($1, $2, 'Races Co', 'TECH_INTERVIEW', $5, $6, '2026-01-01T00:00:00Z'),
         ($3, $4, 'Other Co', 'TECH_INTERVIEW', NULL, NULL, '2026-01-01T00:00:00Z')`,
      [
        CARD_ID,
        SENIOR_ID,
        OTHER_CARD_ID,
        OTHER_SENIOR_ID,
        READY_FIXTURE.data.recording.source.meetingUrl,
        READY_FIXTURE.data.recording.startedAt,
      ],
    )
    await raw.query(
      `INSERT INTO interview_recordings
         (id, interview_id, connection_id, external_recording_id, revision, source, title,
          started_at, matched_by, readiness, snapshot, last_event_at)
       VALUES ($1, $2, $3, $4, 1, $5, 'Delete races', now(), 'manual', $6::jsonb, $7::jsonb, now())`,
      [
        RECORDING_ID,
        CARD_ID,
        CONNECTION_ID,
        EXTERNAL_ID,
        READY_FIXTURE.source,
        JSON.stringify(READY_FIXTURE.data.readiness),
        JSON.stringify(SNAPSHOT),
      ],
    )
    await raw.query(
      `INSERT INTO recording_media_artifacts
         (id, connection_id, client_transfer_id, external_recording_id, role, filename,
          request_fingerprint, mime_type, bytes, storage_key, status)
       VALUES ($1, $2, 'transfer-delete-races', $3, 'tab-recording', 'races.webm',
               'fingerprint-delete-races', 'video/webm', 5, $4, 'ready')`,
      [
        ARTIFACT_ID,
        CONNECTION_ID,
        EXTERNAL_ID,
        `meeting-recordings/${CONNECTION_ID}/${ARTIFACT_ID}/current`,
      ],
    )
  })

  afterAll(async () => {
    if (autoMatchOriginal === undefined) delete process.env[AUTO_MATCH_KEY]
    else process.env[AUTO_MATCH_KEY] = autoMatchOriginal
    if (!raw) return
    await cleanup()
    await services?.end()
    await raw.end()
  }, 20_000)

  describe.each([
    { change: 'unlink', target: null },
    { change: "relink to another senior's card", target: OTHER_CARD_ID },
  ])('delete against $change', ({ target }) => {
    it('keeps a recording whose link change commits before the delete holds the connections', async () => {
      await whileHolding(
        'SELECT 1 FROM meeting_recorder_connections WHERE id = $1 FOR NO KEY UPDATE',
        [CONNECTION_ID],
        async (release) => {
          const deletion = deleteCard()
          await untilQueued(1)
          await link(target)
          await release()
          await deletion
        },
      )
      await expectSurvivedWhole(target)
    })

    it('keeps a recording whose link change was still open when the delete read the linked rows', async () => {
      // The linker's own row is held, so the change stops on its foreign key with the
      // recording already changed and locked; the delete still reads the old link.
      await whileHolding(
        'SELECT 1 FROM users WHERE id = $1 FOR UPDATE',
        [LINKER_ID],
        async (release) => {
          const linking = link(target)
          await untilQueued(1)
          const deletion = deleteCard()
          await untilQueued(2)
          await release()
          await linking
          await deletion
        },
      )
      await expectSurvivedWhole(target)
    })

    it('ends without a deadlock when both queue on the recording', async () => {
      await whileHolding(
        'SELECT 1 FROM interview_recordings WHERE id = $1 FOR UPDATE',
        [RECORDING_ID],
        async (release) => {
          const linking = link(target)
          await untilQueued(1)
          const deletion = deleteCard()
          await untilQueued(2)
          await release()
          const settled = await Promise.allSettled([linking, deletion])
          expect(settled.map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok'))).toEqual([
            'ok',
            'ok',
          ])
        },
      )
      await expectSurvivedWhole(target)
    })
  })

  it('purges a recording that an in-flight webhook auto-matched to the card', async () => {
    const event = structuredClone(READY_FIXTURE)
    event.id = 'event-interview-delete-races'
    const externalId = event.data.recording.id
    // Stops the webhook at its insert, after it has locked the connection and matched the card.
    await whileHolding(
      `INSERT INTO interview_recordings
         (connection_id, external_recording_id, revision, source, title, started_at, matched_by,
          readiness, snapshot, last_event_at)
       VALUES ($1, $2, 1, $3, 'Blocker', now(), 'unmatched', '{}'::jsonb, '{}'::jsonb, now())`,
      [CONNECTION_ID, externalId, event.source],
      async (releaseWebhook) => {
        // Stops the DELETE of the card itself, and nothing before it.
        await whileHolding(
          'SELECT 1 FROM interviews WHERE id = $1 FOR KEY SHARE',
          [CARD_ID],
          async (releaseCard) => {
            const ingest = recorder.ingestWebhookEvent(CONNECTION_ID, event, CIPHERTEXT)
            await untilQueued(1)
            const deletion = deleteCard()
            await untilQueued(2)
            await releaseWebhook()
            await ingest
            await releaseCard()
            await deletion
          },
        )
      },
    )

    // 'meeting-id' proves the webhook did match the card; the transcript went with it.
    expect(await recordingRow(externalId)).toEqual({
      interview_id: null,
      matched_by: 'meeting-id',
      snapshot: {},
      purged: true,
    })
  })
})
