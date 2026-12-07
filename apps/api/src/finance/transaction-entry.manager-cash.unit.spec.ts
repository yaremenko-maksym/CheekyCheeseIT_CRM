/**
 * Manager-role plan PR 7b (AC 4, 6, 7) at the TransactionEntryService seam: a MANAGER books a
 * PROJECT expense of his own snapshot on a live project, and a SALARY row of a junior whose
 * snapshot for that month names him. Everything else on these paths stays ADMIN only. The real-DB
 * proof is `manager-cash-expense.rbac.integration.spec.ts` and
 * `manager-cash-salary.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { TransactionEntryService } from './transaction-entry.service'

const expenseAttributionMock = vi.hoisted(() => vi.fn())
const salaryAttributionMock = vi.hoisted(() => vi.fn())
vi.mock('./expense-attribution.util', () => ({ resolveExpenseAttribution: expenseAttributionMock }))
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: salaryAttributionMock,
}))

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
}
const MANAGER: SessionUser = { ...ADMIN, id: 'manager-1', role: 'MANAGER' }
const RECEIPT = { receiptExternalUrl: 'https://drive.google.com/file/x' }
const kyivMonth = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' }).slice(0, 7)

const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }
const ADMIN_ONLY = { response: { code: 'FINANCE_MANAGER_CASH_ADMIN_ONLY' }, status: 403 }

function make(opts: { project?: unknown; user?: unknown } = {}) {
  const inserted: Record<string, unknown>[] = []
  const insertChain = (row: Record<string, unknown>) => {
    inserted.push(row)
    const returning = async () => [{ id: 'tx-1', ...row }]
    return { returning, onConflictDoNothing: () => ({ returning }) }
  }
  const projectsFindFirst = vi.fn(async () =>
    'project' in opts ? opts.project : { archivedAt: null },
  )
  const dbtx = {
    insert: () => ({ values: insertChain }),
    query: { projects: { findFirst: projectsFindFirst } },
  }
  const db = {
    db: {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx)),
      query: {
        transactions: { findFirst: vi.fn(async () => undefined) },
        users: {
          findFirst: vi.fn(async () =>
            'user' in opts
              ? opts.user
              : { id: 'junior-1', role: 'JUNIOR', archivedAt: null, monthlySalaryCurrency: 'USD' },
          ),
        },
      },
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new TransactionEntryService(db as never, lifecycle as never)
  // Only the SALARY / EXPENSE rows; the salary month marker is the other insert.
  const rows = () => inserted.filter((r) => r['type'] !== undefined)
  return { svc, rows, projectsFindFirst, lifecycle }
}

const projectAttribution = (managerId: string | null) => ({
  expenseScope: 'PROJECT',
  projectId: 'p-1',
  managerId,
  managerSharePercent: managerId ? 50 : null,
  managerSharePercentSource: managerId ? 'USER_DEFAULT' : null,
})

beforeEach(() => {
  expenseAttributionMock.mockReset()
  salaryAttributionMock.mockReset()
})

describe('TransactionEntryService.createExpense — MANAGER (PR 7b)', () => {
  const expense = { amount: 50, currency: 'USD', category: 'Hosting', ...RECEIPT }
  const project = { ...expense, expenseScope: 'PROJECT' as const, projectId: 'p-1' }

  it('books a PROJECT expense of his own snapshot on a live project, paid by himself', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(projectAttribution(MANAGER.id))
    await expect(h.svc.createExpense(project, MANAGER)).resolves.toEqual({ id: 'tx-1' })
    expect(h.projectsFindFirst).toHaveBeenCalledTimes(1)
    expect(h.rows()).toHaveLength(1)
    expect(h.rows()[0]).toMatchObject({
      type: 'EXPENSE',
      senderId: MANAGER.id,
      managerId: MANAGER.id,
      periodMonth: kyivMonth,
      fundingSource: null,
    })
  })

  it.each([
    ['no scope (GENERAL by default)', { ...expense }],
    ['a GENERAL scope', { ...expense, expenseScope: 'GENERAL' as const }],
    [
      'a MANAGER_SETTLEMENT scope',
      { ...expense, expenseScope: 'MANAGER_SETTLEMENT' as const, managerId: MANAGER.id },
    ],
    ['company funding on a PROJECT', { ...project, fundingSource: 'COMPANY_ACCOUNT' as const }],
  ])('refuses %s before any read (ADMIN only)', async (_label, data) => {
    const h = make()
    await expect(h.svc.createExpense(data, MANAGER)).rejects.toMatchObject(ADMIN_ONLY)
    expect(expenseAttributionMock).not.toHaveBeenCalled()
    expect(h.rows()).toHaveLength(0)
  })

  it.each([
    ['another manager', projectAttribution('manager-2'), { archivedAt: null }],
    ['no manager on the project', projectAttribution(null), { archivedAt: null }],
    ['an archived project', projectAttribution(MANAGER.id), { archivedAt: new Date() }],
  ])('refuses a PROJECT expense of %s and writes nothing', async (_label, attribution, row) => {
    const h = make({ project: row })
    expenseAttributionMock.mockResolvedValue(attribution)
    await expect(h.svc.createExpense(project, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.rows()).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('refuses an unknown project with the scope 403, before resolving the attribution', async () => {
    const h = make({ project: undefined })
    await expect(h.svc.createExpense(project, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.projectsFindFirst).toHaveBeenCalledTimes(1)
    expect(expenseAttributionMock).not.toHaveBeenCalled()
    expect(h.rows()).toHaveLength(0)
  })

  it('never reads the project for ADMIN, whoever the snapshot names', async () => {
    const h = make({ project: undefined })
    expenseAttributionMock.mockResolvedValue(projectAttribution('manager-2'))
    await h.svc.createExpense(project, ADMIN)
    expect(h.projectsFindFirst).not.toHaveBeenCalled()
    expect(h.rows()).toHaveLength(1)
  })
})

describe('TransactionEntryService.createSalary — MANAGER (PR 7b)', () => {
  const salary = {
    receiverId: 'junior-1',
    amount: 900,
    currency: 'USD',
    salaryMonth: '2026-12',
    idempotencyKey: 'key-1',
  }

  it('records the salary of a junior whose snapshot for that month names him', async () => {
    const h = make()
    salaryAttributionMock.mockResolvedValue({ managerId: MANAGER.id })
    await expect(h.svc.createSalary(salary, MANAGER)).resolves.toEqual({ id: 'tx-1' })
    expect(h.rows()).toHaveLength(1)
    expect(h.rows()[0]).toMatchObject({
      type: 'SALARY',
      receiverId: 'junior-1',
      managerId: MANAGER.id,
      createdBy: MANAGER.id,
    })
  })

  it.each([
    ['another manager', { ...salary }, 'manager-2'],
    ['no manager', { ...salary }, null],
    ['a legacy month', { ...salary, salaryMonth: '2026-11' }, MANAGER.id],
  ])('refuses the salary of a junior of %s and writes no row', async (_label, data, managerId) => {
    const h = make()
    salaryAttributionMock.mockResolvedValue({ managerId })
    await expect(h.svc.createSalary(data, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.rows()).toHaveLength(0)
  })

  it.each([
    ['an unknown receiver', undefined],
    ['an ADMIN receiver', { id: 'admin-2', role: 'ADMIN', archivedAt: null }],
    ['an archived junior', { id: 'junior-1', role: 'JUNIOR', archivedAt: new Date() }],
  ])('answers %s outside his scope with the scope 403 first', async (_label, user) => {
    const h = make({ user })
    salaryAttributionMock.mockResolvedValue({ managerId: null })
    await expect(h.svc.createSalary(salary, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.rows()).toHaveLength(0)
  })

  it('keeps the not-found answer for an ADMIN', async () => {
    const h = make({ user: undefined })
    await expect(h.svc.createSalary(salary, ADMIN)).rejects.toMatchObject({
      response: { code: 'USER_NOT_FOUND' },
      status: 404,
    })
    expect(salaryAttributionMock).not.toHaveBeenCalled()
  })
})
