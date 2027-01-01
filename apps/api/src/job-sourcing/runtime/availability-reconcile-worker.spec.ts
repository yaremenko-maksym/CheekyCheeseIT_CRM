import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const updateInventory = vi.fn()
const claim = vi.fn()
const complete = vi.fn()
const fail = vi.fn()

vi.mock('../availability/inventory-counter-updater', () => ({
  updateInventoryMissCounter: (...a: unknown[]) => updateInventory(...a),
}))
const reopen = vi.fn()
vi.mock('../availability/record-reopen-updater', () => ({
  reopenObservedRecord: (...a: unknown[]) => reopen(...a),
}))
const readWindowRun = vi.fn()
const expireWindow = vi.fn()
vi.mock('../availability/window-expiry-updater', () => ({
  readLatestWindowRun: (...a: unknown[]) => readWindowRun(...a),
  expireWindowRecord: (...a: unknown[]) => expireWindow(...a),
}))
vi.mock('../ownership/dirty-work.store', async (orig) => ({
  ...(await orig<typeof import('../ownership/dirty-work.store')>()),
  claimDirtyBatch: (...a: unknown[]) => claim(...a),
  completeDirty: (...a: unknown[]) => complete(...a),
  failDirty: (...a: unknown[]) => fail(...a),
}))
const purge = vi.fn()
vi.mock('../store/opportunity-purge', async (orig) => ({
  ...(await orig<typeof import('../store/opportunity-purge')>()),
  // The savepoint wrapper itself is pinned in opportunity-purge.spec; here only its outcome matters.
  purgeOpportunityInline: (...a: unknown[]) => purge(...a),
}))

import {
  AVAILABILITY_CLAIM_KINDS,
  OPPORTUNITY_AVAILABILITY_CHANGED_REASON,
  createAvailabilityReconcileSteps,
  reconcileOpportunityAvailability,
  reconcileSourceRecordAvailability,
  resolveInventoryInput,
} from './availability-reconcile-worker'
import type { ClaimedDirtyWork } from '../ownership/dirty-work.store'
import { RecomputeWorker } from './recompute-worker'

const dialect = new PgDialect()
const render = (q: unknown) => dialect.sqlToQuery(q as SQL).sql

const OPP = '0000000a-0000-4000-8000-000000000001'
const REC = '0000000b-0000-4000-8000-000000000002'

const work = (kind: ClaimedDirtyWork['entityKind'], entityId: string, targetVersion = 3) =>
  ({
    id: 'aaaaaaaa-0000-4000-8000-000000000000',
    owner: 'o',
    fencingEpoch: 1,
    entityKind: kind,
    entityId,
    targetVersion,
    reason: 'R',
    retryCount: 0,
  }) satisfies ClaimedDirtyWork

/** A db whose `execute` returns the queued row-sets in order and records each rendered statement. */
function dbOf(...rowSets: Record<string, unknown>[][]) {
  const queue = [...rowSets]
  const sqls: string[] = []
  const execute = vi.fn(async (q: unknown) => {
    sqls.push(render(q))
    return { rows: queue.shift() ?? [] }
  })
  const db = { execute, transaction: async (fn: (tx: unknown) => unknown) => fn({ execute }) }
  return { db, execute, sqls }
}

beforeEach(() => {
  updateInventory.mockReset().mockResolvedValue({})
  reopen.mockReset().mockResolvedValue({ reopened: false })
  readWindowRun.mockReset().mockResolvedValue(null)
  expireWindow.mockReset().mockResolvedValue({ expired: true })
  claim.mockReset().mockResolvedValue([])
  complete.mockReset().mockResolvedValue('DONE')
  fail.mockReset().mockResolvedValue('RETRY')
  // As the real purge: the caller's hook runs once the re-checks pass, before the first write.
  purge
    .mockReset()
    .mockImplementation(async (_tx: unknown, _id: unknown, before?: () => Promise<void>) => {
      await before?.()
      return 'DELETED'
    })
})

describe('resolveInventoryInput', () => {
  it('builds the board key `${type}:${namespace}` and reads sourceId + configVersion', async () => {
    const { db, sqls } = dbOf([
      { source_id: 'src-1', source_type: 'GREENHOUSE_ATS', namespace: 'acme', config_version: 4 },
    ])
    const input = await resolveInventoryInput(db as never, REC)
    expect(input).toEqual({
      sourceRecordId: REC,
      sourceId: 'src-1',
      board: 'GREENHOUSE_ATS:acme',
      configVersion: 4,
    })
    // SR-H-2: the resolve reads the record and joins its source on the EXPLICIT source_id — not the
    // ambiguous (source_type, namespace) pair — and no longer picks an arbitrary one with ORDER BY.
    expect(sqls[0]).toContain('FROM job_source_records')
    expect(sqls[0]).toContain('JOIN job_sources')
    expect(sqls[0]).toContain('s.id = r.source_id')
    expect(sqls[0]!.toLowerCase()).not.toContain('order by')
  })

  it('is null when the record has no source (orphan / NULL source_id — fail closed)', async () => {
    const { db } = dbOf([])
    expect(await resolveInventoryInput(db as never, REC)).toBeNull()
  })
})

describe('reconcileSourceRecordAvailability', () => {
  it('invokes the S8c updater with the resolved input, then completes', async () => {
    const { db } = dbOf([
      { source_id: 'src-1', source_type: 'GREENHOUSE_ATS', namespace: 'acme', config_version: 2 },
    ])
    const w = work('SOURCE_RECORD', REC)
    const outcome = await reconcileSourceRecordAvailability(db as never, w)
    expect(updateInventory).toHaveBeenCalledWith(db, {
      sourceRecordId: REC,
      sourceId: 'src-1',
      board: 'GREENHOUSE_ATS:acme',
      configVersion: 2,
    })
    expect(complete).toHaveBeenCalledWith(db, w)
    expect(outcome).toBe('DONE')
  })

  it('routes a WINDOW source to the expiry path and never the miss counter', async () => {
    const { db } = dbOf([
      { source_id: 'src-1', source_type: 'REMOTIVE_API', namespace: 'x', config_version: 2 },
    ])
    const run = {
      runId: 'run-1',
      cycleId: null,
      observedAt: '2026-11-01T00:00:00.000Z',
      baselineReceived: 7,
    }
    readWindowRun.mockResolvedValue(run)
    const w = work('SOURCE_RECORD', REC)
    expect(await reconcileSourceRecordAvailability(db as never, w)).toBe('DONE')
    const input = {
      sourceRecordId: REC,
      sourceId: 'src-1',
      board: 'REMOTIVE_API:x',
      configVersion: 2,
    }
    expect(readWindowRun).toHaveBeenCalledWith(db, input)
    expect(expireWindow).toHaveBeenCalledWith(db, input, run)
    expect(updateInventory).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledWith(db, w)
  })

  it('a non-WINDOW source does not call the expiry path', async () => {
    const { db } = dbOf([
      { source_id: 'src-1', source_type: 'GREENHOUSE_ATS', namespace: 'acme', config_version: 2 },
    ])
    await reconcileSourceRecordAvailability(db as never, work('SOURCE_RECORD', REC))
    expect(expireWindow).not.toHaveBeenCalled()
    expect(updateInventory).toHaveBeenCalledTimes(1)
  })

  it('routing follows the latest run coverage: WINDOW then FULL_INVENTORY flips the path', async () => {
    const row = {
      source_id: 'src-1',
      source_type: 'REMOTIVE_API',
      namespace: 'x',
      config_version: 2,
    }
    const run = {
      runId: 'run-1',
      cycleId: null,
      observedAt: '2026-11-01T00:00:00.000Z',
      baselineReceived: 7,
    }
    // Latest valid run is WINDOW -> expiry path only.
    readWindowRun.mockResolvedValueOnce(run)
    await reconcileSourceRecordAvailability(dbOf([row]).db as never, work('SOURCE_RECORD', REC))
    expect(expireWindow).toHaveBeenCalledTimes(1)
    expect(updateInventory).not.toHaveBeenCalled()
    // A later FULL_INVENTORY run makes readLatestWindowRun null -> counter path only.
    readWindowRun.mockResolvedValueOnce(null)
    await reconcileSourceRecordAvailability(dbOf([row]).db as never, work('SOURCE_RECORD', REC))
    expect(expireWindow).toHaveBeenCalledTimes(1)
    expect(updateInventory).toHaveBeenCalledTimes(1)
    // And back to WINDOW -> expiry again.
    readWindowRun.mockResolvedValueOnce(run)
    await reconcileSourceRecordAvailability(dbOf([row]).db as never, work('SOURCE_RECORD', REC))
    expect(expireWindow).toHaveBeenCalledTimes(2)
    expect(updateInventory).toHaveBeenCalledTimes(1)
  })

  it('S8f: reopens a re-listed record BEFORE the counter / window path sees it', async () => {
    const row = {
      source_id: 'src-1',
      source_type: 'GREENHOUSE_ATS',
      namespace: 'a',
      config_version: 2,
    }
    const order: string[] = []
    reopen.mockImplementation(async () => {
      order.push('reopen')
      return { reopened: false }
    })
    updateInventory.mockImplementation(async () => order.push('counter'))
    await reconcileSourceRecordAvailability(dbOf([row]).db as never, work('SOURCE_RECORD', REC))
    expect(order).toEqual(['reopen', 'counter'])
    expect(reopen).toHaveBeenCalledWith(expect.anything(), {
      sourceRecordId: REC,
      sourceId: 'src-1',
      board: 'GREENHOUSE_ATS:a',
      configVersion: 2,
    })

    order.length = 0
    expireWindow.mockImplementation(async () => order.push('window'))
    readWindowRun.mockResolvedValueOnce({
      runId: 'r',
      cycleId: null,
      observedAt: 'x',
      baselineReceived: 0,
    })
    await reconcileSourceRecordAvailability(dbOf([row]).db as never, work('SOURCE_RECORD', REC))
    expect(order).toEqual(['reopen', 'window'])
  })

  it('backlog 346: a reopen may change the owner, so the counter gets the owner read after it', async () => {
    const row = { source_type: 'GREENHOUSE_ATS', namespace: 'a', config_version: 2 }
    const rows = [[{ ...row, source_id: 'old' }], [{ ...row, source_id: 'new', config_version: 5 }]]
    reopen.mockResolvedValueOnce({ reopened: true })
    await reconcileSourceRecordAvailability(dbOf(...rows).db as never, work('SOURCE_RECORD', REC))
    expect(reopen).toHaveBeenCalledTimes(1)
    expect(updateInventory).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sourceId: 'new', configVersion: 5 }),
    )
  })

  it('S8f: an orphan record is not reopened', async () => {
    await reconcileSourceRecordAvailability(dbOf([]).db as never, work('SOURCE_RECORD', REC))
    expect(reopen).not.toHaveBeenCalled()
  })

  it('skips the updater for an orphan record but still completes the row', async () => {
    const { db } = dbOf([])
    await reconcileSourceRecordAvailability(db as never, work('SOURCE_RECORD', REC))
    expect(updateInventory).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledTimes(1)
  })
})

describe('reconcileOpportunityAvailability', () => {
  it('writes the new availability and bumps revision when the derived state changed', async () => {
    const { db, sqls } = dbOf(
      [{ revision: 3, availability: 'OPEN' }],
      [{ availability: 'UNKNOWN' }, { availability: 'CLOSED' }],
    )
    const outcome = await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(outcome).toBe('DONE')
    expect(purge).not.toHaveBeenCalled()
    // The active-record states are read from the link table joined to the records.
    expect(sqls.some((s) => s.includes('FROM job_opportunity_sources'))).toBe(true)
    expect(sqls.some((s) => s.includes('JOIN job_source_records'))).toBe(true)
    const update = sqls.find((s) => s.includes('UPDATE job_opportunities'))
    expect(update).toBeDefined()
    expect(update).toContain('revision')
    expect(update).toContain('availability')
  })

  it('S-P2: a bump enqueues a MATCH successor row at the new revision, before the handled row completes', async () => {
    const { db, execute } = dbOf(
      [{ revision: 3, availability: 'OPEN' }],
      [{ availability: 'UNKNOWN' }],
      [{ id: 'dddddddd-0000-4000-8000-000000000000' }],
    )
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    const queries = execute.mock.calls.map(([q]) => dialect.sqlToQuery(q as SQL))
    const at = (re: RegExp) => queries.findIndex((q) => re.test(q.sql))
    const enqueueAt = at(/INSERT INTO job_dirty_work/)
    expect(queries[enqueueAt]?.params).toEqual([
      'OPPORTUNITY',
      OPP,
      4,
      'OPPORTUNITY_AVAILABILITY_CHANGED',
      null,
    ])
    // Its MATCH classification is pinned in dirty-work.store.spec (this spec mocks the producers).
    expect(OPPORTUNITY_AVAILABILITY_CHANGED_REASON).toBe('OPPORTUNITY_AVAILABILITY_CHANGED')
    // Same transaction, written before `completeDirty` of the handled row and before the bump.
    const enqueueCall = execute.mock.invocationCallOrder[enqueueAt] as number
    expect(enqueueCall).toBeLessThan(complete.mock.invocationCallOrder[0] as number)
    expect(enqueueAt).toBeLessThan(at(/UPDATE job_opportunities/))
  })

  it.each(['CLOSED', 'EXPIRED'])(
    'a derived %s purges the opportunity in the same transaction instead of writing it',
    async (gone) => {
      const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [{ availability: gone }])
      const outcome = await reconcileOpportunityAvailability(
        db as never,
        work('OPPORTUNITY', OPP, 3),
      )
      expect(outcome).toBe('DONE')
      expect(purge).toHaveBeenCalledTimes(1)
      expect(purge.mock.calls[0]?.[1]).toBe(OPP)
      // Completed inside the purge, once it is certain; no successor row and no availability write.
      expect(complete).toHaveBeenCalledTimes(1)
      expect(complete.mock.invocationCallOrder[0]).toBeGreaterThan(
        purge.mock.invocationCallOrder[0] as number,
      )
      expect(sqls.some((s) => s.includes('INSERT INTO job_dirty_work'))).toBe(false)
      expect(sqls.some((s) => s.includes('UPDATE job_opportunities'))).toBe(false)
    },
  )

  it('a SKIPPED purge (busy or changed under the lock) writes the re-derived availability as before', async () => {
    purge.mockResolvedValue('SKIPPED')
    const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [{ availability: 'CLOSED' }])
    const outcome = await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(outcome).toBe('DONE')
    expect(complete).toHaveBeenCalledTimes(1)
    expect(sqls.some((q) => q.includes('INSERT INTO job_dirty_work'))).toBe(true)
    expect(sqls.some((q) => q.includes('UPDATE job_opportunities'))).toBe(true)
  })

  it('an already-CLOSED opportunity still left as CLOSED is purged too (no write needed)', async () => {
    const { db } = dbOf([{ revision: 3, availability: 'CLOSED' }], [{ availability: 'CLOSED' }])
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(purge).toHaveBeenCalledTimes(1)
  })

  it('CR-M-2: a FAILED purge (rolled back to its savepoint, completion included) writes the availability', async () => {
    purge.mockImplementation(async (_tx: unknown, _id: unknown, before?: () => Promise<void>) => {
      await before?.()
      return 'FAILED'
    })
    const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [{ availability: 'CLOSED' }])
    const outcome = await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(outcome).toBe('DONE')
    // The in-savepoint completion was rolled back, so the row is completed again after the write.
    expect(complete).toHaveBeenCalledTimes(2)
    expect(sqls.some((q) => q.includes('UPDATE job_opportunities'))).toBe(true)
  })

  it('a removal reported without the completion having run writes and completes, never returns nothing', async () => {
    purge.mockResolvedValue('DELETED')
    const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [{ availability: 'CLOSED' }])
    const outcome = await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(outcome).toBe('DONE')
    expect(complete).toHaveBeenCalledTimes(1)
    expect(sqls.some((q) => q.includes('UPDATE job_opportunities'))).toBe(true)
  })

  it('SR-M-3: VACANCY_RETENTION_ENABLED=false writes CLOSED as before and never purges', async () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'false')
    try {
      const { db, sqls } = dbOf(
        [{ revision: 3, availability: 'OPEN' }],
        [{ availability: 'CLOSED' }],
      )
      await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
      expect(purge).not.toHaveBeenCalled()
      const update = sqls.find((q) => q.includes('UPDATE job_opportunities'))
      expect(update).toBeDefined()
      expect(complete).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('S-P2: no bump, no successor row', async () => {
    const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [{ availability: 'OPEN' }])
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(sqls.some((s) => s.includes('INSERT INTO job_dirty_work'))).toBe(false)
  })

  it('S-P2: a stale target enqueues no successor row (the bump that staled it already did)', async () => {
    const { db, sqls } = dbOf([{ revision: 4, availability: 'OPEN' }])
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(sqls.some((s) => s.includes('INSERT INTO job_dirty_work'))).toBe(false)
  })

  it('writes nothing when the derived availability is unchanged (idempotent)', async () => {
    const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [{ availability: 'OPEN' }])
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(sqls.some((s) => s.includes('UPDATE job_opportunities'))).toBe(false)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('derives UNKNOWN and still closes when there are no active records', async () => {
    const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [])
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    // OPEN -> UNKNOWN is a change, so a bump is written.
    expect(sqls.some((s) => s.includes('UPDATE job_opportunities'))).toBe(true)
  })

  it('completes without deriving when the revision moved on (stale target)', async () => {
    const { db, sqls } = dbOf([{ revision: 4, availability: 'OPEN' }])
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(sqls).toHaveLength(1)
    expect(sqls.some((s) => s.includes('UPDATE job_opportunities'))).toBe(false)
    expect(complete).toHaveBeenCalledTimes(1)
  })

  it('completes without deriving when the opportunity is missing', async () => {
    const { db, sqls } = dbOf([])
    await reconcileOpportunityAvailability(db as never, work('OPPORTUNITY', OPP, 3))
    expect(sqls).toHaveLength(1)
    expect(complete).toHaveBeenCalledTimes(1)
  })
})

/** The availability steps ignore the batch; the port requires one. */
const BATCH = { evaluationTime: new Date(0) }

describe('createAvailabilityReconcileSteps', () => {
  it('claims only the two availability kinds, of the availability partition (S-P1)', async () => {
    const { db } = dbOf()
    await createAvailabilityReconcileSteps(db as never).claim('owner', 50, false)
    expect(claim).toHaveBeenCalledWith(db, {
      owner: 'owner',
      batchSize: 50,
      kinds: AVAILABILITY_CLAIM_KINDS,
      consumer: 'AVAILABILITY',
    })
    expect(AVAILABILITY_CLAIM_KINDS).toEqual(['SOURCE_RECORD', 'OPPORTUNITY'])
  })

  it('routes SOURCE_RECORD to the inventory updater', async () => {
    const { db } = dbOf([
      { source_id: 's', source_type: 'GREENHOUSE_ATS', namespace: 'n', config_version: 1 },
    ])
    await createAvailabilityReconcileSteps(db as never).process(work('SOURCE_RECORD', REC), BATCH)
    expect(updateInventory).toHaveBeenCalledTimes(1)
  })

  it('routes OPPORTUNITY to re-derivation', async () => {
    const { db, sqls } = dbOf([{ revision: 3, availability: 'OPEN' }], [{ availability: 'OPEN' }])
    await createAvailabilityReconcileSteps(db as never).process(work('OPPORTUNITY', OPP, 3), BATCH)
    expect(sqls.some((s) => s.includes('FROM job_opportunities'))).toBe(true)
    expect(updateInventory).not.toHaveBeenCalled()
  })

  it('completes any other kind untouched (claim never hands them out)', async () => {
    const { db } = dbOf()
    const w = work('SENIOR', OPP)
    await createAvailabilityReconcileSteps(db as never).process(w, BATCH)
    expect(complete).toHaveBeenCalledWith(db, w)
    expect(updateInventory).not.toHaveBeenCalled()
  })

  it('forwards failures to the store', async () => {
    const { db } = dbOf()
    const w = work('OPPORTUNITY', OPP)
    await createAvailabilityReconcileSteps(db as never).fail(w, 'CODE', { maxAttempts: 1 })
    expect(fail).toHaveBeenCalledWith(db, w, 'CODE', { maxAttempts: 1 })
  })
})

describe('CR-M-2: batch resilience when a row throws mid-process', () => {
  const OPP2 = '0000000c-0000-4000-8000-000000000003'

  it('fails/retries the throwing row through the store and still finishes the rest of the batch', async () => {
    const workA = work('OPPORTUNITY', OPP, 3)
    const workB = work('OPPORTUNITY', OPP2, 3)
    claim.mockResolvedValueOnce([workA, workB])
    // The first row's transaction throws; the second succeeds (OPEN -> CLOSED -> bump).
    const okTx = {
      execute: vi
        .fn()
        .mockResolvedValueOnce({ rows: [{ revision: 3, availability: 'OPEN' }] })
        .mockResolvedValueOnce({ rows: [{ availability: 'CLOSED' }] })
        .mockResolvedValue({ rows: [] }),
    }
    let txCall = 0
    const db = {
      execute: vi.fn(),
      transaction: vi.fn(async (fn: (tx: unknown) => unknown) => {
        txCall += 1
        if (txCall === 1) throw new Error('boom mid-process')
        return fn(okTx)
      }),
    }
    const worker = new RecomputeWorker(createAvailabilityReconcileSteps(db as never), {
      owner: 'o',
      batchSize: 10,
    })

    const report = await worker.runOnce()

    expect(report).toMatchObject({ claimed: 2, done: 1, retried: 1, failed: 0, fenced: 0 })
    // The throwing row went through the store's fail path (retryable, not aborting the batch).
    expect(fail).toHaveBeenCalledTimes(1)
    expect(fail.mock.calls[0]?.[1]).toBe(workA)
    expect(complete).toHaveBeenCalledTimes(1)
  })
})
