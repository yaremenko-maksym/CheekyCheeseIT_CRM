/**
 * Unit tests for TeamsService.create — RBAC / role-validation / scoping
 *
 * SEC-02 (HIGH) + BIZ-09 (MED): teams.create was accepting arbitrary UUIDs as
 * seniorId / hrIds without asserting their roles. An HR could
 * supply a victim SENIOR as `seniorId` → that SENIOR becomes a member of the
 * HR's new team → `getHrSeniorIds(hrId)` now includes the victim → HR gains
 * scoped access to the victim-senior's projects/documents (BOLA).
 *
 * These tests use the same mocked-DB pattern as teams.service.spec.ts so they
 * run without a real PostgreSQL connection (unit job in CI).
 *
 * RED tests are written first; they will FAIL until TeamsService.create is
 * patched.
 */

import { ForbiddenException, type HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type * as schema from '../database/schema'
import type { SessionUser } from '@crm/shared'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsService } from './teams.service'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { isExclusivelyMine } from '../common/manager-scope'
import { lockTiesOf } from '../users/archive-scope-lock.util'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')
vi.mock('../common/manager-scope', () => ({ isExclusivelyMine: vi.fn() }))
// The rows it locks are proven in users/archive-scope-lock.util.spec.
vi.mock('../users/archive-scope-lock.util', async (original) => ({
  ...(await original<typeof import('../users/archive-scope-lock.util')>()),
  lockTiesOf: vi.fn(),
}))

// ── Fixtures ─────────────────────────────────────────────────────────────────

type DrizzleDb = { db: NodePgDatabase<typeof schema> }

const adminUser: SessionUser = {
  id: 'admin-uuid-0001-0000-0000-000000000000',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@test.spec',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
  legalFullName: null,
}

const hrUser: SessionUser = {
  id: 'hr-uuid-00000-0001-0000-0000-000000000000',
  role: 'HR',
  displayName: 'HR',
  email: 'hr@test.spec',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
  legalFullName: null,
}

const seniorUser: SessionUser = {
  id: 'senior-uuid-0001-0000-0000-000000000000',
  role: 'SENIOR',
  displayName: 'Senior',
  email: 'senior@test.spec',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
  legalFullName: null,
}

const juniorUser: SessionUser = {
  id: 'junior-uuid-0001-0000-0000-000000000000',
  role: 'JUNIOR',
  displayName: 'Junior',
  email: 'junior@test.spec',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
  legalFullName: null,
}

const managerUser: SessionUser = { ...adminUser, id: 'manager-uuid-0001', role: 'MANAGER' }

/** The locked rows of the session users above, as their session says. */
const makeActorLock = () => makeJoinLock({ [adminUser.id]: 'ADMIN', [managerUser.id]: 'MANAGER' })

/** Build a user DB row mirroring schema.users.$inferSelect */
const makeDbUser = (id: string, role: string) => ({
  id,
  role,
  displayName: role,
  email: `${id}@test.spec`,
  avatarUrl: null,
  avatarDocumentId: null,
  googleId: `g-${id}`,
  telegram: null,
  phone: null,
  techStack: null,
  seniorSharePercent: 26,
  dropSharePercent: 5,
  monthlySalary: null,
  salaryCurrency: 'USDT' as const,
  paymentMethod: null,
  walletUsdtErc20: null,
  walletUsdtLabel: null,
  bankUahRecipient: null,
  bankUahIban: null,
  bankUahRnokpp: null,
  bankUahBankName: null,
  legalFullName: null,
  adminNote: null,
  registrationAddress: null,
  archivedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
})

/** TeamMembers row with leftAt=null (active) */
const makeActiveMembership = (teamId: string, userId: string) => ({
  id: `m-${teamId}-${userId}`,
  teamId,
  userId,
  leftAt: null,
  joinedAt: new Date(),
})

/**
 * Build a mock DatabaseService whose `db.select()…from()…where()` chain
 * resolves to `rows`. Also stubs insert().values() to simulate team creation.
 *
 * `userLookups` is a map of userId → DB-row used by assertUserRole SELECT calls.
 * `activeMembers` is a list of team_members rows used by the dual-active senior check.
 */
function makeDb({
  userLookups = {} as Record<string, ReturnType<typeof makeDbUser>>,
  activeMembers = [] as ReturnType<typeof makeActiveMembership>[],
  insertedTeam = {
    id: 'new-team-id',
    name: 'Test',
    type: 'SENIOR',
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Record<string, unknown> | null,
  joinLock = makeActorLock(),
} = {}): DrizzleDb {
  // Track call index so each sequential .where() resolution picks the right mock.
  let selectCallIdx = 0

  const selectWhere = vi.fn().mockImplementation(() => {
    const idx = selectCallIdx++
    // The service calls select().from(users).where(eq(users.id, userId)) for each user.
    // After user lookups, it calls select().from(teamMembers).where(…) for
    // existing-senior membership check.
    // We need to know which call this is by order:
    //   calls 0..N-1 = user lookups (one per seniorId/hrId)
    //   call N       = teamMembers lookup for dual-active senior check
    const userIds = Object.keys(userLookups)
    if (idx < userIds.length) {
      const userId = userIds[idx]
      const row = userId ? (userLookups[userId] ?? null) : null
      return Promise.resolve(row ? [row] : [])
    }
    // teamMembers check
    return Promise.resolve(activeMembers)
  })

  const insertReturningTeam = vi.fn().mockResolvedValue(insertedTeam ? [insertedTeam] : [])
  const insertReturningMembers = vi.fn().mockResolvedValue([])

  let insertCallIdx = 0
  const insertValuesFn = vi.fn().mockImplementation(() => {
    const idx = insertCallIdx++
    return {
      returning: idx === 0 ? insertReturningTeam : insertReturningMembers,
    }
  })

  const insertFn = vi.fn().mockReturnValue({ values: insertValuesFn })

  const selectFrom = vi.fn().mockReturnValue({ where: selectWhere })
  const selectFn = vi.fn().mockReturnValue({ from: selectFrom })

  return {
    db: {
      select: selectFn,
      insert: insertFn,
      update: vi.fn(),
      delete: vi.fn(),
      transaction: vi.fn().mockImplementation(async (fn: unknown) => {
        return (fn as (tx: unknown) => Promise<unknown>)({
          select: joinLock.select,
          insert: insertFn,
          update: vi.fn(),
        })
      }),
      query: { teams: { findFirst: vi.fn() } },
    } as unknown as NodePgDatabase<typeof schema>,
  }
}

function makeService(db: DrizzleDb): TeamsService {
  const auditLog = {
    record: vi.fn().mockResolvedValue(undefined),
  } as unknown as TeamAuditLogService
  return new TeamsService(db as never, {} as never, auditLog, makeNotificationsStub())
}

/** The first pass with the session user, then the same rows again in `lockJoiningUsers`. */
const ADMIN_LOCKS = [
  ['share', adminUser.id],
  ['share', hrUser.id],
  ['no key update', seniorUser.id],
  ['share', hrUser.id],
  ['no key update', seniorUser.id],
]

// ── AC1 Tests ────────────────────────────────────────────────────────────────

describe('TeamsService.create — AC1: role validation (SEC-02 HIGH)', () => {
  it('AC1a: throws BadRequestException when seniorId points to a non-SENIOR user', async () => {
    // ATTACK: HR passes a JUNIOR id as seniorId
    const db = makeDb({
      userLookups: {
        [juniorUser.id]: makeDbUser(juniorUser.id, 'JUNIOR'), // seniorId → JUNIOR
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
    })
    const service = makeService(db)

    await expect(
      service.create('Team X', juniorUser.id, [hrUser.id], adminUser),
    ).rejects.toMatchObject({
      response: {
        code: 'TEAM_UNEXPECTED_USER_ROLE',
        statusCode: 400,
        params: { expectedRole: 'SENIOR', actualRole: 'JUNIOR' },
      },
    })
  })

  it('AC1b: throws BadRequestException when an hrId points to a non-HR user', async () => {
    // ATTACK: HR passes a SENIOR id inside hrIds
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'), // seniorId → OK
        [seniorUser.id + '-2']: makeDbUser(seniorUser.id + '-2', 'SENIOR'), // hrId → SENIOR (wrong)
      },
    })
    const service = makeService(db)

    await expect(
      service.create('Team X', seniorUser.id, [seniorUser.id + '-2'], adminUser),
    ).rejects.toMatchObject({
      response: {
        code: 'TEAM_UNEXPECTED_USER_ROLE',
        statusCode: 400,
        params: { expectedRole: 'HR', actualRole: 'SENIOR' },
      },
    })
  })

  it('AC1d: throws ForbiddenException when caller role is neither ADMIN nor MANAGER (HIGH-2 fix)', async () => {
    // HIGH-2 (security-review #328): POST /api/teams is for an ADMIN and a MANAGER.
    // HR uses POST /api/users (HrCreateSeniorDialog) — a separate, safe workflow.
    // Verify that SENIOR and HR are both rejected.
    const db = makeDb()
    const service = makeService(db)

    await expect(service.create('Team X', seniorUser.id, [hrUser.id], seniorUser)).rejects.toThrow(
      ForbiddenException,
    )

    await expect(service.create('Team X', seniorUser.id, [hrUser.id], hrUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it('AC1e: HR self-scoping guard is superseded — HR gets 403 at the role gate', async () => {
    // HIGH-2 (security-review #328): HR is blocked before reaching any self-scoping
    // check. Test documents that the ForbiddenException fires regardless of hrIds.
    const db = makeDb()
    const service = makeService(db)

    await expect(service.create('Team X', seniorUser.id, [hrUser.id], hrUser)).rejects.toThrow(
      ForbiddenException,
    )
  })

  it('AC1f: throws BadRequestException when senior is already in an active team (dual-active prevention)', async () => {
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
      // teamMembers lookup returns existing active membership for the senior
      activeMembers: [makeActiveMembership('existing-team-id', seniorUser.id)],
    })
    const service = makeService(db)

    await expect(
      service.create('Team X', seniorUser.id, [hrUser.id], adminUser),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM',
        statusCode: 400,
      }),
    })
  })

  it('AC1g: valid create by ADMIN — all roles correct, senior not in active team', async () => {
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
      activeMembers: [], // senior is free
    })
    const service = makeService(db)

    await expect(
      service.create('Team X', seniorUser.id, [hrUser.id], adminUser),
    ).resolves.toBeDefined()
    // r5 4.6 S5 (CR-M-2): the new team's senior is marked dirty inside the create transaction.
    const [handle, ...rest] = vi.mocked(markSeniorDirty).mock.calls.at(-1)!
    expect(handle).not.toBe(db.db)
    expect(rest).toEqual([seniorUser.id, 'senior.team'])
  })

  it('#1690 SR-L-1: senior and HRs are locked first; one archived under the lock → nothing inserted', async () => {
    const joinLock = makeActorLock()
    joinLock.archivedAt = new Date()
    joinLock.archivedId = seniorUser.id
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
      joinLock,
    })

    await expect(
      makeService(db).create('Team X', seniorUser.id, [hrUser.id], adminUser),
    ).rejects.toMatchObject({
      response: { code: 'ARCHIVED_USER_CANNOT_JOIN_TEAM', statusCode: 400 },
    })
    expect(joinLock.locks).toEqual(ADMIN_LOCKS)
    expect(db.db.insert).not.toHaveBeenCalled()
  })

  it('#1690 SR-H-2: a team the senior joined before the row lock refuses the create', async () => {
    const joinLock = makeActorLock()
    joinLock.activeTeams = [{ teamId: 'team-other', userId: seniorUser.id, leftAt: null }]
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
      joinLock,
    })
    const create = () => makeService(db).create('Team X', seniorUser.id, [hrUser.id], adminUser)

    await expect(create()).rejects.toMatchObject({
      response: { code: 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM', statusCode: 400 },
    })
    expect(joinLock.locks).toEqual(ADMIN_LOCKS)
    expect(db.db.insert).not.toHaveBeenCalled()
  })

  it('#1690 SR-H-2: an HR whose role changed before the lock → 409, nothing inserted', async () => {
    const joinLock = makeActorLock()
    joinLock.roles[hrUser.id] = 'SENIOR'
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
      joinLock,
    })

    await expect(
      makeService(db).create('Team X', seniorUser.id, [hrUser.id], adminUser),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', statusCode: 409 },
    })
    expect(joinLock.locks).toEqual(ADMIN_LOCKS)
    expect(db.db.insert).not.toHaveBeenCalled()
  })

  it.each([
    ['HR', 'the plain 403', new ForbiddenException().getResponse()],
    [
      'MANAGER',
      '409',
      expect.objectContaining({
        statusCode: 409,
        code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
      }),
    ],
  ])('an ADMIN who became %s before the lock: %s, nothing inserted', async (role, _what, want) => {
    const joinLock = makeActorLock()
    joinLock.roles[adminUser.id] = role
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
      joinLock,
    })
    const answer = makeService(db)
      .create('Team X', seniorUser.id, [hrUser.id], adminUser)
      .catch((e: HttpException) => e.getResponse())
    await expect(answer).resolves.toEqual(want)
    expect(joinLock.locks).toEqual(ADMIN_LOCKS.slice(0, 3))
    expect(db.db.insert).not.toHaveBeenCalled()
  })

  it('a deadlock (40P01) starts the transaction again; the team and its members are written', async () => {
    const db = makeDb({
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
    })
    vi.mocked(db.db.transaction).mockRejectedValueOnce(
      Object.assign(new Error('deadlock'), { code: '40P01' }),
    )
    await expect(
      makeService(db).create('Team X', seniorUser.id, [hrUser.id], adminUser),
    ).resolves.toMatchObject({ id: 'new-team-id' })
    expect(db.db.transaction).toHaveBeenCalledTimes(2)
    const { values } = vi.mocked(db.db.insert).mock.results[0]!.value as {
      values: ReturnType<typeof vi.fn>
    }
    expect(values.mock.calls).toEqual([
      [{ name: 'Team X', managerId: null }],
      [
        [
          { teamId: 'new-team-id', userId: seniorUser.id },
          { teamId: 'new-team-id', userId: hrUser.id },
        ],
      ],
    ])
  })

  it('a team insert that returns no row is an error', async () => {
    const db = makeDb({
      userLookups: { [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR') },
      insertedTeam: null,
    })
    await expect(makeService(db).create('Team X', seniorUser.id, [], adminUser)).rejects.toThrow(
      'Failed to create team',
    )
  })

  it('AC1h: HR caller is always forbidden (HIGH-2 fix)', async () => {
    // HIGH-2 (security-review #328): Previously HR could create by including
    // themselves in hrIds. Now blocked at the role gate — no DB access needed.
    const db = makeDb()
    const service = makeService(db)

    await expect(service.create('Team X', seniorUser.id, [hrUser.id], hrUser)).rejects.toThrow(
      ForbiddenException,
    )
  })
})

// ── Manager-role plan PR 3 part 2a, item 2: a MANAGER builds a team only from people exclusively his ──

describe('TeamsService.create — MANAGER (design §5)', () => {
  const managerLock = () => {
    const joinLock = makeActorLock()
    joinLock.roles[hrUser.id] = 'HR' // locked `update` here, for which the double says SENIOR
    return joinLock
  }
  const validDb = (joinLock = managerLock()) =>
    makeDb({
      joinLock,
      userLookups: {
        [seniorUser.id]: makeDbUser(seniorUser.id, 'SENIOR'),
        [hrUser.id]: makeDbUser(hrUser.id, 'HR'),
      },
    })
  /** The `values(...)` of the first insert = the team row. */
  const teamValues = (db: DrizzleDb) => {
    const insert = vi.mocked(db.db.insert)
    const values = insert.mock.results[0]?.value.values as ReturnType<typeof vi.fn>
    return values.mock.calls[0]?.[0] as Record<string, unknown>
  }

  it('people exclusively his: the team is created as his (managerId = me), each person checked before and under the locks', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
    vi.mocked(lockTiesOf).mockClear()
    const joinLock = managerLock()
    const db = validDb(joinLock)
    await expect(
      makeService(db).create('Team M', seniorUser.id, [hrUser.id], managerUser),
    ).resolves.toBeDefined()
    expect(teamValues(db)).toEqual({ name: 'Team M', managerId: managerUser.id })
    expect(
      vi
        .mocked(isExclusivelyMine)
        .mock.calls.map(([h, me, id]) => [(h.db as unknown) === db.db, me, id]),
    ).toEqual([
      [true, managerUser.id, seniorUser.id],
      [true, managerUser.id, hrUser.id],
      [false, managerUser.id, seniorUser.id],
      [false, managerUser.id, hrUser.id],
    ])
    expect(joinLock.locks.slice(0, 3)).toEqual([
      ['update', hrUser.id],
      ['share', managerUser.id],
      ['update', seniorUser.id],
    ])
    expect(vi.mocked(lockTiesOf).mock.calls.map((c) => c[1])).toEqual([[seniorUser.id, hrUser.id]])
  })

  it('a person tied to someone else by the time the ties are locked: 403, nothing inserted', async () => {
    let tied = false
    vi.mocked(isExclusivelyMine)
      .mockReset()
      .mockImplementation(async (_db, _m, id) => !(tied && id === hrUser.id))
    vi.mocked(lockTiesOf).mockImplementationOnce(async () => {
      tied = true
    })
    const db = validDb()
    await expect(
      makeService(db).create('Team M', seniorUser.id, [hrUser.id], managerUser),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_USER_NOT_EXCLUSIVE', statusCode: 403 } })
    expect(db.db.insert).not.toHaveBeenCalled()
  })

  it('a person not exclusively his: 403 MANAGER_USER_NOT_EXCLUSIVE, nothing inserted', async () => {
    vi.mocked(isExclusivelyMine)
      .mockReset()
      .mockImplementation(async (_db, _m, id) => id !== hrUser.id)
    const db = validDb()
    await expect(
      makeService(db).create('Team M', seniorUser.id, [hrUser.id], managerUser),
    ).rejects.toMatchObject({ response: { code: 'MANAGER_USER_NOT_EXCLUSIVE', statusCode: 403 } })
    expect(db.db.transaction).not.toHaveBeenCalled()
  })

  it('an ADMIN creates an unmanaged team, with no exclusivity check', async () => {
    vi.mocked(isExclusivelyMine).mockReset()
    vi.mocked(lockTiesOf).mockClear()
    const db = validDb()
    await makeService(db).create('Team A', seniorUser.id, [hrUser.id], adminUser)
    expect(teamValues(db)).toEqual({ name: 'Team A', managerId: null })
    expect(isExclusivelyMine).not.toHaveBeenCalled()
    expect(lockTiesOf).not.toHaveBeenCalled()
  })
})
