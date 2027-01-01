import { Logger } from '@nestjs/common'
import { type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../../database/database.service'
import { interviewRecordings, recordingMediaArtifacts } from '../../database/schema'
import {
  MEETING_RECORDER_RECORDING_PURGE_BATCH,
  MEETING_RECORDER_RECORDING_RETENTION_MONTHS,
  MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS,
  meetingRecorderReceiptRetentionCutoff,
  meetingRecorderRecordingRetentionCutoff,
  MeetingRecorderRetentionCronService,
} from './meeting-recorder-retention.cron'
import { purgeOrphanMediaInTx, purgeRecordingsInTx } from './media/recording-media-purge.service'

vi.mock('./media/recording-media-purge.service', async (original) => ({
  ...(await original<typeof import('./media/recording-media-purge.service')>()),
  purgeRecordingsInTx: vi.fn(),
  purgeOrphanMediaInTx: vi.fn(),
}))
const purgeMock = vi.mocked(purgeRecordingsInTx)
const orphanMock = vi.mocked(purgeOrphanMediaInTx)

function dbReturning(rows: unknown[]) {
  const returning = vi.fn().mockResolvedValue(rows)
  const where = vi.fn().mockReturnValue({ returning })
  const deleteRows = vi.fn().mockReturnValue({ where })
  return {
    db: { db: { delete: deleteRows } } as unknown as DatabaseService,
    deleteRows,
    where,
    returning,
  }
}

describe('MeetingRecorderRetentionCronService', () => {
  it('uses an exact 30-day retention cutoff', () => {
    const now = new Date('2026-10-08T12:00:00.000Z')

    expect(MEETING_RECORDER_WEBHOOK_RECEIPT_RETENTION_DAYS).toBe(30)
    expect(meetingRecorderReceiptRetentionCutoff(now).toISOString()).toBe(
      '2026-09-08T12:00:00.000Z',
    )
  })

  it('deletes expired receipts and returns the affected row count', async () => {
    const ctx = dbReturning([{ id: 'one' }, { id: 'two' }])
    const service = new MeetingRecorderRetentionCronService(ctx.db)

    await expect(service.purgeExpiredReceipts(new Date('2026-10-08T12:00:00.000Z'))).resolves.toBe(
      2,
    )
    expect(ctx.deleteRows).toHaveBeenCalledOnce()
    expect(ctx.where).toHaveBeenCalledOnce()
    expect(ctx.returning).toHaveBeenCalledOnce()
  })

  it('logs the number of deleted receipts after a successful retention cycle', async () => {
    const service = new MeetingRecorderRetentionCronService(dbReturning([]).db)
    vi.spyOn(service, 'purgeExpiredReceipts').mockResolvedValue(3)
    const logger = (service as unknown as { logger: Logger }).logger
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)

    await expect(service.handleRetention()).resolves.toBeUndefined()

    expect(log).toHaveBeenCalledWith('Meeting Recorder receipt retention: deleted 3 row(s)')
  })

  it('logs failures and lets the next cron cycle retry', async () => {
    const service = new MeetingRecorderRetentionCronService(dbReturning([]).db)
    const failure = new Error('database unavailable')
    vi.spyOn(service, 'purgeExpiredReceipts').mockRejectedValue(failure)
    const logger = (service as unknown as { logger: Logger }).logger
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await expect(service.handleRetention()).resolves.toBeUndefined()

    expect(error).toHaveBeenCalledWith(
      'Meeting Recorder receipt retention cron failed; will retry next cycle',
      failure.stack,
    )
  })

  it('stringifies non-Error retention failures for logging', async () => {
    const service = new MeetingRecorderRetentionCronService(dbReturning([]).db)
    vi.spyOn(service, 'purgeExpiredReceipts').mockRejectedValue('database unavailable')
    const logger = (service as unknown as { logger: Logger }).logger
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await service.handleRetention()

    expect(error).toHaveBeenCalledWith(
      'Meeting Recorder receipt retention cron failed; will retry next cycle',
      'database unavailable',
    )
  })
})

function recordingPages(pages: Array<Array<{ id: string }>>) {
  const filters: SQL[] = []
  const limits: number[] = []
  let call = 0
  const select = vi.fn((_columns: Record<string, unknown>) => ({
    from: () => ({
      where: (filter: SQL) => {
        filters.push(filter)
        // No `offset` on the chain: calling it would throw (keyset only).
        return {
          orderBy: () => ({
            limit: (n: number) => {
              limits.push(n)
              return Promise.resolve(pages[call++] ?? [])
            },
          }),
        }
      },
    }),
  }))
  const transaction = vi.fn((run: (tx: unknown) => Promise<unknown>) => run('tx'))
  return {
    db: { db: { select, transaction } } as unknown as DatabaseService,
    filters,
    limits,
    select,
    transaction,
  }
}

function ids(prefix: string, n: number): Array<{ id: string }> {
  return Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${String(i).padStart(4, '0')}` }))
}

function renderFilter(filter: SQL) {
  return new PgDialect().sqlToQuery(filter)
}

describe('MeetingRecorderRetentionCronService recording retention (backlog 280)', () => {
  const now = new Date('2026-12-17T10:00:00.000Z')

  beforeEach(() => {
    purgeMock.mockReset()
    purgeMock.mockImplementation((_tx, recordingIds) =>
      Promise.resolve({ recordings: [], purgedIds: [...recordingIds], artifacts: [] }),
    )
  })

  it('keeps recordings for 12 months, counted in calendar months', () => {
    expect(MEETING_RECORDER_RECORDING_RETENTION_MONTHS).toBe(12)
    expect(meetingRecorderRecordingRetentionCutoff(now)?.toISOString()).toBe(
      '2025-12-17T10:00:00.000Z',
    )
  })

  it('clamps a day the cutoff month does not have to its last day, so nothing goes early', () => {
    expect(
      meetingRecorderRecordingRetentionCutoff(new Date('2028-02-29T04:15:00.000Z'))?.toISOString(),
    ).toBe('2027-02-28T04:15:00.000Z')
    expect(
      meetingRecorderRecordingRetentionCutoff(new Date('2028-03-31T04:15:00.000Z'))?.toISOString(),
    ).toBe('2027-03-31T04:15:00.000Z')
  })

  it('returns no cutoff for an invalid clock', () => {
    expect(meetingRecorderRecordingRetentionCutoff(new Date(Number.NaN))).toBeNull()
  })

  it('purges nothing and never queries when the cutoff cannot be computed', async () => {
    const ctx = recordingPages([ids('a', 3)])
    const service = new MeetingRecorderRetentionCronService(ctx.db)
    const logger = (service as unknown as { logger: Logger }).logger
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await expect(service.purgeExpiredRecordings(new Date(Number.NaN))).resolves.toEqual({
      purged: 0,
      batches: 0,
      failedBatches: 0,
      failedRecordings: 0,
    })
    expect(ctx.select).not.toHaveBeenCalled()
    expect(purgeMock).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith(
      'Meeting Recorder recording retention: no valid cutoff; purged nothing',
    )
  })

  it('walks full batches by an id keyset and stops on the first short batch', async () => {
    const full1 = ids('a', MEETING_RECORDER_RECORDING_PURGE_BATCH)
    const full2 = ids('b', MEETING_RECORDER_RECORDING_PURGE_BATCH)
    const short = ids('c', 7)
    const ctx = recordingPages([full1, full2, short, ids('d', 3)])
    const service = new MeetingRecorderRetentionCronService(ctx.db)

    await expect(service.purgeExpiredRecordings(now)).resolves.toEqual({
      purged: 2 * MEETING_RECORDER_RECORDING_PURGE_BATCH + 7,
      batches: 3,
      failedBatches: 0,
      failedRecordings: 0,
    })

    expect(ctx.select).toHaveBeenCalledTimes(3)
    expect(ctx.select).toHaveBeenCalledWith({ id: interviewRecordings.id })
    expect(ctx.limits).toEqual([
      MEETING_RECORDER_RECORDING_PURGE_BATCH,
      MEETING_RECORDER_RECORDING_PURGE_BATCH,
      MEETING_RECORDER_RECORDING_PURGE_BATCH,
    ])
    expect(ctx.transaction).toHaveBeenCalledTimes(3)

    const [first, second, third] = ctx.filters.map(renderFilter)
    const cutoff = meetingRecorderRecordingRetentionCutoff(now)!.toISOString()
    // First page has no cursor; later pages continue strictly after the last id seen.
    expect(first!.sql).toContain('"purged_at" is null')
    // Our own clock at arrival; the recorder's start date never decides a deletion.
    expect(first!.sql).toContain('"created_at" < $1')
    expect(first!.sql).not.toContain('"started_at"')
    expect(first!.sql).not.toContain('"id" >')
    expect(first!.params).toEqual([cutoff])
    expect(second!.sql).toContain('"id" >')
    expect(second!.params).toEqual([cutoff, full1.at(-1)!.id])
    expect(third!.params).toEqual([cutoff, full2.at(-1)!.id])
    for (const query of [first!, second!, third!]) {
      expect(query.sql.toLowerCase()).not.toContain('offset')
    }

    expect(purgeMock).toHaveBeenNthCalledWith(
      1,
      'tx',
      full1.map((row) => row.id),
      { actorUserId: null, now, reason: 'retention' },
    )
    expect(purgeMock).toHaveBeenNthCalledWith(
      3,
      'tx',
      short.map((row) => row.id),
      { actorUserId: null, now, reason: 'retention' },
    )
  })

  it('stops at once when nothing is expired', async () => {
    const ctx = recordingPages([[]])
    const service = new MeetingRecorderRetentionCronService(ctx.db)

    await expect(service.purgeExpiredRecordings(now)).resolves.toEqual({
      purged: 0,
      batches: 0,
      failedBatches: 0,
      failedRecordings: 0,
    })
    expect(ctx.select).toHaveBeenCalledOnce()
    expect(ctx.transaction).not.toHaveBeenCalled()
  })

  it('stops after an exactly-full last batch when the next page is empty', async () => {
    const ctx = recordingPages([ids('a', MEETING_RECORDER_RECORDING_PURGE_BATCH), []])
    const service = new MeetingRecorderRetentionCronService(ctx.db)

    await expect(service.purgeExpiredRecordings(now)).resolves.toMatchObject({
      purged: MEETING_RECORDER_RECORDING_PURGE_BATCH,
      batches: 1,
    })
    expect(ctx.select).toHaveBeenCalledTimes(2)
  })

  it('counts only newly purged rows', async () => {
    purgeMock.mockResolvedValueOnce({ recordings: [], purgedIds: ['a-0000'], artifacts: [] })
    const ctx = recordingPages([ids('a', 2)])
    const service = new MeetingRecorderRetentionCronService(ctx.db)

    await expect(service.purgeExpiredRecordings(now)).resolves.toMatchObject({ purged: 1 })
  })

  it('retries a failed batch one recording at a time, counts the ones that still fail without logging an id and keeps going', async () => {
    const failure = new Error('bad row')
    const full = ids('a', MEETING_RECORDER_RECORDING_PURGE_BATCH)
    const bad = [full[3]!.id, full[9]!.id]
    purgeMock.mockImplementation((_tx, recordingIds) =>
      recordingIds.some((id) => bad.includes(id))
        ? Promise.reject(failure)
        : Promise.resolve({ recordings: [], purgedIds: [...recordingIds], artifacts: [] }),
    )
    const ctx = recordingPages([full, ids('b', 2)])
    const service = new MeetingRecorderRetentionCronService(ctx.db)
    const logger = (service as unknown as { logger: Logger }).logger
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await expect(service.purgeExpiredRecordings(now)).resolves.toEqual({
      purged: MEETING_RECORDER_RECORDING_PURGE_BATCH - 2 + 2,
      batches: 2,
      failedBatches: 1,
      failedRecordings: 2,
    })
    expect(renderFilter(ctx.filters[1]!).params).toContain(full.at(-1)!.id)
    // The failed batch, then one transaction per recording, then the next batch.
    expect(ctx.transaction).toHaveBeenCalledTimes(1 + MEETING_RECORDER_RECORDING_PURGE_BATCH + 1)
    expect(purgeMock).toHaveBeenNthCalledWith(2, 'tx', [full[0]!.id], {
      actorUserId: null,
      now,
      reason: 'retention',
    })
    expect(error.mock.calls).toEqual([
      [
        `Meeting Recorder recording retention: batch of ${MEETING_RECORDER_RECORDING_PURGE_BATCH} failed; retrying one by one`,
        failure.stack,
      ],
      ...bad.map(() => [
        'Meeting Recorder recording retention: 1 recording failed; will retry next cycle',
        failure.stack,
      ]),
    ])
  })

  it('logs the counts after a recording retention cycle', async () => {
    const service = new MeetingRecorderRetentionCronService(recordingPages([]).db)
    vi.spyOn(service, 'purgeExpiredRecordings').mockResolvedValue({
      purged: 4,
      batches: 2,
      failedBatches: 1,
      failedRecordings: 3,
    })
    const logger = (service as unknown as { logger: Logger }).logger
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)

    await service.handleRecordingRetention()

    expect(log).toHaveBeenCalledWith(
      'Meeting Recorder recording retention: purged 4 recording(s) in 2 batch(es), 1 failed batch(es), 3 recording(s) still failed',
    )
  })

  it('logs a failed recording retention cycle, still expires media and lets the next run retry', async () => {
    const service = new MeetingRecorderRetentionCronService(recordingPages([]).db)
    const failure = new Error('database unavailable')
    vi.spyOn(service, 'purgeExpiredRecordings').mockRejectedValue(failure)
    vi.spyOn(service, 'purgeExpiredOrphanMedia').mockResolvedValue({ purged: 5, failedBatches: 1 })
    const logger = (service as unknown as { logger: Logger }).logger
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const log = vi.spyOn(logger, 'log').mockImplementation(() => undefined)

    await expect(service.handleRecordingRetention()).resolves.toBeUndefined()

    expect(error.mock.calls).toEqual([
      ['Meeting Recorder recording retention cron failed; will retry next cycle', failure.stack],
    ])
    expect(log.mock.calls).toEqual([
      [
        'Meeting Recorder media retention: expired 5 file(s) without a recording, 1 failed batch(es)',
      ],
    ])
  })
})

describe('MeetingRecorderRetentionCronService media without a recording (backlog 280)', () => {
  const now = new Date('2026-12-17T10:00:00.000Z')
  const cutoff = meetingRecorderRecordingRetentionCutoff(now)!

  beforeEach(() => {
    orphanMock.mockReset()
    orphanMock.mockImplementation((_tx, artifacts) => Promise.resolve(artifacts.length))
  })

  it('walks keyset batches of expired, unclaimed media and goes on after a failed batch', async () => {
    const failure = new Error('deadlock')
    const full = ids('a', MEETING_RECORDER_RECORDING_PURGE_BATCH)
    const short = ids('b', 2)
    orphanMock.mockRejectedValueOnce(failure)
    const ctx = recordingPages([full, short, ids('c', 1)])
    const service = new MeetingRecorderRetentionCronService(ctx.db)
    const logger = (service as unknown as { logger: Logger }).logger
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await expect(service.purgeExpiredOrphanMedia(now)).resolves.toEqual({
      purged: 2,
      failedBatches: 1,
    })

    expect(ctx.select).toHaveBeenCalledWith({
      id: recordingMediaArtifacts.id,
      connectionId: recordingMediaArtifacts.connectionId,
    })
    expect(ctx.limits).toEqual([
      MEETING_RECORDER_RECORDING_PURGE_BATCH,
      MEETING_RECORDER_RECORDING_PURGE_BATCH,
    ])
    const [first, second] = ctx.filters.map(renderFilter)
    expect(first!.params).toEqual([cutoff.toISOString(), 'purging', 'purged'])
    expect(second!.params).toEqual([...first!.params, full.at(-1)!.id])
    expect(second!.sql).toContain('"id" >')
    expect(orphanMock.mock.calls).toEqual([
      ['tx', full, cutoff],
      ['tx', short, cutoff],
    ])
    expect(error.mock.calls).toEqual([
      [
        `Meeting Recorder media retention: batch of ${MEETING_RECORDER_RECORDING_PURGE_BATCH} failed; will retry next cycle`,
        failure.stack,
      ],
    ])
  })

  it('stops at once when nothing is expired', async () => {
    const ctx = recordingPages([[]])
    const service = new MeetingRecorderRetentionCronService(ctx.db)
    await expect(service.purgeExpiredOrphanMedia(now)).resolves.toEqual({
      purged: 0,
      failedBatches: 0,
    })
    expect(ctx.transaction).not.toHaveBeenCalled()
  })

  it('expires nothing and never queries when the cutoff cannot be computed', async () => {
    const ctx = recordingPages([ids('a', 1)])
    const service = new MeetingRecorderRetentionCronService(ctx.db)
    const logger = (service as unknown as { logger: Logger }).logger
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await expect(service.purgeExpiredOrphanMedia(new Date(Number.NaN))).resolves.toEqual({
      purged: 0,
      failedBatches: 0,
    })
    expect(ctx.select).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith(
      'Meeting Recorder media retention: no valid cutoff; expired nothing',
    )
  })

  it('logs a failed media cycle and lets the next run retry', async () => {
    const service = new MeetingRecorderRetentionCronService(recordingPages([[]]).db)
    const failure = new Error('database unavailable')
    vi.spyOn(service, 'purgeExpiredOrphanMedia').mockRejectedValue(failure)
    const logger = (service as unknown as { logger: Logger }).logger
    vi.spyOn(logger, 'log').mockImplementation(() => undefined)
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined)

    await expect(service.handleRecordingRetention()).resolves.toBeUndefined()

    expect(error.mock.calls).toEqual([
      ['Meeting Recorder media retention cron failed; will retry next cycle', failure.stack],
    ])
  })
})
