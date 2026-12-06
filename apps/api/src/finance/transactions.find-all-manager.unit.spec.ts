/**
 * Owner Q3 (2026-11-30, PR #1551 round 1): a MANAGER reads the transactions of his own projects
 * (the project finance tab). The project set and the type allowlist (project income only) are SQL
 * filters, deleted rows stay out, and every row goes through the stripped MANAGER view (item 11). The HTTP proof on
 * a real DB is `projects.manager-scope.rbac.integration.spec.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { getManagerProjectIds } from '../common/manager-scope'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'

vi.mock('../common/manager-scope', () => ({ getManagerProjectIds: vi.fn() }))

const manager = {
  id: 'mgr-1',
  role: 'MANAGER',
  displayName: 'Mgr',
  email: 'mgr@test.com',
  avatarUrl: null,
  seniorSharePercent: 0,
} as unknown as SessionUser

const tx = (id: string, type: string, projectId: string) => ({
  id,
  type,
  status: 'VALIDATED',
  amount: '10',
  currency: 'USD',
  projectId,
  senderId: null,
  receiverId: null,
  sender: null,
  receiver: null,
  project: { name: 'P' },
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-11-01T00:00:00.000Z'),
})

function setup(rows: unknown[]) {
  const findMany = vi.fn(async (_args: { where?: unknown }) => rows)
  const db = { db: { query: { transactions: { findMany }, users: { findMany: async () => [] } } } }
  const svc = makeTransactionsService({ db: db as never })
  return { svc, findMany, db }
}

describe('TransactionsService.findAll — MANAGER (owner Q3)', () => {
  beforeEach(() => vi.mocked(getManagerProjectIds).mockReset())

  it('queries his projects, income types only, non-deleted', async () => {
    vi.mocked(getManagerProjectIds).mockResolvedValue(['p-1', 'p-2'])
    const { svc, findMany, db } = setup([tx('t-income', 'SENIOR_INCOME', 'p-1')])
    const out = await svc.findAll(manager, { projectId: 'p-1', includeDeleted: true })
    expect(out.map((t) => t.id)).toEqual(['t-income'])
    expect(vi.mocked(getManagerProjectIds)).toHaveBeenCalledWith(db, 'mgr-1')
    const where = compileWhere(findMany.mock.calls[0]?.[0].where)
    expect(where.sql).toBe(
      '("transactions"."deleted_at" is null and "transactions"."project_id" in ($1, $2) and "transactions"."type" in ($3, $4))',
    )
    expect(where.params).toEqual(['p-1', 'p-2', 'SENIOR_INCOME', 'DROP_INCOME'])
  })

  it('a row reaches him stripped: amount and status stay, people, payout, receipt and notes go', async () => {
    vi.mocked(getManagerProjectIds).mockResolvedValue(['p-1'])
    const row = {
      ...tx('t-1', 'SENIOR_INCOME', 'p-1'),
      senderId: '00000000-0000-4000-8000-000000000001',
      senderLabel: 'Client Ltd',
      sender: { displayName: 'Sen', role: 'SENIOR' },
      receiverId: '00000000-0000-4000-8000-000000000002',
      receiverLabel: 'Someone',
      receiver: { displayName: 'Rec', role: 'SENIOR' },
      settledAmount: '9',
      settledCurrency: 'USD',
      payoutRequestId: '00000000-0000-4000-8000-000000000003',
      payoutRequest: {
        seniorId: 's',
        incomeAmount: '10',
        payableAmount: '7',
        seniorSharePercent: 30,
      },
      seniorSharePercent: 30,
      seniorSharePercentSource: 'PROJECT',
      receiptDocumentId: '00000000-0000-4000-8000-000000000004',
      receiptExternalUrl: 'https://r.example/x',
      txHash: '0xabc',
      txFromAddress: '0xdef',
      validatedBy: '00000000-0000-4000-8000-000000000005',
      rejectionReason: 'r',
      notes: 'private',
      recipientId: '00000000-0000-4000-8000-000000000006',
      createdBy: '00000000-0000-4000-8000-000000000007',
      originalAmount: '9',
      originalCurrency: 'EUR',
      exchangeRate: '1.1',
      salaryMonth: '2026-10',
      txDate: new Date('2026-10-15T00:00:00.000Z'),
      validatedAt: new Date('2026-10-16T00:00:00.000Z'),
      dropCascadeOrigin: true,
      fundingSource: null,
      deletedAt: null,
      deletedBy: '00000000-0000-4000-8000-000000000008',
      deletionReason: 'r2',
      expenseCategory: 'TAX',
      expenseScope: 'GENERAL',
      salaryOverrideConflict: true,
    }
    const { svc } = setup([row])
    const [dto] = await svc.findAll(manager)
    // Exact shape: a key added to mapTx later fails here until it is classified (allowlist).
    expect(dto).toEqual({
      id: 't-1',
      type: 'SENIOR_INCOME',
      status: 'VALIDATED',
      amount: '10',
      currency: 'USD',
      originalAmount: '9',
      originalCurrency: 'EUR',
      exchangeRate: '1.1',
      projectId: 'p-1',
      projectName: 'P',
      salaryMonth: '2026-10',
      txDate: '2026-10-15T00:00:00.000Z',
      validatedAt: '2026-10-16T00:00:00.000Z',
      isDateLocked: false,
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
      settledAmount: null,
      settledCurrency: null,
      senderId: null,
      senderLabel: null,
      senderName: null,
      receiverId: null,
      receiverLabel: null,
      receiverName: null,
      payoutRequestId: null,
      dropCascadeOrigin: null,
      payoutRequest: null,
      seniorSharePercent: null,
      seniorSharePercentSource: null,
      receiptDocumentId: null,
      receiptExternalUrl: null,
      txHash: null,
      txFromAddress: null,
      validatedBy: null,
      rejectionReason: null,
      notes: null,
      recipientId: null,
      createdBy: null,
      deletedAt: null,
      deletedBy: null,
      deletionReason: null,
      expenseCategory: null,
      expenseScope: null,
      salaryOverrideConflict: null,
    })
  })

  it('a seniorId filter does not narrow his rows by the hidden counterparty (item 12)', async () => {
    vi.mocked(getManagerProjectIds).mockResolvedValue(['p-1'])
    const rows = [
      { ...tx('t-a', 'SENIOR_INCOME', 'p-1'), senderId: 'sen-a' },
      { ...tx('t-b', 'SENIOR_INCOME', 'p-1'), senderId: 'sen-b' },
    ]
    const { svc } = setup(rows)
    for (const seniorId of ['sen-a', 'sen-b', 'nobody']) {
      expect((await svc.findAll(manager, { seniorId })).map((t) => t.id)).toEqual(['t-a', 't-b'])
    }
  })

  it('a seniorId filter still narrows an ADMIN list', async () => {
    const rows = [
      { ...tx('t-a', 'SENIOR_INCOME', 'p-1'), senderId: 'sen-a' },
      { ...tx('t-b', 'SENIOR_INCOME', 'p-1'), senderId: 'sen-b' },
    ]
    const { svc } = setup(rows)
    const admin = { ...manager, role: 'ADMIN' } as SessionUser
    expect((await svc.findAll(admin, { seniorId: 'sen-a' })).map((t) => t.id)).toEqual(['t-a'])
  })

  it('a SENIOR (not a MANAGER) still gets the unstripped row of his own', async () => {
    const row = { ...tx('t-s', 'SENIOR_INCOME', 'p-1'), receiverId: 'mgr-1', notes: 'mine' }
    const { svc } = setup([row])
    const [dto] = await svc.findAll({ ...manager, role: 'SENIOR' } as SessionUser)
    expect(dto?.notes).toBe('mine')
  })

  it('no project of his: [] without a transactions query', async () => {
    vi.mocked(getManagerProjectIds).mockResolvedValue([])
    const { svc, findMany } = setup([tx('t-1', 'SENIOR_INCOME', 'p-x')])
    expect(await svc.findAll(manager)).toEqual([])
    expect(findMany).not.toHaveBeenCalled()
  })

  it('other roles never read the manager project set', async () => {
    const { svc } = setup([])
    await svc.findAll({ ...manager, role: 'ADMIN' } as SessionUser)
    await svc.findAll({ ...manager, role: 'HR' } as SessionUser)
    expect(vi.mocked(getManagerProjectIds)).not.toHaveBeenCalled()
  })
})
