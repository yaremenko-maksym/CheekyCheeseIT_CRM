import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DrizzleTx } from '../database/types'
import { resnapshotManagerShare } from './manager-share-resnapshot.util'

const juniorAttributionMock = vi.hoisted(() => vi.fn())
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: juniorAttributionMock,
}))
beforeEach(() => {
  juniorAttributionMock.mockReset()
})

const OLD_MANAGER = 'd0000000-0000-4000-8000-000000000001'
const NEW_MANAGER = 'd0000000-0000-4000-8000-000000000002'
const PROJECT = 'd0000000-0000-4000-8000-000000000003'
const OTHER_PROJECT = 'd0000000-0000-4000-8000-000000000004'
const SENIOR = 'd0000000-0000-4000-8000-000000000005'

function fakeDb(project: Record<string, unknown> | undefined, managerPercent: number | null = 15) {
  const projectsFindFirst = vi.fn().mockResolvedValue(project)
  const usersFindFirst = vi
    .fn()
    .mockResolvedValue({ managerSharePercent: managerPercent, archivedAt: null, role: 'MANAGER' })
  const teamMembersFindMany = vi.fn().mockResolvedValue([])
  const db = {
    query: {
      projects: { findFirst: projectsFindFirst },
      users: { findFirst: usersFindFirst },
      teamMembers: { findMany: teamMembersFindMany },
    },
  } as unknown as DrizzleTx
  return { db, projectsFindFirst }
}

const stored = {
  managerId: OLD_MANAGER,
  managerSharePercent: 30,
  managerSharePercentSource: 'PROJECT',
}
const row = (over: Partial<Parameters<typeof resnapshotManagerShare>[1]> = {}) => ({
  type: 'SENIOR_INCOME',
  projectId: PROJECT,
  ...stored,
  ...over,
})
const currentProject = {
  id: PROJECT,
  managerId: NEW_MANAGER,
  managerSharePercentOverride: null,
  seniorId: SENIOR,
  dropId: null,
}
const NEW_SNAPSHOT = {
  managerId: NEW_MANAGER,
  managerSharePercent: 15,
  managerSharePercentSource: 'USER_DEFAULT',
}

describe('resnapshotManagerShare', () => {
  it.each(['SENIOR_INCOME', 'DROP_INCOME', 'ADMIN_INCOME'])(
    'a %s row moved across the cutoff is re-snapshotted from the project as it is now',
    async (type) => {
      const { db, projectsFindFirst } = fakeDb(currentProject)
      await expect(
        resnapshotManagerShare(db, row({ type }), { periodMonthMoved: true }),
      ).resolves.toEqual({
        patch: NEW_SNAPSHOT,
        audit: { before: stored, after: NEW_SNAPSHOT },
      })
      expect(projectsFindFirst).toHaveBeenCalledTimes(1)
      // The read is filtered: an empty options object would load an arbitrary project.
      expect(projectsFindFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.anything() }),
      )
    },
  )

  it('any other edit keeps the snapshot and reads nothing', async () => {
    const { db, projectsFindFirst } = fakeDb(currentProject)
    await expect(resnapshotManagerShare(db, row(), { periodMonthMoved: false })).resolves.toBeNull()
    await expect(
      resnapshotManagerShare(db, row(), { projectId: PROJECT, periodMonthMoved: false }),
    ).resolves.toBeNull()
    expect(projectsFindFirst).not.toHaveBeenCalled()
  })

  it.each([
    ['SENIOR_PENDING_PAYOUT', null],
    ['PAYOUT', null],
    // PR 5c: a settlement keeps the manager ADMIN chose; GENERAL and legacy expenses have none.
    ['EXPENSE', 'MANAGER_SETTLEMENT'],
    ['EXPENSE', 'GENERAL'],
    ['EXPENSE', null],
    // The PROJECT scope re-snapshots an EXPENSE only, never another type that carries it.
    ['PAYOUT', 'PROJECT'],
  ])('a %s row (scope %s) is never re-snapshotted, even across the cutoff', async (type, scope) => {
    const { db, projectsFindFirst } = fakeDb(currentProject)
    await expect(
      resnapshotManagerShare(db, row({ type, expenseScope: scope }), {
        projectId: OTHER_PROJECT,
        periodMonthMoved: true,
      }),
    ).resolves.toBeNull()
    expect(projectsFindFirst).not.toHaveBeenCalled()
    expect(juniorAttributionMock).not.toHaveBeenCalled()
  })

  // Manager-role plan PR 5c, AC 4: a PROJECT expense follows its project like an income.
  it('a PROJECT expense moved across the cutoff is re-snapshotted from its project', async () => {
    const { db, projectsFindFirst } = fakeDb(currentProject)
    const result = await resnapshotManagerShare(
      db,
      row({ type: 'EXPENSE', expenseScope: 'PROJECT' }),
      { periodMonthMoved: true },
    )
    expect(result).toEqual({ patch: NEW_SNAPSHOT, audit: { before: stored, after: NEW_SNAPSHOT } })
    expect(projectsFindFirst).toHaveBeenCalledTimes(1)
  })

  it('a PROJECT expense edited inside one side of the cutoff keeps its snapshot', async () => {
    const { db, projectsFindFirst } = fakeDb(currentProject)
    await expect(
      resnapshotManagerShare(db, row({ type: 'EXPENSE', expenseScope: 'PROJECT' }), {
        periodMonthMoved: false,
      }),
    ).resolves.toBeNull()
    expect(projectsFindFirst).not.toHaveBeenCalled()
  })

  // Manager-role plan PR 5c, AC 1: a SALARY is re-derived from the junior's projects for its
  // new salary month (a legacy month gives the util's empty snapshot).
  describe('SALARY', () => {
    const JUNIOR = 'd0000000-0000-4000-8000-000000000006'
    const salary = (over: Partial<Parameters<typeof resnapshotManagerShare>[1]> = {}) =>
      row({ type: 'SALARY', projectId: null, receiverId: JUNIOR, salaryMonth: '2026-11', ...over })
    const JUNIOR_SNAPSHOT = {
      managerId: NEW_MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    }

    it('moved across the cutoff: re-derived for the NEW salary month', async () => {
      const { db, projectsFindFirst } = fakeDb(currentProject)
      juniorAttributionMock.mockResolvedValue(JUNIOR_SNAPSHOT)
      await expect(
        resnapshotManagerShare(db, salary(), { periodMonthMoved: true, salaryMonth: '2026-12' }),
      ).resolves.toEqual({
        patch: JUNIOR_SNAPSHOT,
        audit: { before: stored, after: JUNIOR_SNAPSHOT },
      })
      expect(juniorAttributionMock).toHaveBeenCalledWith(db, JUNIOR, '2026-12')
      expect(projectsFindFirst).not.toHaveBeenCalled()
    })

    it('a move driven by txDate keeps the stored salary month', async () => {
      const { db } = fakeDb(currentProject)
      juniorAttributionMock.mockResolvedValue(JUNIOR_SNAPSHOT)
      await resnapshotManagerShare(db, salary({ salaryMonth: '2026-12' }), {
        periodMonthMoved: true,
      })
      expect(juniorAttributionMock).toHaveBeenCalledWith(db, JUNIOR, '2026-12')
    })

    it('not moved: keeps the snapshot and reads nothing', async () => {
      const { db } = fakeDb(currentProject)
      await expect(
        resnapshotManagerShare(db, salary(), { periodMonthMoved: false, salaryMonth: '2027-01' }),
      ).resolves.toBeNull()
      expect(juniorAttributionMock).not.toHaveBeenCalled()
    })

    it.each([
      ['no receiver', { receiverId: null }],
      ['no salary month', { salaryMonth: null }],
    ])('%s: the snapshot is cleared, nothing read', async (_label, over) => {
      const { db } = fakeDb(currentProject)
      const cleared = {
        managerId: null,
        managerSharePercent: null,
        managerSharePercentSource: null,
      }
      await expect(
        resnapshotManagerShare(db, salary(over), { periodMonthMoved: true }),
      ).resolves.toEqual({ patch: cleared, audit: { before: stored, after: cleared } })
      expect(juniorAttributionMock).not.toHaveBeenCalled()
    })
  })

  it('a move to another project re-snapshots from the new project', async () => {
    const { db, projectsFindFirst } = fakeDb({ ...currentProject, id: OTHER_PROJECT })
    const result = await resnapshotManagerShare(db, row(), {
      projectId: OTHER_PROJECT,
      periodMonthMoved: false,
    })
    expect(result?.patch).toEqual(NEW_SNAPSHOT)
    expect(projectsFindFirst).toHaveBeenCalledTimes(1)
  })

  it('a move off any project clears the snapshot', async () => {
    const { db, projectsFindFirst } = fakeDb(currentProject)
    const cleared = { managerId: null, managerSharePercent: null, managerSharePercentSource: null }
    await expect(
      resnapshotManagerShare(db, row(), { projectId: null, periodMonthMoved: false }),
    ).resolves.toEqual({ patch: cleared, audit: { before: stored, after: cleared } })
    expect(projectsFindFirst).not.toHaveBeenCalled()
  })

  it('a project that is gone clears the snapshot', async () => {
    const { db } = fakeDb(undefined)
    const result = await resnapshotManagerShare(db, row(), { periodMonthMoved: true })
    expect(result?.patch).toEqual({
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })

  it('a row with no stored snapshot gets one; the audit keeps the empty before', async () => {
    const { db } = fakeDb(currentProject)
    const empty = { managerId: null, managerSharePercent: null, managerSharePercentSource: null }
    await expect(
      resnapshotManagerShare(db, row(empty), { periodMonthMoved: true }),
    ).resolves.toEqual({ patch: NEW_SNAPSHOT, audit: { before: empty, after: NEW_SNAPSHOT } })
  })

  it('a stored source outside the enum is recorded as unknown in the audit, never cast', async () => {
    const { db } = fakeDb(currentProject)
    const result = await resnapshotManagerShare(db, row({ managerSharePercentSource: 'LEGACY' }), {
      periodMonthMoved: true,
    })
    expect(result?.audit.before).toEqual({ ...stored, managerSharePercentSource: null })
  })

  it.each(['PROJECT', 'TEAM', 'USER_DEFAULT'])(
    'a stored source %s is kept as is in the audit',
    async (source) => {
      const { db } = fakeDb(currentProject)
      const result = await resnapshotManagerShare(db, row({ managerSharePercentSource: source }), {
        periodMonthMoved: true,
      })
      expect(result?.audit.before.managerSharePercentSource).toBe(source)
    },
  )
})
