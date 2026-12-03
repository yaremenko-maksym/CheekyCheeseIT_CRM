/**
 * Manager-role plan PR 3b (part 2): the unit doubles for the MANAGER branches of the sourcing
 * service. The real-DB proof is `job-sourcing.manager-scope.rbac.integration.spec.ts`; the mutation
 * gate cannot run it (`.claude/rules/common/mutation-gate-integration-specs.md`), so the same
 * branches are pinned here over a stubbed `getManagerScope`. `managerReadsAnyOf` and the service
 * run for real.
 */
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getManagerScope } from '../common/manager-scope'
import { JobSourcingService } from './job-sourcing.service'
import { managerReadsAnyOf } from './manager-sourcing-scope'
import { JobSourceRegistry } from './registry/job-source-registry'

vi.mock('../common/manager-scope', () => ({ getManagerScope: vi.fn() }))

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

beforeEach(() => {
  vi.mocked(getManagerScope).mockReset()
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
