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
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'

function persona(role: SessionUser['role']): SessionUser {
  return {
    id: `5f1c0000-0000-4000-aa00-00000000000${role.length}`,
    email: `users-list-${role.toLowerCase()}@test.spec`,
    displayName: `Users List ${role}`,
    avatarUrl: null,
    role,
    seniorSharePercent: 0,
    locale: 'uk',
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
    {} as never,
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
// CR-H-2: the scope and the role set reach the service as a SQL filter, nothing is filtered in JS.
describe('UsersController.findAll — MANAGER', () => {
  const money = { seniorSharePercent: 40, dropSharePercent: 5, salaryCurrency: 'USD' }
  const rows = [
    { id: 'in-1', role: 'SENIOR', ...money },
    { id: 'in-3', role: 'HR' },
  ]
  const findAll = vi.fn(() => Promise.resolve(rows))
  const findAllIncludingAdmin = vi.fn()
  const managerReadableUserIds = vi.fn(() => Promise.resolve(new Set(['in-1', 'in-3', 'gone'])))
  const controller = new UsersController(
    { findAll, findAllIncludingAdmin } as unknown as UsersService,
    {} as unknown as AuditLogService,
    { managerReadableUserIds } as unknown as UsersAccessService,
    {} as never,
  )

  beforeEach(() => {
    findAll.mockClear()
    managerReadableUserIds.mockClear()
  })

  it('asks the service for his readable ids and roles, and strips the share and salary currency', async () => {
    const manager = persona('MANAGER')
    expect(await controller.findAll(manager, 'true')).toEqual([
      { id: 'in-1', role: 'SENIOR' },
      { id: 'in-3', role: 'HR' },
    ])
    expect(managerReadableUserIds).toHaveBeenCalledWith(manager.id)
    expect(findAll).toHaveBeenCalledWith({
      archived: true,
      scope: { ids: ['in-1', 'in-3', 'gone'], roles: ['SENIOR', 'JUNIOR', 'HR', 'DROP'] },
    })
    expect(findAllIncludingAdmin).not.toHaveBeenCalled()
  })

  it('an empty scope answers [] without a users query', async () => {
    managerReadableUserIds.mockResolvedValueOnce(new Set())
    expect(await controller.findAll(persona('MANAGER'))).toEqual([])
    expect(findAll).not.toHaveBeenCalled()
  })
})

// Owner 2026-12-05 (MANAGER documents follow-up of #1593): `?writable=true` narrows a MANAGER's
// list to the users exclusively his — the owners `/documents` upload accepts for him. The narrowing
// runs in the API (SQL scope), never as a client filter over his wider read scope.
describe('UsersController.findAll — MANAGER, writable=true', () => {
  const findAll = vi.fn(() => Promise.resolve([{ id: 'mine-1', role: 'JUNIOR' }]))
  const findAllIncludingAdmin = vi.fn(() => Promise.resolve([{ id: 'any', role: 'ADMIN' }]))
  const managerReadableUserIds = vi.fn(() => Promise.resolve(new Set(['mine-1', 'shared-2'])))
  const managerWritableUserIds = vi.fn(() => Promise.resolve(new Set(['mine-1'])))
  const controller = new UsersController(
    { findAll, findAllIncludingAdmin } as unknown as UsersService,
    {} as unknown as AuditLogService,
    { managerReadableUserIds, managerWritableUserIds } as unknown as UsersAccessService,
    {} as never,
  )

  beforeEach(() => {
    findAll.mockClear()
    findAllIncludingAdmin.mockClear()
    managerReadableUserIds.mockClear()
    managerWritableUserIds.mockClear()
  })

  it('scopes the SQL to his exclusive ids, not his read scope', async () => {
    const manager = persona('MANAGER')
    expect(await controller.findAll(manager, undefined, 'true')).toEqual([
      { id: 'mine-1', role: 'JUNIOR' },
    ])
    expect(managerWritableUserIds).toHaveBeenCalledWith(manager.id)
    expect(managerReadableUserIds).not.toHaveBeenCalled()
    expect(findAll).toHaveBeenCalledWith({
      archived: false,
      scope: { ids: ['mine-1'], roles: ['SENIOR', 'JUNIOR', 'HR', 'DROP'] },
    })
  })

  it('no exclusive user answers [] without a users query', async () => {
    managerWritableUserIds.mockResolvedValueOnce(new Set())
    expect(await controller.findAll(persona('MANAGER'), undefined, 'true')).toEqual([])
    expect(findAll).not.toHaveBeenCalled()
  })

  it('any other value keeps his read scope', async () => {
    await controller.findAll(persona('MANAGER'), undefined, 'false')
    expect(managerReadableUserIds).toHaveBeenCalledTimes(1)
    expect(managerWritableUserIds).not.toHaveBeenCalled()
  })

  it('ADMIN ignores the flag: the full directory, no manager scope asked', async () => {
    expect(await controller.findAll(persona('ADMIN'), undefined, 'true')).toEqual([
      { id: 'any', role: 'ADMIN' },
    ])
    expect(managerWritableUserIds).not.toHaveBeenCalled()
  })
})

describe('UsersService.findAll — the WHERE it sends (CR-H-2)', () => {
  function run(filter: Parameters<UsersService['findAll']>[0]) {
    const wheres: unknown[] = []
    const results = [
      [
        { id: 'u-1', role: 'JUNIOR', technicalRoles: ['x'] },
        { id: 'u-2', role: 'SENIOR', technicalRoles: ['ts'] },
      ],
      [{ userId: 'u-1' }],
    ]
    const db = {
      select: () => ({
        from: () => ({
          where: (w: unknown) => {
            wheres.push(w)
            return Promise.resolve(results[wheres.length - 1])
          },
        }),
      }),
    }
    const out = UsersService.prototype.findAll.call({ db: { db } } as never, filter)
    return { out, wheres }
  }

  it('without a scope: no ADMIN, active only; memberships unfiltered by user', async () => {
    const { out, wheres } = run({})
    expect(await out).toEqual([
      { id: 'u-1', role: 'JUNIOR', technicalRoles: [], hasActiveProject: true },
      { id: 'u-2', role: 'SENIOR', technicalRoles: ['ts'], hasActiveProject: false },
    ])
    const users = compileWhere(wheres[0])
    expect(users.sql).toBe('("users"."role" <> $1 and "users"."archived_at" is null)')
    expect(users.params).toEqual(['ADMIN'])
    expect(compileWhere(wheres[1]).sql).toBe('"project_members"."left_at" is null')
  })

  it('with a scope: ids and roles in the users WHERE, ids in the memberships WHERE', async () => {
    const { out, wheres } = run({
      archived: 'all',
      scope: { ids: ['u-1', 'u-2'], roles: ['SENIOR', 'JUNIOR'] },
    })
    await out
    const users = compileWhere(wheres[0])
    expect(users.sql).toBe(
      '("users"."role" <> $1 and "users"."id" in ($2, $3) and "users"."role" in ($4, $5))',
    )
    expect(users.params).toEqual(['ADMIN', 'u-1', 'u-2', 'SENIOR', 'JUNIOR'])
    const members = compileWhere(wheres[1])
    expect(members.sql).toBe(
      '("project_members"."left_at" is null and "project_members"."user_id" in ($1, $2))',
    )
    expect(members.params).toEqual(['u-1', 'u-2'])
  })
})
