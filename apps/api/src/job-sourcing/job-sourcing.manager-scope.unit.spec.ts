/**
 * Manager-role plan PR 3b (part 2): the unit doubles for the MANAGER branches of the sourcing
 * service. The real-DB proof is `job-sourcing.manager-scope.rbac.integration.spec.ts`; the mutation
 * gate cannot run it (`.claude/rules/common/mutation-gate-integration-specs.md`), so the same
 * branches are pinned here over a stubbed `getManagerScope`. `managerReadsAnyOf` and the service
 * run for real.
 */
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NotFoundException } from '@nestjs/common'
import { getManagerScope, isExclusivelyMine } from '../common/manager-scope'
import { JobSourcingService } from './job-sourcing.service'
import { assertManagerSourcingAccess, managerReadsAnyOf } from './manager-sourcing-scope'
import { JobSourceRegistry } from './registry/job-source-registry'

vi.mock('../common/manager-scope', () => ({
  getManagerScope: vi.fn(),
  isExclusivelyMine: vi.fn(),
}))

const DB_TOUCHED = 'DB_TOUCHED: the scope check let the call through'

const MANAGER = { id: '60000000-0000-4000-8000-000000000001', role: 'MANAGER' } as SessionUser
const HIS_SENIOR = '30000000-0000-4000-8000-000000000001'
const FOREIGN_SENIOR = '30000000-0000-4000-8000-000000000002'
const OPPORTUNITY_ID = '20000000-0000-4000-8000-000000000001'

function readable(...ids: string[]): void {
  vi.mocked(getManagerScope).mockResolvedValue({
    readableUserIds: new Set(ids),
  } as Awaited<ReturnType<typeof getManagerScope>>)
}

/** `execute` answers the live-roster query of `openOpportunity` once; every other read throws. */
function build(matchedSeniorIds: readonly string[] = []) {
  const touched = () =>
    vi.fn(() => {
      throw new Error(DB_TOUCHED)
    })
  const select = touched()
  const transaction = touched()
  const execute = vi
    .fn()
    .mockResolvedValueOnce({ rows: matchedSeniorIds.map((id) => ({ senior_id: id })) })
    .mockImplementation(() => {
      throw new Error(DB_TOUCHED)
    })
  const db = { db: { select, transaction, execute }, execute }
  const svc = new JobSourcingService(db as never, {} as never, new JobSourceRegistry([]))
  return { svc, db, select }
}

async function outcome(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => 'RESOLVED',
    (e: unknown) => e,
  )
}

/**
 * `select(projection)` answers the queued row sets in order, keeping only the projected keys (so a
 * dropped projection is visible); a read past the queue, every transaction and every update throw.
 */
function buildRows(...rowSets: Record<string, unknown>[][]) {
  const queue = [...rowSets]
  const touched = () =>
    vi.fn(() => {
      throw new Error(DB_TOUCHED)
    })
  const select = vi.fn((projection?: Record<string, unknown>) => {
    const next = queue.shift()
    if (!next) throw new Error(DB_TOUCHED)
    const rows = projection
      ? next.map((r) => Object.fromEntries(Object.keys(projection).map((k) => [k, r[k]])))
      : next
    const chain = { from: () => chain, where: () => chain, limit: () => Promise.resolve(rows) }
    return chain
  })
  const transaction = touched()
  const hrAccess = { hrSharesActiveTeamWith: vi.fn().mockResolvedValue(true) }
  const db = { db: { select, transaction, update: touched() } }
  const svc = new JobSourcingService(db as never, hrAccess as never, new JobSourceRegistry([]))
  return { svc, db, select, transaction, hrAccess }
}

const exclusive = (value: boolean) => vi.mocked(isExclusivelyMine).mockResolvedValue(value)
const NOT_EXCLUSIVE = { status: 403, response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' } }
const ROLE_403 = { status: 403, response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' } }
const HR = { id: '60000000-0000-4000-8000-000000000009', role: 'HR' } as SessionUser
const ROW_ID = '40000000-0000-4000-8000-000000000001'
const SENIOR_ROW = [{ role: 'SENIOR' }]
const seniorExclusion = (seniorId: string) => ({
  scope: 'SENIOR' as const,
  seniorId,
  kind: 'COMPANY' as const,
  value: 'Acme',
})

beforeEach(() => {
  vi.mocked(getManagerScope).mockReset()
  vi.mocked(isExclusivelyMine).mockReset()
})

describe('managerReadsAnyOf', () => {
  it('is true when one of the ids is readable, and asks his scope once', async () => {
    readable(HIS_SENIOR)
    const db = {} as never
    await expect(managerReadsAnyOf(db, MANAGER.id, [FOREIGN_SENIOR, HIS_SENIOR])).resolves.toBe(
      true,
    )
    expect(getManagerScope).toHaveBeenCalledTimes(1)
    expect(getManagerScope).toHaveBeenCalledWith(db, MANAGER.id)
  })

  it('is false when none is readable', async () => {
    readable(HIS_SENIOR)
    await expect(managerReadsAnyOf({} as never, MANAGER.id, [FOREIGN_SENIOR])).resolves.toBe(false)
  })

  it('is false for an empty list, even with a non-empty scope', async () => {
    readable(HIS_SENIOR)
    await expect(managerReadsAnyOf({} as never, MANAGER.id, [])).resolves.toBe(false)
  })
})

describe('JobSourcingService — a MANAGER is scoped to the seniors he reads', () => {
  it('a named senior he reads passes the check and reaches the database', async () => {
    readable(HIS_SENIOR)
    const h = build()

    const err = await outcome(h.svc.listSuggestions(HIS_SENIOR, MANAGER))

    expect((err as Error).message).toBe(DB_TOUCHED)
    expect(getManagerScope).toHaveBeenCalledWith(h.db, MANAGER.id)
  })

  it('a named senior he does not read is the coded 403, before any row is read', async () => {
    readable(HIS_SENIOR)
    const h = build()

    const err = await outcome(h.svc.listSuggestions(FOREIGN_SENIOR, MANAGER))

    expect(err).toMatchObject({ status: 403, response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' } })
    expect(h.select).not.toHaveBeenCalled()
  })

  it('opens an opportunity one of whose matched seniors he reads', async () => {
    readable(HIS_SENIOR)
    const h = build([FOREIGN_SENIOR, HIS_SENIOR])

    const err = await outcome(h.svc.openOpportunity(OPPORTUNITY_ID, MANAGER))

    // Past the visibility check, the next read is the opportunity load — the throwing stub.
    expect((err as Error).message).toBe(DB_TOUCHED)
    expect(getManagerScope).toHaveBeenCalledWith(h.db, MANAGER.id)
  })

  it('an opportunity whose matched seniors he does not read is the uniform 404', async () => {
    readable(HIS_SENIOR)
    const h = build([FOREIGN_SENIOR])

    const err = await outcome(h.svc.openOpportunity(OPPORTUNITY_ID, MANAGER))

    expect(err).toMatchObject({ status: 404, response: { code: 'JOB_OPPORTUNITY_NOT_FOUND' } })
    expect(h.select).not.toHaveBeenCalled()
  })
})

describe('assertManagerSourcingAccess — reads need a senior he reads; writes an exclusively-his SENIOR', () => {
  it('a read of a senior he reads passes without the exclusivity check', async () => {
    readable(HIS_SENIOR)
    const h = buildRows()
    await expect(
      assertManagerSourcingAccess(h.db as never, MANAGER.id, HIS_SENIOR),
    ).resolves.toBeUndefined()
    expect(h.select).not.toHaveBeenCalled()
    expect(isExclusivelyMine).not.toHaveBeenCalled()
  })

  it('a senior he does not read is the coded 403 for a read and for a named write', async () => {
    readable(HIS_SENIOR)
    const h = buildRows()
    for (const write of [undefined, {}]) {
      const err = await outcome(
        assertManagerSourcingAccess(h.db as never, MANAGER.id, FOREIGN_SENIOR, write),
      )
      expect(err).toMatchObject(ROLE_403)
    }
    expect(h.select).not.toHaveBeenCalled()
  })

  it('a by-id write raises the caller’s own not-found for a senior he does not read', async () => {
    readable(HIS_SENIOR)
    const hidden = new NotFoundException('gone')
    const err = await outcome(
      assertManagerSourcingAccess(buildRows().db as never, MANAGER.id, FOREIGN_SENIOR, { hidden }),
    )
    expect(err).toBe(hidden)
  })

  it('a write for an exclusively-his SENIOR passes and asks exclusivity for that senior', async () => {
    readable(HIS_SENIOR)
    exclusive(true)
    const h = buildRows(SENIOR_ROW)
    await expect(
      assertManagerSourcingAccess(h.db as never, MANAGER.id, HIS_SENIOR, {}),
    ).resolves.toBeUndefined()
    expect(isExclusivelyMine).toHaveBeenCalledWith(h.db, MANAGER.id, HIS_SENIOR)
  })

  it('a write for a readable but shared senior is MANAGER_USER_NOT_EXCLUSIVE', async () => {
    readable(HIS_SENIOR)
    exclusive(false)
    const err = await outcome(
      assertManagerSourcingAccess(buildRows(SENIOR_ROW).db as never, MANAGER.id, HIS_SENIOR, {}),
    )
    expect(err).toMatchObject(NOT_EXCLUSIVE)
  })

  it('a write for an exclusively-his user who is not a SENIOR, or no user at all, is refused', async () => {
    readable(HIS_SENIOR)
    exclusive(true)
    for (const rows of [[{ role: 'JUNIOR' }], []]) {
      const err = await outcome(
        assertManagerSourcingAccess(buildRows(rows).db as never, MANAGER.id, HIS_SENIOR, {}),
      )
      expect(err).toMatchObject(NOT_EXCLUSIVE)
    }
  })
})

describe('JobSourcingService — MANAGER sourcing writes (review round 1: S6-1, S6-4)', () => {
  it('deleteExclusion: a foreign senior’s row answers exactly like a missing id', async () => {
    readable(HIS_SENIOR)
    const foreign = await outcome(
      buildRows([{ id: ROW_ID, seniorId: FOREIGN_SENIOR }]).svc.deleteExclusion(ROW_ID, MANAGER),
    )
    const missing = await outcome(buildRows([]).svc.deleteExclusion(ROW_ID, MANAGER))
    expect(foreign).toBeInstanceOf(NotFoundException)
    expect((foreign as NotFoundException).getResponse()).toEqual(
      (missing as NotFoundException).getResponse(),
    )
    expect((missing as Error).message).toBe('Исключение не найдено')
  })

  it('deleteExclusion: a shared senior is MANAGER_USER_NOT_EXCLUSIVE; his own reaches the delete', async () => {
    readable(HIS_SENIOR)
    exclusive(false)
    const row = [{ id: ROW_ID, seniorId: HIS_SENIOR }]
    const shared = buildRows(row, SENIOR_ROW)
    expect(await outcome(shared.svc.deleteExclusion(ROW_ID, MANAGER))).toMatchObject(NOT_EXCLUSIVE)
    expect(shared.transaction).not.toHaveBeenCalled()

    exclusive(true)
    const own = buildRows(row, SENIOR_ROW)
    expect(((await outcome(own.svc.deleteExclusion(ROW_ID, MANAGER))) as Error).message).toBe(
      DB_TOUCHED,
    )
    expect(own.transaction).toHaveBeenCalledTimes(1)
  })

  it('updateStatus: a foreign senior’s suggestion answers exactly like a missing id', async () => {
    readable(HIS_SENIOR)
    const dto = { status: 'APPLIED' as const }
    const foreign = await outcome(
      buildRows([{ id: ROW_ID, seniorId: FOREIGN_SENIOR }]).svc.updateStatus(ROW_ID, dto, MANAGER),
    )
    const missing = await outcome(buildRows([]).svc.updateStatus(ROW_ID, dto, MANAGER))
    expect(foreign).toBeInstanceOf(NotFoundException)
    expect((foreign as NotFoundException).getResponse()).toEqual(
      (missing as NotFoundException).getResponse(),
    )
    expect((missing as Error).message).toBe('Предложение не найдено')
  })

  it('updateStatus: a shared senior is MANAGER_USER_NOT_EXCLUSIVE, before the update', async () => {
    readable(HIS_SENIOR)
    exclusive(false)
    const h = buildRows([{ id: ROW_ID, seniorId: HIS_SENIOR }], SENIOR_ROW)
    const err = await outcome(h.svc.updateStatus(ROW_ID, { status: 'REJECTED' }, MANAGER))
    expect(err).toMatchObject(NOT_EXCLUSIVE)
    expect(h.db.db.update).not.toHaveBeenCalled()
  })

  it('createExclusion: a shared senior is MANAGER_USER_NOT_EXCLUSIVE; his own reaches the insert', async () => {
    readable(HIS_SENIOR)
    exclusive(false)
    const shared = buildRows(SENIOR_ROW)
    const err = await outcome(shared.svc.createExclusion(seniorExclusion(HIS_SENIOR), MANAGER))
    expect(err).toMatchObject(NOT_EXCLUSIVE)
    expect(shared.transaction).not.toHaveBeenCalled()

    exclusive(true)
    const own = buildRows(SENIOR_ROW)
    await outcome(own.svc.createExclusion(seniorExclusion(HIS_SENIOR), MANAGER))
    expect(own.transaction).toHaveBeenCalledTimes(1)
  })

  it('an HR write keeps its team check and never asks manager exclusivity', async () => {
    const h = buildRows([{ id: ROW_ID, seniorId: FOREIGN_SENIOR }])
    await outcome(h.svc.deleteExclusion(ROW_ID, HR))
    expect(h.hrAccess.hrSharesActiveTeamWith).toHaveBeenCalledWith(HR.id, FOREIGN_SENIOR)
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(isExclusivelyMine).not.toHaveBeenCalled()
    expect(getManagerScope).not.toHaveBeenCalled()
  })
})
