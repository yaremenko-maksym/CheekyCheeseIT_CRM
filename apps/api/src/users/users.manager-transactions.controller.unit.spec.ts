/**
 * Manager-role plan PR 7a (AC 5): `GET /users/:id/transactions` for a MANAGER. He reads the money
 * rows of himself or of a user in his people scope, and the service holds them to his money scope
 * (`managerMoneyScope`); anyone else is 403 before the service is called. The ADMIN path is
 * unchanged. Over HTTP: `manager-money-read.rbac.integration.spec.ts`.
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

const tx = { findAll: vi.fn(async () => ROWS) }
const access = { managerReadableUserIds: vi.fn(async () => new Set(['junior-1'])) }
const controller = new UsersController(
  {} as unknown as UsersService,
  {} as unknown as AuditLogService,
  access as unknown as UsersAccessService,
  {} as unknown as PersonalEmailInviteMailerService,
  tx as unknown as TransactionsService,
)

beforeEach(() => vi.clearAllMocks())

describe('UsersController.getUserTransactions — MANAGER (PR 7a)', () => {
  it('a user in his people scope: his money rows with that party, from the scoped service', async () => {
    expect(await controller.getUserTransactions('junior-1', MANAGER)).toBe(ROWS)
    expect(access.managerReadableUserIds).toHaveBeenCalledWith('mgr-1')
    expect(tx.findAll).toHaveBeenCalledWith(MANAGER, { partyUserId: 'junior-1' })
  })

  it('himself: no people-scope read needed', async () => {
    expect(await controller.getUserTransactions('mgr-1', MANAGER)).toBe(ROWS)
    expect(access.managerReadableUserIds).not.toHaveBeenCalled()
    expect(tx.findAll).toHaveBeenCalledWith(MANAGER, { partyUserId: 'mgr-1' })
  })

  it('a user outside his scope is 403 and the service is never called', async () => {
    await expect(controller.getUserTransactions('other-1', MANAGER)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(tx.findAll).not.toHaveBeenCalled()
  })

  it('an ADMIN keeps the unchanged path (no people-scope read, seniorId filter)', async () => {
    expect(await controller.getUserTransactions('junior-1', ADMIN)).toBe(ROWS)
    expect(access.managerReadableUserIds).not.toHaveBeenCalled()
    expect(tx.findAll).toHaveBeenCalledWith(ADMIN, { seniorId: 'junior-1' })
  })

  it.each(['SENIOR', 'HR', 'JUNIOR', 'DROP'])('a %s is 403 (defense in depth)', async (role) => {
    await expect(
      controller.getUserTransactions('junior-1', as('u-1', role)),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(tx.findAll).not.toHaveBeenCalled()
  })
})
