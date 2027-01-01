import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConfigService } from '@nestjs/config'
import type { DatabaseService } from '../database/database.service'
import {
  CLOSED_TICK_CYCLE_PURGE_SQL,
  FINISHED_WORK_PURGE_SQL,
  UNCLAIMED_AVAILABILITY_PURGE_SQL,
} from './retention'

const sweep = vi.fn()
vi.mock('./store/opportunity-purge', () => ({
  VACANCY_RETENTION_FAILURE_MARKER: 'vacancy_retention_purge_failed',
  purgeRetiredOpportunities: (...a: unknown[]) => sweep(...a),
}))

import {
  HOUSEKEEPING_PURGE_FAILURE_MARKER,
  VACANCY_RETENTION_CRON,
  VACANCY_RETENTION_FAILURE_MARKER,
  VacancyRetentionCronService,
} from './vacancy-retention.cron'

/** The caller of the sweep: which db it hands over, what it logs, that a failure never escapes. */
const inner = { execute: vi.fn(), transaction: vi.fn() }
const service = (availabilityOn?: boolean) =>
  new VacancyRetentionCronService(
    { db: inner } as unknown as DatabaseService,
    availabilityOn === undefined
      ? undefined
      : ({
          // Only the availability key answers, so a wrong key reads as OFF.
          get: (key: string) =>
            key === 'JOB_AVAILABILITY_RECONCILE_ENABLED' ? availabilityOn : undefined,
        } as unknown as ConfigService<never, true>),
  )
/** The raw SQL text of each `db.execute(sql.raw(...))` call, in order. */
const executed = (): string[] =>
  inner.execute.mock.calls.map((c) =>
    (c[0] as { queryChunks: { value: string[] }[] }).queryChunks
      .map((q) => q.value.join(''))
      .join(''),
  )

let log: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  sweep.mockReset()
  inner.execute.mockReset()
  inner.execute.mockResolvedValue({ rows: [] })
  log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
  error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('VacancyRetentionCronService', () => {
  it('runs daily at 04:43, a minute no other cron uses (CR-M-6)', () => {
    expect(VACANCY_RETENTION_CRON).toBe('43 4 * * *')
  })

  it('the housekeeping failure marker is the grep-able literal alerts search for', () => {
    expect(HOUSEKEEPING_PURGE_FAILURE_MARKER).toBe('job_sourcing_housekeeping_purge_failed')
  })

  it('VACANCY_RETENTION_ENABLED=false: the sweep does not run (SR-M-3)', async () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'false')
    await service().handleRetention()
    expect(sweep).not.toHaveBeenCalled()
    expect(log).toHaveBeenCalledWith(
      'Vacancy retention: VACANCY_RETENTION_ENABLED is false; nothing removed',
    )
  })

  it('VACANCY_RETENTION_ENABLED=true keeps the sweep on', async () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'true')
    sweep.mockResolvedValue({
      deleted: 0,
      tombstoned: 0,
      skipped: 0,
      failed: 0,
      records: 0,
      blobs: 0,
    })
    await service().handleRetention()
    expect(sweep).toHaveBeenCalledTimes(1)
  })

  it('sweeps with the application database and logs every count', async () => {
    sweep.mockResolvedValue({
      deleted: 3,
      tombstoned: 2,
      skipped: 4,
      failed: 1,
      records: 5,
      blobs: 6,
    })
    await service().handleRetention()
    expect(sweep).toHaveBeenCalledWith(
      inner,
      expect.objectContaining({ onError: expect.any(Function) }),
    )
    expect(log).toHaveBeenCalledWith(
      'Vacancy retention: deleted 3, tombstoned 2, skipped 4, failed 1 opportunity(ies); 5 unlinked record(s), 6 text blob(s)',
    )
    expect(error).not.toHaveBeenCalled()
  })

  it('logs a zero run too', async () => {
    sweep.mockResolvedValue({
      deleted: 0,
      tombstoned: 0,
      skipped: 0,
      failed: 0,
      records: 0,
      blobs: 0,
    })
    await service().handleRetention()
    expect(log).toHaveBeenCalledWith(
      'Vacancy retention: deleted 0, tombstoned 0, skipped 0, failed 0 opportunity(ies); 0 unlinked record(s), 0 text blob(s)',
    )
  })

  it('reports one failed row with the marker and its id, and the sweep result still logs', async () => {
    sweep.mockImplementation(
      async (_db: unknown, opts: { onError: (k: string, id: string, e: unknown) => void }) => {
        opts.onError('OPPORTUNITY', 'opp-1', new Error('boom'))
        return { deleted: 0, tombstoned: 0, skipped: 0, failed: 1, records: 0, blobs: 0 }
      },
    )
    await service().handleRetention()
    expect(error).toHaveBeenCalledTimes(1)
    const message = String(error.mock.calls[0]?.[0])
    expect(
      message.startsWith(
        `${VACANCY_RETENTION_FAILURE_MARKER} Vacancy retention skipped OPPORTUNITY opp-1;`,
      ),
    ).toBe(true)
    expect(log).toHaveBeenCalledWith(
      'Vacancy retention: deleted 0, tombstoned 0, skipped 0, failed 1 opportunity(ies); 0 unlinked record(s), 0 text blob(s)',
    )
  })

  it('never rethrows: a failure is logged with the marker and the next night retries', async () => {
    sweep.mockRejectedValue(new Error('boom'))
    await expect(service().handleRetention()).resolves.toBeUndefined()
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Vacancy retention:'))
    expect(error).toHaveBeenCalledTimes(1)
    const message = String(error.mock.calls[0]?.[0])
    expect(message.startsWith(`${VACANCY_RETENTION_FAILURE_MARKER} `)).toBe(true)
    expect(message).toContain('will retry next cycle')
    expect(VACANCY_RETENTION_FAILURE_MARKER).toBe('vacancy_retention_purge_failed')
  })

  describe('housekeeping purges (backlog 343(ii), 347 item 2, 470)', () => {
    const empty = { deleted: 0, tombstoned: 0, skipped: 0, failed: 0, records: 0, blobs: 0 }

    it('run even with VACANCY_RETENTION_ENABLED=false, and log their counts', async () => {
      vi.stubEnv('VACANCY_RETENTION_ENABLED', 'false')
      inner.execute
        .mockResolvedValueOnce({ rows: [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'c1' }, { id: 'c2' }] })
        .mockResolvedValueOnce({ rows: [{ id: 'w1' }] })
      await service(false).handleRetention()
      expect(sweep).not.toHaveBeenCalled()
      expect(executed()).toEqual([
        FINISHED_WORK_PURGE_SQL,
        CLOSED_TICK_CYCLE_PURGE_SQL,
        UNCLAIMED_AVAILABILITY_PURGE_SQL,
      ])
      expect(log).toHaveBeenCalledWith('Job sourcing retention: purged 3 finished work rows')
      expect(log).toHaveBeenCalledWith('Job sourcing retention: purged 2 tick cycles')
      expect(log).toHaveBeenCalledWith(
        'Job sourcing retention: purged 1 unclaimed availability work',
      )
      expect(error).not.toHaveBeenCalled()
    })

    it('no ConfigService reads as availability OFF, like the availability cron', async () => {
      sweep.mockResolvedValue(empty)
      await service().handleRetention()
      expect(executed()).toEqual([
        FINISHED_WORK_PURGE_SQL,
        CLOSED_TICK_CYCLE_PURGE_SQL,
        UNCLAIMED_AVAILABILITY_PURGE_SQL,
      ])
    })

    it('JOB_AVAILABILITY_RECONCILE_ENABLED on: unclaimed availability work is NOT purged', async () => {
      sweep.mockResolvedValue(empty)
      await service(true).handleRetention()
      expect(executed()).toEqual([FINISHED_WORK_PURGE_SQL, CLOSED_TICK_CYCLE_PURGE_SQL])
      expect(log).toHaveBeenCalledWith(
        'Job sourcing retention: purged 0 unclaimed availability work',
      )
    })

    it('one purge failing is logged with its marker; the others still run; nothing rethrows', async () => {
      sweep.mockResolvedValue(empty)
      inner.execute.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce({ rows: [] })
      await expect(service(false).handleRetention()).resolves.toBeUndefined()
      expect(executed()).toEqual([
        FINISHED_WORK_PURGE_SQL,
        CLOSED_TICK_CYCLE_PURGE_SQL,
        UNCLAIMED_AVAILABILITY_PURGE_SQL,
      ])
      expect(error).toHaveBeenCalledTimes(1)
      expect(String(error.mock.calls[0]?.[0])).toMatch(
        new RegExp(
          `^${HOUSEKEEPING_PURGE_FAILURE_MARKER} Job sourcing retention of finished work rows failed`,
        ),
      )
      expect(log).toHaveBeenCalledWith(
        'Job sourcing retention: purged 0 unclaimed availability work',
      )
    })
  })
})
