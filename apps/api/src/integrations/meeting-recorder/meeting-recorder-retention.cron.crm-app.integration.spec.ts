import { randomUUID } from 'node:crypto'

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import {
  openCrmAppSession,
  sqlstateOfRejection,
  type CrmAppSession,
} from '../../database/__test-helpers__/crm-app-session'
import { hasDatabaseUrl } from '../../test/require-real-db'
import {
  MEETING_RECORDER_RECORDING_RETENTION_MONTHS,
  MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS,
  MeetingRecorderRetentionCronService,
} from './meeting-recorder-retention.cron'

/**
 * MeetingRecorderRetentionCronService against a REAL database, AS `crm_app`
 * (ADR 2026-10-17 §4 "What step 4 does not reach", measure 1).
 *
 * `meeting_recorder_webhook_receipts` is class A (SELECT, INSERT, UPDATE, DELETE). The existing
 * cron spec mocks `DatabaseService`, so it cannot see a misclassification of this table — that
 * would first show as a `42501` on the 03:45 fire. Here the service's own `DELETE ... RETURNING`
 * runs through a pool connected as `crm_app`.
 */

const NAME = 'cron-real-db-spec connection'

describe.skipIf(!hasDatabaseUrl())(
  'MeetingRecorderRetentionCronService as crm_app (ADR 2026-10-17 measure 1)',
  () => {
    let session: CrmAppSession
    let cron: MeetingRecorderRetentionCronService
    let connectionId: string

    beforeAll(async () => {
      session = await openCrmAppSession()
      cron = new MeetingRecorderRetentionCronService(session.databaseService)
    }, 120_000)

    afterEach(async () => {
      for (const table of [
        'meeting_recorder_audit_log',
        'recording_media_artifacts',
        'interview_recordings',
      ]) {
        await session?.admin.query(
          `DELETE FROM ${table} WHERE connection_id IN
             (SELECT id FROM meeting_recorder_connections WHERE name = $1)`,
          [NAME],
        )
      }
      // Receipts cascade with their connection.
      await session?.admin.query(`DELETE FROM meeting_recorder_connections WHERE name = $1`, [NAME])
    })

    afterAll(async () => {
      await session?.close()
    })

    async function ensureConnection(): Promise<void> {
      if (connectionId && (await connectionExists())) return
      connectionId = randomUUID()
      await session.admin.query(
        `INSERT INTO meeting_recorder_connections (id, name) VALUES ($1, $2)`,
        [connectionId, NAME],
      )
    }

    async function insertReceipt(ageDays: number): Promise<string> {
      await ensureConnection()
      const id = randomUUID()
      await session.admin.query(
        `INSERT INTO meeting_recorder_webhook_receipts (id, connection_id, webhook_id, event_type, received_at)
         VALUES ($1, $2, $3, 'meeting.completed', now() - ($4::int * interval '1 day'))`,
        [id, connectionId, `wh-${id}`, ageDays],
      )
      return id
    }

    async function connectionExists(): Promise<boolean> {
      const { rowCount } = await session.admin.query(
        `SELECT 1 FROM meeting_recorder_connections WHERE id = $1`,
        [connectionId],
      )
      return rowCount === 1
    }

    async function exists(id: string): Promise<boolean> {
      const { rowCount } = await session.admin.query(
        `SELECT 1 FROM meeting_recorder_webhook_receipts WHERE id = $1`,
        [id],
      )
      return rowCount === 1
    }

    it('is connected as crm_app — not a superuser, not an owner of anything', async () => {
      expect(await session.identity()).toEqual({
        currentUser: 'crm_app',
        sessionUser: 'crm_app',
        isSuperuser: false,
        bypassesRls: false,
        ownedRelations: 0,
        roleMemberships: 0,
      })
    })

    it('purgeExpiredReceipts: the DELETE is permitted to crm_app and removes only receipts past the window', async () => {
      const expired = await insertReceipt(MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS + 5)
      const fresh = await insertReceipt(MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS - 5)

      const deleted = await cron.purgeExpiredReceipts()

      expect(deleted).toBeGreaterThanOrEqual(1)
      expect(await exists(expired)).toBe(false)
      expect(await exists(fresh)).toBe(true)
    })

    it('control: with DELETE withdrawn from crm_app the same call fails with 42501', async () => {
      const expired = await insertReceipt(MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS + 5)

      const state = await session.withPrivilegeWithdrawn(
        'DELETE',
        'meeting_recorder_webhook_receipts',
        () => sqlstateOfRejection(() => cron.purgeExpiredReceipts()),
      )

      expect(state).toBe('42501')
      expect(await exists(expired)).toBe(true)
    })

    it('the recording and media purges are permitted to crm_app: rows cleared, audit written', async () => {
      await ensureConnection()
      const recordingId = randomUUID()
      const mediaId = randomUUID()
      const age = MEETING_RECORDER_RECORDING_RETENTION_MONTHS + 1
      await session.admin.query(
        `INSERT INTO interview_recordings
           (id, connection_id, external_recording_id, revision, source, title, started_at,
            matched_by, readiness, snapshot, last_event_at, created_at)
         VALUES ($1, $2, 'crm-app-expired', 1, 'urn:test', 'Named candidate', now(), 'unmatched',
                 '{}'::jsonb, '{"note":"text"}'::jsonb, now(), now() - ($3::int * interval '1 month'))`,
        [recordingId, connectionId, age],
      )
      await session.admin.query(
        `INSERT INTO recording_media_artifacts
           (id, connection_id, client_transfer_id, external_recording_id, role, filename,
            request_fingerprint, mime_type, bytes, storage_key, status, created_at)
         VALUES ($1, $2, 'crm-app-transfer', 'crm-app-orphan', 'tab-recording', 'name.webm',
                 'fingerprint', 'video/webm', 5, $3, 'ready', now() - ($4::int * interval '1 month'))`,
        [mediaId, connectionId, `meeting-recordings/${connectionId}/${mediaId}/current`, age],
      )

      expect(await cron.purgeExpiredRecordings()).toMatchObject({ failedBatches: 0 })
      expect(await cron.purgeExpiredOrphanMedia()).toMatchObject({ failedBatches: 0 })

      const recording = await session.admin.query(
        `SELECT title, snapshot, purged_at IS NOT NULL AS purged FROM interview_recordings WHERE id = $1`,
        [recordingId],
      )
      expect(recording.rows).toEqual([{ title: '', snapshot: {}, purged: true }])
      const media = await session.admin.query(
        `SELECT status, filename FROM recording_media_artifacts WHERE id = $1`,
        [mediaId],
      )
      expect(media.rows).toEqual([{ status: 'purging', filename: '' }])
      const audit = await session.admin.query(
        `SELECT action FROM meeting_recorder_audit_log WHERE interview_recording_id = $1`,
        [recordingId],
      )
      expect(audit.rows).toEqual([{ action: 'recording-purged' }])
    })
  },
)
