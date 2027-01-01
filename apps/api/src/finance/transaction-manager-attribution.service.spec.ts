/**
 * Manager-role plan PR 5c: the ADMIN-only row-level edit of the manager snapshot on a junior SALARY
 * or a MANAGER_SETTLEMENT expense. Hand-written literals only.
 */
import { HttpException } from '@nestjs/common'
import { ZodError } from 'zod'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { captureRejection } from '../common/testing/capture-rejection'
import type { DatabaseService } from '../database/database.service'
import { transactionAuditLog, transactions, users } from '../database/schema'
import {
  assertAttributionEditable,
  TransactionManagerAttributionService,
} from './transaction-manager-attribution.service'

const ADMIN_ID = 'f0000000-0000-4000-8000-000000000001'
const TX_ID = 'f0000000-0000-4000-8000-000000000002'
const OLD_MANAGER = 'f0000000-0000-4000-8000-000000000003'
const NEW_MANAGER = 'f0000000-0000-4000-8000-000000000004'
const IMPERSONATOR_ID = 'f0000000-0000-4000-8000-000000000005'

const NOT_EDITABLE = {
  status: 400,
  response: { code: 'FINANCE_MANAGER_ATTRIBUTION_NOT_EDITABLE' },
}

const actor = (over: Partial<SessionUser> = {}) =>
  ({ id: ADMIN_ID, role: 'ADMIN', ...over }) as SessionUser

const juniorSalary = {
  type: 'SALARY',
  status: 'PENDING',
  deletedAt: null,
  expenseScope: null,
  periodMonth: '2026-12',
  managerId: null,
  managerSharePercent: null,
  managerSharePercentSource: null,
  receiver: { role: 'JUNIOR' },
}
const settlement = {
  type: 'EXPENSE',
  status: 'PAID',
  deletedAt: null,
  expenseScope: 'MANAGER_SETTLEMENT',
  periodMonth: '2026-12',
  managerId: OLD_MANAGER,
  managerSharePercent: 50,
  managerSharePercentSource: 'USER_DEFAULT',
  receiver: null,
}
const MANAGER = { role: 'MANAGER', archivedAt: null }

// `manager` is a rest arg so an explicit `undefined` (no such user) is not replaced by the default.
function setup(row: Record<string, unknown> | undefined, ...rest: [unknown?]) {
  const manager = rest.length > 0 ? rest[0] : MANAGER
  const events: string[] = []
  // The row lock: select({ id }).from(transactions).where(..).for('update').limit(1).
  const limit = vi.fn(async () => {
    events.push('lock')
    return row ? [{ id: TX_ID }] : []
  })
  const forLock = vi.fn().mockReturnValue({ limit })
  // The manager lock (`lockUserRowsFirst`): select({..}).from(users).where(..).for('share').
  const managerLock = vi.fn(async () => {
    events.push('manager lock')
    return manager ? [manager] : []
  })
  const from = vi.fn((table: unknown) => ({
    where: vi.fn().mockReturnValue({ for: table === users ? managerLock : forLock }),
  }))
  const select = vi.fn().mockReturnValue({ from })
  const txFindFirst = vi.fn(async () => {
    events.push('reread')
    return row
  })
  const set = vi.fn().mockReturnValue({
    where: vi.fn(async () => void events.push('update')),
  })
  const update = vi.fn().mockReturnValue({ set })
  const values = vi.fn(async () => void events.push('audit'))
  const insert = vi.fn().mockReturnValue({ values })
  const tx = {
    query: { transactions: { findFirst: txFindFirst } },
    select,
    update,
    insert,
  }
  const transaction = vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx))
  const db = { db: { transaction } } as unknown as DatabaseService
  const service = new TransactionManagerAttributionService(db)
  return {
    service,
    events,
    transaction,
    select,
    from,
    forLock,
    txFindFirst,
    managerLock,
    update,
    set,
    insert,
    values,
  }
}

describe('TransactionManagerAttributionService.setAttribution — RBAC', () => {
  it.each(['MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT'])(
    'a %s gets 403 before the body is read or the db is touched',
    async (role) => {
      const h = setup(juniorSalary)
      const err = await captureRejection(() =>
        h.service.setAttribution(actor({ role } as Partial<SessionUser>), TX_ID, { bogus: 1 }),
      )
      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(403)
      expect((err as HttpException).getResponse()).toMatchObject({
        code: 'FORBIDDEN_INSUFFICIENT_ROLE',
      })
      expect(h.transaction).not.toHaveBeenCalled()
    },
  )

  it('a malformed body is a ZodError, nothing read', async () => {
    const h = setup(juniorSalary)
    await expect(
      h.service.setAttribution(actor(), TX_ID, { managerId: null, managerSharePercent: 10 }),
    ).rejects.toBeInstanceOf(ZodError)
    expect(h.transaction).not.toHaveBeenCalled()
  })
})

describe('TransactionManagerAttributionService.setAttribution — the write', () => {
  it('locks the manager, then the row FOR UPDATE, re-reads it, writes and audits, in order', async () => {
    const h = setup(juniorSalary)
    const res = await h.service.setAttribution(actor(), TX_ID, {
      managerId: NEW_MANAGER,
      managerSharePercent: 25,
    })
    const after = {
      managerId: NEW_MANAGER,
      managerSharePercent: 25,
      managerSharePercentSource: 'ADMIN',
    }
    expect(res).toEqual({ id: TX_ID, ...after })
    expect(h.events).toEqual(['manager lock', 'lock', 'reread', 'update', 'audit'])
    expect(h.select).toHaveBeenCalledWith({ id: transactions.id })
    expect(h.from).toHaveBeenCalledWith(transactions)
    expect(h.forLock).toHaveBeenCalledWith('update')
    expect(h.txFindFirst).toHaveBeenCalledWith({
      where: expect.anything(),
      columns: {
        type: true,
        status: true,
        deletedAt: true,
        expenseScope: true,
        periodMonth: true,
        managerId: true,
        managerSharePercent: true,
        managerSharePercentSource: true,
      },
      with: { receiver: { columns: { role: true } } },
    })
    expect(h.managerLock).toHaveBeenCalledWith('share')
    expect(h.update).toHaveBeenCalledWith(transactions)
    expect(h.set).toHaveBeenCalledWith({ ...after, updatedAt: expect.any(Date) })
    expect(h.insert).toHaveBeenCalledWith(transactionAuditLog)
    expect(h.values).toHaveBeenCalledWith({
      actorId: ADMIN_ID,
      targetId: TX_ID,
      action: 'MANAGER_ATTRIBUTION_CHANGE',
      metadata: {
        managerShare: {
          before: { managerId: null, managerSharePercent: null, managerSharePercentSource: null },
          after,
        },
      },
    })
  })

  it('a manager without a percent: source is null, not ADMIN', async () => {
    const h = setup(juniorSalary)
    const res = await h.service.setAttribution(actor(), TX_ID, {
      managerId: NEW_MANAGER,
      managerSharePercent: null,
    })
    expect(res).toEqual({
      id: TX_ID,
      managerId: NEW_MANAGER,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
  })

  it('clearing a junior salary back to owner-only reads no manager', async () => {
    const h = setup({ ...juniorSalary, managerId: OLD_MANAGER, managerSharePercent: 10 })
    await h.service.setAttribution(actor(), TX_ID, { managerId: null, managerSharePercent: null })
    expect(h.managerLock).not.toHaveBeenCalled()
    expect(h.set).toHaveBeenCalledWith({
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
      updatedAt: expect.any(Date),
    })
  })

  it('under impersonation the audit names the real operator', async () => {
    const h = setup(settlement)
    await h.service.setAttribution(actor({ impersonatorId: IMPERSONATOR_ID }), TX_ID, {
      managerId: NEW_MANAGER,
      managerSharePercent: 40,
    })
    expect(h.values).toHaveBeenCalledWith(expect.objectContaining({ actorId: IMPERSONATOR_ID }))
  })

  it('the same values again: nothing written, nothing audited', async () => {
    const h = setup({
      ...settlement,
      managerId: NEW_MANAGER,
      managerSharePercent: 40,
      managerSharePercentSource: 'ADMIN',
    })
    const res = await h.service.setAttribution(actor(), TX_ID, {
      managerId: NEW_MANAGER,
      managerSharePercent: 40,
    })
    expect(res).toEqual({
      id: TX_ID,
      managerId: NEW_MANAGER,
      managerSharePercent: 40,
      managerSharePercentSource: 'ADMIN',
    })
    expect(h.update).not.toHaveBeenCalled()
    expect(h.insert).not.toHaveBeenCalled()
  })

  // One field differing is a change: each half of the `unchanged` check is load-bearing.
  it.each([
    ['another manager at the same percent', { managerId: OLD_MANAGER, managerSharePercent: 40 }],
    ['the same manager at another percent', { managerId: NEW_MANAGER, managerSharePercent: 41 }],
  ])('%s is written and audited', async (_label, body) => {
    const h = setup({
      ...settlement,
      managerId: NEW_MANAGER,
      managerSharePercent: 40,
      managerSharePercentSource: 'ADMIN',
    })
    await h.service.setAttribution(actor(), TX_ID, body)
    expect(h.set).toHaveBeenCalledWith({
      ...body,
      managerSharePercentSource: 'ADMIN',
      updatedAt: expect.any(Date),
    })
    expect(h.values).toHaveBeenCalledTimes(1)
  })

  it('the same manager and percent from a USER_DEFAULT snapshot is no change: the source stays', async () => {
    const h = setup(settlement)
    const same = { managerId: OLD_MANAGER, managerSharePercent: 50 }
    expect(await h.service.setAttribution(actor(), TX_ID, same)).toEqual({
      id: TX_ID,
      ...same,
      managerSharePercentSource: 'USER_DEFAULT',
    })
    expect(h.update).not.toHaveBeenCalled()
    expect(h.insert).not.toHaveBeenCalled()
  })
})

describe('TransactionManagerAttributionService.setAttribution — refusals', () => {
  it('a missing row -> 404 FINANCE_TRANSACTION_NOT_FOUND, no re-read', async () => {
    const h = setup(undefined)
    await expect(
      h.service.setAttribution(actor(), TX_ID, { managerId: null, managerSharePercent: null }),
    ).rejects.toMatchObject({ status: 404, response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' } })
    expect(h.txFindFirst).not.toHaveBeenCalled()
  })

  it('a deleted row -> 400 FINANCE_TRANSACTION_DELETED_RESTORE_FIRST, nothing written', async () => {
    const h = setup({ ...juniorSalary, deletedAt: new Date('2026-12-03T00:00:00Z') })
    await expect(
      h.service.setAttribution(actor(), TX_ID, { managerId: null, managerSharePercent: null }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST' },
    })
    expect(h.update).not.toHaveBeenCalled()
  })

  it.each([
    ['missing', undefined],
    ['archived', { role: 'MANAGER', archivedAt: new Date('2026-12-01T00:00:00Z') }],
    ['not a MANAGER', { role: 'SENIOR', archivedAt: null }],
  ])('a %s manager -> 400 MANAGER_ASSIGN_NOT_A_MANAGER, nothing written', async (_l, manager) => {
    const h = setup(juniorSalary, manager)
    await expect(
      h.service.setAttribution(actor(), TX_ID, { managerId: NEW_MANAGER, managerSharePercent: 5 }),
    ).rejects.toMatchObject({ status: 400, response: { code: 'MANAGER_ASSIGN_NOT_A_MANAGER' } })
    expect(h.update).not.toHaveBeenCalled()
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('a non-editable row is refused as such, whatever the manager is', async () => {
    const h = setup({ ...juniorSalary, receiver: { role: 'HR' } }, undefined)
    await expect(
      h.service.setAttribution(actor(), TX_ID, { managerId: NEW_MANAGER, managerSharePercent: 5 }),
    ).rejects.toMatchObject(NOT_EDITABLE)
    expect(h.update).not.toHaveBeenCalled()
  })
})

describe('assertAttributionEditable', () => {
  // The thrown error, or undefined when the row is editable.
  const verdict = (row: Record<string, unknown>, managerId: string | null = NEW_MANAGER) => {
    try {
      assertAttributionEditable(row as never, managerId)
      return undefined
    } catch (e) {
      return e
    }
  }

  it('a pending junior SALARY after the cutoff is editable, to a manager or to none', () => {
    expect(verdict(juniorSalary)).toBeUndefined()
    expect(verdict(juniorSalary, null)).toBeUndefined()
  })

  it('a settlement is editable to another manager', () => {
    expect(verdict(settlement)).toBeUndefined()
  })

  it('a settlement cannot lose its manager', () => {
    expect(verdict(settlement, null)).toMatchObject(NOT_EDITABLE)
  })

  it('a salary paid while the window was open says that the row changed', () => {
    expect(verdict({ ...juniorSalary, status: 'PAID' })).toMatchObject({
      status: 400,
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
    // A PAID HR or legacy salary never took a manager, so nothing changed under the ADMIN.
    expect(verdict({ ...juniorSalary, status: 'PAID', receiver: { role: 'HR' } })).toMatchObject(
      NOT_EDITABLE,
    )
    expect(verdict({ ...juniorSalary, status: 'PAID', periodMonth: '2026-11' })).toMatchObject(
      NOT_EDITABLE,
    )
  })

  it.each([
    ['an HR salary', { ...juniorSalary, receiver: { role: 'HR' } }],
    ['a salary with no receiver row', { ...juniorSalary, receiver: null }],
    ['a legacy-month salary', { ...juniorSalary, periodMonth: '2026-11' }],
    ['a GENERAL expense', { ...settlement, expenseScope: 'GENERAL' }],
    ['a PROJECT expense', { ...settlement, expenseScope: 'PROJECT' }],
    ['a legacy expense', { ...settlement, expenseScope: null }],
    ['an income', { ...settlement, type: 'SENIOR_INCOME', expenseScope: null }],
    // Only the type tells these apart from an editable row: a junior receiver on a non-SALARY,
    // and the settlement scope on a non-EXPENSE.
    [
      'a pending non-SALARY row of a junior after the cutoff',
      { ...juniorSalary, type: 'SENIOR_INCOME' },
    ],
    [
      'a non-EXPENSE row carrying the settlement scope',
      {
        ...juniorSalary,
        type: 'SENIOR_INCOME',
        receiver: { role: 'HR' },
        expenseScope: 'MANAGER_SETTLEMENT',
      },
    ],
  ])('%s is refused', (_label, row) => {
    expect(verdict(row)).toMatchObject(NOT_EDITABLE)
  })
})
