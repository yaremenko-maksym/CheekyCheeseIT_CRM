/**
 * Unit tests for UsersService.changeRole — SEC-03 (MED)
 *
 * PROBLEM: changeRole(id, role) did a blind UPDATE with no guards:
 *   1. Allowed elevating anyone to ADMIN   (fixed pool should be immutable).
 *   2. Allowed changing another ADMIN's role (forbidden by adminUpdateUser invariant).
 *   3. Allowed self-demotion by an ADMIN.
 *   4. Did not route 'DROP' role changes through createDrop.
 *
 * These tests use the same mocked-DB pattern as users.service.spec.ts.
 *
 * RED tests are written first; they FAIL until UsersService.changeRole is
 * patched to accept actorId and enforce the rules above.
 */

import { describe, expect, it, vi } from 'vitest'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type * as schema from '../database/schema'
import type { AuditLogService } from './audit-log.service'
import type { UsersAccessService } from './users-access.service'
import { UsersService } from './users.service'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { markUserEditDirty } from '../job-sourcing/dirty-producers'

// The operator's own rows are proven in write-actor-locks.unit.spec.ts.
vi.mock('./manager-user-writes', async (original) =>
  (await import('../test/without-actor-lock')).withoutActorLock(original),
)

// PR #1559 round 2 (item 7): the MANAGER-gated writes take a required actor.
const ADMIN_ACTOR = { id: 'test-admin-actor', role: 'ADMIN' } as const
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')

// ── Helpers ───────────────────────────────────────────────────────────────────

type DrizzleDb = { db: NodePgDatabase<typeof schema> }

const makeAccessService = (): UsersAccessService => ({}) as unknown as UsersAccessService
const makeAuditLogService = (): AuditLogService =>
  ({
    diff: vi.fn().mockReturnValue({}),
    record: vi.fn().mockResolvedValue(undefined),
  }) as unknown as AuditLogService
const makeTosService = () =>
  ({ getLatestAcceptanceForUser: vi.fn().mockResolvedValue(null) }) as never

/** The withdrawal of a pending share proposal. */
const cancelInTx = vi.fn(async (_tx: unknown, _type: string, _id: string) => undefined)

/** The cancel of the pending project share proposals. */
const cancelPendingOfSeniorInTx = vi.fn(async (..._args: unknown[]) => undefined)

const makeUsersService = (
  db: DrizzleDb,
  shareStatus = 'NONE',
  audit = makeAuditLogService(),
): UsersService =>
  new UsersService(
    db as never,
    makeAccessService() as never,
    audit as never,
    makeTosService(),
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    // task-pending-share fix-round-1 (CR-H-1): working stub, see the
    // sibling comment in archived-entitlement.realdb.integration.spec.ts.
    { getStatusInTx: async () => shareStatus, cancelInTx } as never,
    makeNotificationsStub(),
    { cancelPendingOfSeniorInTx } as never,
  )

/** Full user DB row */
const makeDbUser = (id: string, role: string) => ({
  id,
  role,
  email: `${id}@test.spec`,
  displayName: role,
  avatarUrl: null,
  avatarDocumentId: null,
  googleId: `g-${id}`,
  telegram: null,
  phone: null,
  techStack: ['TypeScript', 'Go', 'PostgreSQL'] as string[] | null,
  // users.technical_roles is NOT NULL DEFAULT '{}'; a demotion clears it (user-write.util).
  technicalRoles: [] as string[],
  seniorSharePercent: 26,
  dropSharePercent: 5,
  monthlySalary: null as string | null,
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

/**
 * Build a mock DB where:
 * - `existingUser`: returned by findById(targetId) — SELECT ... WHERE id = :id
 * - `updatedUser`: returned by UPDATE ... RETURNING
 */
function makeDb({
  existingUser,
  updatedUser,
  lockedRole,
  regularTeams = [],
  lockModes = [],
}: {
  existingUser: ReturnType<typeof makeDbUser> | null
  updatedUser?: ReturnType<typeof makeDbUser>
  /** The target's role read under the row lock; default: the one `existingUser` has. */
  lockedRole?: string | undefined
  /** The regular teams the target is an active member of. */
  regularTeams?: string[]
  /** Collects the strength of every row lock. */
  lockModes?: string[]
}): DrizzleDb {
  // The role write locks the target's row (`lockUserRowsFirst`), then counts the regular teams of a
  // user who becomes a SENIOR.
  const rows = existingUser ? [existingUser] : []
  const whereSelectFn = vi.fn(() =>
    Object.assign(Promise.resolve(rows), {
      for: (mode: string) => {
        lockModes.push(mode)
        const locked = [{ role: lockedRole ?? existingUser?.role, archivedAt: null }]
        return Object.assign(Promise.resolve(locked), { limit: async () => locked })
      },
    }),
  )
  const fromFn = vi.fn().mockReturnValue({
    where: whereSelectFn,
    innerJoin: () => ({ where: async () => regularTeams.map((teamId) => ({ teamId })) }),
  })
  const selectFn = vi.fn().mockReturnValue({ from: fromFn })

  const whereUpdateFn = vi.fn().mockReturnValue({
    returning: vi.fn().mockResolvedValue(updatedUser ? [updatedUser] : []),
  })
  const setFn = vi.fn().mockReturnValue({ where: whereUpdateFn })
  const updateFn = vi.fn().mockReturnValue({ set: setFn })

  return {
    db: {
      select: selectFn,
      insert: vi.fn(),
      update: updateFn,
      delete: vi.fn(),
      query: {},
      // r5 4.6 S5: the role write runs in a transaction; this one passes through to the same mocks.
      transaction: (cb: (tx: unknown) => Promise<unknown>) =>
        cb({ select: selectFn, update: updateFn }),
    } as unknown as NodePgDatabase<typeof schema>,
  }
}

// ── IDs ───────────────────────────────────────────────────────────────────────

const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-aaaa-000000000001'
const ADMIN2_ID = 'aaaaaaaa-aaaa-4aaa-aaaa-000000000002'
const SENIOR_ID = 'ssssssss-ssss-4sss-ssss-000000000001'

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('UsersService.changeRole — SEC-03: privilege escalation guard', () => {
  it('AC2a: throws ForbiddenException when dto.role === ADMIN (fixed pool)', async () => {
    const existing = makeDbUser(SENIOR_ID, 'SENIOR')
    const db = makeDb({ existingUser: existing })
    const service = makeUsersService(db)

    // Any actor trying to promote anyone to ADMIN must be rejected.
    await expect(
      service.changeRole(SENIOR_ID, 'ADMIN', ADMIN_ID, ADMIN_ACTOR),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ADMIN_ROLE_ASSIGNMENT_FORBIDDEN' }),
    })
  })

  it('AC2b: throws ForbiddenException when changing another ADMIN role', async () => {
    const existing = makeDbUser(ADMIN2_ID, 'ADMIN')
    const db = makeDb({ existingUser: existing })
    const service = makeUsersService(db)

    // ADMIN_ID tries to change ADMIN2_ID role → must be rejected.
    await expect(
      service.changeRole(ADMIN2_ID, 'SENIOR', ADMIN_ID, ADMIN_ACTOR),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CANNOT_EDIT_ANOTHER_ADMIN' }),
    })
  })

  it('AC2c: throws ForbiddenException when ADMIN tries to demote themselves', async () => {
    const existing = makeDbUser(ADMIN_ID, 'ADMIN')
    const db = makeDb({ existingUser: existing })
    const service = makeUsersService(db)

    // ADMIN tries to change own role → self-demotion → rejected.
    await expect(
      service.changeRole(ADMIN_ID, 'SENIOR', ADMIN_ID, ADMIN_ACTOR),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ADMIN_CANNOT_CHANGE_OWN_ROLE' }),
    })
  })

  it('AC2d: throws ForbiddenException when dto.role === DROP (route through createDrop)', async () => {
    const existing = makeDbUser(SENIOR_ID, 'SENIOR')
    const db = makeDb({ existingUser: existing })
    const service = makeUsersService(db)

    await expect(
      service.changeRole(SENIOR_ID, 'DROP', ADMIN_ID, ADMIN_ACTOR),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DROP_ROLE_CHANGE_VIA_DEDICATED_ENDPOINT' }),
    })
  })

  it('plan PR 2: a change into MANAGER is refused, nothing written', async () => {
    const db = makeDb({ existingUser: makeDbUser(SENIOR_ID, 'SENIOR') })
    const service = makeUsersService(db)
    await expect(
      service.changeRole(SENIOR_ID, 'MANAGER', ADMIN_ID, ADMIN_ACTOR),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MANAGER_ROLE_CHANGE_FORBIDDEN', statusCode: 403 }),
    })
    expect(db.db.update).not.toHaveBeenCalled()
  })

  it('plan PR 2: a MANAGER cannot be changed to another role, nothing written', async () => {
    const db = makeDb({ existingUser: makeDbUser(SENIOR_ID, 'MANAGER') })
    const service = makeUsersService(db)
    await expect(service.changeRole(SENIOR_ID, 'HR', ADMIN_ID, ADMIN_ACTOR)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MANAGER_ROLE_CHANGE_FORBIDDEN', statusCode: 403 }),
    })
    expect(db.db.update).not.toHaveBeenCalled()
  })

  it('AC2e: throws NotFoundException when target user does not exist', async () => {
    const db = makeDb({ existingUser: null })
    const service = makeUsersService(db)

    await expect(
      service.changeRole('non-existent-uuid', 'SENIOR', ADMIN_ID, ADMIN_ACTOR),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'USER_NOT_FOUND' }) })
  })

  it('AC2f: successful role change SENIOR → HR by ADMIN (valid path)', async () => {
    // Every JUNIOR / HR has a monthly salary: the target already holds one.
    const existing = { ...makeDbUser(SENIOR_ID, 'SENIOR'), monthlySalary: '900.00' }
    const updated = makeDbUser(SENIOR_ID, 'HR')
    const db = makeDb({ existingUser: existing, updatedUser: updated })
    const service = makeUsersService(db)

    const result = await service.changeRole(SENIOR_ID, 'HR', ADMIN_ID, ADMIN_ACTOR)
    expect(result.role).toBe('HR')
  })

  it('records the change as role_change on the transaction of the write', async () => {
    const existing = { ...makeDbUser(SENIOR_ID, 'SENIOR'), monthlySalary: '900.00' }
    const audit = makeAuditLogService()
    vi.mocked(audit.diff).mockReturnValue({ role: { before: 'SENIOR', after: 'HR' } })
    const db = makeDb({ existingUser: existing, updatedUser: makeDbUser(SENIOR_ID, 'HR') })

    await makeUsersService(db, 'NONE', audit).changeRole(SENIOR_ID, 'HR', ADMIN_ID, ADMIN_ACTOR)

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'role_change',
        targetId: SENIOR_ID,
        actorId: ADMIN_ACTOR.id,
      }),
      expect.anything(),
    )
  })

  // Owner decision 2026-12-25: a pending share proposal is cancelled when the person stops being a senior.
  describe('the pending share proposal', () => {
    const hrRow = { ...makeDbUser(SENIOR_ID, 'HR'), monthlySalary: '900.00' }
    const change = async (
      over: {
        from?: string
        lockedRole?: string
        shareStatus?: string
        deadlocks?: number
        actor?: { id: string; role: 'ADMIN'; impersonatorId?: string }
      } = {},
    ) => {
      cancelInTx.mockClear()
      cancelPendingOfSeniorInTx.mockClear()
      const lockModes: string[] = []
      const { db } = makeDb({
        existingUser: { ...hrRow, role: over.from ?? 'SENIOR' },
        updatedUser: hrRow,
        lockedRole: over.lockedRole,
        lockModes,
      })
      const once = db.transaction as unknown as (cb: unknown) => Promise<unknown>
      let left = over.deadlocks ?? 0
      const transaction = vi.fn(async (cb: unknown) => {
        if (left-- > 0) throw Object.assign(new Error('deadlock detected'), { code: '40P01' })
        return once(cb)
      })
      Object.assign(db, { transaction })
      const service = makeUsersService({ db }, over.shareStatus ?? 'PENDING')
      await service.changeRole(SENIOR_ID, 'HR', ADMIN_ID, over.actor ?? ADMIN_ACTOR)
      const writes = vi.mocked(db.update).mock.results[0]!.value.set.mock.calls.flat()
      return { db, lockModes, transaction, writes }
    }

    it('SENIOR -> HR cancels it on the transaction of the write, under FOR UPDATE, first', async () => {
      const { db, lockModes, writes } = await change()
      expect(cancelInTx).toHaveBeenCalledOnce()
      const [handle, ...subject] = cancelInTx.mock.calls[0]!
      expect(handle).not.toBe(db)
      expect(subject).toEqual(['USER_SENIOR_SHARE', SENIOR_ID, undefined])
      // The person, then again by the withdrawal of the own proposal.
      expect(lockModes).toEqual(['update', 'update'])
      // The mirror column first, the role last.
      expect(writes).toEqual([
        expect.objectContaining({ pendingSeniorSharePercent: null }),
        expect.objectContaining({ role: 'HR' }),
      ])
    })

    it.each(['NONE', 'APPROVED', 'REJECTED'])('nothing pending (%s): no cancel', async (status) => {
      const { writes } = await change({ shareStatus: status })
      expect(cancelInTx).not.toHaveBeenCalled()
      expect(writes).toEqual([expect.objectContaining({ role: 'HR' })])
    })

    it('two roles that are not SENIOR: not touched, the lock the UPDATE needs', async () => {
      const { lockModes } = await change({ from: 'JUNIOR' })
      expect(cancelInTx).not.toHaveBeenCalled()
      expect(cancelPendingOfSeniorInTx).not.toHaveBeenCalled()
      expect(lockModes).toEqual(['no key update'])
    })

    // Owner decision 2026-12-26: the proposals of the person's projects end with their own.
    it.each([
      ['the actor', ADMIN_ACTOR, 'test-admin-actor'],
      ['the real operator', { ...ADMIN_ACTOR, impersonatorId: 'real-1' }, 'real-1'],
    ])('the project proposals end too, on the same transaction, by %s', async (_l, actor, by) => {
      await change({ actor, shareStatus: 'NONE' })
      expect(cancelPendingOfSeniorInTx).toHaveBeenCalledOnce()
      const [handle, seniorId, operatorId] = cancelPendingOfSeniorInTx.mock.calls[0]!
      expect(handle).toHaveProperty('update')
      expect(handle).not.toHaveProperty('transaction')
      expect([seniorId, operatorId]).toEqual([SENIOR_ID, by])
    })

    it('a role that moved between the first read and the lock: 409, nothing withdrawn', async () => {
      vi.mocked(markUserEditDirty).mockClear()
      await expect(change({ from: 'JUNIOR', lockedRole: 'SENIOR' })).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
          statusCode: 409,
        }),
      })
      expect(cancelInTx).not.toHaveBeenCalled()
      expect(cancelPendingOfSeniorInTx).not.toHaveBeenCalled()
      expect(markUserEditDirty).not.toHaveBeenCalled()
    })

    it('a deadlock is retried', async () => {
      const { transaction } = await change({ deadlocks: 1 })
      expect(transaction).toHaveBeenCalledTimes(2)
      expect(cancelInTx).toHaveBeenCalledOnce()
    })
  })

  it.each(['HR', 'JUNIOR'] as const)(
    'a move to %s without a stored salary is refused (MONTHLY_SALARY_REQUIRED), nothing written',
    async (role) => {
      const db = makeDb({ existingUser: makeDbUser(SENIOR_ID, 'SENIOR') })
      await expect(
        makeUsersService(db).changeRole(SENIOR_ID, role, ADMIN_ID, ADMIN_ACTOR),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MONTHLY_SALARY_REQUIRED', statusCode: 400 }),
      })
      expect(db.db.update).not.toHaveBeenCalled()
    },
  )

  it('AC2g: successful role change JUNIOR → SENIOR by ADMIN (valid path)', async () => {
    const juniorId = 'jjjjjjjj-jjjj-4jjj-jjjj-000000000001'
    // The role floor reads the STORED roles here (changeRole takes none): give the target one.
    const existing = { ...makeDbUser(juniorId, 'JUNIOR'), technicalRoles: ['BACKEND_ENGINEER'] }
    const updated = makeDbUser(juniorId, 'SENIOR')
    const db = makeDb({ existingUser: existing, updatedUser: updated })
    const service = makeUsersService(db)

    const result = await service.changeRole(juniorId, 'SENIOR', ADMIN_ID, ADMIN_ACTOR)
    expect(result.role).toBe('SENIOR')
    // r5 4.6 S5 (CR-M-2): the hook runs on the transaction handle, never on the root db.
    const [handle, ...rest] = vi.mocked(markUserEditDirty).mock.calls.at(-1)!
    expect(handle).not.toBe(db.db)
    expect(rest).toEqual([
      juniorId,
      expect.objectContaining({ role: 'JUNIOR' }),
      { role: 'SENIOR', updatedAt: expect.any(Date) },
    ])
  })

  // Owner decision 2026-12-19: one senior, one regular team also holds for a role change.
  describe('a user who becomes a SENIOR and his regular teams', () => {
    const HR_ID = 'hhhhhhhh-hhhh-4hhh-hhhh-000000000001'
    const stored = (role: string) => ({
      ...makeDbUser(HR_ID, role),
      technicalRoles: ['BACKEND_ENGINEER'],
    })
    const change = (over: Partial<Parameters<typeof makeDb>[0]>, from = 'HR') => {
      const db = makeDb({ existingUser: stored(from), updatedUser: stored('SENIOR'), ...over })
      const service = makeUsersService(db)
      return { db, done: service.changeRole(HR_ID, 'SENIOR', ADMIN_ID, ADMIN_ACTOR) }
    }

    it('two: 400 TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM, nothing written', async () => {
      const { db, done } = change({ regularTeams: ['t-1', 't-2'] })
      await expect(done).rejects.toMatchObject({
        status: 400,
        response: { code: 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM' },
      })
      expect(db.db.update).not.toHaveBeenCalled()
    })

    it('one: allowed, counted under the lock the UPDATE needs', async () => {
      const lockModes: string[] = []
      await expect(change({ regularTeams: ['t-1'], lockModes }).done).resolves.toMatchObject({
        role: 'SENIOR',
      })
      expect(lockModes).toEqual(['no key update'])
    })

    it('a SENIOR who stays a SENIOR is not counted (legacy data keeps its edits)', async () => {
      const lockModes: string[] = []
      const { done } = change({ regularTeams: ['t-1', 't-2'], lockModes }, 'SENIOR')
      await expect(done).resolves.toMatchObject({ role: 'SENIOR' })
      expect(lockModes).toEqual(['no key update'])
    })

    it('the role changed before the lock: 409, nothing written', async () => {
      const { db, done } = change({ lockedRole: 'HR' }, 'SENIOR')
      await expect(done).rejects.toMatchObject({
        status: 409,
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      })
      expect(db.db.update).not.toHaveBeenCalled()
    })
  })

  it('SENIOR floor: PATCH /users/:id/role JUNIOR -> SENIOR with no stored roles is refused (SENIOR_MIN_ROLES), nothing written', async () => {
    const juniorId = 'jjjjjjjj-jjjj-4jjj-jjjj-000000000002'
    // Whatever the stack: the stack floor is gone, only the roles count.
    for (const techStack of [null, ['React'], ['TypeScript', 'Go', 'PostgreSQL']]) {
      const existing = { ...makeDbUser(juniorId, 'JUNIOR'), techStack }
      const db = makeDb({ existingUser: existing, updatedUser: makeDbUser(juniorId, 'SENIOR') })
      const service = makeUsersService(db)
      await expect(
        service.changeRole(juniorId, 'SENIOR', ADMIN_ID, ADMIN_ACTOR),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'SENIOR_MIN_ROLES', statusCode: 400 }),
      })
      expect(db.db.update).not.toHaveBeenCalled()
    }
  })

  it('SENIOR floor: re-asserting SENIOR on a legacy SENIOR with no roles is not a promotion, so it passes', async () => {
    const seniorId = 'ssssssss-ssss-4sss-ssss-000000000002'
    const existing = { ...makeDbUser(seniorId, 'SENIOR'), techStack: ['React'], technicalRoles: [] }
    const db = makeDb({ existingUser: existing, updatedUser: existing })
    const service = makeUsersService(db)
    await expect(
      service.changeRole(seniorId, 'SENIOR', ADMIN_ID, ADMIN_ACTOR),
    ).resolves.toMatchObject({
      role: 'SENIOR',
    })
  })

  it('SENIOR floor: a SENIOR with 1 technology -> JUNIOR is unaffected', async () => {
    const seniorId = 'ssssssss-ssss-4sss-ssss-000000000001'
    const existing = {
      ...makeDbUser(seniorId, 'SENIOR'),
      techStack: ['React'],
      monthlySalary: '900',
    }
    const db = makeDb({ existingUser: existing, updatedUser: makeDbUser(seniorId, 'JUNIOR') })
    const service = makeUsersService(db)
    await expect(
      service.changeRole(seniorId, 'JUNIOR', ADMIN_ID, ADMIN_ACTOR),
    ).resolves.toMatchObject({
      role: 'JUNIOR',
    })
  })
})
