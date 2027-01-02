/**
 * One lock order for a media transfer: the artifact row, then its upload rows (PR #1698, the
 * sweep of CR-M-2). Real services against each other on a real Postgres; a raw session holds the
 * artifact, so both queue on it in a known order.
 */
import { randomUUID } from 'node:crypto'

import { HttpException, HttpStatus } from '@nestjs/common'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { DatabaseService } from '../../../database/database.service'
import * as schema from '../../../database/schema'
import { lockRace, outcomes, trackOperations } from '../../../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../../../test/require-real-db'
import { RecordingMediaAuthService } from './recording-media-auth.service'
import { purgeRecordingsInTx } from './recording-media-purge.service'
import { RecordingMediaReconciliationService } from './recording-media-reconciliation.service'
import type { RecordingMediaStorageService } from './recording-media-storage.service'
import { RecordingMediaUploadService } from './recording-media-upload.service'

const CONNECTION_ID = 'e3480000-0000-4000-a000-000000000101'
const RECORDING_ID = 'e3480000-0000-4000-a000-000000000102'
const EXTERNAL_ID = 'recording_e3480000-0000-4000-a000-000000000103'
const ADMIN_ID = 'e3480000-0000-4000-a000-000000000104'
const APP_NAME = 'recording-media-lock-order-spec'
const PART = { partNumber: 1, etag: 'etag-1' }
const BYTES = 5
const REQUEST = {
  clientTransferId: 'transfer-lock-order',
  recordingId: EXTERNAL_ID,
  artifact: {
    role: 'tab-recording',
    filename: 'lock-order.webm',
    mimeType: 'video/webm',
    bytes: BYTES,
  },
}
const HOLD_ARTIFACT = 'SELECT 1 FROM recording_media_artifacts WHERE connection_id = $1 FOR UPDATE'

describe.skipIf(!hasDatabaseUrl())('Recording media lock order — real Postgres', () => {
  let services: Pool
  let raw: Pool
  let db: DatabaseService
  let uploads: RecordingMediaUploadService
  let reconciliation: RecordingMediaReconciliationService
  const storage = {
    begin: vi.fn(),
    head: vi.fn(),
    listParts: vi.fn(),
    complete: vi.fn(),
    abort: vi.fn(),
    signPart: vi.fn(),
  }

  async function cleanup(): Promise<void> {
    for (const table of [
      'meeting_recorder_audit_log',
      'recording_media_artifacts',
      'interview_recordings',
    ]) {
      await raw.query(`DELETE FROM ${table} WHERE connection_id = $1`, [CONNECTION_ID])
    }
    await raw.query('DELETE FROM meeting_recorder_connections WHERE id = $1', [CONNECTION_ID])
    await raw.query('DELETE FROM users WHERE id = $1', [ADMIN_ID])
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

  const artifactStatus = async () =>
    (
      await raw.query<{ status: string }>(
        'SELECT status FROM recording_media_artifacts WHERE connection_id = $1',
        [CONNECTION_ID],
      )
    ).rows[0]?.status

  /** The service's own first request, so the fingerprint is the one a retry must repeat. */
  async function startTransfer(): Promise<string> {
    await uploads.create(CONNECTION_ID, REQUEST)
    const { rows } = await raw.query<{ id: string }>(
      `SELECT u.id FROM recording_media_uploads u
         JOIN recording_media_artifacts a ON a.id = u.artifact_id WHERE a.connection_id = $1`,
      [CONNECTION_ID],
    )
    return `upload_${rows[0]!.id}`
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'recording_media_uploads', column: 'updated_at' }])
    raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
    services = new Pool({
      connectionString: process.env['DATABASE_URL'],
      application_name: APP_NAME,
      // Far above any wait staged here: a service stuck behind a held row fails instead of hanging.
      options: '-c lock_timeout=10000',
    })
    db = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(db, { db: drizzle(services, { schema }) })
    const provider = storage as unknown as RecordingMediaStorageService
    uploads = new RecordingMediaUploadService(db, provider)
    reconciliation = new RecordingMediaReconciliationService(db, provider, uploads)
  }, 20_000)

  beforeEach(async () => {
    // An operation that hung in the test before must not hold up this one.
    ;({ start, settle } = trackOperations())
    vi.resetAllMocks()
    storage.begin.mockImplementation(async () => `provider-${randomUUID()}`)
    storage.head.mockResolvedValue(null)
    storage.abort.mockResolvedValue(undefined)
    await cleanup()
    await raw.query(
      `INSERT INTO users (id, email, display_name, role, locale)
       VALUES ($1, 'media-lock-order@test.spec', 'Media lock order', 'ADMIN', 'en')`,
      [ADMIN_ID],
    )
    await raw.query(
      `INSERT INTO meeting_recorder_connections (id, name, enabled)
       VALUES ($1, 'Media lock order spec', true)`,
      [CONNECTION_ID],
    )
    await raw.query(
      `INSERT INTO interview_recordings
         (id, connection_id, external_recording_id, revision, source, title, started_at,
          matched_by, readiness, snapshot, last_event_at)
       VALUES ($1, $2, $3, 1, 'lock-order', 'Lock order', now(), 'unmatched', '{}'::jsonb,
               '{}'::jsonb, now())`,
      [RECORDING_ID, CONNECTION_ID, EXTERNAL_ID],
    )
  })

  afterAll(async () => {
    if (!raw) return
    try {
      await cleanup()
    } finally {
      await Promise.all([services?.end(), raw.end()])
    }
  }, 20_000)

  it('a restart of an expired transfer and the expiry sweep end without a deadlock', async () => {
    await startTransfer()
    await raw.query(
      `UPDATE recording_media_uploads SET expires_at = now() - interval '1 hour'
        WHERE artifact_id IN (SELECT id FROM recording_media_artifacts WHERE connection_id = $1)`,
      [CONNECTION_ID],
    )
    await whileHolding(HOLD_ARTIFACT, [CONNECTION_ID], async (release) => {
      const sweep = start(reconciliation.sweepExpiredCompletions())
      await untilQueued(1)
      const restart = start(uploads.create(CONNECTION_ID, REQUEST))
      await untilQueued(2)
      await release()
      expect(outcomes(await Promise.allSettled([sweep, restart]))).toEqual(['ok', 'ok'])
    })
    expect(await artifactStatus()).toBe('uploading')
  })

  it('a completion that gives its lease back and the expiry sweep end without a deadlock', async () => {
    const uploadId = await startTransfer()
    let listed!: (parts: unknown[]) => void
    const asked = new Promise<void>((resolve) => {
      storage.listParts.mockImplementation(() => {
        resolve()
        return new Promise((answer) => (listed = answer))
      })
    })
    const completion = start(uploads.complete(CONNECTION_ID, uploadId, { parts: [PART] }))
    // A completion that is refused before it asks fails the test with its own error.
    await Promise.race([asked, completion])

    await whileHolding(HOLD_ARTIFACT, [CONNECTION_ID], async (release) => {
      // An hour on, the provider still has not answered and the lease is long over.
      const sweep = start(reconciliation.sweepExpiredCompletions(new Date(Date.now() + 3_600_000)))
      try {
        await untilQueued(1)
      } finally {
        // After a queue timeout too: the completion never ends without an answer.
        listed([])
      }
      await untilQueued(2)
      await release()
      const [swept, completed] = await Promise.allSettled([sweep, completion])
      expect(outcomes([swept])).toEqual(['ok'])
      expect(completed).toMatchObject({
        status: 'rejected',
        reason: { response: { code: 'MEDIA_PARTS_MISMATCH' } },
      })
    })
    expect(await artifactStatus()).toBe('failed')
  })

  it('a completion that waited for the artifact starts its lease when it gets it (backlog 571)', async () => {
    const uploadId = await startTransfer()
    let leaseStart: Date | undefined
    // The first question to the provider after the claim: the lease is stored by then.
    storage.listParts.mockImplementation(async () => {
      const { rows } = await raw.query(
        'SELECT updated_at FROM recording_media_uploads WHERE id = $1',
        [uploadId.replace('upload_', '')],
      )
      leaseStart = rows[0].updated_at
      return []
    })
    await whileHolding(HOLD_ARTIFACT, [CONNECTION_ID], async (release) => {
      const completion = start(uploads.complete(CONNECTION_ID, uploadId, { parts: [PART] }))
      await untilQueued(1)
      await new Promise((resolve) => setTimeout(resolve, 5))
      const freed = Date.now()
      await release()
      await Promise.allSettled([completion])
      expect(leaseStart?.getTime()).toBeGreaterThanOrEqual(freed)
    })
  })

  it('a completion never takes an artifact back from a purge that committed under it', async () => {
    const uploadId = await startTransfer()
    storage.listParts.mockResolvedValue([{ ...PART, bytes: BYTES }])
    // The purge commits between the completion's first read of the artifact and its lease; the
    // storage objects are still there, as after an interview delete.
    storage.head.mockImplementationOnce(async () => {
      await db.db.transaction((tx) =>
        purgeRecordingsInTx(tx, [RECORDING_ID], { actorUserId: null, now: new Date() }),
      )
      return null
    })
    storage.head.mockResolvedValue({ bytes: BYTES, mimeType: 'video/webm' })

    await expect(
      uploads.complete(CONNECTION_ID, uploadId, { parts: [PART] }),
    ).rejects.toMatchObject({ response: { code: 'MEDIA_RECORDING_PURGED' } })
    // Still `purging`, the marker `retryPendingPurges` looks for.
    expect(await artifactStatus()).toBe('purging')
    // And no lease, which would hold the deletion back for two minutes.
    const { rows } = await raw.query(
      `SELECT status FROM recording_media_uploads
        WHERE artifact_id IN (SELECT id FROM recording_media_artifacts WHERE connection_id = $1)`,
      [CONNECTION_ID],
    )
    expect(rows).toEqual([{ status: 'uploading' }])
  })

  it('a completion claims its own upload only, not a stale one of another transfer', async () => {
    const mine = await startTransfer()
    const other = (await uploads.create(CONNECTION_ID, {
      ...REQUEST,
      clientTransferId: 'transfer-lock-order-2',
    })) as { uploadId: string }
    const otherId = other.uploadId.replace('upload_', '')
    await raw.query(
      `UPDATE recording_media_uploads
          SET status = 'completing', updated_at = '2026-01-01T00:00:00Z' WHERE id = $1`,
      [otherId],
    )
    storage.listParts.mockResolvedValue([{ ...PART, bytes: BYTES }])
    storage.head.mockResolvedValueOnce(null)
    storage.head.mockResolvedValue({ bytes: BYTES, mimeType: 'video/webm' })

    await expect(uploads.complete(CONNECTION_ID, mine, { parts: [PART] })).resolves.toMatchObject({
      state: 'ready',
    })

    const { rows } = await raw.query(
      'SELECT status, updated_at FROM recording_media_uploads WHERE id = $1',
      [otherId],
    )
    expect(rows).toEqual([{ status: 'completing', updated_at: new Date('2026-01-01T00:00:00Z') }])
  })

  it('a completion loses to a running one even while another transfer has a stale lease', async () => {
    const mine = await startTransfer()
    const other = (await uploads.create(CONNECTION_ID, {
      ...REQUEST,
      clientTransferId: 'transfer-lock-order-2',
    })) as { uploadId: string }
    await raw.query(
      `UPDATE recording_media_uploads SET status = 'completing',
              updated_at = CASE WHEN id = $1 THEN now() - interval '1 day' ELSE now() END
        WHERE artifact_id IN (SELECT id FROM recording_media_artifacts WHERE connection_id = $2)`,
      [other.uploadId.replace('upload_', ''), CONNECTION_ID],
    )

    await expect(uploads.complete(CONNECTION_ID, mine, { parts: [PART] })).rejects.toMatchObject({
      response: { code: 'MEDIA_UPLOAD_COMPLETING' },
    })
    expect(storage.complete).not.toHaveBeenCalled()
  })

  it('a whole transfer and a new media token pass the foreign key lock of an open audit insert', async () => {
    // `FOR UPDATE` on the connection would wait here, and deadlock where the holder waits back (CR-M-1).
    await whileHolding(
      'SELECT 1 FROM meeting_recorder_connections WHERE id = $1 FOR KEY SHARE',
      [CONNECTION_ID],
      async () => {
        const lost = await startTransfer()
        storage.listParts.mockRejectedValueOnce(
          new HttpException({ code: 'MEDIA_UPLOAD_EXPIRED' }, HttpStatus.GONE),
        )
        await expect(uploads.status(CONNECTION_ID, lost)).rejects.toMatchObject({
          response: { code: 'MEDIA_UPLOAD_EXPIRED' },
        })
        const restarted = await uploads.create(CONNECTION_ID, REQUEST)
        storage.head.mockResolvedValue({ bytes: BYTES, mimeType: 'video/webm' })
        await expect(
          uploads.complete(CONNECTION_ID, (restarted as { uploadId: string }).uploadId, {
            parts: [PART],
          }),
        ).resolves.toMatchObject({ state: 'ready' })
        await expect(
          new RecordingMediaAuthService(db).replaceToken(CONNECTION_ID, ADMIN_ID),
        ).resolves.toMatchObject({ token: expect.stringMatching(/^mrmt_/) })
      },
    )
    expect(await artifactStatus()).toBe('ready')
  })
})
