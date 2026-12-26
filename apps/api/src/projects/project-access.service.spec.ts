import { ForbiddenException, HttpStatus } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { isManagersLiveProject, ProjectAccessService } from './project-access.service'
import type { ProjectWithRelations } from './project-map.util'
import { isExclusivelyMine } from '../common/manager-scope'

vi.mock('../common/manager-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-scope')>()),
  isExclusivelyMine: vi.fn(),
}))
const exclusive = vi.mocked(isExclusivelyMine)

function user(role: SessionUser['role'], id = 'u-1'): SessionUser {
  return { id, role } as SessionUser
}

function project(over: Record<string, unknown> = {}): ProjectWithRelations {
  return {
    id: 'p-1',
    status: 'ACTIVE',
    seniorId: 'senior-1',
    dropId: null,
    members: [],
    ...over,
  } as unknown as ProjectWithRelations
}

/** select().from().where() -> hrTeams ; select().from().innerJoin().where() -> team SENIOR/DROP rows */
function makeService(
  opts: {
    hrTeams?: string[]
    seniors?: string[]
    drops?: string[]
    archived?: string[]
    invited?: boolean
  } = {},
) {
  const hrTeams = (opts.hrTeams ?? []).map((teamId) => ({ teamId }))
  const rows = [
    ...(opts.seniors ?? []).map((userId) => ({ userId, role: 'SENIOR' })),
    ...(opts.drops ?? []).map((userId) => ({ userId, role: 'DROP' })),
  ].map((r) => ({ ...r, archivedAt: opts.archived?.includes(r.userId) ? new Date() : null }))
  const where = vi.fn().mockResolvedValueOnce(hrTeams).mockResolvedValueOnce(rows)
  const innerJoin = vi.fn().mockReturnValue({ where })
  const from = vi.fn().mockReturnValue({ where, innerJoin })
  const select = vi.fn().mockReturnValue({ from })
  const isApprover = vi.fn().mockResolvedValue(opts.invited ?? false)
  const svc = new ProjectAccessService({ db: { select } } as never, { isApprover } as never)
  return { svc, select, isApprover }
}

describe('ProjectAccessService.getHrScope', () => {
  it('returns empty sets without a second query when HR has no active team', async () => {
    const { svc, select } = makeService({ hrTeams: [] })
    expect(await svc.getHrScope('hr-1')).toEqual({ seniorIds: [], dropIds: [] })
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('splits the HR team members into senior and drop ids', async () => {
    const { svc, select } = makeService({
      hrTeams: ['t-1'],
      seniors: ['s-1', 's-2'],
      drops: ['d-1'],
    })
    expect(await svc.getHrScope('hr-1')).toEqual({ seniorIds: ['s-1', 's-2'], dropIds: ['d-1'] })
    expect(select).toHaveBeenCalledTimes(2)
    expect(select).toHaveBeenNthCalledWith(1, { teamId: expect.anything() })
    expect(select).toHaveBeenNthCalledWith(2, {
      userId: expect.anything(),
      role: expect.anything(),
      archivedAt: expect.anything(),
    })
  })

  it('drops an archived DROP from the scope but keeps an archived SENIOR', async () => {
    const { svc } = makeService({
      hrTeams: ['t-1'],
      seniors: ['s-1'],
      drops: ['d-1', 'd-2'],
      archived: ['s-1', 'd-2'],
    })
    expect(await svc.getHrScope('hr-1')).toEqual({ seniorIds: ['s-1'], dropIds: ['d-1'] })
  })
})

// Round 15 of S5: `addMember` repeats its checks on its own transaction, under its row locks.
describe("ProjectAccessService on the caller's transaction", () => {
  const hers = { seniorId: 's-1', dropId: null }

  it('HR: the scope is read through the given handle, not through the service one', async () => {
    const outside = makeService()
    const tx = makeService({ hrTeams: ['t-1'], seniors: ['s-1'] })
    const db = { db: { select: tx.select } } as never
    await outside.svc.assertHrCanManageProject(hers, user('HR'), db)
    expect(tx.select).toHaveBeenCalledTimes(2)
    expect(outside.select).not.toHaveBeenCalled()
  })

  it('MANAGER: the staffing check gets the given handle, or the service one', async () => {
    const { svc, select } = makeService()
    const tx = { db: {} } as never
    exclusive.mockReset().mockResolvedValue(true)
    await svc.assertManagerMayStaff(['u-9'], user('MANAGER', 'm-1'), tx)
    await svc.assertManagerMayStaff(['u-9'], user('MANAGER', 'm-1'))
    expect(exclusive.mock.calls).toEqual([
      [tx, 'm-1', 'u-9'],
      [{ db: { select } }, 'm-1', 'u-9'],
    ])
    expect(exclusive.mock.calls[0]![0]).toBe(tx)
  })
})

describe('ProjectAccessService.assertHrCanManageProject', () => {
  it('is a no-op for non-HR roles without touching the db', async () => {
    for (const role of ['ADMIN', 'SENIOR', 'JUNIOR', 'DROP'] as const) {
      const { svc, select } = makeService()
      await expect(
        svc.assertHrCanManageProject({ seniorId: null, dropId: null }, user(role)),
      ).resolves.toBeUndefined()
      expect(select).not.toHaveBeenCalled()
    }
  })

  it('403 PROJECT_NOT_IN_YOUR_TEAMS for HR when the project has no senior and no drop', async () => {
    const { svc } = makeService({ hrTeams: ['t-1'], seniors: ['senior-1'], drops: ['drop-1'] })
    await expect(
      svc.assertHrCanManageProject({ seniorId: null, dropId: null }, user('HR')),
    ).rejects.toMatchObject({
      status: HttpStatus.FORBIDDEN,
      response: { code: 'PROJECT_NOT_IN_YOUR_TEAMS' },
    })
  })

  it('403 for HR whose teams do not contain the senior', async () => {
    const { svc } = makeService({ hrTeams: ['t-1'], seniors: ['other'] })
    await expect(
      svc.assertHrCanManageProject({ seniorId: 'senior-1', dropId: 'drop-1' }, user('HR')),
    ).rejects.toMatchObject({ status: HttpStatus.FORBIDDEN })
  })

  it('passes for HR whose team contains the senior', async () => {
    const { svc } = makeService({ hrTeams: ['t-1'], seniors: ['senior-1'] })
    await expect(
      svc.assertHrCanManageProject({ seniorId: 'senior-1', dropId: null }, user('HR')),
    ).resolves.toBeUndefined()
  })

  it('passes for HR whose team contains the drop (senior rotated out)', async () => {
    const { svc } = makeService({ hrTeams: ['t-1'], drops: ['drop-1'] })
    await expect(
      svc.assertHrCanManageProject({ seniorId: 'gone', dropId: 'drop-1' }, user('HR')),
    ).resolves.toBeUndefined()
  })
})

describe('ProjectAccessService.assertAccess — non-ACTIVE (existence-oracle 404)', () => {
  for (const status of ['DRAFT', 'REJECTED']) {
    for (const role of ['SENIOR', 'HR', 'JUNIOR', 'DROP'] as const) {
      it(`${status}: uninvited ${role} gets 404, not 403`, async () => {
        const { svc, isApprover } = makeService({ invited: false })
        const err = await svc
          .assertAccess(project({ status, seniorId: 'u-1', dropId: 'u-1' }), user(role))
          .catch((e: unknown) => e)
        expect(err).toMatchObject({ status: HttpStatus.NOT_FOUND })
        expect(err).not.toBeInstanceOf(ForbiddenException)
        expect(isApprover).toHaveBeenCalledWith('PROJECT', 'p-1', 'u-1')
      })
    }
  }

  it('ADMIN passes without an approver lookup', async () => {
    const { svc, isApprover } = makeService()
    await expect(
      svc.assertAccess(project({ status: 'DRAFT' }), user('ADMIN')),
    ).resolves.toBeUndefined()
    expect(isApprover).not.toHaveBeenCalled()
  })

  it.each([
    ['senior', 'SENIOR', { seniorId: 'u-1' }],
    ['drop', 'DROP', { dropId: 'u-1' }],
  ] as const)('the invited %s of the project passes', async (_l, role, party) => {
    const { svc } = makeService({ invited: true })
    await expect(
      svc.assertAccess(project({ status: 'REJECTED', ...party }), user(role)),
    ).resolves.toBeUndefined()
  })

  // QA-M-1 of #1693: the old drop was asked once, and `isApprover` answers "ever asked".
  it('an approver who is no longer the senior or the drop of the project gets 404', async () => {
    const { svc, isApprover } = makeService({ invited: true })
    await expect(
      svc.assertAccess(project({ status: 'DRAFT', dropId: 'new-drop' }), user('DROP')),
    ).rejects.toMatchObject({ status: 404, response: { code: 'PROJECT_NOT_FOUND' } })
    expect(isApprover).not.toHaveBeenCalled()
  })
})

describe('ProjectAccessService.assertAccess — ACTIVE role matrix', () => {
  it('ADMIN pass', async () => {
    const { svc } = makeService()
    await expect(svc.assertAccess(project(), user('ADMIN'))).resolves.toBeUndefined()
  })

  it('SENIOR passes only for own project, otherwise 403', async () => {
    const { svc } = makeService()
    await expect(
      svc.assertAccess(project({ seniorId: 'u-1' }), user('SENIOR')),
    ).resolves.toBeUndefined()
    await expect(svc.assertAccess(project(), user('SENIOR'))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })

  it('HR passes when the project senior is in HR scope, else 403', async () => {
    const ok = makeService({ hrTeams: ['t'], seniors: ['senior-1'] })
    await expect(ok.svc.assertAccess(project(), user('HR'))).resolves.toBeUndefined()
    const no = makeService({ hrTeams: ['t'], seniors: ['x'] })
    await expect(no.svc.assertAccess(project(), user('HR'))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })

  it('HR passes when the project drop is in HR scope, else 403', async () => {
    const ok = makeService({ hrTeams: ['t'], drops: ['drop-1'] })
    await expect(
      ok.svc.assertAccess(project({ seniorId: 'gone', dropId: 'drop-1' }), user('HR')),
    ).resolves.toBeUndefined()
    const no = makeService({ hrTeams: ['t'], drops: ['other-drop'] })
    await expect(
      no.svc.assertAccess(project({ seniorId: 'gone', dropId: 'drop-1' }), user('HR')),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('HR passes when the project senior is one of several seniors in scope', async () => {
    const { svc } = makeService({ hrTeams: ['t'], seniors: ['x', 'senior-1'] })
    await expect(svc.assertAccess(project(), user('HR'))).resolves.toBeUndefined()
  })

  it('HR with no active team gets 403', async () => {
    const { svc } = makeService({ hrTeams: [] })
    await expect(svc.assertAccess(project(), user('HR'))).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('HR gets 403 on a senior-less project even if scope is non-empty', async () => {
    const { svc } = makeService({ hrTeams: ['t'], seniors: ['senior-1'] })
    await expect(svc.assertAccess(project({ seniorId: null }), user('HR'))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })

  it('JUNIOR passes only as an active member', async () => {
    const { svc } = makeService()
    const active = project({ members: [{ userId: 'u-1', leftAt: null }] })
    const left = project({ members: [{ userId: 'u-1', leftAt: new Date() }] })
    const other = project({ members: [{ userId: 'u-2', leftAt: null }] })
    await expect(svc.assertAccess(active, user('JUNIOR'))).resolves.toBeUndefined()
    await expect(svc.assertAccess(left, user('JUNIOR'))).rejects.toBeInstanceOf(ForbiddenException)
    await expect(svc.assertAccess(other, user('JUNIOR'))).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('DROP passes only for own drop project', async () => {
    const { svc } = makeService()
    await expect(
      svc.assertAccess(project({ dropId: 'u-1' }), user('DROP')),
    ).resolves.toBeUndefined()
    await expect(svc.assertAccess(project({ dropId: 'u-2' }), user('DROP'))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })
})

describe('ProjectAccessService.assertAccess — no cross-role leakage', () => {
  const trap = (over: Record<string, unknown>) =>
    project({
      seniorId: 'u-1',
      dropId: 'u-1',
      members: [{ userId: 'u-1', leftAt: null }],
      ...over,
    })

  it('a non-owner SENIOR is not let in by HR scope, junior membership or drop ownership', async () => {
    const { svc } = makeService({ hrTeams: ['t'], seniors: ['senior-1'] })
    await expect(
      svc.assertAccess(trap({ seniorId: 'senior-1' }), user('SENIOR')),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('HR is not let in by being the senior, a member or the drop of the project', async () => {
    const { svc } = makeService({ hrTeams: ['t'], seniors: ['x'] })
    await expect(svc.assertAccess(trap({}), user('HR'))).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('a non-member JUNIOR is not let in by seniorId, HR scope or dropId', async () => {
    const { svc } = makeService({ hrTeams: ['t'], seniors: ['u-1'] })
    await expect(
      svc.assertAccess(trap({ members: [{ userId: 'u-2', leftAt: null }] }), user('JUNIOR')),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('a DROP user is not let in by seniorId, HR scope or membership of another drop project', async () => {
    const { svc } = makeService({ hrTeams: ['t'], seniors: ['u-1'] })
    await expect(svc.assertAccess(trap({ dropId: 'other' }), user('DROP'))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })

  it('JUNIOR passes when active among several members', async () => {
    const { svc } = makeService()
    const many = project({
      members: [
        { userId: 'u-1', leftAt: null },
        { userId: 'u-2', leftAt: null },
      ],
    })
    await expect(svc.assertAccess(many, user('JUNIOR'))).resolves.toBeUndefined()
  })
})

describe('ProjectAccessService.assertManagerMayOpen (SPEC-L-4)', () => {
  function withRow(row: Record<string, unknown> | undefined) {
    const limit = vi.fn().mockResolvedValue(row ? [row] : [])
    const where = vi.fn().mockReturnValue({ limit })
    const from = vi.fn().mockReturnValue({ where })
    const select = vi.fn().mockReturnValue({ from })
    const svc = new ProjectAccessService({ db: { select } } as never, {} as never)
    return { svc, select, limit }
  }
  const mine = { status: 'ACTIVE', managerId: 'm-1', archivedAt: null }

  it.each(['ADMIN', 'HR', 'SENIOR', 'JUNIOR', 'DROP', 'ACCOUNTANT'] as const)(
    '%s: no-op, no query',
    async (role) => {
      const { svc, select } = withRow(mine)
      await expect(
        svc.assertManagerMayOpen('p-1', user(role as SessionUser['role'], 'm-1')),
      ).resolves.toBeUndefined()
      expect(select).not.toHaveBeenCalled()
    },
  )

  it('MANAGER, his live ACTIVE project: passes, reads only status/managerId', async () => {
    const { svc, select, limit } = withRow(mine)
    await expect(svc.assertManagerMayOpen('p-1', user('MANAGER', 'm-1'))).resolves.toBeUndefined()
    expect(select).toHaveBeenCalledWith({
      status: expect.anything(),
      managerId: expect.anything(),
    })
    expect(limit).toHaveBeenCalledWith(1)
  })

  it('MANAGER, missing project: 404, not 403', async () => {
    const { svc } = withRow(undefined)
    const err = await svc
      .assertManagerMayOpen('p-x', user('MANAGER', 'm-1'))
      .catch((e: unknown) => e)
    expect(err).toMatchObject({ status: HttpStatus.NOT_FOUND })
    expect(err).not.toBeInstanceOf(ForbiddenException)
  })

  it('MANAGER, foreign ACTIVE project: 403', async () => {
    const { svc } = withRow({ ...mine, managerId: 'm-2' })
    await expect(svc.assertManagerMayOpen('p-1', user('MANAGER', 'm-1'))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
  })

  // #1615 g3 (owner 2026-12-10): his archived project opens read-only.
  it('MANAGER, his archived ACTIVE project: passes', async () => {
    const { svc } = withRow({ ...mine, archivedAt: new Date() })
    await expect(svc.assertManagerMayOpen('p-1', user('MANAGER', 'm-1'))).resolves.toBeUndefined()
  })

  it.each(['DRAFT', 'REJECTED'])(
    'MANAGER, foreign archived %s project: left to assertAccess (its 404 stays)',
    async (status) => {
      const { svc } = withRow({ ...mine, status, managerId: 'm-2', archivedAt: new Date() })
      await expect(svc.assertManagerMayOpen('p-1', user('MANAGER', 'm-1'))).resolves.toBeUndefined()
    },
  )
})

describe('ProjectAccessService.assertManagerProjectNotArchived (owner Q1)', () => {
  const svc = new ProjectAccessService({} as never, {} as never)
  const ARCHIVED = new Date('2026-01-02T03:04:05.000Z')
  const refusal = (fn: () => void) => {
    try {
      fn()
    } catch (e) {
      const err = e as { getStatus: () => number; getResponse: () => { code?: unknown } }
      return { status: err.getStatus(), code: err.getResponse().code }
    }
    return null
  }

  it('MANAGER on his own archived project: 400 PROJECT_ALREADY_ARCHIVED', () => {
    expect(
      refusal(() =>
        svc.assertManagerProjectNotArchived(
          { managerId: 'm-1', archivedAt: ARCHIVED },
          user('MANAGER', 'm-1'),
        ),
      ),
    ).toEqual({ status: HttpStatus.BAD_REQUEST, code: 'PROJECT_ALREADY_ARCHIVED' })
  })

  it('MANAGER on his own live project: passes', () => {
    expect(
      refusal(() =>
        svc.assertManagerProjectNotArchived(
          { managerId: 'm-1', archivedAt: null },
          user('MANAGER', 'm-1'),
        ),
      ),
    ).toBeNull()
  })

  it('MANAGER on a foreign archived project: left to assertAccess', () => {
    expect(
      refusal(() =>
        svc.assertManagerProjectNotArchived(
          { managerId: 'm-2', archivedAt: ARCHIVED },
          user('MANAGER', 'm-1'),
        ),
      ),
    ).toBeNull()
  })

  it.each(['ADMIN', 'HR'] as const)('%s: no-op even on an archived project', (role) => {
    expect(
      refusal(() =>
        svc.assertManagerProjectNotArchived(
          { managerId: 'm-1', archivedAt: ARCHIVED },
          user(role, 'm-1'),
        ),
      ),
    ).toBeNull()
  })
})

describe('isManagersLiveProject (manager-role plan PR 3, owner Q1 / Q2)', () => {
  const ARCHIVED = new Date('2026-01-02T03:04:05.000Z')
  it('true only for a MANAGER on his own non-archived project', () => {
    expect(
      isManagersLiveProject({ managerId: 'm-1', archivedAt: null }, user('MANAGER', 'm-1')),
    ).toBe(true)
    expect(
      isManagersLiveProject({ managerId: 'm-2', archivedAt: null }, user('MANAGER', 'm-1')),
    ).toBe(false)
    expect(
      isManagersLiveProject({ managerId: null, archivedAt: null }, user('MANAGER', 'm-1')),
    ).toBe(false)
    expect(
      isManagersLiveProject({ managerId: 'm-1', archivedAt: ARCHIVED }, user('MANAGER', 'm-1')),
    ).toBe(false)
    expect(
      isManagersLiveProject({ managerId: 'm-1', archivedAt: null }, user('ADMIN', 'm-1')),
    ).toBe(false)
  })
})
