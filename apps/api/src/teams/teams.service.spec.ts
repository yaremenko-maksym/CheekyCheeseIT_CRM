import { ForbiddenException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type * as schema from '../database/schema'
import type { SessionUser } from '@crm/shared'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsService } from './teams.service'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')

type DrizzleDb = { db: NodePgDatabase<typeof schema> }

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const adminUser: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@cc.com',
  avatar: null,
  seniorSharePercent: 26,
}
const hrUser: SessionUser = {
  id: 'hr-1',
  role: 'HR',
  displayName: 'HR',
  email: 'hr@cc.com',
  avatar: null,
  seniorSharePercent: 26,
}
const seniorUser: SessionUser = {
  id: 'senior-1',
  role: 'SENIOR',
  displayName: 'Senior',
  email: 'senior@cc.com',
  avatar: null,
  seniorSharePercent: 26,
}
const juniorUser: SessionUser = {
  id: 'junior-1',
  role: 'JUNIOR',
  displayName: 'Junior',
  email: 'junior@cc.com',
  avatar: null,
  seniorSharePercent: 26,
}

const makeMember = (userId: string, role: string, leftAt: Date | null = null) => ({
  id: `m-${userId}`,
  teamId: 'team-1',
  userId,
  leftAt,
  user: {
    id: userId,
    role,
    displayName: role,
    email: `${role}@cc.com`,
    avatar: null,
    techStack: null,
  },
})

const makeTeam = (overrides: Record<string, unknown> = {}) => ({
  id: 'team-1',
  name: 'Team Alpha',
  hrId: 'hr-1',
  members: [] as ReturnType<typeof makeMember>[],
  createdAt: new Date(),
  updatedAt: new Date(),
  ...overrides,
})

function makeDb({
  teamList = [] as ReturnType<typeof makeTeam>[],
  team = undefined as ReturnType<typeof makeTeam> | undefined,
  user = undefined as typeof hrUser | undefined,
  existingMember = undefined as ReturnType<typeof makeMember> | undefined,
  projectList = [] as unknown[],
} = {}) {
  const deleteFn = vi.fn()
  const deleteWhereFn = vi.fn().mockResolvedValue([])
  deleteFn.mockReturnValue({ where: deleteWhereFn })

  // A `db.update(...).set(...).where(...)` chain whose `.where()` both resolves
  // (for the soft-delete UPDATE) and is `.returning()`-able (for other paths).
  const makeUpdateChain = () => {
    const whereResult = Promise.resolve([team ?? makeTeam()]) as Promise<unknown> & {
      returning: ReturnType<typeof vi.fn>
    }
    whereResult.returning = vi.fn().mockResolvedValue([team ?? makeTeam()])
    return {
      set: vi.fn().mockReturnValue({
        where: vi.fn().mockReturnValue(whereResult),
      }),
    }
  }

  // The soft-delete + audit run inside db.transaction(async (tx) => …). The tx
  // handle mirrors the real Drizzle surface used in removeMember: update(...) and
  // insert(...) (insert = the audit row, via teamAuditLogService.record(tx)).
  const txInsertValues = vi.fn().mockResolvedValue([])
  const joinLock = makeJoinLock()
  if (user) joinLock.roles[(user as { id: string }).id] = (user as { role: string }).role
  const tx = {
    query: { teamMembers: { findMany: async () => team?.members ?? [] } },
    select: joinLock.select,
    update: vi.fn().mockImplementation(makeUpdateChain),
    insert: vi.fn().mockReturnValue({ values: txInsertValues }),
  }
  const transactionFn = vi
    .fn()
    .mockImplementation((cb: (t: typeof tx) => Promise<unknown>) => cb(tx))

  return {
    db: {
      query: {
        teams: {
          findMany: vi.fn().mockResolvedValue(teamList),
          findFirst: vi.fn().mockResolvedValue(team),
        },
        users: {
          findFirst: vi.fn().mockResolvedValue(user),
        },
        teamMembers: {
          findFirst: vi.fn().mockResolvedValue(existingMember),
        },
        projects: {
          findMany: vi.fn().mockResolvedValue(projectList),
        },
      },
      insert: vi.fn().mockReturnValue({
        values: vi.fn().mockResolvedValue([]),
      }),
      update: vi.fn().mockImplementation(makeUpdateChain),
      select: () => ({
        from: () => ({
          // the target senior sits on no other active team (`assertSeniorOnNoActiveTeam`)
          innerJoin: () => ({ where: () => Promise.resolve([]) }),
          // a JUNIOR target's active `project_members` lookup (backlog 406): the active rows of
          // `projectList` (the specs that reach it put only the target there)
          where: () => ({
            limit: () =>
              Promise.resolve(
                (projectList as Array<{ members?: Array<{ leftAt: Date | null }> }>)
                  .flatMap((p) => p.members ?? [])
                  .filter((m) => m.leftAt === null),
              ),
          }),
        }),
      }),
      delete: deleteFn,
      transaction: transactionFn,
      _deleteWhereFn: deleteWhereFn,
      _txAuditInsertValues: txInsertValues,
      _tx: tx,
    },
  } as unknown as DrizzleDb & {
    db: {
      _deleteWhereFn: ReturnType<typeof vi.fn>
      _txAuditInsertValues: ReturnType<typeof vi.fn>
      _tx: { update: ReturnType<typeof vi.fn>; insert: ReturnType<typeof vi.fn> }
    }
  }
}

// Wire the 3-arg TeamsService with the DB mock + a stub UsersService + a real
// TeamAuditLogService bound to the SAME db mock (so its `record` writes through
// the tx insert spy, letting tests assert the audit row was created).
function makeService(db: ReturnType<typeof makeDb>): TeamsService {
  const usersService = {} as never
  const auditLog = new TeamAuditLogService(db as never)
  return new TeamsService(db as never, usersService, auditLog, makeNotificationsStub())
}

// ---------------------------------------------------------------------------
// findAll — visibility / RBAC
// ---------------------------------------------------------------------------

describe('TeamsService.findAll', () => {
  it('ADMIN sees all teams', async () => {
    const teams = [makeTeam({ id: 'team-1' }), makeTeam({ id: 'team-2', hrId: 'hr-2' })]
    const service = makeService(makeDb({ teamList: teams }))
    const result = await service.findAll(adminUser)
    expect(result).toHaveLength(2)
  })

  it('HR sees only their own teams', async () => {
    const teams = [
      makeTeam({ id: 'team-1', hrId: 'hr-1', members: [makeMember('hr-1', 'HR')] }),
      makeTeam({ id: 'team-2', hrId: 'hr-99', members: [makeMember('hr-99', 'HR')] }),
    ]
    const service = makeService(makeDb({ teamList: teams }))
    const result = await service.findAll(hrUser)
    expect(result).toHaveLength(1)
    expect(result[0]!.id).toBe('team-1')
  })

  it('HR sees a DROP team they are an active member of, and not a foreign one', async () => {
    const teams = [
      makeTeam({ id: 'team-1', members: [makeMember('hr-1', 'HR')] }),
      makeTeam({ id: 'drop-1', type: 'DROP', members: [makeMember('hr-1', 'HR')] }),
      makeTeam({ id: 'drop-2', type: 'DROP', members: [makeMember('hr-2', 'HR')] }),
    ]
    const service = makeService(makeDb({ teamList: teams }))
    const result = await service.findAll(hrUser)
    expect(result.map((t) => t.id)).toEqual(['team-1', 'drop-1'])
  })

  it('SENIOR sees teams where they are a static member', async () => {
    const teams = [
      makeTeam({ id: 'team-1', members: [makeMember('senior-1', 'SENIOR')] }),
      makeTeam({ id: 'team-2', members: [] }),
    ]
    const service = makeService(makeDb({ teamList: teams }))
    const result = await service.findAll(seniorUser)
    expect(result).toHaveLength(1)
    expect(result[0]!.id).toBe('team-1')
  })
})

// ---------------------------------------------------------------------------
// update (rename)
// ---------------------------------------------------------------------------

describe('TeamsService.update', () => {
  it('ADMIN can rename any team', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    const service = makeService(makeDb({ team }))
    const result = await service.update('team-1', 'Renamed', null, null, adminUser)
    expect(result).toBeDefined()
  })

  it('HR can rename their own team', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    const service = makeService(makeDb({ team }))
    const result = await service.update('team-1', 'Renamed', null, null, hrUser)
    expect(result).toBeDefined()
  })

  it("HR cannot rename another HR's team", async () => {
    const team = makeTeam({ members: [makeMember('hr-99', 'HR')] })
    const service = makeService(makeDb({ team }))
    await expect(service.update('team-1', 'Renamed', null, null, hrUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it('SENIOR cannot rename a team', async () => {
    const service = makeService(makeDb({ team: makeTeam() }))
    await expect(service.update('team-1', 'Renamed', null, null, seniorUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it('throws NotFoundException when team not found', async () => {
    const db = makeDb({ team: undefined })
    const service = makeService(db)
    await expect(service.update('ghost', 'X', null, null, adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_NOT_FOUND', statusCode: 404 }),
    })
  })
})

// NOTE: `TeamsService.remove` hard-delete has been removed (use `archive` for
// soft archive). The corresponding test block has been removed alongside the
// dead method. Archive cascade behaviour is tested in `teams.archive.spec.ts`.

// ---------------------------------------------------------------------------
// addMember
// ---------------------------------------------------------------------------

describe('TeamsService.addMember', () => {
  it('ADMIN can add a member', async () => {
    const team = makeTeam()
    const db = makeDb({ team, user: seniorUser })
    const service = makeService(db)
    await expect(service.addMember('team-1', 'senior-1', adminUser)).resolves.toBeUndefined()
  })

  it('SENIOR cannot add a member', async () => {
    const service = makeService(makeDb({ team: makeTeam() }))
    await expect(service.addMember('team-1', 'user-x', seniorUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it("HR cannot add to another HR's team", async () => {
    const team = makeTeam({ members: [makeMember('hr-99', 'HR')] })
    const service = makeService(makeDb({ team, user: juniorUser }))
    await expect(service.addMember('team-1', 'junior-1', hrUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it('throws BadRequestException when adding ADMIN as member', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    const db = makeDb({ team, user: adminUser })
    const service = makeService(db)
    await expect(service.addMember('team-1', 'admin-1', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_ADMIN_CANNOT_BE_MEMBER', statusCode: 400 }),
    })
  })

  it('throws BadRequestException when user is an ACTIVE member', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    const db = makeDb({ team, user: juniorUser, existingMember: makeMember('junior-1', 'JUNIOR') })
    const service = makeService(db)
    await expect(service.addMember('team-1', 'junior-1', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_USER_ALREADY_MEMBER', statusCode: 400 }),
    })
  })

  it('throws JUNIOR_ALREADY_ON_ANOTHER_PROJECT when the junior has an active project elsewhere', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    const activeProject = {
      id: 'proj-1',
      seniorId: 'senior-1',
      dropId: null,
      archivedAt: null,
      members: [
        {
          id: 'pm-1',
          userId: 'junior-1',
          projectId: 'proj-1',
          leftAt: null,
          joinedAt: new Date(),
          user: { id: 'junior-1', role: 'JUNIOR', displayName: 'Junior', email: 'j@cc.com' },
        },
      ],
    }
    const db = makeDb({ team, user: juniorUser, projectList: [activeProject] })
    const service = makeService(db)
    await expect(service.addMember('team-1', 'junior-1', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'JUNIOR_ALREADY_ON_ANOTHER_PROJECT',
        statusCode: 400,
      }),
    })
  })

  it('reactivates a soft-deleted member instead of inserting a duplicate (re-add works)', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    // Previously removed member: a soft-deleted row (leftAt != null) survives.
    const softDeleted = makeMember('junior-1', 'JUNIOR', new Date('2024-01-01'))
    const db = makeDb({ team, user: juniorUser, existingMember: softDeleted })
    const service = makeService(db)
    await expect(service.addMember('team-1', 'junior-1', adminUser)).resolves.toBeUndefined()
    // Re-add reactivates the existing row (leftAt -> null) — no fresh insert.
    // task-notification-types-producers (позиция 6): обе ветки добавления теперь
    // идут внутри транзакции, поэтому и проверяем построители транзакции.
    expect(db.db._tx.update).toHaveBeenCalled()
    expect(db.db._tx.insert).not.toHaveBeenCalled()
  })

  it('throws NotFoundException for unknown user', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    const db = makeDb({ team, user: undefined })
    const service = makeService(db)
    await expect(service.addMember('team-1', 'ghost', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'USER_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('throws NotFoundException when team not found', async () => {
    const db = makeDb({ team: undefined })
    const service = makeService(db)
    await expect(service.addMember('ghost-team', 'user-x', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_NOT_FOUND', statusCode: 404 }),
    })
  })
})

// ---------------------------------------------------------------------------
// removeMember
// ---------------------------------------------------------------------------

describe('TeamsService.removeMember', () => {
  it('JUNIOR cannot remove a member', async () => {
    const service = makeService(makeDb({ team: makeTeam() }))
    await expect(service.removeMember('team-1', 'user-x', juniorUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it("HR cannot remove a member of another HR's team", async () => {
    const team = makeTeam({
      members: [makeMember('hr-99', 'HR'), makeMember('hr-98', 'HR')],
    })
    const service = makeService(makeDb({ team }))
    await expect(service.removeMember('team-1', 'hr-99', hrUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it('ADMIN can remove an HR member when there are at least two HRs', async () => {
    const team = makeTeam({
      members: [makeMember('hr-1', 'HR'), makeMember('hr-2', 'HR')],
    })
    const service = makeService(makeDb({ team }))
    await expect(service.removeMember('team-1', 'hr-1', adminUser)).resolves.toBeUndefined()
  })

  it('soft-deletes (UPDATE leftAt) — no physical DELETE — and records an audit row', async () => {
    const team = makeTeam({
      members: [makeMember('hr-1', 'HR'), makeMember('hr-2', 'HR')],
    })
    const db = makeDb({ team })
    const service = makeService(db)
    await service.removeMember('team-1', 'hr-1', adminUser)
    // Soft-delete: the membership is UPDATEd inside a transaction, never DELETEd.
    expect(db.db.transaction).toHaveBeenCalled()
    expect(db.db._tx.update).toHaveBeenCalled()
    expect(db.db.delete).not.toHaveBeenCalled()
    // Audit row inserted in the same transaction (team_member_removed).
    expect(db.db._txAuditInsertValues).toHaveBeenCalledTimes(1)
    const auditRow = db.db._txAuditInsertValues.mock.calls[0]![0] as {
      action: string
      targetId: string
      actorId: string
    }
    expect(auditRow.action).toBe('team_member_removed')
    expect(auditRow.targetId).toBe('team-1')
    expect(auditRow.actorId).toBe('admin-1')
  })

  // security-review round 2 (authz-hardening) — impersonation attribution.
  it('under impersonation, the audit row is attributed to the REAL admin, not the impersonated HR', async () => {
    const team = makeTeam({
      members: [makeMember('hr-1', 'HR'), makeMember('hr-2', 'HR')],
    })
    const db = makeDb({ team })
    const service = makeService(db)
    // ADMIN 'admin-1' is impersonating HR 'hr-1' — the JWT/SessionUser carries
    // the TARGET's identity (id='hr-1', role='HR') plus impersonatorId='admin-1'.
    const impersonatingAsHr1: SessionUser = {
      id: 'hr-1',
      role: 'HR',
      displayName: 'HR',
      email: 'hr@cc.com',
      avatar: null,
      seniorSharePercent: 26,
      impersonatorId: 'admin-1',
    }
    await service.removeMember('team-1', 'hr-2', impersonatingAsHr1)

    const auditRow = db.db._txAuditInsertValues.mock.calls[0]![0] as { actorId: string }
    expect(auditRow.actorId).toBe('admin-1')
  })

  it('does not match a SOFT-DELETED member (already-removed row is not removable again)', async () => {
    // A previously-removed HR leaves a soft-deleted row; it must not be "found"
    // as an active member, so a second removeMember returns 404.
    const team = makeTeam({
      members: [makeMember('hr-1', 'HR'), makeMember('hr-2', 'HR', new Date('2024-01-01'))],
    })
    const service = makeService(makeDb({ team }))
    await expect(service.removeMember('team-1', 'hr-2', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_MEMBER_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('counts only ACTIVE members for the last-HR guard (soft-deleted HR ignored)', async () => {
    // hr-2 is soft-deleted, so hr-1 is the last ACTIVE HR — removing it must 400.
    const team = makeTeam({
      members: [makeMember('hr-1', 'HR'), makeMember('hr-2', 'HR', new Date('2024-01-01'))],
    })
    const service = makeService(makeDb({ team }))
    await expect(service.removeMember('team-1', 'hr-1', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'HR_REQUIRED_MINIMUM_ONE', statusCode: 400 }),
    })
  })

  it('throws BadRequestException when removing the last HR', async () => {
    const team = makeTeam({ members: [makeMember('hr-1', 'HR')] })
    const service = makeService(makeDb({ team }))
    await expect(service.removeMember('team-1', 'hr-1', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'HR_REQUIRED_MINIMUM_ONE', statusCode: 400 }),
    })
  })

  it('throws BadRequestException when removing the SENIOR (must delete team instead)', async () => {
    const team = makeTeam({ members: [makeMember('senior-1', 'SENIOR')] })
    const service = makeService(makeDb({ team }))
    await expect(service.removeMember('team-1', 'senior-1', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_CANNOT_REMOVE_SENIOR', statusCode: 400 }),
    })
  })

  it('throws NotFoundException when member not in team', async () => {
    const team = makeTeam({ members: [] })
    const service = makeService(makeDb({ team }))
    await expect(service.removeMember('team-1', 'nobody', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_MEMBER_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('throws NotFoundException when team not found', async () => {
    const db = makeDb({ team: undefined })
    const service = makeService(db)
    await expect(service.removeMember('ghost-team', 'user-x', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_NOT_FOUND', statusCode: 404 }),
    })
  })
})

// ---------------------------------------------------------------------------
// mapTeam — JUNIOR viewer: contacts of SENIOR/DROP masked (RBAC A01 2026-06-10)
//
// When viewer is JUNIOR, email/phone/telegram of SENIOR and DROP members
// must be null in the returned team shape. displayName and avatarUrl are
// never masked (persona display).
// HR members' contacts are NOT masked even for JUNIOR viewer.
// ---------------------------------------------------------------------------

const makeMemberWithContacts = (
  userId: string,
  role: string,
  extra: Record<string, unknown> = {},
) => ({
  id: `m-${userId}`,
  teamId: 'team-1',
  userId,
  leftAt: null,
  joinedAt: new Date(),
  user: {
    id: userId,
    role,
    displayName: `${role} ${userId}`,
    email: `${userId}@secret.com`,
    phone: '+380991234567',
    telegram: `@${userId}`,
    avatarUrl: null,
    avatarDocumentId: null,
    techStack: null,
    ...extra,
  },
})

describe('TeamsService.mapTeam — JUNIOR viewer: SENIOR/DROP contacts masked', () => {
  /**
   * Active project shared between junior-1 and senior-1.
   * Required so that assertAccess() passes for JUNIOR viewer — the access
   * gate checks p.members.some(m => m.userId === junior.id && m.leftAt === null).
   * joinedAt is a Date so pm.joinedAt.toISOString() inside mapTeam works.
   */
  const juniorActiveProject = {
    id: 'proj-1',
    seniorId: 'senior-1',
    dropId: null,
    archivedAt: null,
    members: [
      {
        id: 'pm-1',
        userId: 'junior-1',
        projectId: 'proj-1',
        leftAt: null,
        joinedAt: new Date(),
        user: { id: 'junior-1', role: 'JUNIOR', displayName: 'Junior', email: 'j@cc.com' },
      },
    ],
  }

  it('throws TEAM_NOT_FOUND when the team row does not exist', async () => {
    const db = makeDb({ team: undefined })
    const service = makeService(db)

    await expect(service.findOne('ghost-team', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('JUNIOR viewer → SENIOR member email is null', async () => {
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const team = makeTeam({
      type: 'SENIOR',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [seniorMember],
    })
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const seniorInResult = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(seniorInResult).toBeDefined()
    expect((seniorInResult as Record<string, unknown>).email).toBeNull()
  })

  it('JUNIOR viewer → SENIOR member phone is null', async () => {
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const team = makeTeam({
      type: 'SENIOR',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [seniorMember],
    })
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const seniorInResult = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(seniorInResult).toBeDefined()
    expect((seniorInResult as Record<string, unknown>).phone).toBeNull()
  })

  it('JUNIOR viewer → SENIOR member telegram is null', async () => {
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const team = makeTeam({
      type: 'SENIOR',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [seniorMember],
    })
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const seniorInResult = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(seniorInResult).toBeDefined()
    expect((seniorInResult as Record<string, unknown>).telegram).toBeNull()
  })

  it('JUNIOR viewer → SENIOR displayName is present (never masked)', async () => {
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const team = makeTeam({
      type: 'SENIOR',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [seniorMember],
    })
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const seniorInResult = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(seniorInResult).toBeDefined()
    expect((seniorInResult as Record<string, unknown>).displayName).toBe('SENIOR senior-1')
  })

  it('HR viewer → SENIOR contacts visible (not masked for HR)', async () => {
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const hrMember = makeMemberWithContacts('hr-1', 'HR')
    const team = makeTeam({
      type: 'SENIOR',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [seniorMember, hrMember],
    })
    // HR is a static team member → assertAccess passes via team.members check
    const db = makeDb({ team, teamList: [team], projectList: [] })
    const service = makeService(db)

    const result = await service.findOne('team-1', hrUser)
    const seniorInResult = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(seniorInResult).toBeDefined()
    expect((seniorInResult as Record<string, unknown>).email).toBe('senior-1@secret.com')
    expect((seniorInResult as Record<string, unknown>).phone).toBe('+380991234567')
    expect((seniorInResult as Record<string, unknown>).telegram).toBe('@senior-1')
  })

  it('JUNIOR viewer → HR member contacts visible (HR is not a legend-subject)', async () => {
    // JUNIOR sees the team because they have an active project with this senior
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const hrMember = makeMemberWithContacts('hr-1', 'HR')
    const team = makeTeam({
      type: 'SENIOR',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [seniorMember, hrMember],
    })
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const hrInResult = result.members.find((m: { userId: string }) => m.userId === 'hr-1')
    // HR contacts should remain visible to JUNIOR (HR is not a legend-subject)
    expect(hrInResult).toBeDefined()
    expect((hrInResult as Record<string, unknown>).email).toBe('hr-1@secret.com')
    // SENIOR contacts must still be null
    const seniorInResult = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(seniorInResult).toBeDefined()
    expect((seniorInResult as Record<string, unknown>).email).toBeNull()
  })
})

// ────────────────────────────────────────────────────────────────────────────
// mapTeam / mapDropTeam — dangling `user: null` member (security-review PR
// #541 round 3). Before this fix a team_members row whose joined `user`
// relation is null PASSED the ADMIN/JUNIOR exclusion filter (neither
// `undefined !== 'ADMIN'` nor `undefined !== 'JUNIOR'` excludes it) and then
// defaulted to role 'SENIOR' (mapTeam) / 'DROP' (mapDropTeam) — the fail-OPEN
// direction, opposite of the fail-CLOSED convention MEMBER-MASK-5
// (senior-junior-member-mask.unit.spec.ts) pins for mapProject
// (`m.user?.role ?? 'JUNIOR'`). Unreachable today while the FK holds, but the
// direction matters if that ever changes — same defense-in-depth posture as
// MEMBER-MASK-5 and DROP-BRANCH-MASK-1/2.
// ────────────────────────────────────────────────────────────────────────────
describe('TeamsService.mapTeam / mapDropTeam — dangling user: null member is excluded, not defaulted open', () => {
  it('mapTeam: SENIOR-type team with a dangling member → excluded from members (real SENIOR member stays)', async () => {
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const danglingMember = {
      id: 'm-dangling',
      teamId: 'team-1',
      userId: 'dangling-uuid',
      leftAt: null,
      joinedAt: new Date(),
      user: null,
    }
    const team = makeTeam({
      type: 'SENIOR',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [seniorMember, danglingMember],
    })
    const db = makeDb({ team, teamList: [team], projectList: [] })
    const service = makeService(db)

    const result = await service.findOne('team-1', adminUser)
    const ids = result.members.map((m: { userId: string }) => m.userId)

    expect(ids, 'dangling member must be excluded, not surfaced as a fake SENIOR').not.toContain(
      'dangling-uuid',
    )
    expect(ids, 'the real SENIOR member is unaffected').toContain('senior-1')
  })

  it('mapDropTeam: DROP-type team with a dangling member → excluded from members (real HR member stays)', async () => {
    const hrMember = makeMemberWithContacts('hr-1', 'HR')
    const danglingMember = {
      id: 'm-dangling-drop',
      teamId: 'team-1',
      userId: 'dangling-uuid-drop',
      leftAt: null,
      joinedAt: new Date(),
      user: null,
    }
    const team = makeTeam({
      type: 'DROP',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [hrMember, danglingMember],
    })
    const db = makeDb({ team, teamList: [team], projectList: [] })
    const service = makeService(db)

    const result = await service.findOne('team-1', adminUser)
    const ids = result.members.map((m: { userId: string }) => m.userId)

    expect(ids, 'dangling member must be excluded, not surfaced as a fake DROP').not.toContain(
      'dangling-uuid-drop',
    )
    expect(ids, 'the real HR member is unaffected').toContain('hr-1')
  })
})

// ────────────────────────────────────────────────────────────────────────────
// mapTeam — SENIOR/JUNIOR juniors-list masking (security-review PR #541 round 4,
// mutation-gate follow-up). CI's mutation gate flagged `currentUser.role ===
// 'JUNIOR'` / `=== 'SENIOR'` (line 107/109) as SURVIVED — this file had contact-
// masking tests for the SAME method but never asserted on the juniors list
// itself (which JUNIOR ids appear/disappear per viewer role). Confirmed real
// (not a gate artifact): re-ran the same gate locally and grepped this whole
// file for a "juniors" assertion — none existed before this block.
// ────────────────────────────────────────────────────────────────────────────
describe('TeamsService.mapTeam — SENIOR/JUNIOR juniors-list masking', () => {
  // Two JUNIORs active on the same senior's project — junior-1 is `juniorUser`
  // (the viewer in the "sees only self" case below), junior-2 is a teammate.
  const projectWithTwoJuniors = {
    id: 'proj-two-juniors',
    seniorId: 'senior-1',
    dropId: null,
    archivedAt: null,
    members: [
      {
        id: 'pm-junior-1',
        userId: 'junior-1',
        projectId: 'proj-two-juniors',
        leftAt: null,
        joinedAt: new Date(),
        user: { id: 'junior-1', role: 'JUNIOR', displayName: 'Junior A', email: 'a@cc.com' },
      },
      {
        id: 'pm-junior-2',
        userId: 'junior-2',
        projectId: 'proj-two-juniors',
        leftAt: null,
        joinedAt: new Date(),
        user: { id: 'junior-2', role: 'JUNIOR', displayName: 'Junior B', email: 'b@cc.com' },
      },
    ],
  }

  it('JUNIOR viewer sees only themselves among juniors, not their teammate (pins line 107)', async () => {
    const seniorMember = makeMember('senior-1', 'SENIOR')
    const team = makeTeam({ members: [seniorMember] })
    const db = makeDb({ team, teamList: [team], projectList: [projectWithTwoJuniors] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const ids = result.members.map((m: { userId: string }) => m.userId)

    expect(ids, "JUNIOR viewer sees their OWN entry ('junior-1' === juniorUser.id)").toContain(
      'junior-1',
    )
    expect(ids, 'JUNIOR viewer does NOT see a teammate JUNIOR').not.toContain('junior-2')
  })

  it('SENIOR viewer sees ZERO juniors, not even their own project members (pins line 109)', async () => {
    const seniorMember = makeMember('senior-1', 'SENIOR')
    const team = makeTeam({ members: [seniorMember] })
    const db = makeDb({ team, teamList: [team], projectList: [projectWithTwoJuniors] })
    const service = makeService(db)

    const result = await service.findOne('team-1', seniorUser)
    const ids = result.members.map((m: { userId: string }) => m.userId)

    expect(ids, 'SENIOR viewer must not see junior-1').not.toContain('junior-1')
    expect(ids, 'SENIOR viewer must not see junior-2').not.toContain('junior-2')
  })

  it('HR viewer sees BOTH juniors (positive control — juniors are not blanket-hidden for every non-JUNIOR role)', async () => {
    const seniorMember = makeMember('senior-1', 'SENIOR')
    const hrMember = makeMember('hr-1', 'HR')
    const team = makeTeam({ members: [seniorMember, hrMember] })
    const db = makeDb({ team, teamList: [team], projectList: [projectWithTwoJuniors] })
    const service = makeService(db)

    const result = await service.findOne('team-1', hrUser)
    const ids = result.members.map((m: { userId: string }) => m.userId)

    expect(ids, 'HR viewer sees junior-1').toContain('junior-1')
    expect(ids, 'HR viewer sees junior-2').toContain('junior-2')
  })
})

// ────────────────────────────────────────────────────────────────────────────
// mapTeam / mapDropTeam — general members filter + role-field integrity
// (security-review PR #541 round 4, mutation-gate follow-up). Pins:
//   - an ADMIN-role static team member is excluded (line 150 / 195)
//   - a JUNIOR-role static team member is excluded (line 151 / 195 — defense
//     in depth; JUNIORs are handled exclusively via the derived juniors list)
//   - a departed (leftAt set) member is excluded (line 152 / 195)
//   - the `role` field on a surviving member reflects their REAL role, not a
//     LogicalOperator mutation (`?? 'JUNIOR'` -> `&& 'JUNIOR'`) that would
//     silently relabel every member as JUNIOR (line 168 / 231)
// ────────────────────────────────────────────────────────────────────────────
describe('TeamsService.mapTeam — general members filter (ADMIN/JUNIOR-static/departed excluded)', () => {
  it('excludes ADMIN/JUNIOR-static/departed members; active SENIOR/HR stay with their REAL role', async () => {
    const seniorMember = makeMember('senior-1', 'SENIOR')
    const hrMember = makeMember('hr-1', 'HR')
    const adminStaticMember = makeMember('admin-static-1', 'ADMIN')
    const juniorStaticMember = makeMember('junior-static-1', 'JUNIOR')
    const departedHr = makeMember('hr-departed-1', 'HR', new Date('2026-01-01'))
    const team = makeTeam({
      members: [seniorMember, hrMember, adminStaticMember, juniorStaticMember, departedHr],
    })
    const db = makeDb({ team, teamList: [team], projectList: [] })
    const service = makeService(db)

    const result = await service.findOne('team-1', adminUser)
    const ids = result.members.map((m: { userId: string }) => m.userId)

    expect(ids, 'ADMIN-role static member excluded').not.toContain('admin-static-1')
    expect(ids, 'JUNIOR-role static member excluded').not.toContain('junior-static-1')
    expect(ids, 'departed HR excluded').not.toContain('hr-departed-1')
    expect(ids, 'active SENIOR stays').toContain('senior-1')
    expect(ids, 'active HR stays').toContain('hr-1')

    const senior = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    const hr = result.members.find((m: { userId: string }) => m.userId === 'hr-1')
    expect(
      (senior as Record<string, unknown> | undefined)?.['role'],
      'SENIOR keeps its real role, not overwritten to JUNIOR',
    ).toBe('SENIOR')
    expect(
      (hr as Record<string, unknown> | undefined)?.['role'],
      'HR keeps its real role, not overwritten to JUNIOR',
    ).toBe('HR')
  })
})

describe('TeamsService.mapDropTeam — general members filter (ADMIN/JUNIOR-static/departed excluded)', () => {
  it('excludes ADMIN/JUNIOR-static/departed members; active DROP/SENIOR stay with their REAL role', async () => {
    const dropMember = makeMemberWithContacts('drop-1', 'DROP')
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const adminStaticMember = makeMemberWithContacts('admin-static-1', 'ADMIN')
    const juniorStaticMember = makeMemberWithContacts('junior-static-1', 'JUNIOR')
    const departedHr = {
      ...makeMemberWithContacts('hr-departed-1', 'HR'),
      leftAt: new Date('2026-01-01'),
    }
    const team = makeTeam({
      type: 'DROP',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members: [dropMember, seniorMember, adminStaticMember, juniorStaticMember, departedHr],
    })
    const db = makeDb({ team, teamList: [team], projectList: [] })
    const service = makeService(db)

    const result = await service.findOne('team-1', adminUser)
    const ids = result.members.map((m: { userId: string }) => m.userId)

    expect(ids, 'ADMIN-role static member excluded').not.toContain('admin-static-1')
    expect(ids, 'JUNIOR-role static member excluded').not.toContain('junior-static-1')
    expect(ids, 'departed HR excluded').not.toContain('hr-departed-1')
    expect(ids, 'active DROP stays').toContain('drop-1')
    expect(ids, 'active SENIOR stays').toContain('senior-1')

    const drop = result.members.find((m: { userId: string }) => m.userId === 'drop-1')
    const senior = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(
      (drop as Record<string, unknown> | undefined)?.['role'],
      'DROP keeps its real role, not overwritten to JUNIOR',
    ).toBe('DROP')
    expect(
      (senior as Record<string, unknown> | undefined)?.['role'],
      'SENIOR keeps its real role, not overwritten to JUNIOR',
    ).toBe('SENIOR')
  })
})

// ────────────────────────────────────────────────────────────────────────────
// mapDropTeam — JUNIOR viewer: SENIOR/DROP contacts masked (RBAC A01 2026-06-10)
//
// Drop-teams render via mapDropTeam (team.type === 'DROP'). A JUNIOR can reach a
// drop-team through assertAccess when the team's SENIOR member is the senior of
// one of the junior's active projects. The legend-persona boundary must hold here
// too: real contacts of SENIOR/DROP members are masked; displayName/HR contacts
// are not.
// ────────────────────────────────────────────────────────────────────────────
describe('TeamsService.mapDropTeam — JUNIOR viewer: SENIOR/DROP contacts masked', () => {
  // Active project linking junior-1 → senior-1, so a JUNIOR passes assertAccess
  // (which finds the drop-team's SENIOR member).
  const juniorActiveProject = {
    id: 'proj-d1',
    seniorId: 'senior-1',
    dropId: null,
    archivedAt: null,
    members: [
      {
        id: 'pm-d1',
        userId: 'junior-1',
        projectId: 'proj-d1',
        leftAt: null,
        joinedAt: new Date(),
        user: { id: 'junior-1', role: 'JUNIOR', displayName: 'Junior', email: 'j@cc.com' },
      },
    ],
  }

  const makeDropTeamWith = (members: unknown[]) =>
    makeTeam({
      type: 'DROP',
      seniorSharePercentOverride: null,
      archivedAt: null,
      telegram: null,
      telegramChannel: null,
      notes: null,
      members,
    })

  it('JUNIOR viewer → DROP member contacts (email/phone/telegram) are null', async () => {
    const dropMember = makeMemberWithContacts('drop-1', 'DROP')
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const team = makeDropTeamWith([dropMember, seniorMember])
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const dropInResult = result.members.find((m: { userId: string }) => m.userId === 'drop-1')
    expect(dropInResult).toBeDefined()
    expect((dropInResult as Record<string, unknown>).email).toBeNull()
    expect((dropInResult as Record<string, unknown>).phone).toBeNull()
    expect((dropInResult as Record<string, unknown>).telegram).toBeNull()
  })

  it('JUNIOR viewer → SENIOR member (in drop-team) contacts are null', async () => {
    const dropMember = makeMemberWithContacts('drop-1', 'DROP')
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const team = makeDropTeamWith([dropMember, seniorMember])
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const seniorInResult = result.members.find((m: { userId: string }) => m.userId === 'senior-1')
    expect(seniorInResult).toBeDefined()
    expect((seniorInResult as Record<string, unknown>).email).toBeNull()
  })

  it('JUNIOR viewer → DROP displayName present (persona display, never masked)', async () => {
    const dropMember = makeMemberWithContacts('drop-1', 'DROP')
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const team = makeDropTeamWith([dropMember, seniorMember])
    const db = makeDb({ team, teamList: [team], projectList: [juniorActiveProject] })
    const service = makeService(db)

    const result = await service.findOne('team-1', juniorUser)
    const dropInResult = result.members.find((m: { userId: string }) => m.userId === 'drop-1')
    expect((dropInResult as Record<string, unknown>).displayName).toBe('DROP drop-1')
  })

  it('HR viewer → DROP contacts visible (not masked for HR)', async () => {
    const dropMember = makeMemberWithContacts('drop-1', 'DROP')
    const seniorMember = makeMemberWithContacts('senior-1', 'SENIOR')
    const hrMember = makeMemberWithContacts('hr-1', 'HR')
    const team = makeDropTeamWith([dropMember, seniorMember, hrMember])
    const db = makeDb({ team, teamList: [team], projectList: [] })
    const service = makeService(db)

    const result = await service.findOne('team-1', hrUser)
    const dropInResult = result.members.find((m: { userId: string }) => m.userId === 'drop-1')
    expect((dropInResult as Record<string, unknown>).email).toBe('drop-1@secret.com')
  })
})
