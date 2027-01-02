/**
 * Deleting an interview against a concurrent link change, webhook or media cleanup (PR #1698,
 * CR-H-1, CR-H-2, CR-H-3, CR-M-1, CR-M-2). Two real sessions through the real services, on a real Postgres.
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
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { DatabaseService } from '../../database/database.service'
import * as schema from '../../database/schema'
import { InterviewAccessPolicyService } from '../../interviews/interview-access-policy.service'
import { InterviewsService } from '../../interviews/interviews.service'
import type { ProjectsService } from '../../projects/projects.service'
import { lockRace, outcomes, trackOperations } from '../../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../../test/require-real-db'
import { RecordingMediaPurgeService } from './media/recording-media-purge.service'
import type { RecordingMediaStorageService } from './media/recording-media-storage.service'
import { MeetingRecorderMatcher } from './meeting-recorder-matcher'
import type { MeetingRecorderSecretCryptoService } from './meeting-recorder-secret-crypto.service'
import { MeetingRecorderService } from './meeting-recorder.service'

const DELETER_ID = 'e3480000-0000-4000-a000-000000000001'
const LINKER_ID = 'e3480000-0000-4000-a000-000000000002'
const SENIOR_ID = 'e3480000-0000-4000-a000-000000000003'
const OTHER_SENIOR_ID = 'e3480000-0000-4000-a000-000000000004'
const USER_IDS = [DELETER_ID, LINKER_ID, SENIOR_ID, OTHER_SENIOR_ID]
const CONNECTION_ID = 'e3480000-0000-4000-a000-000000000005'
const NEW_CONNECTION_ID = 'e3480000-0000-4000-a000-00000000000a'
const CONNECTION_IDS = [CONNECTION_ID, NEW_CONNECTION_ID]
const CARD_ID = 'e3480000-0000-4000-a000-000000000006'
const OTHER_CARD_ID = 'e3480000-0000-4000-a000-000000000007'
/** On the same board as `CARD_ID` and after it in the board's id order. */
const LAST_CARD_ID = 'e3480000-0000-4000-a000-00000000000b'
const RECORDING_ID = 'e3480000-0000-4000-a000-000000000008'
const ARTIFACT_ID = 'e3480000-0000-4000-a000-000000000009'
const EXTERNAL_ID = 'interview-delete-races-recording'
const CIPHERTEXT = 'interview-delete-races-ciphertext'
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
  locale: 'uk',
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
  let matcher: MeetingRecorderMatcher
  let media: RecordingMediaPurgeService

  async function cleanup(): Promise<void> {
    for (const table of [
      'meeting_recorder_audit_log',
      'recording_media_artifacts',
      'meeting_recorder_webhook_receipts',
      'interview_recordings',
    ]) {
      await raw.query(`DELETE FROM ${table} WHERE connection_id = ANY($1::uuid[])`, [
        CONNECTION_IDS,
      ])
    }
    await raw.query('DELETE FROM meeting_recorder_connections WHERE id = ANY($1::uuid[])', [
      CONNECTION_IDS,
    ])
    await raw.query('DELETE FROM interviews WHERE senior_id = ANY($1::uuid[])', [USER_IDS])
    await raw.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [USER_IDS])
  }

  let { start, settle } = trackOperations()
  const untilQueued: ReturnType<typeof lockRace>['untilQueued'] = (count) =>
    lockRace(raw, APP_NAME).untilQueued(count)
  const whileHolding: ReturnType<typeof lockRace>['whileHolding'] = async (
    statement,
    params,
    body,
  ) => {
    await settle(() => lockRace(raw, APP_NAME).whileHolding(statement, params, body))
  }

  const deleteCard = () => interviewsService.remove(CARD_ID, admin(DELETER_ID))
  const link = (interviewId: string | null) =>
    recorder.linkRecording(RECORDING_ID, { interviewId }, admin(LINKER_ID))

  /** The first delivery of a new recording whose meeting is the one of `CARD_ID`. */
  function firstWebhook(
    connectionId = CONNECTION_ID,
    externalId = READY_FIXTURE.data.recording.id,
  ) {
    const event = structuredClone(READY_FIXTURE)
    event.id = 'event-interview-delete-races'
    event.data.recording.id = externalId
    return recorder.ingestWebhookEvent(connectionId, event, CIPHERTEXT)
  }

  async function insertConnection(id: string): Promise<void> {
    await raw.query(
      `INSERT INTO meeting_recorder_connections (id, name, enabled, signing_secret_ciphertext)
       VALUES ($1, 'Interview delete races', true, $2)`,
      [id, CIPHERTEXT],
    )
  }

  async function recordingRow(externalId = EXTERNAL_ID, connectionId = CONNECTION_ID) {
    const { rows } = await raw.query<{
      interview_id: string | null
      matched_by: string
      snapshot: unknown
      purged: boolean
    }>(
      `SELECT interview_id, matched_by, snapshot, purged_at IS NOT NULL AS purged
         FROM interview_recordings WHERE connection_id = $1 AND external_recording_id = $2`,
      [connectionId, externalId],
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
      // Far above any wait staged here: a service stuck behind a held row fails instead of hanging.
      options: '-c lock_timeout=10000',
    })
    const db = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(db, { db: drizzle(services, { schema }) })
    const access = new InterviewAccessPolicyService(db)
    matcher = new MeetingRecorderMatcher()
    interviewsService = new InterviewsService(db, {} as ProjectsService, access)
    recorder = new MeetingRecorderService(
      db,
      {} as MeetingRecorderSecretCryptoService,
      matcher,
      access,
    )
    media = new RecordingMediaPurgeService(db, {
      abort: async () => undefined,
      delete: async () => undefined,
    } as unknown as RecordingMediaStorageService)
    process.env[AUTO_MATCH_KEY] = 'true'
  }, 20_000)

  beforeEach(async () => {
    // An operation that hung in the test before must not hold up this one.
    ;({ start, settle } = trackOperations())
    await cleanup()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role, locale) VALUES
         ($1, 'delete-races-1@test.spec', 'Deleter', 'ADMIN', 'en'),
         ($2, 'delete-races-2@test.spec', 'Linker', 'ADMIN', 'en'),
         ($3, 'delete-races-3@test.spec', 'Senior', 'SENIOR', 'en'),
         ($4, 'delete-races-4@test.spec', 'Other senior', 'SENIOR', 'en')`,
      USER_IDS,
    )
    await insertConnection(CONNECTION_ID)
    await raw.query(
      `INSERT INTO interviews
         (id, senior_id, company_name, stage, call_url, scheduled_at, match_key_changed_at)
       VALUES
         ($1, $2, 'Races Co', 'TECH_INTERVIEW', $5, $6, '2026-01-01T00:00:00Z'),
         ($3, $4, 'Other Co', 'TECH_INTERVIEW', NULL, NULL, '2026-01-01T00:00:00Z'),
         ($7, $2, 'Last Co', 'TECH_INTERVIEW', NULL, NULL, '2026-01-01T00:00:00Z')`,
      [
        CARD_ID,
        SENIOR_ID,
        OTHER_CARD_ID,
        OTHER_SENIOR_ID,
        READY_FIXTURE.data.recording.source.meetingUrl,
        READY_FIXTURE.data.recording.startedAt,
        LAST_CARD_ID,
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
    try {
      await cleanup()
    } finally {
      await Promise.all([services?.end(), raw.end()])
    }
  }, 20_000)

  describe.each([
    { change: 'unlink', target: null },
    { change: "relink to another senior's card", target: OTHER_CARD_ID },
  ])('delete against $change', ({ target }) => {
    it('keeps a recording whose link change commits while the delete waits for its connection', async () => {
      await whileHolding(
        'SELECT 1 FROM meeting_recorder_connections WHERE id = $1 FOR NO KEY UPDATE',
        [CONNECTION_ID],
        async (release) => {
          const deletion = start(deleteCard())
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
          const linking = start(link(target))
          await untilQueued(1)
          const deletion = start(deleteCard())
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
          const linking = start(link(target))
          await untilQueued(1)
          const deletion = start(deleteCard())
          await untilQueued(2)
          await release()
          const settled = await Promise.allSettled([linking, deletion])
          expect(outcomes(settled)).toEqual(['ok', 'ok'])
        },
      )
      await expectSurvivedWhole(target)
    })
  })

  it('purges a recording that an in-flight webhook auto-matched to the card', async () => {
    const recording = READY_FIXTURE.data.recording
    // Stops the webhook at its insert, after it has locked the connection and the card.
    await whileHolding(
      `INSERT INTO interview_recordings
         (connection_id, external_recording_id, revision, source, title, started_at, matched_by,
          readiness, snapshot, last_event_at)
       VALUES ($1, $2, 1, $3, 'Blocker', now(), 'unmatched', '{}'::jsonb, '{}'::jsonb, now())`,
      [CONNECTION_ID, recording.id, READY_FIXTURE.source],
      async (release) => {
        const ingest = start(firstWebhook())
        await untilQueued(1)
        const deletion = start(deleteCard())
        await untilQueued(2)
        await release()
        expect(outcomes(await Promise.allSettled([ingest, deletion]))).toEqual(['ok', 'ok'])
      },
    )

    // 'meeting-id' proves the webhook did match the card; the transcript went with it.
    expect(await recordingRow(recording.id)).toEqual({
      interview_id: null,
      matched_by: 'meeting-id',
      snapshot: {},
      purged: true,
    })
  })

  // The two below meet a delete that already holds the card: the webhook must not link to it, and
  // the recording stays whole in the ADMIN's unmatched queue, like a webhook after the delete.
  const NEVER_LINKED = {
    interview_id: null,
    matched_by: 'unmatched',
    snapshot: SNAPSHOT,
    purged: false,
  }

  it('never links the first webhook of a connection created during the delete', async () => {
    // Stops the delete after it has read the linked recordings.
    await whileHolding(
      'SELECT 1 FROM interview_recordings WHERE id = $1 FOR UPDATE',
      [RECORDING_ID],
      async (release) => {
        const deletion = start(deleteCard())
        await untilQueued(1)
        await insertConnection(NEW_CONNECTION_ID)
        await firstWebhook(NEW_CONNECTION_ID)
        await release()
        await deletion
      },
    )
    expect(await recordingRow(READY_FIXTURE.data.recording.id, NEW_CONNECTION_ID)).toEqual(
      NEVER_LINKED,
    )
    expect(await recordingRow()).toEqual(expect.objectContaining({ snapshot: {}, purged: true }))
  })

  it('refuses the recording through another connection while the delete that purges it is running', async () => {
    await insertConnection(NEW_CONNECTION_ID)
    let ended!: PromiseSettledResult<void>[]
    // The delete queues on the recording first, the webhook of the other connection behind it.
    await whileHolding(
      'SELECT 1 FROM interview_recordings WHERE id = $1 FOR UPDATE',
      [RECORDING_ID],
      async (release) => {
        const deletion = start(deleteCard())
        await untilQueued(1)
        const resend = start(firstWebhook(NEW_CONNECTION_ID, EXTERNAL_ID))
        await untilQueued(2)
        await release()
        ended = await Promise.allSettled([deletion, resend])
      },
    )
    expect(outcomes(ended)).toEqual(['ok', 'ok'])
    expect(await recordingRow()).toEqual(expect.objectContaining({ snapshot: {}, purged: true }))
    expect(await recordingRow(EXTERNAL_ID, NEW_CONNECTION_ID)).toBeUndefined()
  })

  it('ends without a deadlock when a webhook holds the connection the delete waits for', async () => {
    // A second recording of the same connection and the same card. The delete starts once the
    // webhook has its connection, and waits for it with the card locked; only then does the webhook
    // look for the card.
    const match = matcher.findExactMatch.bind(matcher)
    let deletion!: Promise<PromiseSettledResult<void>[]>
    vi.spyOn(matcher, 'findExactMatch').mockImplementationOnce(async (...args) => {
      deletion = Promise.allSettled([deleteCard()])
      await untilQueued(1)
      return match(...args)
    })
    const ingest = await Promise.allSettled([firstWebhook()])
    expect(outcomes([...ingest, ...(await deletion)])).toEqual(['ok', 'ok'])
    expect(await recordingRow(READY_FIXTURE.data.recording.id)).toEqual(NEVER_LINKED)
    expect(await recordingRow()).toEqual(expect.objectContaining({ snapshot: {}, purged: true }))
  })

  it('ends without a deadlock when a media cleanup of the same recording is finishing', async () => {
    // Purged earlier, with the storage cleanup still to do.
    await raw.query(
      `UPDATE interview_recordings SET snapshot = '{}'::jsonb, purged_at = now() WHERE id = $1`,
      [RECORDING_ID],
    )
    await raw.query(`UPDATE recording_media_artifacts SET status = 'purging' WHERE id = $1`, [
      ARTIFACT_ID,
    ])
    await whileHolding(
      'SELECT 1 FROM recording_media_artifacts WHERE id = $1 FOR UPDATE',
      [ARTIFACT_ID],
      async (release) => {
        const cleaning = start(
          media.cleanupArtifact(
            {
              id: ARTIFACT_ID,
              connectionId: CONNECTION_ID,
              externalRecordingId: EXTERNAL_ID,
              storageKey: `meeting-recordings/${CONNECTION_ID}/${ARTIFACT_ID}/current`,
            },
            RECORDING_ID,
          ),
        )
        await untilQueued(1)
        const deletion = start(deleteCard())
        await untilQueued(2)
        await release()
        expect(outcomes(await Promise.allSettled([cleaning, deletion]))).toEqual(['ok', 'ok'])
      },
    )
    const { rows } = await raw.query<{ status: string }>(
      'SELECT status FROM recording_media_artifacts WHERE id = $1',
      [ARTIFACT_ID],
    )
    expect(rows[0]?.status).toBe('purged')
  })

  describe('auto-match against a card nobody is deleting', () => {
    const expectLinked = async () =>
      expect(await recordingRow(READY_FIXTURE.data.recording.id)).toMatchObject({
        interview_id: CARD_ID,
        matched_by: 'meeting-id',
        purged: false,
      })

    it('links (the control of every "never links" case above)', async () => {
      await firstWebhook()
      await expectLinked()
    })

    it('links while a board move holds the locked card', async () => {
      // The board is locked in id order, so the move stops on the last card and holds ours.
      await whileHolding(
        'SELECT 1 FROM interviews WHERE id = $1 FOR UPDATE',
        [LAST_CARD_ID],
        async (release) => {
          const moving = start(
            interviewsService.move(
              CARD_ID,
              { stage: 'TECH_INTERVIEW', position: 0 },
              admin(DELETER_ID),
            ),
          )
          await untilQueued(1)
          await firstWebhook()
          await expectLinked()
          await release()
          await moving
        },
      )
    })

    it('links while a move has written the card and not committed yet', async () => {
      await whileHolding(
        'UPDATE interviews SET position = position + 1, updated_at = now() WHERE id = $1',
        [CARD_ID],
        async () => {
          await firstWebhook()
          await expectLinked()
        },
      )
    })
  })
})
