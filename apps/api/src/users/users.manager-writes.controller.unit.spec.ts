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
import type { PersonalEmailInviteMailerService } from './personal-email-invite-mailer.service'
import type { UsersService } from './users.service'

const as = (id: string, role: string) => ({ id, role }) as unknown as SessionUser
const MANAGER = as('mgr-1', 'MANAGER')
const ADMIN = as('admin-1', 'ADMIN')
const T = 'target-1'

const ARCHIVED_AT = new Date('2026-12-01T00:00:00.000Z')
// The raw row the services return: it carries what a MANAGER must never get back (SR-H-1).
const ROW = { id: T, bankUahIban: 'UA00RAW', googleId: 'g-raw', archivedAt: ARCHIVED_AT }
const VIEWER = { id: 'mgr-1', role: 'MANAGER' }
const PROJECTED = { id: T, displayName: 'Projected' }
// The read projection carries `updatedAt`, which the response schema does not declare (audit §K).
const VIEW_USER = { ...PROJECTED, updatedAt: new Date(0) }
const svc = {
  adminUpdateUser: vi.fn(async () => ROW),
  changeRole: vi.fn(async () => ROW),
  changeSalary: vi.fn(async () => ROW),
  setAdminNote: vi.fn(async () => ROW),
  archive: vi.fn(async () => ROW),
  createDrop: vi.fn(async () => ({ user: ROW, teamId: 'team-9' })),
  createUser: vi.fn(async () => ROW),
  archiveDrop: vi.fn(async () => ({})),
}
const views = {
  findById: vi.fn(async () => VIEWER),
  buildProfileView: vi.fn(async () => ({ user: VIEW_USER, permissions: {}, data: {} })),
}
const access = {
  assertManagerMayWriteUser: vi.fn(async () => undefined),
  assertArchiveCascadeInScope: vi.fn(async () => undefined),
}
const controller = new UsersController(
  { ...svc, ...views } as unknown as UsersService,
  {} as unknown as AuditLogService,
  access as unknown as UsersAccessService,
  {} as unknown as PersonalEmailInviteMailerService,
)
const refused = () => Promise.reject(apiError('MANAGER_USER_NOT_EXCLUSIVE', 403))

beforeEach(() => vi.clearAllMocks())

describe('UsersController user writes — what a MANAGER gets back (review round 1, SR-H-1)', () => {
  it('edit, role, salary and note answer with his profile-view projection, never the row', async () => {
    const answers = [
      await controller.updateUser(MANAGER, T, { displayName: 'New name' }),
      await controller.changeRole(MANAGER, T, { role: 'HR' }),
      await controller.changeSalary(MANAGER, T, { monthlySalary: 700 }),
      await controller.setNote(MANAGER, T, { note: 'n' }),
    ]
    expect(answers).toEqual(Array(4).fill(PROJECTED))
    expect(views.findById.mock.calls).toEqual(Array(4).fill(['mgr-1']))
    expect(views.buildProfileView.mock.calls).toEqual(Array(4).fill([VIEWER, T]))
  })

  it('archive answers him with the id and the date only', async () => {
    expect(await controller.archiveUser(MANAGER, T)).toEqual({ id: T, archivedAt: ARCHIVED_AT })
  })

  it('create user and create drop answer with the projection; the drop keeps its team id', async () => {
    const created = await controller.createUser(MANAGER, {
      email: 'j@test.spec',
      displayName: 'New Junior',
      role: 'JUNIOR',
      monthlySalary: 900,
      legalFullName: 'Шевченко Тарас Григорович',
    })
    expect(created).toEqual(PROJECTED)
    const drop = await controller.createDrop(MANAGER, {
      email: 'drop@test.spec',
      displayName: 'New Drop',
      legalFullName: 'Шевченко Тарас Григорович',
      hrIds: ['b2a1000f-000f-4000-8000-000000000010'],
    })
    expect(drop).toEqual({ user: PROJECTED, teamId: 'team-9' })
    expect(views.buildProfileView.mock.calls).toEqual([
      [VIEWER, T],
      [VIEWER, T],
    ])
  })

  it('his viewer row is gone after the write: the saved-view code, no projection', async () => {
    views.findById.mockResolvedValueOnce(undefined as never)
    await expect(controller.setNote(MANAGER, T, { note: 'n' })).rejects.toMatchObject({
      status: 500,
      response: { code: 'USER_SAVED_VIEW_UNAVAILABLE' },
    })
    expect(views.buildProfileView).not.toHaveBeenCalled()
  })

  it('an ADMIN gets his own projection too, never the row (audit §K)', async () => {
    expect(await controller.updateUser(ADMIN, T, { displayName: 'New name' })).toEqual(PROJECTED)
    expect(await controller.changeRole(ADMIN, T, { role: 'HR' })).toEqual(PROJECTED)
    expect(await controller.changeSalary(ADMIN, T, { monthlySalary: 700 })).toEqual(PROJECTED)
    expect(await controller.setNote(ADMIN, T, { note: 'n' })).toEqual(PROJECTED)
    expect(await controller.archiveUser(ADMIN, T)).toEqual(PROJECTED)
    expect(views.findById.mock.calls).toEqual(Array(5).fill(['admin-1']))
  })
})

// Backlog 501: `ParseUUIDPipe` passes an uppercase id, the session holds the stored lowercase one.
describe('UsersController archive — nobody archives himself', () => {
  it.each([ADMIN, MANAGER])('$role: refused for his own id in any case', async (me) => {
    for (const id of [me.id, me.id.toUpperCase()]) {
      await expect(controller.archiveUser(me, id)).rejects.toMatchObject({
        status: 403,
        response: { code: 'CANNOT_ARCHIVE_YOURSELF' },
      })
    }
    expect(access.assertArchiveCascadeInScope).not.toHaveBeenCalled()
    expect(svc.archive).not.toHaveBeenCalled()
  })
})

describe('UsersController user writes — MANAGER gate', () => {
  it('every write asks the scope gate with his id and the target first', async () => {
    await controller.updateUser(MANAGER, T, { displayName: 'New name' })
    await controller.changeRole(MANAGER, T, { role: 'HR' })
    await controller.changeSalary(MANAGER, T, { monthlySalary: 700 })
    await controller.setNote(MANAGER, T, { note: 'n' })
    expect(access.assertManagerMayWriteUser.mock.calls).toEqual(Array(4).fill(['mgr-1', T]))
    // CR-M-2: the actor reaches every service method, which re-runs the gate.
    expect(svc.adminUpdateUser).toHaveBeenCalledWith(
      T,
      { displayName: 'New name' },
      'mgr-1',
      MANAGER,
    )
    expect(svc.changeRole).toHaveBeenCalledWith(T, 'HR', 'mgr-1', MANAGER)
    expect(svc.changeSalary).toHaveBeenCalledWith(T, { monthlySalary: 700 }, 'mgr-1', MANAGER)
    expect(svc.setAdminNote).toHaveBeenCalledWith(T, 'n', MANAGER)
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
    expect(svc.archive).toHaveBeenCalledWith(T, 'mgr-1', MANAGER)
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
    expect(svc.adminUpdateUser).toHaveBeenCalledWith(T, { email: 'x@y.spec' }, 'admin-1', ADMIN)
    expect(svc.archive).toHaveBeenCalledWith(T, 'admin-1', ADMIN)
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

  it('HR: managerId with JOIN_DROP_TEAM is a 400, nothing created (review round 1, low)', async () => {
    const dropTeamId = 'b2a1000f-000f-4000-8000-000000000012'
    await expect(
      controller.createUser(HR_USER, {
        ...senior,
        managerId: MGR_ID,
        teamMode: 'JOIN_DROP_TEAM',
        dropTeamId,
      }),
    ).rejects.toMatchObject({ status: 400, response: { code: 'HR_MANAGER_ID_NEW_TEAM_ONLY' } })
    expect(svc.createUser).not.toHaveBeenCalled()
    await controller.createUser(HR_USER, { ...senior, teamMode: 'JOIN_DROP_TEAM', dropTeamId })
    expect(arg(svc.createUser)).toMatchObject({ teamMode: 'JOIN_DROP_TEAM', dropTeamId })
  })

  it('HR creating a senior without managerId: no teamManagerId key at all', async () => {
    await controller.createUser(HR_USER, senior)
    expect('teamManagerId' in arg(svc.createUser)).toBe(false)
  })

  it('HR creating a senior without dropTeamId: no dropTeamId key at all', async () => {
    await controller.createUser(HR_USER, senior)
    expect('dropTeamId' in arg(svc.createUser)).toBe(false)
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
