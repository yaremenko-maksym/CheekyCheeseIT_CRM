/**
 * Manager-role plan PR 5c, AC 4: what an expense of each scope (design §4.5) writes — its
 * `projectId` and the three manager share snapshot columns. Hand-written literals only.
 */
import { BadRequestException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DrizzleTx } from '../database/types'
import { resolveExpenseAttribution } from './expense-attribution.util'

const snapshotMock = vi.hoisted(() => vi.fn())
vi.mock('./manager-share-snapshot.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manager-share-snapshot.util')>()),
  resolveManagerShareSnapshot: snapshotMock,
}))

const PROJECT = 'd0000000-0000-4000-8000-000000000001'
const MANAGER = 'd0000000-0000-4000-8000-000000000002'
const NONE = { managerId: null, managerSharePercent: null, managerSharePercentSource: null }
const PROJECT_SNAPSHOT = {
  managerId: MANAGER,
  managerSharePercent: 30,
  managerSharePercentSource: 'PROJECT',
}

type ManagerRow = { managerSharePercent: number | null; archivedAt: Date | null; role: string }

function fakeDb(opts: { project?: { id: string }; manager?: ManagerRow } = {}) {
  const projectsFindFirst = vi.fn().mockResolvedValue(opts.project)
  const usersFindFirst = vi.fn().mockResolvedValue(opts.manager)
  const db = {
    query: {
      projects: { findFirst: projectsFindFirst },
      users: { findFirst: usersFindFirst },
    },
  } as unknown as DrizzleTx
  return { db, projectsFindFirst, usersFindFirst }
}

const manager = (managerSharePercent: number | null, over: Partial<ManagerRow> = {}) => ({
  managerSharePercent,
  archivedAt: null,
  role: 'MANAGER',
  ...over,
})

beforeEach(() => {
  snapshotMock.mockReset()
  snapshotMock.mockResolvedValue(PROJECT_SNAPSHOT)
})

describe('resolveExpenseAttribution — GENERAL', () => {
  it('no scope is GENERAL: no project, no manager, nothing read', async () => {
    const { db, projectsFindFirst, usersFindFirst } = fakeDb()
    expect(await resolveExpenseAttribution(db, {})).toEqual({
      expenseScope: 'GENERAL',
      projectId: null,
      ...NONE,
    })
    expect(projectsFindFirst).not.toHaveBeenCalled()
    expect(usersFindFirst).not.toHaveBeenCalled()
    expect(snapshotMock).not.toHaveBeenCalled()
  })

  it('an explicit GENERAL writes the same', async () => {
    const { db } = fakeDb()
    expect(await resolveExpenseAttribution(db, { expenseScope: 'GENERAL' })).toEqual({
      expenseScope: 'GENERAL',
      projectId: null,
      ...NONE,
    })
  })
})

describe('resolveExpenseAttribution — PROJECT', () => {
  it("writes the project and that project's income snapshot", async () => {
    const { db, projectsFindFirst } = fakeDb({ project: { id: PROJECT } })
    expect(
      await resolveExpenseAttribution(db, { expenseScope: 'PROJECT', projectId: PROJECT }),
    ).toEqual({ expenseScope: 'PROJECT', projectId: PROJECT, ...PROJECT_SNAPSHOT })
    expect(projectsFindFirst).toHaveBeenCalledWith({
      where: expect.anything(),
      columns: { id: true },
    })
    expect(snapshotMock).toHaveBeenCalledWith(db, PROJECT)
  })

  it('a project that does not exist -> 404 PROJECT_NOT_FOUND, no snapshot', async () => {
    const { db } = fakeDb()
    await expect(
      resolveExpenseAttribution(db, { expenseScope: 'PROJECT', projectId: PROJECT }),
    ).rejects.toMatchObject({ response: { code: 'PROJECT_NOT_FOUND' }, status: 404 })
    expect(snapshotMock).not.toHaveBeenCalled()
  })
})

describe('resolveExpenseAttribution — MANAGER_SETTLEMENT (settlement % snapshot)', () => {
  it("snapshots the manager's user default at write time", async () => {
    const { db, usersFindFirst } = fakeDb({ manager: manager(50) })
    expect(
      await resolveExpenseAttribution(db, {
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: MANAGER,
      }),
    ).toEqual({
      expenseScope: 'MANAGER_SETTLEMENT',
      projectId: null,
      managerId: MANAGER,
      managerSharePercent: 50,
      managerSharePercentSource: 'USER_DEFAULT',
    })
    expect(usersFindFirst).toHaveBeenCalledWith({
      where: expect.anything(),
      columns: { managerSharePercent: true, archivedAt: true, role: true },
    })
  })

  it('a manager with no default: the manager, percent unknown', async () => {
    const { db } = fakeDb({ manager: manager(null) })
    expect(
      await resolveExpenseAttribution(db, {
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: MANAGER,
      }),
    ).toEqual({
      expenseScope: 'MANAGER_SETTLEMENT',
      projectId: null,
      managerId: MANAGER,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })

  it.each([
    ['missing', undefined],
    ['archived', manager(50, { archivedAt: new Date('2026-12-01T00:00:00Z') })],
    ['not a MANAGER', manager(50, { role: 'SENIOR' })],
  ])('a %s target -> 400 MANAGER_ASSIGN_NOT_A_MANAGER', async (_label, row) => {
    const { db } = fakeDb(row ? { manager: row } : {})
    await expect(
      resolveExpenseAttribution(db, { expenseScope: 'MANAGER_SETTLEMENT', managerId: MANAGER }),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_ASSIGN_NOT_A_MANAGER' }, status: 400 })
  })
})

describe('resolveExpenseAttribution — scope fields re-checked on the service', () => {
  it.each([
    [{ expenseScope: 'PROJECT' as const }],
    [{ expenseScope: 'PROJECT' as const, projectId: PROJECT, managerId: MANAGER }],
    [{ expenseScope: 'MANAGER_SETTLEMENT' as const }],
    [{ expenseScope: 'MANAGER_SETTLEMENT' as const, managerId: MANAGER, projectId: PROJECT }],
    [{ expenseScope: 'GENERAL' as const, projectId: PROJECT }],
    [{ managerId: MANAGER }],
  ])('refuses %o before any read', async (input) => {
    const { db, projectsFindFirst, usersFindFirst } = fakeDb({
      project: { id: PROJECT },
      manager: manager(50),
    })
    const err = await resolveExpenseAttribution(db, input).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BadRequestException)
    expect((err as BadRequestException).message).toBe('Expense scope fields do not match the scope')
    expect(projectsFindFirst).not.toHaveBeenCalled()
    expect(usersFindFirst).not.toHaveBeenCalled()
  })
})
