/**
 * Manager-role plan PR 3 (design §5 "Create users"): `assertManagerMayCreate`, unit doubles (the
 * mutation gate runs unit specs only; the HTTP proof is `users.manager-scope.rbac.integration.spec.ts`).
 */
import { describe, expect, it, vi } from 'vitest'
import { isExclusivelyMine } from '../common/manager-scope'
import { assertManagerMayCreate } from './manager-create.util'

vi.mock('../common/manager-scope', () => ({ isExclusivelyMine: vi.fn() }))

const MGR = 'mgr-1'
const mine = vi.mocked(isExclusivelyMine)

type ProjectExtra = {
  archivedAt?: Date | null
  members?: { leftAt: Date | null; user: { role: string } | null }[]
}

function makeDb(
  teamManager: string | null | undefined,
  projectManager: string | null | undefined,
  project: ProjectExtra = {},
) {
  const teamsFind = vi.fn(async () =>
    teamManager === undefined ? undefined : { managerId: teamManager },
  )
  const projectsFind = vi.fn(async () =>
    projectManager === undefined
      ? undefined
      : { managerId: projectManager, archivedAt: null, members: [], ...project },
  )
  const db = {
    db: { query: { teams: { findFirst: teamsFind }, projects: { findFirst: projectsFind } } },
  }
  return { db: db as never, teamsFind, projectsFind }
}

const refusal = (code: string) => ({ response: expect.objectContaining({ code, statusCode: 403 }) })

describe('assertManagerMayCreate — role', () => {
  it.each(['SENIOR', 'JUNIOR', 'HR'])('%s passes', async (role) => {
    await expect(
      assertManagerMayCreate(makeDb(null, null).db, MGR, { role }),
    ).resolves.toBeUndefined()
  })

  it.each(['ADMIN', 'MANAGER', 'DROP', 'ACCOUNTANT'])('%s is refused', async (role) => {
    await expect(
      assertManagerMayCreate(makeDb(null, null).db, MGR, { role }),
    ).rejects.toMatchObject(refusal('MANAGER_CREATE_ROLE_FORBIDDEN'))
  })
})

describe('assertManagerMayCreate — drop team', () => {
  const join = { role: 'SENIOR', teamMode: 'JOIN_DROP_TEAM' as const, dropTeamId: 'team-1' }

  it('a drop team he manages passes', async () => {
    const h = makeDb(MGR, null)
    await expect(assertManagerMayCreate(h.db, MGR, join)).resolves.toBeUndefined()
    expect(h.teamsFind).toHaveBeenCalledTimes(1)
    // the scope check reads managerId; a query that drops the column would refuse his own
    expect(h.teamsFind).toHaveBeenCalledWith(
      expect.objectContaining({ columns: { managerId: true } }),
    )
  })

  it.each([
    ['another manager', 'mgr-2'],
    ['no manager', null],
    ['a missing team', undefined],
  ])('a drop team of %s is refused', async (_l, managerId) => {
    await expect(
      assertManagerMayCreate(makeDb(managerId, null).db, MGR, join),
    ).rejects.toMatchObject(refusal('MANAGER_TEAM_OUT_OF_SCOPE'))
  })

  it('CREATE_NEW reads no team', async () => {
    const h = makeDb('mgr-2', null)
    await assertManagerMayCreate(h.db, MGR, { ...join, teamMode: 'CREATE_NEW' })
    expect(h.teamsFind).not.toHaveBeenCalled()
  })
})

describe('assertManagerMayCreate — enrolled HRs', () => {
  it('every HR exclusively his passes, each checked once', async () => {
    mine.mockReset().mockResolvedValue(true)
    const h = makeDb(null, null)
    await assertManagerMayCreate(h.db, MGR, { role: 'SENIOR', hrIds: ['hr-1', 'hr-2', 'hr-1'] })
    expect(mine.mock.calls).toEqual([
      [h.db, MGR, 'hr-1'],
      [h.db, MGR, 'hr-2'],
    ])
  })

  it('one HR not exclusively his is refused', async () => {
    mine.mockReset().mockImplementation(async (_db, _m, id) => id !== 'hr-2')
    await expect(
      assertManagerMayCreate(makeDb(null, null).db, MGR, {
        role: 'SENIOR',
        hrIds: ['hr-1', 'hr-2'],
      }),
    ).rejects.toMatchObject(refusal('MANAGER_USER_NOT_EXCLUSIVE'))
  })
})

describe('assertManagerMayCreate — junior project', () => {
  it('his project passes', async () => {
    const h = makeDb(null, MGR)
    await expect(
      assertManagerMayCreate(h.db, MGR, { role: 'JUNIOR', projectId: 'p-1' }),
    ).resolves.toBeUndefined()
    expect(h.projectsFind).toHaveBeenCalledTimes(1)
    // the scope check reads managerId; a query that drops the column would refuse his own
    // archivedAt and the members' roles feed the SR-M-1 refusals below
    expect(h.projectsFind).toHaveBeenCalledWith(
      expect.objectContaining({
        columns: { managerId: true, archivedAt: true },
        with: {
          members: { columns: { leftAt: true }, with: { user: { columns: { role: true } } } },
        },
      }),
    )
  })

  it('a project with only a left junior and an active HR passes', async () => {
    const h = makeDb(null, MGR, {
      members: [
        { leftAt: new Date('2026-01-01'), user: { role: 'JUNIOR' } },
        { leftAt: null, user: { role: 'HR' } },
      ],
    })
    await expect(
      assertManagerMayCreate(h.db, MGR, { role: 'JUNIOR', projectId: 'p-1' }),
    ).resolves.toBeUndefined()
  })

  it('SR-M-1: his archived project is refused (no salary accrues on a dead project)', async () => {
    const h = makeDb(null, MGR, { archivedAt: new Date('2026-11-01') })
    await expect(
      assertManagerMayCreate(h.db, MGR, { role: 'JUNIOR', projectId: 'p-1' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PROJECT_ALREADY_ARCHIVED', statusCode: 400 }),
    })
  })

  it('SR-M-1: his project with an active junior is refused (one junior per project)', async () => {
    const h = makeDb(null, MGR, { members: [{ leftAt: null, user: { role: 'JUNIOR' } }] })
    await expect(
      assertManagerMayCreate(h.db, MGR, { role: 'JUNIOR', projectId: 'p-1' }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PROJECT_HAS_ACTIVE_JUNIOR', statusCode: 400 }),
    })
  })

  it.each([
    ['another manager', 'mgr-2'],
    ['no manager', null],
    ['a missing project', undefined],
  ])('a project of %s is refused', async (_l, managerId) => {
    await expect(
      assertManagerMayCreate(makeDb(null, managerId).db, MGR, { role: 'JUNIOR', projectId: 'p-1' }),
    ).rejects.toMatchObject(refusal('MANAGER_PROJECT_OUT_OF_SCOPE'))
  })

  it('a non-junior projectId reads no project (the service ignores it)', async () => {
    const h = makeDb(null, 'mgr-2')
    await assertManagerMayCreate(h.db, MGR, { role: 'HR', projectId: 'p-1' })
    expect(h.projectsFind).not.toHaveBeenCalled()
  })
})
