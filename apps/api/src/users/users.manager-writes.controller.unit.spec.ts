/**
 * Manager-role plan PR 3, part 2a: the MANAGER gates on the user write routes of `UsersController`.
 * Drives the real controller with stubbed services: which gate runs, in which order, and what reaches
 * the service. The gates themselves are proved over HTTP by
 * `users.manager-writes.rbac.integration.spec.ts`.
 */
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError } from '../common/api-error'
import type { AuditLogService } from './audit-log.service'
import { UsersController } from './users.controller'
import type { UsersAccessService } from './users-access.service'
import type { UsersService } from './users.service'

const as = (id: string, role: string) => ({ id, role }) as unknown as SessionUser
const MANAGER = as('mgr-1', 'MANAGER')
const ADMIN = as('admin-1', 'ADMIN')
const T = 'target-1'

const svc = {
  adminUpdateUser: vi.fn(async () => ({})),
  changeRole: vi.fn(async () => ({})),
  changeSalary: vi.fn(async () => ({})),
  setAdminNote: vi.fn(async () => ({})),
  archive: vi.fn(async () => ({})),
  createDrop: vi.fn(async () => ({})),
  createUser: vi.fn(async () => ({})),
  archiveDrop: vi.fn(async () => ({})),
}
const access = {
  assertManagerMayWriteUser: vi.fn(async () => undefined),
  assertArchiveCascadeInScope: vi.fn(async () => undefined),
}
const controller = new UsersController(
  svc as unknown as UsersService,
  {} as unknown as AuditLogService,
  access as unknown as UsersAccessService,
)
const refused = () => Promise.reject(apiError('MANAGER_USER_NOT_EXCLUSIVE', 403))

beforeEach(() => vi.clearAllMocks())

describe('UsersController user writes — MANAGER gate', () => {
  it('every write asks the scope gate with his id and the target first', async () => {
    await controller.updateUser(MANAGER, T, { displayName: 'New name' })
    await controller.changeRole(MANAGER, T, { role: 'HR' })
    await controller.changeSalary(MANAGER, T, { monthlySalary: 700 })
    await controller.setNote(MANAGER, T, { note: 'n' })
    expect(access.assertManagerMayWriteUser.mock.calls).toEqual(Array(4).fill(['mgr-1', T]))
    expect(svc.adminUpdateUser).toHaveBeenCalledWith(T, { displayName: 'New name' }, 'mgr-1')
    expect(svc.changeRole).toHaveBeenCalledWith(T, 'HR', 'mgr-1')
    expect(svc.changeSalary).toHaveBeenCalledWith(T, { monthlySalary: 700 }, 'mgr-1')
    expect(svc.setAdminNote).toHaveBeenCalledWith(T, 'n')
  })

  it('a refused target is a 403 before the body is parsed, and nothing is written', async () => {
    access.assertManagerMayWriteUser.mockImplementation(refused)
    for (const call of [
      () => controller.updateUser(MANAGER, T, 'not an object'),
      () => controller.changeRole(MANAGER, T, {}),
      () => controller.changeSalary(MANAGER, T, {}),
      () => controller.setNote(MANAGER, T, {}),
    ]) {
      await expect(call()).rejects.toMatchObject({ status: 403 })
    }
    access.assertManagerMayWriteUser.mockReset()
    for (const fn of Object.values(svc)) expect(fn).not.toHaveBeenCalled()
  })

  it('PATCH /users/:id: a field outside his list is 403 MANAGER_FIELD_FORBIDDEN, not written', async () => {
    await expect(controller.updateUser(MANAGER, T, { email: 'x@y.spec' })).rejects.toMatchObject({
      status: 403,
      response: { code: 'MANAGER_FIELD_FORBIDDEN' },
    })
    expect(svc.adminUpdateUser).not.toHaveBeenCalled()
  })

  it('archive asks the cascade gate, not the plain one', async () => {
    await controller.archiveUser(MANAGER, T)
    expect(access.assertArchiveCascadeInScope).toHaveBeenCalledWith('mgr-1', T)
    expect(svc.archive).toHaveBeenCalledWith(T, 'mgr-1')
  })

  it('archive refused by the cascade gate writes nothing', async () => {
    access.assertArchiveCascadeInScope.mockImplementationOnce(() =>
      Promise.reject(apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403)),
    )
    await expect(controller.archiveUser(MANAGER, T)).rejects.toMatchObject({ status: 403 })
    expect(svc.archive).not.toHaveBeenCalled()
  })
})

describe('UsersController user writes — ADMIN passes no MANAGER gate', () => {
  it('no gate runs and the login email still reaches the service', async () => {
    await controller.updateUser(ADMIN, T, { email: 'x@y.spec' })
    await controller.changeRole(ADMIN, T, { role: 'HR' })
    await controller.changeSalary(ADMIN, T, { monthlySalary: 700 })
    await controller.setNote(ADMIN, T, { note: 'n' })
    await controller.archiveUser(ADMIN, T)
    expect(access.assertManagerMayWriteUser).not.toHaveBeenCalled()
    expect(access.assertArchiveCascadeInScope).not.toHaveBeenCalled()
    expect(svc.adminUpdateUser).toHaveBeenCalledWith(T, { email: 'x@y.spec' }, 'admin-1')
    expect(svc.archive).toHaveBeenCalledWith(T, 'admin-1')
  })
})

describe('UsersController drops — MANAGER (PR 3 p2a)', () => {
  const HR = 'b2a1000f-000f-4000-8000-000000000010'
  const body = {
    email: 'drop@test.spec',
    displayName: 'New Drop',
    legalFullName: 'Шевченко Тарас Григорович',
    hrIds: [HR],
    paymentMethod: 'USDT_ERC20',
    walletUsdtErc20: `0x${'a'.repeat(40)}`,
  }

  it('POST /users/drops: his payload reaches the service without requisites', async () => {
    await controller.createDrop(MANAGER, body)
    expect(svc.createDrop).toHaveBeenCalledWith(
      {
        email: 'drop@test.spec',
        displayName: 'New Drop',
        telegram: null,
        phone: null,
        avatarUrl: null,
        techStack: null,
        legalFullName: 'Шевченко Тарас Григорович',
        registrationAddress: null,
        hrIds: [HR],
        telegramChannel: null,
      },
      MANAGER,
    )
  })

  it('POST /users/drops: the ADMIN payload keeps the requisites', async () => {
    await controller.createDrop(ADMIN, body)
    expect(svc.createDrop).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: `0x${'a'.repeat(40)}`,
      }),
      ADMIN,
    )
  })

  it('DELETE /users/drops/:id asks the cascade gate; refused, nothing is archived', async () => {
    await controller.archiveDrop(MANAGER, T)
    expect(access.assertArchiveCascadeInScope).toHaveBeenCalledWith('mgr-1', T)
    expect(svc.archiveDrop).toHaveBeenCalledWith(T, MANAGER)
    vi.clearAllMocks()
    access.assertArchiveCascadeInScope.mockImplementationOnce(() =>
      Promise.reject(apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403)),
    )
    await expect(controller.archiveDrop(MANAGER, T)).rejects.toMatchObject({ status: 403 })
    expect(svc.archiveDrop).not.toHaveBeenCalled()
  })

  it('DELETE /users/drops/:id: ADMIN passes no gate', async () => {
    await controller.archiveDrop(ADMIN, T)
    expect(access.assertArchiveCascadeInScope).not.toHaveBeenCalled()
    expect(svc.archiveDrop).toHaveBeenCalledWith(T, ADMIN)
  })
})

describe('UsersController — optional keys reach the service only when sent (PR 3 p2a)', () => {
  const HR_USER = as('hr-1', 'HR')
  const MGR_ID = 'b2a1000f-000f-4000-8000-000000000011'
  const senior = { email: 's@test.spec', displayName: 'New Senior', role: 'SENIOR' }
  const drop = {
    email: 'drop@test.spec',
    displayName: 'New Drop',
    legalFullName: 'Шевченко Тарас Григорович',
    hrIds: ['b2a1000f-000f-4000-8000-000000000010'],
  }
  const arg = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls[0]![0] as object

  it('HR creating a senior: managerId is forwarded as teamManagerId', async () => {
    await controller.createUser(HR_USER, { ...senior, managerId: MGR_ID })
    expect(arg(svc.createUser)).toMatchObject({ teamManagerId: MGR_ID, actorRole: 'HR' })
  })

  it('HR creating a senior without managerId: no teamManagerId key at all', async () => {
    await controller.createUser(HR_USER, senior)
    expect('teamManagerId' in arg(svc.createUser)).toBe(false)
  })

  it('a MANAGER creating a drop: dropSharePercent is forwarded when sent', async () => {
    await controller.createDrop(MANAGER, { ...drop, dropSharePercent: 7 })
    expect(arg(svc.createDrop)).toMatchObject({ dropSharePercent: 7 })
  })

  it('a MANAGER creating a drop without dropSharePercent: no such key at all', async () => {
    await controller.createDrop(MANAGER, drop)
    expect('dropSharePercent' in arg(svc.createDrop)).toBe(false)
  })
})
