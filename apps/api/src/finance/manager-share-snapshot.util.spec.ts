import { describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import { resolveManagerShareSnapshot } from './manager-share-snapshot.util'

type Db = DatabaseService['db']

const PROJECT_ID = 'b0000000-0000-4000-8000-000000000010'
const MANAGER = 'b0000000-0000-4000-8000-000000000001'
const OTHER_MANAGER = 'b0000000-0000-4000-8000-000000000002'
const SENIOR = 'b0000000-0000-4000-8000-000000000003'
const DROP = 'b0000000-0000-4000-8000-000000000004'

const NONE = { managerId: null, managerSharePercent: null, managerSharePercentSource: null }

function team(
  id: string,
  managerId: string | null,
  managerSharePercentOverride: number | null,
  archivedAt: Date | null = null,
) {
  return { team: { id, managerId, managerSharePercentOverride, archivedAt } }
}

type ProjectRow = {
  managerId: string | null
  managerSharePercentOverride: number | null
  seniorId: string | null
  dropId: string | null
}

const project = (over: Partial<ProjectRow> = {}): ProjectRow => ({
  managerId: MANAGER,
  managerSharePercentOverride: null,
  seniorId: SENIOR,
  dropId: null,
  ...over,
})

/** A manager row as it reads at write time: live and still role MANAGER. */
const manager = (
  managerSharePercent: number | null,
  over: { archivedAt?: Date | null; role?: string } = {},
) => ({ managerSharePercent, archivedAt: null, role: 'MANAGER', ...over })

function fakeDb(opts: {
  project?: ProjectRow | undefined
  manager?: ReturnType<typeof manager> | undefined
  memberships?: ReturnType<typeof team>[]
}) {
  const projectsFindFirst = vi.fn().mockResolvedValue('project' in opts ? opts.project : project())
  const usersFindFirst = vi.fn().mockResolvedValue(opts.manager)
  const teamMembersFindMany = vi.fn().mockResolvedValue(opts.memberships ?? [])
  const db = {
    query: {
      projects: { findFirst: projectsFindFirst },
      users: { findFirst: usersFindFirst },
      teamMembers: { findMany: teamMembersFindMany },
    },
  } as unknown as Db
  return { db, projectsFindFirst, usersFindFirst, teamMembersFindMany }
}

describe('resolveManagerShareSnapshot', () => {
  it('reads the project row itself, filtered, on the connection it is given (CR-L-2)', async () => {
    const { db, projectsFindFirst } = fakeDb({ manager: manager(20) })
    await resolveManagerShareSnapshot(db, PROJECT_ID)
    expect(projectsFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.anything(),
        columns: {
          managerId: true,
          managerSharePercentOverride: true,
          seniorId: true,
          dropId: true,
        },
      }),
    )
  })

  it("reads the manager's own row, filtered, for his percent, archive state and role", async () => {
    const { db, usersFindFirst } = fakeDb({ manager: manager(20) })
    await resolveManagerShareSnapshot(db, PROJECT_ID)
    // An empty options object would load an arbitrary user's percent.
    expect(usersFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.anything(),
        columns: { managerSharePercent: true, archivedAt: true, role: true },
      }),
    )
  })

  it('no project id: three nulls and no query at all', async () => {
    const { db, projectsFindFirst } = fakeDb({ manager: manager(20) })
    await expect(resolveManagerShareSnapshot(db, null)).resolves.toEqual(NONE)
    expect(projectsFindFirst).not.toHaveBeenCalled()
  })

  it('a project row that is gone: three nulls and no further query', async () => {
    const { db, usersFindFirst, teamMembersFindMany } = fakeDb({
      project: undefined,
      manager: manager(20),
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual(NONE)
    expect(usersFindFirst).not.toHaveBeenCalled()
    expect(teamMembersFindMany).not.toHaveBeenCalled()
  })

  it('a project with no manager: three nulls and no further query', async () => {
    const { db, usersFindFirst, teamMembersFindMany } = fakeDb({
      project: project({ managerId: null, managerSharePercentOverride: 30 }),
      manager: manager(20),
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual(NONE)
    expect(usersFindFirst).not.toHaveBeenCalled()
    expect(teamMembersFindMany).not.toHaveBeenCalled()
  })

  it('the project override wins: the snapshot carries it with source PROJECT', async () => {
    const { db } = fakeDb({
      project: project({ managerSharePercentOverride: 30 }),
      manager: manager(20),
      memberships: [team('t1', MANAGER, 25)],
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 30,
      managerSharePercentSource: 'PROJECT',
    })
  })

  it('a live team of the senior managed by the project manager supplies the TEAM override', async () => {
    const { db } = fakeDb({ manager: manager(20), memberships: [team('t1', MANAGER, 25)] })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 25,
      managerSharePercentSource: 'TEAM',
    })
  })

  it('queries the memberships of the senior and the drop, and the manager row by id', async () => {
    const { db, usersFindFirst, teamMembersFindMany } = fakeDb({
      project: project({ dropId: DROP }),
      manager: manager(20),
    })
    await resolveManagerShareSnapshot(db, PROJECT_ID)
    expect(usersFindFirst).toHaveBeenCalledTimes(1)
    expect(teamMembersFindMany).toHaveBeenCalledTimes(1)
    expect(teamMembersFindMany.mock.calls[0]![0]).toMatchObject({ with: { team: true } })
  })

  it.each([
    ['managed by someone else', team('t1', OTHER_MANAGER, 25)],
    ['archived', team('t1', MANAGER, 25, new Date('2026-11-01T00:00:00Z'))],
    ['without a manager', team('t1', null, 25)],
  ])('ignores a team %s: falls through to the user default', async (_label, membership) => {
    const { db } = fakeDb({ manager: manager(20), memberships: [membership] })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    })
  })

  it('the senior and the drop in the same team count it once (not ambiguous)', async () => {
    const { db } = fakeDb({
      project: project({ dropId: DROP }),
      manager: manager(20),
      memberships: [team('t1', MANAGER, 25), team('t1', MANAGER, 25)],
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 25,
      managerSharePercentSource: 'TEAM',
    })
  })

  it('two different teams with overrides are ambiguous: falls through to the user default', async () => {
    const { db } = fakeDb({
      project: project({ dropId: DROP }),
      manager: manager(20),
      memberships: [team('t1', MANAGER, 25), team('t2', MANAGER, 35)],
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    })
  })

  it('a project with neither senior nor drop skips the membership query', async () => {
    const { db, teamMembersFindMany } = fakeDb({
      project: project({ seniorId: null, dropId: null }),
      manager: manager(20),
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    })
    expect(teamMembersFindMany).not.toHaveBeenCalled()
  })

  it('a manager row that is gone: no snapshot at all (SR-M-1)', async () => {
    const { db } = fakeDb({
      project: project({ managerSharePercentOverride: 30 }),
      manager: undefined,
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual(NONE)
  })

  it('an archived manager: no snapshot at all, even with a PROJECT override (SR-M-1)', async () => {
    const { db } = fakeDb({
      project: project({ managerSharePercentOverride: 30 }),
      manager: manager(20, { archivedAt: new Date('2026-12-01T00:00:00Z') }),
      memberships: [team('t1', MANAGER, 25)],
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual(NONE)
  })

  it('a manager who is no longer role MANAGER: no snapshot at all (SR-M-1)', async () => {
    const { db } = fakeDb({
      project: project({ managerSharePercentOverride: 30 }),
      manager: manager(20, { role: 'SENIOR' }),
      memberships: [team('t1', MANAGER, 25)],
    })
    await expect(resolveManagerShareSnapshot(db, PROJECT_ID)).resolves.toEqual(NONE)
  })
})
