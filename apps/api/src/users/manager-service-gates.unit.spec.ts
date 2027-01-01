/**
 * Review round 1 on PR #1559 (CR-M-2, design §5 "Two gates"): the service methods behind the MANAGER
 * user-write routes re-run his scope gate themselves; the archive gates run inside the transaction,
 * after the row lock. Unit doubles for the mutation gate; the HTTP proof is
 * `users.manager-writes.rbac.integration.spec.ts`.
 */
import type { Role, SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError } from '../common/api-error'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { AdminUserUpdateService, type AdminUserUpdateHelpers } from './admin-user-update.service'
import {
  assertActorMayWriteUser,
  assertArchiveCascadeInScope,
  assertManagerDropRoleChange,
  lockWriteActor,
} from './manager-user-writes'
import { SalaryService, type SalaryHelpers } from './salary.service'
import { UserArchiveService } from './user-archive.service'
import { UsersService } from './users.service'

vi.mock('../job-sourcing/dirty-producers')
// Pinned in `archive-scope-lock.util.spec.ts`; inert here.
vi.mock('./archive-scope-lock.util')
vi.mock('./manager-user-writes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manager-user-writes')>()),
  assertActorMayWriteUser: vi.fn(),
  assertArchiveCascadeInScope: vi.fn(),
  assertManagerDropRoleChange: vi.fn(),
  lockWriteActor: vi.fn(),
}))

const actorGate = vi.mocked(assertActorMayWriteUser)
const cascadeGate = vi.mocked(assertArchiveCascadeInScope)
const dropRoleGate = vi.mocked(assertManagerDropRoleChange)
const lockGate = vi.mocked(lockWriteActor)
const MANAGER = { id: 'mgr-1', role: 'MANAGER' } as const
const ADMIN = { id: 'adm-1', role: 'ADMIN' } as const
const refusal = () => Promise.reject(apiError('MANAGER_USER_NOT_EXCLUSIVE', 403))
const STOP = apiError('MANAGER_DROP_ROLE_LIVE_TIES', 409)

beforeEach(() => {
  vi.clearAllMocks()
  actorGate.mockResolvedValue(undefined)
  cascadeGate.mockResolvedValue(undefined)
  dropRoleGate.mockResolvedValue(undefined)
  lockGate.mockResolvedValue([])
})

/** The next locked read of the person finds this role. */
const lockedRole = (role: Role) =>
  lockGate.mockResolvedValueOnce([{ id: 'u-1', role, archivedAt: null }])

// A transaction whose tx records writes; the drop role-change gate must follow the row lock.
function lockedTx() {
  const tx = { update: vi.fn(), insert: vi.fn(), select: vi.fn() }
  const transaction = vi.fn((cb: (t: unknown) => unknown) => cb(tx))
  return { tx, db: { db: { transaction } } }
}
const expectAfterLock = () =>
  expect(lockGate.mock.invocationCallOrder[0]).toBeLessThan(
    dropRoleGate.mock.invocationCallOrder[0] ?? 0,
  )

function usersService(db: unknown): UsersService {
  return new UsersService(
    db as never,
    {} as never,
    { record: vi.fn(), diff: vi.fn(() => ({})) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { getStatus: async () => 'NONE' as const } as never,
    makeNotificationsStub(),
    {} as never,
  )
}

describe('UsersService.changeRole', () => {
  it('the actor gate runs first; refused, no read and no write', async () => {
    const db = { db: { transaction: vi.fn() } }
    const svc = usersService(db)
    const findById = vi.spyOn(svc, 'findById')
    actorGate.mockImplementationOnce(refusal)
    await expect(svc.changeRole('u-1', 'HR', 'mgr-1', MANAGER)).rejects.toMatchObject({
      status: 403,
    })
    expect(actorGate).toHaveBeenCalledWith(db, MANAGER, 'u-1')
    expect(findById).not.toHaveBeenCalled()
    expect(db.db.transaction).not.toHaveBeenCalled()
  })

  // Review round 3 on PR #1559 (SR-L-5): the drop role-change gate runs on the tx, after the lock.
  // Round 4 (SO-R3-2): the role is the one read under the lock. Round 6 (SO-R5-6): a locked role
  // other than the stored one is refused before the gate (409, below), so here the two agree.
  it('the drop role-change gate gets the locked role and the new role, under the lock; refused, no write', async () => {
    const h = lockedTx()
    const svc = usersService(h.db)
    lockedRole('JUNIOR')
    vi.spyOn(svc, 'findById').mockResolvedValue({
      id: 'u-1',
      role: 'JUNIOR',
      technicalRoles: [],
      archivedAt: null,
    } as never)
    dropRoleGate.mockRejectedValueOnce(STOP)
    await expect(svc.changeRole('u-1', 'HR', 'mgr-1', MANAGER)).rejects.toBe(STOP)
    expect(lockGate.mock.calls).toEqual([[h.tx, MANAGER, [['u-1', 'update']]]])
    expect(dropRoleGate).toHaveBeenCalledTimes(1)
    expect(dropRoleGate).toHaveBeenCalledWith({ db: h.tx }, MANAGER, 'u-1', 'JUNIOR', 'HR')
    expectAfterLock()
    expect(h.tx.update).not.toHaveBeenCalled()
  })
})

describe('UsersService.setAdminNote', () => {
  it('the actor gate runs first; refused, nothing written', async () => {
    const db = { db: { update: vi.fn() } }
    actorGate.mockImplementationOnce(refusal)
    await expect(usersService(db).setAdminNote('u-1', 'n', MANAGER)).rejects.toMatchObject({
      status: 403,
    })
    expect(actorGate).toHaveBeenCalledWith(db, MANAGER, 'u-1')
    expect(db.db.update).not.toHaveBeenCalled()
  })

  it('passed, the note is written in a transaction after the locked re-check', async () => {
    const row = { id: 'u-1', adminNote: 'n' }
    const returning = vi.fn(async () => [row])
    const set = vi.fn((_v: unknown) => ({ where: () => ({ returning }) }))
    const select = () => ({ from: () => ({ where: async () => [row] }) })
    const tx = { select, update: vi.fn(() => ({ set })) }
    const db = { db: { transaction: (cb: (t: unknown) => unknown) => cb(tx) } }
    expect(await usersService(db).setAdminNote('u-1', 'n', MANAGER)).toBe(row)
    expect(set).toHaveBeenCalledWith({ adminNote: 'n', updatedAt: expect.any(Date) })
    expect(actorGate).toHaveBeenCalledWith(db, MANAGER, 'u-1')
    expect(lockGate).toHaveBeenCalledWith(tx, MANAGER, [['u-1', 'no key update']])
    expect(lockGate.mock.invocationCallOrder[0]).toBeLessThan(
      tx.update.mock.invocationCallOrder[0] ?? 0,
    )
  })

  it('no such user: 404 USER_NOT_FOUND', async () => {
    const select = () => ({ from: () => ({ where: async () => [] }) })
    const tx = { select, update: vi.fn() }
    const db = { db: { transaction: (cb: (t: unknown) => unknown) => cb(tx) } }
    await expect(usersService(db).setAdminNote('u-1', 'n', ADMIN)).rejects.toMatchObject({
      status: 404,
    })
  })
})

describe('UsersService forwards the actor', () => {
  it('changeSalary, adminUpdateUser and archive pass it to their collaborators', async () => {
    const svc = usersService({ db: {} })
    const inner = svc as unknown as {
      salary: { changeSalary: (...a: unknown[]) => unknown }
      adminUserUpdate: { adminUpdateUser: (...a: unknown[]) => unknown }
      archiveSvc: { archive: (...a: unknown[]) => unknown }
    }
    const salary = vi.spyOn(inner.salary, 'changeSalary').mockResolvedValue({} as never)
    const update = vi.spyOn(inner.adminUserUpdate, 'adminUpdateUser').mockResolvedValue({} as never)
    const archive = vi.spyOn(inner.archiveSvc, 'archive').mockResolvedValue({} as never)
    await svc.changeSalary('u-1', { monthlySalary: 1 }, 'mgr-1', MANAGER)
    await svc.adminUpdateUser('u-1', { displayName: 'X' }, 'mgr-1', MANAGER)
    await svc.archive('u-1', 'mgr-1', MANAGER)
    expect(salary).toHaveBeenCalledWith('u-1', { monthlySalary: 1 }, 'mgr-1', MANAGER)
    expect(update).toHaveBeenCalledWith('u-1', { displayName: 'X' }, 'mgr-1', MANAGER)
    expect(archive).toHaveBeenCalledWith('u-1', 'mgr-1', MANAGER)
  })
})

describe('SalaryService.changeSalary', () => {
  it('the actor gate runs first; refused, no read and no write', async () => {
    const db = { db: { transaction: vi.fn() } }
    const helpers = { findById: vi.fn(), proposeSeniorShareChangeInTx: vi.fn() }
    actorGate.mockImplementationOnce(refusal)
    await expect(
      new SalaryService(db as never, helpers as unknown as SalaryHelpers).changeSalary(
        'u-1',
        { monthlySalary: 1 },
        'mgr-1',
        MANAGER,
      ),
    ).rejects.toMatchObject({ status: 403 })
    expect(actorGate).toHaveBeenCalledWith(db, MANAGER, 'u-1')
    expect(helpers.findById).not.toHaveBeenCalled()
    expect(db.db.transaction).not.toHaveBeenCalled()
  })

  // A MANAGER's salary write without a share change: the locked transaction, the row back, no
  // proposal, and no requester needed (the requester is only required for a share change).
  it.each([
    ['with an actor id', 'mgr-1'],
    ['without an actor id', undefined],
  ] as const)('MANAGER, no share change, %s: the row, no proposal', async (_l, actorId) => {
    const row = { id: 'u-1', monthlySalary: '1' }
    const tx = {
      select: () => ({ from: () => ({ where: async () => [row] }) }),
      update: vi.fn(() => ({ set: () => ({ where: () => ({ returning: async () => [row] }) }) })),
    }
    const db = { db: { transaction: vi.fn((cb: (t: unknown) => unknown) => cb(tx)) } }
    const helpers = {
      findById: vi.fn(async () => ({ id: 'u-1', role: 'JUNIOR', archivedAt: null })),
      proposeSeniorShareChangeInTx: vi.fn(),
      diff: vi.fn(() => ({})),
      recordAudit: vi.fn(),
    }
    const svc = new SalaryService(db as never, helpers as unknown as SalaryHelpers)
    await expect(svc.changeSalary('u-1', { monthlySalary: 1 }, actorId, MANAGER)).resolves.toBe(row)
    expect(lockGate).toHaveBeenCalledWith(tx, MANAGER, [['u-1', 'no key update']])
    expect(helpers.proposeSeniorShareChangeInTx).not.toHaveBeenCalled()
    // Nothing differs from the locked row, so there is nothing to record.
    expect(helpers.diff).toHaveBeenCalledWith(row, row)
    expect(helpers.recordAudit).not.toHaveBeenCalled()
  })
})

describe('AdminUserUpdateService.adminUpdateUser', () => {
  const helpers = () => ({ findById: vi.fn(async () => ({ id: 'u-1', role: 'DROP' })) })

  it('the actor gate runs first; refused, no read', async () => {
    const db = { db: {} }
    const h = helpers()
    actorGate.mockImplementationOnce(refusal)
    await expect(
      new AdminUserUpdateService(
        db as never,
        h as unknown as AdminUserUpdateHelpers,
      ).adminUpdateUser('u-1', { displayName: 'X' }, 'mgr-1', MANAGER),
    ).rejects.toMatchObject({ status: 403 })
    expect(actorGate).toHaveBeenCalledWith(db, MANAGER, 'u-1')
    expect(h.findById).not.toHaveBeenCalled()
  })

  // PR #1710 (CR-L-3): the gate of a MANAGER locks the target FOR UPDATE, so the list lock before it does too.
  it.each([
    [MANAGER, 'update'],
    [ADMIN, 'no key update'],
  ] as const)(
    'an HR list edit by $role: the target is locked %s first',
    async (actor, strength) => {
      const h = lockedTx()
      lockGate.mockRejectedValueOnce(STOP)
      await expect(
        new AdminUserUpdateService(
          h.db as never,
          {
            findById: vi.fn(async () => ({ id: 'u-1', role: 'SENIOR' })),
          } as unknown as AdminUserUpdateHelpers,
        ).adminUpdateUser('u-1', { hrIds: ['h-1'] }, actor.id, actor),
      ).rejects.toBe(STOP)
      expect(lockGate.mock.calls).toEqual([
        [
          h.tx,
          actor,
          [
            ['h-1', 'share'],
            ['u-1', strength],
          ],
        ],
      ])
    },
  )

  // Round 4 (SO-R3-2): the locked role wins over the stored read (JUNIOR here, DROP under the lock).
  it('the drop role-change gate gets the locked and the requested role, under the lock (SR-L-5)', async () => {
    const h = lockedTx()
    lockedRole('JUNIOR') // the stored role, unchanged under the lock (SO-R5-6)
    dropRoleGate.mockRejectedValueOnce(STOP)
    await expect(
      new AdminUserUpdateService(
        h.db as never,
        {
          findById: vi.fn(async () => ({ id: 'u-1', role: 'JUNIOR' })),
        } as unknown as AdminUserUpdateHelpers,
      ).adminUpdateUser('u-1', { role: 'HR' }, 'mgr-1', MANAGER),
    ).rejects.toBe(STOP)
    expect(dropRoleGate).toHaveBeenCalledTimes(1)
    expect(dropRoleGate).toHaveBeenCalledWith({ db: h.tx }, MANAGER, 'u-1', 'JUNIOR', 'HR')
    expectAfterLock()
    expect(h.tx.update).not.toHaveBeenCalled()
  })

  it('a MANAGER who changes a role that is another one by now: 409, no drop gate, no write', async () => {
    const h = lockedTx()
    lockedRole('SENIOR')
    await expect(
      new AdminUserUpdateService(
        h.db as never,
        {
          findById: vi.fn(async () => ({ id: 'u-1', role: 'JUNIOR' })),
        } as unknown as AdminUserUpdateHelpers,
      ).adminUpdateUser('u-1', { role: 'HR' }, 'mgr-1', MANAGER),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' }),
    })
    expect(dropRoleGate).not.toHaveBeenCalled()
    expect(h.tx.update).not.toHaveBeenCalled()
  })

  // Round 5 (SO-R4-4): the stored read says DROP, so "role DROP" looks unchanged; under the lock the
  // row is JUNIOR. Round 6 (SO-R5-6): a role changed since the read refuses as a concurrent change
  // (409, the caller retries), before the drop gate and any write.
  it('the locked role differs from the stored one: 409, no drop gate, no write', async () => {
    const h = lockedTx()
    lockedRole('JUNIOR')
    await expect(
      new AdminUserUpdateService(
        h.db as never,
        helpers() as unknown as AdminUserUpdateHelpers,
      ).adminUpdateUser('u-1', { role: 'DROP' }, 'mgr-1', MANAGER),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' }),
    })
    expect(dropRoleGate).not.toHaveBeenCalled()
    expect(h.tx.update).not.toHaveBeenCalled()
  })
})

describe('AdminUserUpdateService.changeRole: the role read under the lock (SO-R4-4, SO-R5-6)', () => {
  it('the locked role differs from the stored one (now MANAGER): 409, no write', async () => {
    const h = lockedTx()
    lockedRole('MANAGER')
    await expect(
      new AdminUserUpdateService(
        h.db as never,
        {
          findById: vi.fn(async () => ({ id: 'u-1', role: 'JUNIOR', technicalRoles: [] })),
        } as unknown as AdminUserUpdateHelpers,
      ).changeRole('u-1', 'HR', 'mgr-1', MANAGER),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' }),
    })
    expect(dropRoleGate).not.toHaveBeenCalled()
    expect(h.tx.update).not.toHaveBeenCalled()
  })
})

describe('UserArchiveService: the cascade gate runs inside the transaction, after the lock', () => {
  // The tx answers the locking reads only; anything past them fails, which is enough to see the gate.
  function harness(row: Record<string, unknown>) {
    const forUpdate = vi.fn(() => Promise.resolve([row]))
    const tx = {
      select: vi.fn(() => ({
        from: () => ({ where: () => ({ for: forUpdate, orderBy: () => ({ for: forUpdate }) }) }),
      })),
    }
    const select = () => ({ from: () => ({ where: async () => [row] }) })
    const db = { db: { select, transaction: (cb: (t: unknown) => unknown) => cb(tx) } }
    const svc = new UserArchiveService(
      db as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    return { svc, tx, forUpdate }
  }

  it('archive by a MANAGER: gated on the tx with his id; refused, nothing past it', async () => {
    const h = harness({ id: 'u-1', role: 'JUNIOR', archivedAt: null })
    cascadeGate
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403))
    await expect(h.svc.archive('u-1', 'mgr-1', MANAGER)).rejects.toMatchObject({ status: 403 })
    expect(h.forUpdate).toHaveBeenCalledWith('update')
    expect(cascadeGate).toHaveBeenLastCalledWith({ db: h.tx }, 'mgr-1', 'u-1')
    expect(h.tx.select).toHaveBeenCalledTimes(1)
  })

  it('archive by an ADMIN: no cascade gate', async () => {
    const h = harness({ id: 'u-1', role: 'JUNIOR', archivedAt: null })
    await h.svc.archive('u-1', 'adm-1', ADMIN).catch(() => undefined)
    expect(cascadeGate).not.toHaveBeenCalled()
  })

  it('archiveDrop by a MANAGER: gated on the tx with his id; refused, nothing past it', async () => {
    const h = harness({ id: 'd-1', role: 'DROP', archivedAt: null })
    cascadeGate
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403))
    await expect(h.svc.archiveDrop('d-1', MANAGER as unknown as SessionUser)).rejects.toMatchObject(
      { status: 403 },
    )
    expect(cascadeGate).toHaveBeenLastCalledWith({ db: h.tx }, 'mgr-1', 'd-1')
    expect(h.forUpdate.mock.calls).toEqual([['update']])
    expect(h.tx.select).toHaveBeenCalledTimes(1)
  })

  it('archiveDrop by an ADMIN: no cascade gate', async () => {
    const h = harness({ id: 'd-1', role: 'DROP', archivedAt: null })
    await h.svc.archiveDrop('d-1', ADMIN as unknown as SessionUser).catch(() => undefined)
    expect(cascadeGate).not.toHaveBeenCalled()
  })
})

// Review round 2 on PR #1559 (SR-L-1): the pre-transaction gate passes, then the scope moves before
// the write. The locked re-check inside the write's transaction refuses, and nothing is written.
describe('SR-L-1: the locked re-check inside the write transaction', () => {
  const user = { id: 'u-1', role: 'JUNIOR', technicalRoles: [], archivedAt: null }
  function txHarness() {
    const tx = { update: vi.fn(), insert: vi.fn(), select: vi.fn() }
    const transaction = vi.fn((cb: (t: unknown) => unknown) => cb(tx))
    return { tx, db: { db: { transaction } } }
  }
  const moved = () => actorGate.mockResolvedValueOnce(undefined).mockImplementationOnce(refusal)
  /** The row lock, then the check on the same transaction. */
  const expectCheckedUnderLock = (h: ReturnType<typeof txHarness>, strength: string) => {
    expect(lockGate.mock.calls).toEqual([[h.tx, MANAGER, [['u-1', strength]]]])
    expect(actorGate.mock.calls).toEqual([
      [h.db, MANAGER, 'u-1'],
      [{ db: h.tx }, MANAGER, 'u-1'],
    ])
    expect(lockGate.mock.invocationCallOrder[0]!).toBeLessThan(
      actorGate.mock.invocationCallOrder[1]!,
    )
  }
  const expectNoWrite = (tx: ReturnType<typeof txHarness>['tx']) => {
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.insert).not.toHaveBeenCalled()
  }

  it('changeRole', async () => {
    const h = txHarness()
    const svc = usersService(h.db)
    vi.spyOn(svc, 'findById').mockResolvedValue(user as never)
    moved()
    await expect(svc.changeRole('u-1', 'HR', 'mgr-1', MANAGER)).rejects.toMatchObject({
      status: 403,
    })
    expectCheckedUnderLock(h, 'update')
    expectNoWrite(h.tx)
  })

  it('setAdminNote', async () => {
    const h = txHarness()
    moved()
    await expect(usersService(h.db).setAdminNote('u-1', 'n', MANAGER)).rejects.toMatchObject({
      status: 403,
    })
    expectCheckedUnderLock(h, 'no key update')
    expectNoWrite(h.tx)
  })

  it('adminUpdateUser', async () => {
    const h = txHarness()
    moved()
    await expect(
      new AdminUserUpdateService(
        h.db as never,
        {
          findById: vi.fn(async () => user),
        } as unknown as AdminUserUpdateHelpers,
      ).adminUpdateUser('u-1', { displayName: 'X' }, 'mgr-1', MANAGER),
    ).rejects.toMatchObject({ status: 403 })
    expectCheckedUnderLock(h, 'update')
    expectNoWrite(h.tx)
  })

  it('changeSalary: a MANAGER salary-only write takes the transaction too', async () => {
    const h = txHarness()
    moved()
    await expect(
      new SalaryService(
        h.db as never,
        {
          findById: vi.fn(async () => user),
          proposeSeniorShareChangeInTx: vi.fn(),
        } as unknown as SalaryHelpers,
      ).changeSalary('u-1', { monthlySalary: 1 }, 'mgr-1', MANAGER),
    ).rejects.toMatchObject({ status: 403 })
    expect(h.db.db.transaction).toHaveBeenCalledTimes(1)
    expectCheckedUnderLock(h, 'no key update')
    expectNoWrite(h.tx)
  })
})
