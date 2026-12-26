/**
 * Audit hardening §K: every user-returning write of `UsersController` answers the caller's own read
 * projection (`buildProfileView(caller, target).user`), cut to the keys of `userProfileSchema`.
 * Real controller, stubbed services. The same answers are compared with the schema and with the
 * read over HTTP on real Postgres by `user-write-responses.realdb.integration.spec.ts`; this spec
 * is what the mutation gate can see.
 */
import { ForbiddenException, HttpException, Logger } from '@nestjs/common'
import { API_ERROR_FALLBACK_EN, type SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { captureRejection } from '../common/testing/capture-rejection'
import type { AuditLogService } from './audit-log.service'
import { UsersController } from './users.controller'
import type { UsersAccessService } from './users-access.service'
import type { PersonalEmailInviteMailerService } from './personal-email-invite-mailer.service'
import type { UsersService } from './users.service'

const as = (id: string, role: string) => ({ id, role }) as unknown as SessionUser
const ADMIN = as('admin-1', 'ADMIN')
const HR = as('hr-1', 'HR')
const JUNIOR = as('junior-1', 'JUNIOR')
const T = 'target-1'
const WALLET = '0x1234567890abcdef1234567890abcdef12345678'

const ROW = { id: T, role: 'JUNIOR', notInSchema: 'row-only' }
// The read projection; `updatedAt` is the one key it carries that the schema does not declare.
const VIEW_USER = { id: T, displayName: 'Projected', updatedAt: new Date(0) }
const ANSWER = { id: T, displayName: 'Projected' }
const VIEW = { user: VIEW_USER, permissions: { tabs: ['overview'] }, data: { x: 1 } }

const viewerOf = (id: string) => ({ id, role: 'ADMIN' })
const svc = {
  findById: vi.fn(async (id: string) => viewerOf(id)),
  buildProfileView: vi.fn(async () => VIEW),
  createUser: vi.fn(async () => ROW),
  createDrop: vi.fn(async () => ({ user: ROW, teamId: 'team-9' })),
  updateProfile: vi.fn(async () => ROW),
  updateRequisites: vi.fn(async () => ROW),
  adminUpdateUser: vi.fn(async () => ROW),
  changeRole: vi.fn(async () => ROW),
  changeSalary: vi.fn(async () => ROW),
  setAdminNote: vi.fn(async () => ROW),
  archive: vi.fn(async () => ROW),
  unarchive: vi.fn(async () => ROW),
  approveSeniorShareChange: vi.fn(async () => VIEW),
  rejectSeniorShareChange: vi.fn(async () => VIEW),
  cancelSeniorShareChange: vi.fn(async () => VIEW),
}
const controller = new UsersController(
  svc as unknown as UsersService,
  {} as unknown as AuditLogService,
  {} as unknown as UsersAccessService,
  {} as unknown as PersonalEmailInviteMailerService,
)

beforeEach(() => vi.clearAllMocks())

describe('UsersController user writes answer the read projection (audit §K)', () => {
  it('ADMIN: create, edit, role, salary, note, requisites, archive and unarchive', async () => {
    const answers = [
      await controller.createUser(ADMIN, {
        email: 'j@test.spec',
        displayName: 'New Junior',
        role: 'JUNIOR',
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: WALLET,
        monthlySalary: 900,
        legalFullName: 'Шевченко Тарас Григорович',
      }),
      await controller.updateUser(ADMIN, T, { displayName: 'New name' }),
      await controller.changeRole(ADMIN, T, { role: 'HR' }),
      await controller.changeSalary(ADMIN, T, { monthlySalary: 700 }),
      await controller.setNote(ADMIN, T, { note: 'n' }),
      await controller.changeRequisites(ADMIN, T, {
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: WALLET,
      }),
      await controller.archiveUser(ADMIN, T),
      await controller.unarchiveUser(ADMIN, T),
    ]
    expect(answers).toEqual(Array(8).fill(ANSWER))
    expect(svc.buildProfileView.mock.calls).toEqual(Array(8).fill([viewerOf('admin-1'), T]))
  })

  it('ADMIN: create drop answers the projection and the team id', async () => {
    const drop = await controller.createDrop(ADMIN, {
      email: 'drop@test.spec',
      displayName: 'New Drop',
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: WALLET,
      legalFullName: 'Шевченко Тарас Григорович',
      hrIds: ['b2a1000f-000f-4000-8000-000000000010'],
    })
    expect(drop).toEqual({ user: ANSWER, teamId: 'team-9' })
    expect(svc.buildProfileView).toHaveBeenCalledExactlyOnceWith(viewerOf('admin-1'), T)
  })

  it('HR creating a senior gets his own projection of it', async () => {
    const created = await controller.createUser(HR, {
      email: 's@test.spec',
      displayName: 'New Senior',
      role: 'SENIOR',
    })
    expect(created).toEqual(ANSWER)
    expect(svc.findById).toHaveBeenCalledWith('hr-1')
    expect(svc.buildProfileView).toHaveBeenCalledExactlyOnceWith(viewerOf('hr-1'), T)
  })

  it('PATCH me and PATCH me/requisites answer the caller own projection', async () => {
    const me = [
      await controller.updateMe(JUNIOR, { displayName: 'Me Again' }),
      await controller.updateMeRequisites(JUNIOR, {
        paymentMethod: 'USDT_ERC20',
        walletUsdtErc20: WALLET,
      }),
    ]
    expect(me).toEqual([ANSWER, ANSWER])
    expect(svc.buildProfileView.mock.calls).toEqual([
      [viewerOf('junior-1'), 'junior-1'],
      [viewerOf('junior-1'), 'junior-1'],
    ])
  })

  it('senior-share approve, reject and cancel keep the view and cut its user to the schema', async () => {
    const views = [
      await controller.approveSeniorShareChange(T, undefined, JUNIOR),
      await controller.rejectSeniorShareChange(T, { reason: 'no' }, JUNIOR),
      await controller.cancelSeniorShareChange(T, undefined, ADMIN),
    ]
    expect(views).toEqual(Array(3).fill({ ...VIEW, user: ANSWER }))
  })
})

const REQUISITES = { paymentMethod: 'USDT_ERC20', walletUsdtErc20: WALLET } as const
const NEW_JUNIOR = {
  email: 'j@test.spec',
  displayName: 'New Junior',
  role: 'JUNIOR',
  monthlySalary: 900,
  legalFullName: 'Шевченко Тарас Григорович',
  ...REQUISITES,
}
const NEW_DROP = {
  email: 'drop@test.spec',
  displayName: 'New Drop',
  legalFullName: 'Шевченко Тарас Григорович',
  hrIds: ['b2a1000f-000f-4000-8000-000000000010'],
  ...REQUISITES,
}
const WRITES: [string, keyof typeof svc, () => Promise<unknown>][] = [
  ['create', 'createUser', () => controller.createUser(ADMIN, NEW_JUNIOR)],
  ['create drop', 'createDrop', () => controller.createDrop(ADMIN, NEW_DROP)],
  ['own profile', 'updateProfile', () => controller.updateMe(JUNIOR, { displayName: 'Me' })],
  ['own requisites', 'updateRequisites', () => controller.updateMeRequisites(JUNIOR, REQUISITES)],
  ['edit', 'adminUpdateUser', () => controller.updateUser(ADMIN, T, { displayName: 'New name' })],
  ['role', 'changeRole', () => controller.changeRole(ADMIN, T, { role: 'HR' })],
  ['salary', 'changeSalary', () => controller.changeSalary(ADMIN, T, { monthlySalary: 700 })],
  ['requisites', 'updateRequisites', () => controller.changeRequisites(ADMIN, T, REQUISITES)],
  ['note', 'setAdminNote', () => controller.setNote(ADMIN, T, { note: 'n' })],
  ['archive', 'archive', () => controller.archiveUser(ADMIN, T)],
  ['unarchive', 'unarchive', () => controller.unarchiveUser(ADMIN, T)],
]

describe.each(WRITES)(
  'UsersController %s: saved, answer not built (#1880)',
  (name, write, call) => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const expectSavedCode = async () => {
      const err = (await captureRejection(call)) as HttpException
      expect(err).toBeInstanceOf(HttpException)
      expect(err.getStatus()).toBe(500)
      // The whole body: the code and nothing of the profile.
      expect(err.getResponse()).toEqual({
        statusCode: 500,
        code: 'USER_SAVED_VIEW_UNAVAILABLE',
        message: API_ERROR_FALLBACK_EN.USER_SAVED_VIEW_UNAVAILABLE,
      })
      expect(svc[write]).toHaveBeenCalledOnce()
    }

    it('the projection read rejects: the code, and the cause logged without its text', async () => {
      svc.buildProfileView.mockRejectedValueOnce(new TypeError('private-value'))
      await expectSavedCode()
      expect(logged).toHaveBeenCalledOnce()
      const [message, stack] = logged.mock.calls[0]! as [string, string]
      expect(message).toBe('User write saved, but its answer could not be read.')
      expect(logged.mock.contexts[0]).toHaveProperty('context', 'UserWriteAnswer')
      expect(stack).toMatch(/^TypeError\n\s+at /)
      expect(stack).not.toContain('private-value')
    })

    it('the caller row is gone: the same code, no projection', async () => {
      // By call order the caller is the last row read: `requisites` reads its target first.
      if (name === 'requisites') svc.findById.mockResolvedValueOnce(viewerOf(T))
      svc.findById.mockResolvedValueOnce(undefined as never)
      await expectSavedCode()
      expect(svc.buildProfileView).not.toHaveBeenCalled()
      expect((logged.mock.calls[0]! as [string, string])[1]).toMatch(/^ForbiddenException\n/)
    })

    it('the write itself rejects: its own error, no read and no log', async () => {
      const own = new ForbiddenException('own')
      vi.mocked(svc[write]).mockRejectedValueOnce(own)
      expect(await captureRejection(call)).toBe(own)
      expect(svc.buildProfileView).not.toHaveBeenCalled()
      expect(logged).not.toHaveBeenCalled()
    })
  },
)
