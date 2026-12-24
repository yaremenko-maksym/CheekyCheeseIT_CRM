/**
 * Audit hardening §K: every user-returning write of `UsersController` answers the caller's own read
 * projection (`buildProfileView(caller, target).user`), cut to the keys of `userProfileSchema`.
 * Real controller, stubbed services. The same answers are compared with the schema and with the
 * read over HTTP on real Postgres by `user-write-responses.realdb.integration.spec.ts`; this spec
 * is what the mutation gate can see.
 */
import type { SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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

  it('a caller whose own row is gone gets 403 and no projection', async () => {
    svc.findById.mockResolvedValueOnce(undefined as never)
    await expect(controller.updateMe(JUNIOR, { displayName: 'Me Again' })).rejects.toMatchObject({
      status: 403,
    })
    expect(svc.buildProfileView).not.toHaveBeenCalled()
  })

  it('senior-share approve, reject and cancel keep the view and cut its user to the schema', async () => {
    const views = [
      await controller.approveSeniorShareChange(T, JUNIOR),
      await controller.rejectSeniorShareChange(T, { reason: 'no' }, JUNIOR),
      await controller.cancelSeniorShareChange(T, ADMIN),
    ]
    expect(views).toEqual(Array(3).fill({ ...VIEW, user: ANSWER }))
  })
})
