// Owner 2026-12-20: who may list the salary recipients, and which people the query binds.
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { ROLES_KEY } from '../common/decorators/roles.decorator'
import { users } from '../database/schema'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { SalaryService } from './salary.service'
import { FinanceSummaryController } from './transactions.controller'

const ID_1 = '00000000-0000-4000-8000-0000000000c1'
const ID_2 = '00000000-0000-4000-8000-0000000000c2'

const viewer = (role: string) => ({ id: ID_1, role }) as SessionUser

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
  return { svc: new SalaryService({ db: { select } } as never), select, wheres, selections, orders }
}

describe('SalaryService.listSalaryRecipients', () => {
  it.each(['ADMIN', 'MANAGER'])('%s gets the list', async (role) => {
    const rows = [
      { id: ID_1, displayName: 'Alpha', role: 'HR' },
      { id: ID_2, displayName: 'Beta', role: 'JUNIOR' },
    ]
    await expect(build(rows).svc.listSalaryRecipients(viewer(role))).resolves.toEqual(rows)
  })

  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'ACCOUNTANT'])(
    '%s is refused before any read',
    async (role) => {
      const { svc, select } = build()
      await expect(svc.listSalaryRecipients(viewer(role))).rejects.toMatchObject({
        response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE', statusCode: 403 },
      })
      expect(select).not.toHaveBeenCalled()
    },
  )

  it('binds active JUNIOR and HR and selects id, displayName and role only', async () => {
    const { svc, wheres, selections, orders } = build()
    await svc.listSalaryRecipients(viewer('MANAGER'))
    const where = compileWhere(wheres[0])
    expect(where.params).toEqual(['JUNIOR', 'HR'])
    expect(where.sql).toContain('"archived_at" is null')
    expect(selections[0]).toEqual({
      id: users.id,
      displayName: users.displayName,
      role: users.role,
    })
    expect(orders[0]).toHaveLength(2)
  })

  it('strips a column the query would add by mistake', async () => {
    const { svc } = build([{ id: ID_1, displayName: 'Alpha', role: 'HR', email: 'a@b.c' }])
    await expect(svc.listSalaryRecipients(viewer('MANAGER'))).resolves.toEqual([
      { id: ID_1, displayName: 'Alpha', role: 'HR' },
    ])
  })
})

describe('TransactionsService.listSalaryRecipients', () => {
  it('delegates to the salary service with the caller', async () => {
    const rows = [{ id: ID_1, displayName: 'Alpha', role: 'HR' }]
    const listSalaryRecipients = vi.fn().mockResolvedValue(rows)
    const svc = makeTransactionsService({
      db: {} as never,
      salaryService: { listSalaryRecipients } as never,
    })
    const user = viewer('MANAGER')
    await expect(svc.listSalaryRecipients(user)).resolves.toBe(rows)
    expect(listSalaryRecipients).toHaveBeenCalledWith(user)
  })
})

describe('FinanceSummaryController.listSalaryRecipients', () => {
  it('admits ADMIN and MANAGER and delegates with the caller', async () => {
    const roles: unknown = Reflect.getMetadata(
      ROLES_KEY,
      FinanceSummaryController.prototype.listSalaryRecipients,
    )
    expect(roles).toEqual(['ADMIN', 'MANAGER'])
    const listSalaryRecipients = vi.fn().mockResolvedValue([])
    const controller = new FinanceSummaryController({ listSalaryRecipients } as never, {} as never)
    const user = viewer('MANAGER')
    await controller.listSalaryRecipients(user)
    expect(listSalaryRecipients).toHaveBeenCalledWith(user)
  })
})
