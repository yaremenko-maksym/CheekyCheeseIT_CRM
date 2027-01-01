/**
 * POST /api/users — the MANAGER path of `UsersController.createUser` (manager-role plan PR 3,
 * design §5). Drives the real controller with a stubbed service: what reaches the service is the
 * contract. The scope checks themselves are proved over HTTP by
 * `users.manager-scope.rbac.integration.spec.ts`.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { UsersController } from './users.controller'
import type { UsersService } from './users.service'
import type { AuditLogService } from './audit-log.service'
import type { UsersAccessService } from './users-access.service'

const MANAGER: SessionUser = {
  id: 'a0000000-0000-4000-8000-0000000000d1',
  email: 'manager@test.spec',
  displayName: 'Manager',
  avatarUrl: null,
  role: 'MANAGER',
  seniorSharePercent: 0,
  locale: 'uk',
  legalFullName: null,
}

describe('UsersController.createUser — MANAGER', () => {
  const createUser = vi.fn((input: unknown) => Promise.resolve(input))
  const controller = new UsersController(
    {
      createUser,
      findById: vi.fn(async () => ({ id: 'mgr', role: 'MANAGER' })),
      buildProfileView: vi.fn(async () => ({ user: {} })),
    } as unknown as UsersService,
    {} as unknown as AuditLogService,
    {} as unknown as UsersAccessService,
    {} as never,
  )

  beforeEach(() => createUser.mockClear())

  it('a body that is not an object, or a role he may not create, is a 403 before parsing', async () => {
    for (const body of [
      'HR',
      42,
      null,
      undefined,
      {},
      { role: 'DROP' },
      { role: 'ADMIN' },
      { role: ['HR'] },
    ]) {
      await expect(controller.createUser(MANAGER, body)).rejects.toMatchObject({
        status: 403,
        response: { code: 'MANAGER_CREATE_ROLE_FORBIDDEN' },
      })
    }
    expect(createUser).not.toHaveBeenCalled()
  })

  it('omitted optional fields are not forwarded as keys; payout requisites are nulled', async () => {
    await controller.createUser(MANAGER, {
      email: 'new-hr@test.spec',
      displayName: 'New HR',
      role: 'HR',
      technicalRoles: ['BACKEND_ENGINEER'],
      // An HR is created with a monthly salary (MONTHLY_SALARY_REQUIRED); it is forwarded as given.
      monthlySalary: 900,
      legalFullName: 'Коваль Ірина Петрівна',
    })
    expect(createUser).toHaveBeenCalledTimes(1)
    expect(createUser.mock.calls[0]![0]).toStrictEqual({
      email: 'new-hr@test.spec',
      personalEmail: null,
      displayName: 'New HR',
      role: 'HR',
      telegram: null,
      phone: null,
      avatarUrl: null,
      techStack: null,
      technicalRoles: ['BACKEND_ENGINEER'],
      monthlySalary: 900,
      hrIds: [],
      projectId: null,
      walletUsdtErc20: null,
      walletUsdtLabel: null,
      bankUahRecipient: null,
      bankUahIban: null,
      bankUahRnokpp: null,
      bankUahBankName: null,
      legalFullName: 'Коваль Ірина Петрівна',
      actorRole: 'MANAGER',
      actorId: MANAGER.id,
      impersonatorId: undefined,
    })
  })
})
