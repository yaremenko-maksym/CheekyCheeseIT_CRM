/**
 * GET /api/users list RBAC (finance/RBAC mandatory coverage).
 *
 *   CreateTransactionDialog needs the user directory (GET /api/users) for the
 *   admin set — SALARY receiver picker and ADMIN_TRANSFER party picker. The
 *   accountant role that once shared this list is retired (plan PR 1b).
 *
 * The role gate lives in the controller method BODY (not a decorator), so this
 * spec drives the REAL `UsersController.findAll` directly (the service list
 * methods are stubbed and tag which branch ran). This avoids the Nest test-
 * module decorator-metadata pitfall (esbuild does not emit `design:paramtypes`
 * for controller constructor injection) while still exercising the production
 * gate code, not a copy:
 *
 *   ADMIN      → findAllIncludingAdmin (regression)
 *   HR         → findAll (admins excluded — regression, unchanged)
 *   SENIOR / JUNIOR / DROP → ForbiddenException (no over-grant)
 */

import { ForbiddenException } from '@nestjs/common'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { UsersController } from './users.controller'
import { UsersService } from './users.service'
import { AuditLogService } from './audit-log.service'
import { UsersAccessService } from './users-access.service'

function persona(role: SessionUser['role']): SessionUser {
  return {
    id: `5f1c0000-0000-4000-aa00-00000000000${role.length}`,
    email: `users-list-${role.toLowerCase()}@test.spec`,
    displayName: `Users List ${role}`,
    avatarUrl: null,
    role,
    seniorSharePercent: 0,
    legalFullName: null,
  }
}

describe('UsersController.findAll — list RBAC gate', () => {
  const findAllIncludingAdmin = vi.fn(() =>
    Promise.resolve([{ listMethod: 'findAllIncludingAdmin' }]),
  )
  const findAll = vi.fn(() => Promise.resolve([{ listMethod: 'findAll' }]))

  const usersService = { findAllIncludingAdmin, findAll } as unknown as UsersService
  const controller = new UsersController(
    usersService,
    {} as unknown as AuditLogService,
    {} as unknown as UsersAccessService,
  )

  beforeEach(() => {
    findAllIncludingAdmin.mockClear()
    findAll.mockClear()
  })

  // ── Allowed ─────────────────────────────────────────────────────────────────

  it('ADMIN → findAllIncludingAdmin (regression)', async () => {
    await controller.findAll(persona('ADMIN'))
    expect(findAllIncludingAdmin).toHaveBeenCalledTimes(1)
    expect(findAll).not.toHaveBeenCalled()
  })

  it('HR → findAll (admins excluded — regression, unchanged)', async () => {
    await controller.findAll(persona('HR'))
    expect(findAll).toHaveBeenCalledTimes(1)
    expect(findAllIncludingAdmin).not.toHaveBeenCalled()
  })

  // ── Forbidden (no over-grant; directory never enumerated) ───────────────────
  for (const role of ['SENIOR', 'JUNIOR', 'DROP'] as const) {
    it(`${role} → ForbiddenException (and no service call)`, async () => {
      await expect(controller.findAll(persona(role))).rejects.toBeInstanceOf(ForbiddenException)
      expect(findAll).not.toHaveBeenCalled()
      expect(findAllIncludingAdmin).not.toHaveBeenCalled()
    })
  }

  // ── archived filter passthrough (regression) ────────────────────────────────
  it('passes the tri-state archived filter through to the service', async () => {
    await controller.findAll(persona('ADMIN'), 'all')
    expect(findAllIncludingAdmin).toHaveBeenCalledWith({ archived: 'all' })
  })
})

// manager-role plan PR 3 (design §5 "See users"): a MANAGER lists the people in his scope only.
describe('UsersController.findAll — MANAGER', () => {
  const money = { seniorSharePercent: 40, dropSharePercent: 5, salaryCurrency: 'USD' }
  const rows = [
    { id: 'in-1', role: 'SENIOR', ...money },
    { id: 'out-1', role: 'JUNIOR', ...money },
    { id: 'in-2', role: 'DROP', ...money },
    { id: 'in-mgr', role: 'MANAGER', ...money },
    { id: 'in-3', role: 'HR' },
    { id: 'in-4', role: 'JUNIOR' },
  ]
  const findAll = vi.fn(() => Promise.resolve(rows))
  const findAllIncludingAdmin = vi.fn()
  const managerReadableUserIds = vi.fn(() =>
    Promise.resolve(new Set(['in-1', 'in-2', 'in-3', 'in-4', 'in-mgr', 'gone'])),
  )
  const controller = new UsersController(
    { findAll, findAllIncludingAdmin } as unknown as UsersService,
    {} as unknown as AuditLogService,
    { managerReadableUserIds } as unknown as UsersAccessService,
  )

  it('returns his readable people (no MANAGER row), without the share and salary currency', async () => {
    const manager = persona('MANAGER')
    expect(await controller.findAll(manager, 'true')).toEqual([
      { id: 'in-1', role: 'SENIOR' },
      { id: 'in-2', role: 'DROP' },
      { id: 'in-3', role: 'HR' },
      { id: 'in-4', role: 'JUNIOR' },
    ])
    expect(managerReadableUserIds).toHaveBeenCalledWith(manager.id)
    expect(findAll).toHaveBeenCalledWith({ archived: true })
    expect(findAllIncludingAdmin).not.toHaveBeenCalled()
  })
})
