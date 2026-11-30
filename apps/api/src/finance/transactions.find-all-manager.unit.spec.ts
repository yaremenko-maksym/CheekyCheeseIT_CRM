/**
 * Owner Q3 (2026-11-30, PR #1551 round 1): a MANAGER reads the transactions of his own projects
 * (the project finance tab). The project set is a SQL filter, the admin side of the ledger
 * (`PAYOUT_ADMIN`, `PAYOUT_CONFIRMED`) stays closed, and deleted rows stay out. The HTTP proof on
 * a real DB is `projects.manager-scope.rbac.integration.spec.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { getManagerProjectIds } from '../common/manager-scope'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'

vi.mock('../common/manager-scope', () => ({ getManagerProjectIds: vi.fn() }))

const manager = {
  id: 'mgr-1',
  role: 'MANAGER',
  displayName: 'Mgr',
  email: 'mgr@test.com',
  avatarUrl: null,
  seniorSharePercent: 0,
} as unknown as SessionUser

const tx = (id: string, type: string, projectId: string) => ({
  id,
  type,
  status: 'COMPLETED',
  amount: '10',
  currency: 'USD',
  projectId,
  senderId: null,
  receiverId: null,
  sender: null,
  receiver: null,
  project: { name: 'P' },
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-11-01T00:00:00.000Z'),
})

function setup(rows: unknown[]) {
  const findMany = vi.fn(async (_args: { where?: unknown }) => rows)
  const db = { db: { query: { transactions: { findMany }, users: { findMany: async () => [] } } } }
  const svc = makeTransactionsService({ db: db as never })
  return { svc, findMany, db }
}

describe('TransactionsService.findAll — MANAGER (owner Q3)', () => {
  beforeEach(() => vi.mocked(getManagerProjectIds).mockReset())

  it('queries his projects only, non-deleted, and drops the admin-side rows', async () => {
    vi.mocked(getManagerProjectIds).mockResolvedValue(['p-1', 'p-2'])
    const { svc, findMany, db } = setup([
      tx('t-income', 'SENIOR_INCOME', 'p-1'),
      tx('t-salary', 'SALARY', 'p-2'),
      tx('t-payout', 'PAYOUT_ADMIN', 'p-1'),
      tx('t-confirmed', 'PAYOUT_CONFIRMED', 'p-1'),
    ])
    const out = await svc.findAll(manager, { projectId: 'p-1', includeDeleted: true })
    expect(out.map((t) => t.id)).toEqual(['t-income'])
    expect(vi.mocked(getManagerProjectIds)).toHaveBeenCalledWith(db, 'mgr-1')
    const where = compileWhere(findMany.mock.calls[0]?.[0].where)
    expect(where.sql).toBe(
      '("transactions"."deleted_at" is null and "transactions"."project_id" in ($1, $2))',
    )
    expect(where.params).toEqual(['p-1', 'p-2'])
  })

  it('no project of his: [] without a transactions query', async () => {
    vi.mocked(getManagerProjectIds).mockResolvedValue([])
    const { svc, findMany } = setup([tx('t-1', 'SENIOR_INCOME', 'p-x')])
    expect(await svc.findAll(manager)).toEqual([])
    expect(findMany).not.toHaveBeenCalled()
  })

  it('other roles never read the manager project set', async () => {
    const { svc } = setup([])
    await svc.findAll({ ...manager, role: 'ADMIN' } as SessionUser)
    await svc.findAll({ ...manager, role: 'HR' } as SessionUser)
    expect(vi.mocked(getManagerProjectIds)).not.toHaveBeenCalled()
  })
})
