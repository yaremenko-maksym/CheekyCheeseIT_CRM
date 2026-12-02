import { describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import { resolveManagerShareSnapshot } from './manager-share-snapshot.util'

type Db = DatabaseService['db']

const MANAGER = 'b0000000-0000-4000-8000-000000000001'
const OTHER_MANAGER = 'b0000000-0000-4000-8000-000000000002'
const SENIOR = 'b0000000-0000-4000-8000-000000000003'
const DROP = 'b0000000-0000-4000-8000-000000000004'

function team(
  id: string,
  managerId: string | null,
  managerSharePercentOverride: number | null,
  archivedAt: Date | null = null,
) {
  return { team: { id, managerId, managerSharePercentOverride, archivedAt } }
}

function fakeDb(opts: {
  manager?: { managerSharePercent: number | null } | undefined
  memberships?: ReturnType<typeof team>[]
}) {
  const usersFindFirst = vi.fn().mockResolvedValue(opts.manager)
  const teamMembersFindMany = vi.fn().mockResolvedValue(opts.memberships ?? [])
  const db = {
    query: {
      users: { findFirst: usersFindFirst },
      teamMembers: { findMany: teamMembersFindMany },
    },
  } as unknown as Db
  return { db, usersFindFirst, teamMembersFindMany }
}

const project = (over: Partial<Parameters<typeof resolveManagerShareSnapshot>[1]> = {}) => ({
  managerId: MANAGER,
  managerSharePercentOverride: null,
  seniorId: SENIOR,
  dropId: null,
  ...over,
})

describe('resolveManagerShareSnapshot', () => {
  it("reads the manager's own row, filtered, for his default percent only", async () => {
    const { db, usersFindFirst } = fakeDb({ manager: { managerSharePercent: 20 } })
    await resolveManagerShareSnapshot(db, project())
    // An empty options object would load an arbitrary user's percent.
    expect(usersFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.anything(), columns: { managerSharePercent: true } }),
    )
  })

  it('a project with no manager: three nulls and no query at all', async () => {
    const { db, usersFindFirst, teamMembersFindMany } = fakeDb({
      manager: { managerSharePercent: 20 },
    })
    await expect(
      resolveManagerShareSnapshot(
        db,
        project({ managerId: null, managerSharePercentOverride: 30 }),
      ),
    ).resolves.toEqual({
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
    expect(usersFindFirst).not.toHaveBeenCalled()
    expect(teamMembersFindMany).not.toHaveBeenCalled()
  })

  it('the project override wins: the snapshot carries it with source PROJECT', async () => {
    const { db } = fakeDb({
      manager: { managerSharePercent: 20 },
      memberships: [team('t1', MANAGER, 25)],
    })
    await expect(
      resolveManagerShareSnapshot(db, project({ managerSharePercentOverride: 30 })),
    ).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 30,
      managerSharePercentSource: 'PROJECT',
    })
  })

  it('a live team of the senior managed by the project manager supplies the TEAM override', async () => {
    const { db } = fakeDb({
      manager: { managerSharePercent: 20 },
      memberships: [team('t1', MANAGER, 25)],
    })
    await expect(resolveManagerShareSnapshot(db, project())).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 25,
      managerSharePercentSource: 'TEAM',
    })
  })

  it('queries the memberships of the senior and the drop, and the manager row by id', async () => {
    const { db, usersFindFirst, teamMembersFindMany } = fakeDb({
      manager: { managerSharePercent: 20 },
    })
    await resolveManagerShareSnapshot(db, project({ dropId: DROP }))
    expect(usersFindFirst).toHaveBeenCalledTimes(1)
    expect(teamMembersFindMany).toHaveBeenCalledTimes(1)
    expect(teamMembersFindMany.mock.calls[0]![0]).toMatchObject({ with: { team: true } })
  })

  it.each([
    ['managed by someone else', team('t1', OTHER_MANAGER, 25)],
    ['archived', team('t1', MANAGER, 25, new Date('2026-11-01T00:00:00Z'))],
    ['without a manager', team('t1', null, 25)],
  ])('ignores a team %s: falls through to the user default', async (_label, membership) => {
    const { db } = fakeDb({ manager: { managerSharePercent: 20 }, memberships: [membership] })
    await expect(resolveManagerShareSnapshot(db, project())).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    })
  })

  it('the senior and the drop in the same team count it once (not ambiguous)', async () => {
    const { db } = fakeDb({
      manager: { managerSharePercent: 20 },
      memberships: [team('t1', MANAGER, 25), team('t1', MANAGER, 25)],
    })
    await expect(resolveManagerShareSnapshot(db, project({ dropId: DROP }))).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 25,
      managerSharePercentSource: 'TEAM',
    })
  })

  it('two different teams with overrides are ambiguous: falls through to the user default', async () => {
    const { db } = fakeDb({
      manager: { managerSharePercent: 20 },
      memberships: [team('t1', MANAGER, 25), team('t2', MANAGER, 35)],
    })
    await expect(resolveManagerShareSnapshot(db, project({ dropId: DROP }))).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    })
  })

  it('a project with neither senior nor drop skips the membership query', async () => {
    const { db, teamMembersFindMany } = fakeDb({ manager: { managerSharePercent: 20 } })
    await expect(
      resolveManagerShareSnapshot(db, project({ seniorId: null, dropId: null })),
    ).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    })
    expect(teamMembersFindMany).not.toHaveBeenCalled()
  })

  it('a manager row that is gone: managerId kept, percent and source null', async () => {
    const { db } = fakeDb({ manager: undefined })
    await expect(resolveManagerShareSnapshot(db, project())).resolves.toEqual({
      managerId: MANAGER,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })
})
