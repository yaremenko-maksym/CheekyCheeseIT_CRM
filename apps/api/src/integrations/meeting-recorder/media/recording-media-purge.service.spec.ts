import { GoneException, Logger, ServiceUnavailableException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../../../database/database.service'
import {
  interviewRecordings,
  interviews,
  meetingRecorderAuditLog,
  meetingRecorderConnections,
  recordingMediaArtifacts,
  recordingMediaUploads,
} from '../../../database/schema'
import type { DrizzleTx } from '../../../database/types'
import {
  purgeInterviewRecordingsInTx,
  purgeOrphanMediaInTx,
  purgeRecordingsInTx,
  RecordingMediaPurgeService,
} from './recording-media-purge.service'

const artifact = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  connectionId: '11111111-1111-4111-8111-111111111111',
  externalRecordingId: 'recording_22222222-2222-4222-8222-222222222222',
  storageKey:
    'meeting-recordings/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/current',
}
const recordingId = '33333333-3333-4333-8333-333333333333'

function cleanupFixture(
  attempts: Array<{
    id: string
    storageKey: string
    storageUploadId: string
    status: string
    updatedAt: Date
  }>,
  options: { transitioned?: boolean } = {},
) {
  const selections: Record<string, unknown>[] = []
  const where = vi.fn().mockResolvedValue(attempts)
  const select = vi.fn((selection: Record<string, unknown>) => {
    selections.push(selection)
    return {
      from: vi.fn().mockReturnValue({ where }),
    }
  })
  const updates: Array<{ table: unknown; values: unknown }> = []
  const recordingLocks: Array<{
    table: unknown
    columns: unknown
    params: unknown
    mode: string
    updatesBefore: number
  }> = []
  const txSelect = vi.fn((columns: unknown) => ({
    from: (table: unknown) => ({
      where: (filter: unknown) => ({
        for: async (mode: string) => {
          recordingLocks.push({
            table,
            columns,
            params: new PgDialect().sqlToQuery(filter as never).params,
            mode,
            updatesBefore: updates.length,
          })
          return []
        },
      }),
    }),
  }))
  const updateFilters: Array<{ table: unknown; filter: unknown }> = []
  const returningSelections: Array<{ table: unknown; selection: Record<string, unknown> }> = []
  const update = vi.fn((table: unknown) => ({
    set: (values: unknown) => {
      updates.push({ table, values })
      return {
        where: vi.fn((filter: unknown) => {
          updateFilters.push({ table, filter })
          return {
            returning: vi.fn((selection: Record<string, unknown>) => {
              returningSelections.push({ table, selection })
              return Promise.resolve(
                table === recordingMediaArtifacts && options.transitioned !== false
                  ? [{ id: artifact.id }]
                  : [],
              )
            }),
          }
        }),
      }
    },
  }))
  const auditValues = vi.fn().mockResolvedValue(undefined)
  const insert = vi.fn((table: unknown) => {
    expect(table).toBe(meetingRecorderAuditLog)
    return { values: auditValues }
  })
  const tx = { select: txSelect, update, insert }
  const transaction = vi.fn(async (callback: (value: typeof tx) => Promise<unknown>) =>
    callback(tx),
  )
  const db = { db: { select, transaction } } as unknown as DatabaseService
  const storage = {
    abort: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn().mockResolvedValue(undefined),
  }
  return {
    db,
    storage,
    selections,
    updates,
    recordingLocks,
    updateFilters,
    returningSelections,
    auditValues,
    transaction,
  }
}

describe('recording media purge', () => {
  it('SR-M-2: deletes every owned attempt key idempotently and audits the durable transition', async () => {
    const attemptKey = `${artifact.storageKey}-old`
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: attemptKey,
        storageUploadId: 'provider-upload',
        status: 'uploading',
        updatedAt: new Date('2026-10-24T10:00:00.000Z'),
      },
    ])
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).resolves.toBe(true)

    expect(ctx.storage.abort).toHaveBeenCalledWith(attemptKey, 'provider-upload')
    expect(ctx.selections).toEqual([
      {
        id: recordingMediaUploads.id,
        storageKey: recordingMediaUploads.storageKey,
        storageUploadId: recordingMediaUploads.storageUploadId,
        status: recordingMediaUploads.status,
        updatedAt: recordingMediaUploads.updatedAt,
      },
    ])
    expect(ctx.storage.delete.mock.calls.map(([key]) => key).sort()).toEqual(
      [artifact.storageKey, attemptKey].sort(),
    )
    expect(ctx.storage.abort.mock.invocationCallOrder[0]).toBeLessThan(
      ctx.storage.delete.mock.invocationCallOrder[0]!,
    )
    // Recording, artifact, uploads: the lock order every other path takes (CR-M-2, PR #1698).
    expect(ctx.recordingLocks).toEqual([
      {
        table: interviewRecordings,
        columns: { id: interviewRecordings.id },
        params: [recordingId],
        mode: 'key share',
        updatesBefore: 0,
      },
    ])
    expect(ctx.updates).toEqual([
      { table: recordingMediaArtifacts, values: { status: 'purged' } },
      { table: recordingMediaUploads, values: expect.objectContaining({ status: 'aborted' }) },
    ])
    expect(ctx.auditValues).toHaveBeenCalledWith({
      action: 'media-purged',
      actorUserId: null,
      connectionId: artifact.connectionId,
      interviewRecordingId: recordingId,
      metadata: { artifactId: artifact.id },
    })
    const artifactTransition = ctx.updateFilters.find(
      (record) => record.table === recordingMediaArtifacts,
    )
    expect(artifactTransition).toBeDefined()
    expect(new PgDialect().sqlToQuery(artifactTransition!.filter as never).params).toEqual([
      artifact.id,
      'purging',
    ])
    expect(ctx.returningSelections).toEqual([
      { table: recordingMediaArtifacts, selection: { id: recordingMediaArtifacts.id } },
    ])
  })

  it('SR-M-2: leaves the durable purging state untouched on provider failure so retry can finish', async () => {
    const ctx = cleanupFixture([])
    ctx.storage.delete.mockRejectedValueOnce(new Error('provider unavailable'))
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).rejects.toThrow('provider unavailable')
    expect(ctx.transaction).not.toHaveBeenCalled()

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:15:00.000Z')),
    ).resolves.toBe(true)
    expect(ctx.transaction).toHaveBeenCalledOnce()
  })

  it('SR-M-2: does not delete while an already-issued UploadPart capability may still target an open multipart session', async () => {
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: artifact.storageKey,
        storageUploadId: 'provider-upload',
        status: 'uploading',
        updatedAt: new Date('2026-10-24T10:00:00.000Z'),
      },
    ])
    ctx.storage.abort.mockRejectedValueOnce(new Error('abort unavailable'))
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).rejects.toThrow('abort unavailable')
    expect(ctx.storage.delete).not.toHaveBeenCalled()
    expect(ctx.transaction).not.toHaveBeenCalled()
  })

  it('SR-M-2: refuses to touch a key outside the owned recording artifact prefix', async () => {
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: 'documents/do-not-delete',
        storageUploadId: 'provider-upload',
        status: 'expired',
        updatedAt: new Date('2026-10-24T10:00:00.000Z'),
      },
    ])
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).rejects.toThrow('Unsafe media purge key')
    expect(ctx.storage.abort).not.toHaveBeenCalled()
    expect(ctx.storage.delete).not.toHaveBeenCalled()
  })

  it('SR-M-2: refuses a sibling artifact key under the same connection prefix', async () => {
    const siblingKey =
      'meeting-recordings/11111111-1111-4111-8111-111111111111/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab/attempt'
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: siblingKey,
        storageUploadId: 'provider-upload',
        status: 'expired',
        updatedAt: new Date('2026-10-24T10:00:00.000Z'),
      },
    ])
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).rejects.toThrow('Unsafe media purge key')
    expect(ctx.storage.abort).not.toHaveBeenCalled()
    expect(ctx.storage.delete).not.toHaveBeenCalled()
  })

  it('SR-M-2: defers a fresh completion lease so provider completion cannot recreate a deleted object', async () => {
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: artifact.storageKey,
        storageUploadId: 'provider-upload',
        status: 'completing',
        updatedAt: new Date('2026-10-24T12:09:00.001Z'),
      },
    ])
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).resolves.toBe(false)
    expect(ctx.storage.abort).not.toHaveBeenCalled()
    expect(ctx.storage.delete).not.toHaveBeenCalled()
    expect(ctx.transaction).not.toHaveBeenCalled()
  })

  it('SR-M-2: does not treat a fresh non-completing attempt as an active completion lease', async () => {
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: artifact.storageKey,
        storageUploadId: 'provider-upload',
        status: 'ready',
        updatedAt: new Date('2026-10-24T12:09:59.999Z'),
      },
    ])
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).resolves.toBe(true)
    expect(ctx.storage.abort).not.toHaveBeenCalled()
    expect(ctx.storage.delete).toHaveBeenCalledWith(artifact.storageKey)
  })

  it('SR-M-2: allows purge when a completion lease is exactly at the expiry boundary', async () => {
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: artifact.storageKey,
        storageUploadId: 'provider-upload',
        status: 'completing',
        updatedAt: new Date('2026-10-24T12:08:00.000Z'),
      },
    ])
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).resolves.toBe(true)
    expect(ctx.storage.abort).toHaveBeenCalledWith(artifact.storageKey, 'provider-upload')
  })

  it('SR-M-2: treats an already-missing multipart session as an idempotent abort', async () => {
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: artifact.storageKey,
        storageUploadId: 'missing-upload',
        status: 'expired',
        updatedAt: new Date('2026-10-24T10:00:00.000Z'),
      },
    ])
    ctx.storage.abort.mockRejectedValueOnce(new GoneException({ code: 'MEDIA_UPLOAD_EXPIRED' }))
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).resolves.toBe(true)
    expect(ctx.storage.delete).toHaveBeenCalled()
  })

  it('SR-M-2: rethrows a non-Gone HTTP failure from multipart abort', async () => {
    const ctx = cleanupFixture([
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        storageKey: artifact.storageKey,
        storageUploadId: 'provider-upload',
        status: 'expired',
        updatedAt: new Date('2026-10-24T10:00:00.000Z'),
      },
    ])
    ctx.storage.abort.mockRejectedValueOnce(new ServiceUnavailableException('provider unavailable'))
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).rejects.toMatchObject({ status: 503 })
    expect(ctx.storage.delete).not.toHaveBeenCalled()
  })

  it('SR-M-2: touches no upload and does not audit when another worker already completed the durable transition', async () => {
    const ctx = cleanupFixture([], { transitioned: false })
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(
      service.cleanupArtifact(artifact, recordingId, new Date('2026-10-24T12:10:00.000Z')),
    ).resolves.toBe(true)
    expect(ctx.updates.map((entry) => entry.table)).toEqual([recordingMediaArtifacts])
    expect(ctx.auditValues).not.toHaveBeenCalled()
  })

  it('removes media that never had a recording: no recording to lock, and the audit row names none', async () => {
    const ctx = cleanupFixture([])
    const service = new RecordingMediaPurgeService(ctx.db, ctx.storage as never)

    await expect(service.cleanupArtifact(artifact, null)).resolves.toBe(true)

    expect(ctx.storage.delete).toHaveBeenCalledWith(artifact.storageKey)
    expect(ctx.recordingLocks).toEqual([])
    expect(ctx.auditValues).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'media-purged', interviewRecordingId: null }),
    )
  })
})

describe('purgeOrphanMediaInTx', () => {
  it('locks the distinct connections, then marks only media that is still expired and unclaimed', async () => {
    const other = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', connectionId: CONN_B }
    const same = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', connectionId: CONN_A }
    const batch = [artifact, same, other]
    const cutoff = new Date('2025-12-27T04:15:00.000Z')
    // One of the three found its recording before the lock, so the UPDATE returns two.
    const ctx = purgeTx({ selects: [[]], artifacts: [artifact, other] })

    await expect(purgeOrphanMediaInTx(ctx.tx, batch, cutoff)).resolves.toBe(2)

    expect(ctx.selectedTables).toEqual([meetingRecorderConnections])
    expect(ctx.selectedColumns).toEqual([['id']])
    expect(ctx.returnedColumns).toEqual([['id']])
    expect(ctx.lockModes).toEqual(['no key update'])
    expect(params(ctx.selectWheres[0])).toEqual([CONN_A, CONN_B])
    expect(ctx.updates).toHaveLength(1)
    const [update] = ctx.updates
    expect(update?.table).toBe(recordingMediaArtifacts)
    expect(update?.values).toEqual({ status: 'purging', filename: '', requestFingerprint: '' })
    expect(params(update?.filter)).toEqual([
      artifact.id,
      same.id,
      other.id,
      cutoff.toISOString(),
      'purging',
      'purged',
    ])
    expect(new PgDialect().sqlToQuery(update?.filter as never).sql).toContain(
      'not exists (select 1 from "interview_recordings"',
    )
  })
})

const CONN_A = '11111111-1111-4111-8111-111111111111'
const CONN_B = '22222222-2222-4222-8222-222222222222'
const REC_1 = '33333333-3333-4333-8333-333333333331'
const REC_2 = '33333333-3333-4333-8333-333333333332'

/** Only the selected columns come back, as from the database. */
function project(rows: unknown[], columns: Record<string, unknown>): unknown[] {
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row as object).filter(([key]) => key in columns)),
  )
}

/**
 * A tx double for `purgeRecordingsInTx`: each `select` chain resolves the next queued
 * result; `update(...).returning()` resolves by table. Every `where` filter is kept so the
 * test can read the bound parameters.
 */
function purgeTx(opts: {
  selects: unknown[][]
  purged?: Array<{ id: string; connectionId: string }>
  artifacts?: unknown[]
}) {
  const selectWheres: unknown[] = []
  const lockModes: string[] = []
  const selectedColumns: string[][] = []
  const selectedTables: unknown[] = []
  const selectQueue = [...opts.selects]
  const select = vi.fn((columns: Record<string, unknown>) => {
    selectedColumns.push(Object.keys(columns))
    const result = project(selectQueue.shift() ?? [], columns)
    const chain = {
      from: (table: unknown) => (selectedTables.push(table), chain),
      where: (filter: unknown) => (selectWheres.push(filter), chain),
      orderBy: () => chain,
      for: (mode: string) => (lockModes.push(mode), chain),
      then: (resolve: (rows: unknown[]) => unknown) => resolve(result),
    }
    return chain
  })
  const updates: Array<{ table: unknown; values: unknown; filter?: unknown }> = []
  const returnedColumns: string[][] = []
  const update = vi.fn((table: unknown) => ({
    set: (values: unknown) => ({
      where: (filter: unknown) => {
        updates.push({ table, values, filter })
        return {
          returning: (columns: Record<string, unknown>) => {
            returnedColumns.push(Object.keys(columns))
            return Promise.resolve(
              project(
                (table === interviewRecordings ? opts.purged : opts.artifacts) ?? [],
                columns,
              ),
            )
          },
        }
      },
    }),
  }))
  const auditValues = vi.fn().mockResolvedValue(undefined)
  const insert = vi.fn(() => ({ values: auditValues }))
  const tx = { select, update, insert } as unknown as DrizzleTx
  return {
    tx,
    select,
    selectedColumns,
    selectedTables,
    selectWheres,
    lockModes,
    update,
    updates,
    returnedColumns,
    insert,
    auditValues,
  }
}

const params = (filter: unknown) => new PgDialect().sqlToQuery(filter as never).params

describe('purgeRecordingsInTx (backlog 280)', () => {
  const now = new Date('2026-12-17T10:00:00.000Z')

  it('does nothing for an empty id list', async () => {
    const ctx = purgeTx({ selects: [] })
    await expect(purgeRecordingsInTx(ctx.tx, [], { actorUserId: null, now })).resolves.toEqual({
      recordings: [],
      purgedIds: [],
      artifacts: [],
    })
    expect(ctx.select).not.toHaveBeenCalled()
  })

  it('takes no lock and writes nothing when no recording exists', async () => {
    const ctx = purgeTx({ selects: [[]] })
    await expect(purgeRecordingsInTx(ctx.tx, [REC_1], { actorUserId: null, now })).resolves.toEqual(
      { recordings: [], purgedIds: [], artifacts: [] },
    )
    expect(ctx.select).toHaveBeenCalledOnce()
    expect(ctx.update).not.toHaveBeenCalled()
  })

  it('writes nothing when the rows vanished between the read and the lock', async () => {
    const ctx = purgeTx({ selects: [[{ connectionId: CONN_A }], [], []] })
    await expect(purgeRecordingsInTx(ctx.tx, [REC_1], { actorUserId: null, now })).resolves.toEqual(
      { recordings: [], purgedIds: [], artifacts: [] },
    )
    expect(ctx.update).not.toHaveBeenCalled()
  })

  it('locks distinct connections in id order, then the recordings, and tombstones only unpurged rows', async () => {
    const recordings = [
      { id: REC_1, connectionId: CONN_B, externalRecordingId: 'ext-1' },
      { id: REC_2, connectionId: CONN_A, externalRecordingId: 'ext-2' },
    ]
    const artifacts = [
      { id: 'art', connectionId: CONN_B, externalRecordingId: 'ext-1', storageKey: 'key-1' },
    ]
    const ctx = purgeTx({
      selects: [
        [{ connectionId: CONN_B }, { connectionId: CONN_A }, { connectionId: CONN_B }],
        [],
        // Without `linkedToInterviewId` the link does not matter.
        [
          { ...recordings[0], interviewId: 'interview-1' },
          { ...recordings[1], interviewId: null },
        ],
      ],
      purged: [{ id: REC_2, connectionId: CONN_A }],
      artifacts,
    })

    const result = await purgeRecordingsInTx(ctx.tx, [REC_2, REC_1, REC_2], {
      actorUserId: 'actor-1',
      now,
      reason: 'interview-deleted',
    })

    expect(result).toEqual({ recordings, purgedIds: [REC_2], artifacts })
    expect(params(ctx.selectWheres[0])).toEqual([REC_2, REC_1])
    expect(params(ctx.selectWheres[1])).toEqual([CONN_A, CONN_B])
    expect(ctx.lockModes).toEqual(['no key update', 'update'])
    expect(ctx.selectedColumns).toEqual([
      ['connectionId'],
      ['id'],
      ['id', 'interviewId', 'connectionId', 'externalRecordingId'],
    ])

    const [tombstone, media] = ctx.updates
    expect(tombstone?.table).toBe(interviewRecordings)
    expect(tombstone?.values).toEqual({
      snapshot: {},
      title: '',
      meetingId: null,
      meetingUrl: null,
      purgedAt: now,
      updatedAt: now,
    })
    expect(new PgDialect().sqlToQuery(tombstone?.filter as never).sql).toContain(
      '"purged_at" is null',
    )
    expect(params(tombstone?.filter)).toEqual([REC_1, REC_2])
    expect(media?.table).toBe(recordingMediaArtifacts)
    expect(media?.values).toEqual({ status: 'purging', filename: '', requestFingerprint: '' })
    expect(params(media?.filter)).toEqual([CONN_B, 'ext-1', CONN_A, 'ext-2', 'purged'])

    expect(ctx.insert).toHaveBeenCalledWith(meetingRecorderAuditLog)
    expect(ctx.auditValues).toHaveBeenCalledWith([
      {
        action: 'recording-purged',
        actorUserId: 'actor-1',
        connectionId: CONN_A,
        interviewRecordingId: REC_2,
        metadata: { reason: 'interview-deleted' },
      },
    ])
  })

  it('writes no audit row when every recording was already purged, and no metadata without a reason', async () => {
    const recordings = [{ id: REC_1, connectionId: CONN_A, externalRecordingId: 'ext-1' }]
    const already = purgeTx({ selects: [[{ connectionId: CONN_A }], [], recordings] })
    await purgeRecordingsInTx(already.tx, [REC_1], { actorUserId: null, now })
    expect(already.insert).not.toHaveBeenCalled()

    const fresh = purgeTx({
      selects: [[{ connectionId: CONN_A }], [], recordings],
      purged: [{ id: REC_1, connectionId: CONN_A }],
    })
    await purgeRecordingsInTx(fresh.tx, [REC_1], { actorUserId: 'admin', now })
    expect(fresh.auditValues).toHaveBeenCalledWith([
      {
        action: 'recording-purged',
        actorUserId: 'admin',
        connectionId: CONN_A,
        interviewRecordingId: REC_1,
      },
    ])
  })

  it('purgeInterviewRecordingsInTx locks only the card before it reads the linked ids, and purges only what is still linked once locked', async () => {
    const ctx = purgeTx({
      selects: [
        [],
        [{ id: REC_1 }, { id: REC_2 }],
        [{ connectionId: CONN_A }],
        [],
        [
          {
            id: REC_1,
            interviewId: 'interview-1',
            connectionId: CONN_A,
            externalRecordingId: 'ext-1',
          },
          // Relinked between the read and the lock.
          {
            id: REC_2,
            interviewId: 'interview-2',
            connectionId: CONN_A,
            externalRecordingId: 'ext-2',
          },
        ],
      ],
      purged: [{ id: REC_1, connectionId: CONN_A }],
    })
    const result = await purgeInterviewRecordingsInTx(ctx.tx, 'interview-1', 'actor-1', now)

    expect(result.recordings).toEqual([
      { id: REC_1, connectionId: CONN_A, externalRecordingId: 'ext-1' },
    ])
    expect(ctx.selectedTables.slice(0, 2)).toEqual([interviews, interviewRecordings])
    expect(ctx.selectedColumns.slice(0, 2)).toEqual([['id'], ['id']])
    expect(ctx.lockModes).toEqual(['update', 'no key update', 'update'])
    expect(params(ctx.selectWheres[0])).toEqual(['interview-1'])
    expect(params(ctx.selectWheres[1])).toEqual(['interview-1'])
    expect(params(ctx.selectWheres[2])).toEqual([REC_1, REC_2])
    expect(params(ctx.updates[0]?.filter)).toEqual([REC_1])
    expect(ctx.updates[0]?.values).toEqual({
      snapshot: {},
      title: '',
      meetingId: null,
      meetingUrl: null,
      purgedAt: now,
      updatedAt: now,
    })
    expect(params(ctx.updates[1]?.filter)).toEqual([CONN_A, 'ext-1', 'purged'])
    expect(ctx.auditValues).toHaveBeenCalledWith([
      {
        action: 'recording-purged',
        actorUserId: 'actor-1',
        connectionId: CONN_A,
        interviewRecordingId: REC_1,
        metadata: { reason: 'interview-deleted' },
      },
    ])
  })

  it('purgeInterviewRecordingsInTx writes nothing when every linked recording moved away before the lock', async () => {
    const ctx = purgeTx({
      selects: [
        [],
        [{ id: REC_1 }],
        [{ connectionId: CONN_A }],
        [],
        [{ id: REC_1, interviewId: null, connectionId: CONN_A, externalRecordingId: 'ext-1' }],
      ],
    })
    await expect(
      purgeInterviewRecordingsInTx(ctx.tx, 'interview-1', 'actor-1', now),
    ).resolves.toEqual({ recordings: [], purgedIds: [], artifacts: [] })
    expect(ctx.update).not.toHaveBeenCalled()
    expect(ctx.insert).not.toHaveBeenCalled()
  })

  it('purgeRecording purges the requested recording as the acting user', async () => {
    const ctx = purgeTx({
      selects: [
        [{ connectionId: CONN_A }],
        [],
        [{ id: REC_1, connectionId: CONN_A, externalRecordingId: 'ext-1' }],
      ],
      purged: [{ id: REC_1, connectionId: CONN_A }],
    })
    const db = {
      db: { transaction: (fn: (tx: DrizzleTx) => Promise<unknown>) => fn(ctx.tx) },
    } as unknown as DatabaseService
    const service = new RecordingMediaPurgeService(db, {} as never)

    await expect(service.purgeRecording(REC_1, 'admin')).resolves.toEqual({ state: 'purged' })

    expect(params(ctx.selectWheres[0])).toEqual([REC_1])
    expect(ctx.updates[0]?.values).toEqual({
      snapshot: {},
      title: '',
      meetingId: null,
      meetingUrl: null,
      purgedAt: expect.any(Date),
      updatedAt: expect.any(Date),
    })
    expect(ctx.auditValues).toHaveBeenCalledWith([
      {
        action: 'recording-purged',
        actorUserId: 'admin',
        connectionId: CONN_A,
        interviewRecordingId: REC_1,
      },
    ])
  })

  it('purgeRecording answers 404 for an unknown recording', async () => {
    const ctx = purgeTx({ selects: [[]] })
    const db = {
      db: { transaction: (fn: (tx: DrizzleTx) => Promise<unknown>) => fn(ctx.tx) },
    } as unknown as DatabaseService
    const service = new RecordingMediaPurgeService(db, {} as never)
    const err = await service.purgeRecording(REC_1, 'admin').catch((e: unknown) => e)
    expect((err as { getStatus?: () => number }).getStatus?.()).toBe(404)
  })
})

/**
 * `purging` rows behind the retry's own queries: the double honours the status, the id bound and
 * the limit of the scan. Deleting the object of a row `isFailing` names always fails.
 */
function retryFixture(total: number, isFailing: (index: number) => boolean, withRecording = true) {
  const rows = Array.from({ length: total }, (_, index) => {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    return {
      id,
      connectionId: CONN_A,
      externalRecordingId: `ext-${index}`,
      storageKey: `meeting-recordings/${CONN_A}/${id}/current`,
      status: 'purging',
    }
  })
  const failing = new Set(rows.filter((_, index) => isFailing(index)).map((row) => row.storageKey))
  const scans: string[] = []
  const auditValues = vi.fn().mockResolvedValue(undefined)

  const scan = (filter: unknown) => {
    const query = new PgDialect().sqlToQuery(filter as never)
    const [status, after] = query.params as [string, string | undefined]
    const matching = () => rows.filter((row) => row.status === status && (!after || row.id > after))
    const limit = async (count: number) => matching().slice(0, count)
    return {
      matching,
      limit,
      orderBy: (order: unknown) => {
        scans.push(`${query.sql} order by ${new PgDialect().sqlToQuery(order as never).sql}`)
        return { limit }
      },
    }
  }
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ for: async () => [] }) }) }),
    update: (table: unknown) => ({
      set: ({ status }: { status: string }) => ({
        where: (filter: unknown) => {
          if (table !== recordingMediaArtifacts) return Promise.resolve()
          const row = rows.find((candidate) => candidate.id === params(filter)[0])!
          row.status = status
          return { returning: async () => [{ id: row.id }] }
        },
      }),
    }),
    insert: () => ({ values: auditValues }),
  }
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: (filter: unknown) => {
          if (table === recordingMediaArtifacts) return scan(filter)
          if (table === recordingMediaUploads) return Promise.resolve([])
          return { limit: async () => (withRecording ? [{ id: recordingId }] : []) }
        },
      }),
    }),
    $count: async (_table: unknown, filter: unknown) => scan(filter).matching().length,
    transaction: (fn: (value: typeof tx) => Promise<unknown>) => fn(tx),
  }
  const deleteObject = vi.fn(async (key: string) => {
    if (failing.has(key)) throw new ServiceUnavailableException()
  })
  const service = new RecordingMediaPurgeService(
    { db } as unknown as DatabaseService,
    { delete: deleteObject } as never,
  )
  return { service, db, rows, scans, deleteObject, auditValues }
}

describe('retryPendingPurges reaches every pending artifact', () => {
  const log = vi.spyOn(Logger.prototype, 'log')
  const error = vi.spyOn(Logger.prototype, 'error')
  beforeEach(() => {
    log.mockReset()
    error.mockReset()
  })
  afterAll(() => {
    log.mockRestore()
    error.mockRestore()
  })

  it('purges a good artifact behind 100 that fail for good, in the next run', async () => {
    const { service, rows, deleteObject } = retryFixture(101, (index) => index < 100)

    await expect(service.retryPendingPurges()).resolves.toBe(0)
    expect(deleteObject).toHaveBeenCalledTimes(100)
    await expect(service.retryPendingPurges()).resolves.toBe(1)

    expect(deleteObject).toHaveBeenCalledTimes(101)
    expect(rows[100]?.status).toBe('purged')
  })

  it('walks past any number of failing artifacts, 100 a run, then starts over', async () => {
    const { service, rows, scans, deleteObject } = retryFixture(251, (index) => index < 250)
    const keys = (from: number, to: number) => rows.slice(from, to).map((row) => [row.storageKey])
    const nextRun = async () => {
      deleteObject.mockClear()
      const completed = await service.retryPendingPurges()
      return { completed, tried: deleteObject.mock.calls }
    }

    expect(await nextRun()).toEqual({ completed: 0, tried: keys(0, 100) })
    expect(await nextRun()).toEqual({ completed: 0, tried: keys(100, 200) })
    expect(await nextRun()).toEqual({ completed: 1, tried: keys(200, 251) })
    expect(await nextRun()).toEqual({ completed: 0, tried: keys(0, 100) })

    const table = '"recording_media_artifacts"'
    const start = `${table}."status" = $1 order by ${table}."id" asc`
    const onwards = `(${table}."status" = $1 and ${table}."id" > $2) order by ${table}."id" asc`
    expect(scans).toEqual([start, onwards, onwards, start])
  })

  it('says how many are left, without an id, when a run hits its limit, and nothing when it saw all', async () => {
    const full = retryFixture(102, () => true)
    await full.service.retryPendingPurges()
    expect(log.mock.calls).toEqual([
      ['Meeting Recorder media purge retry: limit of 100 reached, 2 left for the next run'],
    ])
    log.mockClear()

    await retryFixture(99, () => true).service.retryPendingPurges()
    expect(log).not.toHaveBeenCalled()
  })

  it('purges its batch also when the count of the rest fails (backlog 571)', async () => {
    const { service, db, deleteObject } = retryFixture(102, () => false)
    db.$count = () => Promise.reject(new Error('count failed'))
    await expect(service.retryPendingPurges()).rejects.toThrow('count failed')
    expect(deleteObject).toHaveBeenCalledTimes(100)
    expect(log).toHaveBeenCalledWith(
      'Meeting Recorder media purge retry: completed 100 artifact(s)',
    )
  })

  it.each([
    ['names the recording of the media', true, recordingId],
    ['names no recording for media that never had one', false, null],
  ])('%s in the audit row', async (_name, withRecording, interviewRecordingId) => {
    const { service, rows, auditValues } = retryFixture(1, () => false, withRecording)
    await expect(service.retryPendingPurges()).resolves.toBe(1)
    expect(rows[0]?.status).toBe('purged')
    expect(auditValues.mock.calls).toEqual([
      [expect.objectContaining({ action: 'media-purged', interviewRecordingId })],
    ])
  })

  it('starts over after a full batch that was also the last one', async () => {
    const { service, deleteObject } = retryFixture(100, () => true)
    await service.retryPendingPurges()
    expect(log).not.toHaveBeenCalled()
    await service.retryPendingPurges()
    expect(deleteObject).toHaveBeenCalledTimes(200)
  })

  it('never runs twice at once, though storage timeouts can make a run outlast the next tick', () => {
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        RecordingMediaPurgeService.prototype.retryPendingPurgesOnSchedule,
      ),
    ).toEqual({ cronTime: '*/5 * * * *', waitForCompletion: true })
  })
})
