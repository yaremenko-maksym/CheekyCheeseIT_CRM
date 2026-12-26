// Manager finance parity (D-API): who may list the cash parties, and which ADMINs the query binds.
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { ROLES_KEY } from '../common/decorators/roles.decorator'
import { users } from '../database/schema'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { CashPartiesController } from './cash-parties.controller'
import { CashPartiesService } from './cash-parties.service'

const ID_A1 = '00000000-0000-4000-8000-0000000000c1'
const ID_A2 = '00000000-0000-4000-8000-0000000000c2'

/** `ACCOUNTANT` is a removed role: a token issued before its removal can still name it. */
function viewer(role: SessionUser['role'] | 'ACCOUNTANT'): SessionUser {
  return { id: ID_A1, role } as SessionUser
}

function build(rows: unknown[] = []) {
  const wheres: unknown[] = []
  const selections: unknown[] = []
  const orders: unknown[][] = []
  const select = vi.fn((columns: unknown) => {
    selections.push(columns)
    return {
      from: () => ({
        where: (w: unknown) => {
          wheres.push(w)
          return {
            orderBy: (...o: unknown[]) => {
              orders.push(o)
              return Promise.resolve(rows)
            },
          }
        },
      }),
    }
  })
  const svc = new CashPartiesService({ db: { select } } as never)
  return { svc, select, wheres, selections, orders }
}

describe('CashPartiesService.list', () => {
  it.each(['ADMIN', 'MANAGER'] as const)('%s gets the active ADMINs', async (role) => {
    const rows = [
      { id: ID_A1, displayName: 'Alpha' },
      { id: ID_A2, displayName: 'Beta' },
    ]
    const { svc } = build(rows)
    await expect(svc.list(viewer(role))).resolves.toEqual(rows)
  })

  it.each(['SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT'] as const)(
    '%s is refused with FORBIDDEN_INSUFFICIENT_ROLE before any read',
    async (role) => {
      const { svc, select } = build()
      await expect(svc.list(viewer(role))).rejects.toMatchObject({
        response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE', statusCode: 403 },
      })
      expect(select).not.toHaveBeenCalled()
    },
  )

  it('binds role ADMIN and excludes archived and former-partner ADMINs; selects id + displayName only', async () => {
    const { svc, wheres, selections, orders } = build()
    await svc.list(viewer('MANAGER'))
    const where = compileWhere(wheres[0])
    expect(where.params).toEqual(['ADMIN'])
    expect(where.sql).toContain('"archived_at" is null')
    expect(where.sql).toContain('"admin_until" is null')
    expect(selections[0]).toEqual({ id: users.id, displayName: users.displayName })
    expect(compileWhere(orders[0]![0]).sql).toContain('"display_name" asc')
  })

  it('parses the response: a row that is not a cash party fails loudly', async () => {
    const { svc } = build([{ id: 'not-a-uuid', displayName: 'X' }])
    await expect(svc.list(viewer('ADMIN'))).rejects.toThrow()
  })
})

describe('CashPartiesController', () => {
  it('is gated to ADMIN and MANAGER and hands the session user to the service', async () => {
    expect(Reflect.getMetadata(ROLES_KEY, CashPartiesController.prototype.list)).toEqual([
      'ADMIN',
      'MANAGER',
    ])
    const svc = { list: vi.fn().mockResolvedValue([]) }
    const ctl = new CashPartiesController(svc as unknown as CashPartiesService)
    const user = viewer('MANAGER')
    await expect(ctl.list(user)).resolves.toEqual([])
    expect(svc.list).toHaveBeenCalledWith(user)
  })
})
