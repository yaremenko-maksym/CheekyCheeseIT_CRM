/**
 * `GET /users/:id/transactions` for a MANAGER. Himself: his own money rows (`managerMoneyScope`,
 * PR 7a). Owner decision A2 (2026-12-06): another user of a role he may read (SENIOR / JUNIOR / HR /
 * DROP) answers with that user's rows whose snapshot is his (`managerSnapshotScope`, held by the
 * service). Any other target (an ADMIN, a MANAGER, an unknown id) answers an empty list, never the
 * service, so a party filter cannot probe a partner's or another manager's identity. The ADMIN
 * path is unchanged. Over HTTP: `manager-profile-money.rbac.integration.spec.ts`.
 */
import type { SessionUser } from '@crm/shared'
import { ForbiddenException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransactionsService } from '../finance/transactions.service'
import type { PersonalEmailInviteMailerService } from './personal-email-invite-mailer.service'
import type { AuditLogService } from './audit-log.service'
import { UsersController } from './users.controller'
import type { UsersAccessService } from './users-access.service'
import type { UsersService } from './users.service'

const as = (id: string, role: string) => ({ id, role }) as unknown as SessionUser
const MANAGER = as('mgr-1', 'MANAGER')
const ADMIN = as('admin-1', 'ADMIN')
const ROWS = [{ id: 'tx-1' }]
const TARGET_ROLES: Record<string, string> = {
  'junior-1': 'JUNIOR',
  'senior-1': 'SENIOR',
  'hr-1': 'HR',
  'drop-1': 'DROP',
  'admin-2': 'ADMIN',
  'mgr-2': 'MANAGER',
}

const tx = { findAll: vi.fn(async () => ROWS) }
const access = { managerReadableUserIds: vi.fn(async () => new Set(['junior-1'])) }
const users = {
  findById: vi.fn(async (id: string) => (TARGET_ROLES[id] ? { id, role: TARGET_ROLES[id] } : null)),
}
const controller = new UsersController(
  users as unknown as UsersService,
  {} as unknown as AuditLogService,
  access as unknown as UsersAccessService,
  {} as unknown as PersonalEmailInviteMailerService,
  tx as unknown as TransactionsService,
)

beforeEach(() => vi.clearAllMocks())

describe('UsersController.getUserTransactions — MANAGER', () => {
  it('himself: his own money rows from the scoped service, no target lookup', async () => {
    expect(await controller.getUserTransactions('mgr-1', MANAGER)).toBe(ROWS)
    expect(users.findById).not.toHaveBeenCalled()
    expect(access.managerReadableUserIds).not.toHaveBeenCalled()
    expect(tx.findAll).toHaveBeenCalledWith(MANAGER, { partyUserId: 'mgr-1' })
  })

  // Backlog 501: the route accepts an uppercase uuid.
  it('himself by his uppercase id: the same answer', async () => {
    expect(await controller.getUserTransactions('MGR-1', MANAGER)).toBe(ROWS)
    expect(users.findById).not.toHaveBeenCalled()
  })

  it('with no transactions service wired: an empty list, never a crash', async () => {
    const bare = new UsersController(
      users as unknown as UsersService,
      {} as unknown as AuditLogService,
      access as unknown as UsersAccessService,
      {} as unknown as PersonalEmailInviteMailerService,
    )
    await expect(bare.getUserTransactions('mgr-1', MANAGER)).resolves.toEqual([])
    await expect(bare.getUserTransactions('junior-1', MANAGER)).resolves.toEqual([])
  })

  it.each(['junior-1', 'senior-1', 'hr-1', 'drop-1'])(
    'a readable-role user (%s): that user`s rows from the scoped service, by snapshot not by current scope',
    async (id) => {
      expect(await controller.getUserTransactions(id, MANAGER)).toBe(ROWS)
      expect(users.findById).toHaveBeenCalledWith(id)
      expect(access.managerReadableUserIds).not.toHaveBeenCalled()
      expect(tx.findAll).toHaveBeenCalledWith(MANAGER, { partyUserId: id })
    },
  )

  it.each(['admin-2', 'mgr-2', 'unknown-1'])(
    'an ADMIN, another MANAGER or an unknown id (%s): an empty list, the service is never called',
    async (id) => {
      await expect(controller.getUserTransactions(id, MANAGER)).resolves.toEqual([])
      expect(tx.findAll).not.toHaveBeenCalled()
    },
  )

  it('an ADMIN keeps the unchanged path (no lookup, seniorId filter)', async () => {
    expect(await controller.getUserTransactions('junior-1', ADMIN)).toBe(ROWS)
    expect(users.findById).not.toHaveBeenCalled()
    expect(tx.findAll).toHaveBeenCalledWith(ADMIN, { seniorId: 'junior-1' })
  })

  it.each(['SENIOR', 'HR', 'JUNIOR', 'DROP'])('a %s is 403 (defense in depth)', async (role) => {
    await expect(
      controller.getUserTransactions('junior-1', as('u-1', role)),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(tx.findAll).not.toHaveBeenCalled()
  })
})
