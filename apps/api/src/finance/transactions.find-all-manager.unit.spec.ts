/**
 * Manager-role plan PR 7a (AC 4, AC 5): a MANAGER reads the transactions inside his money scope
 * (`managerReadScope`: his money scope, the salaries he may pay, the salaries he paid; after the cutoff),
 * as one SQL filter beside "not deleted"; every row goes through the stripped MANAGER view (owner
 * Q3, PR #1551 item 11). The rows the scope admits are pinned by `manager-money-scope.util.spec.ts`;
 * the HTTP proof on a real DB is `manager-money-read.rbac.integration.spec.ts`.
 */
import { and, eq, isNull, or } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { projects, transactions } from '../database/schema'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { managerReadScope, managerSnapshotScope } from './manager-money-scope.util'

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
  txDate: new Date('2026-08-01T00:00:00.000Z'),
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  updatedAt: new Date('2026-11-01T00:00:00.000Z'),
})

/**
 * `adminUntil`: what the former-partner lookup (`isFormerPartner`) finds for the viewer.
 * `archivedBatchRows`: what the payout scope read (the only join) finds. `liveProjectRows`: what the
 * settle scope read (the only one from `projects`) finds.
 */
function setup(
  rows: unknown[],
  adminUntil: string | null = null,
  archivedBatchRows: unknown[] = [],
  liveProjectRows: unknown[] = [],
) {
  const findMany = vi.fn(async (_args: { where?: unknown }) => rows)
  const batchRead = vi.fn(async () => archivedBatchRows)
  const projectRead = vi.fn(async () => liveProjectRows)
  const select = vi.fn(() => ({
    from: (table: unknown) => ({
      innerJoin: () => ({ where: batchRead }),
      where: () => (table === projects ? projectRead() : { limit: async () => [{ adminUntil }] }),
    }),
  }))
  const db = {
    db: { query: { transactions: { findMany }, users: { findMany: async () => [] } }, select },
  }
  const svc = makeTransactionsService({ db: db as never })
  return { svc, findMany, select, db, batchRead, projectRead }
}

describe('TransactionsService.findAll — MANAGER (PR 7a money scope)', () => {
  it('queries his money scope, non-deleted, even when deleted rows are asked for', async () => {
    const { svc, findMany } = setup([tx('t-income', 'SENIOR_INCOME', 'p-1')])
    const out = await svc.findAll(manager, { projectId: 'p-1', includeDeleted: true })
    expect(out.map((t) => t.id)).toEqual(['t-income'])
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(and(isNull(transactions.deletedAt), managerReadScope('mgr-1', false))),
    )
  })

  // The filter must not answer what the row hides: a salary of another manager's project is listed
  // without its project, so asking for that project finds nothing.
  it('filters by the project he can see, never by the one a salary row hides', async () => {
    const foreign = {
      ...tx('t-foreign', 'SALARY', 'p-foreign'),
      status: 'PENDING',
      managerId: 'mgr-2',
      periodMonth: '2026-12',
      project: { name: 'P', archivedAt: null, managerId: 'mgr-2' },
    }
    const rows = [tx('t-own', 'SENIOR_INCOME', 'p-1'), foreign]
    const ids = async (filters: { projectId?: string }) =>
      (await setup(rows).svc.findAll(manager, filters)).map((t) => t.id)
    expect(await ids({})).toEqual(['t-own', 't-foreign'])
    expect(await ids({ projectId: 'p-1' })).toEqual(['t-own'])
    expect(await ids({ projectId: 'p-foreign' })).toEqual([])
  })

  it('an ADMIN filters by any project, another manager’s included', async () => {
    const rows = [tx('t-1', 'SENIOR_INCOME', 'p-1'), tx('t-2', 'SENIOR_INCOME', 'p-2')]
    const admin = { ...manager, id: 'adm-1', role: 'ADMIN' } as SessionUser
    const out = await setup(rows).svc.findAll(admin, { projectId: 'p-2' })
    expect(out.map((t) => t.id)).toEqual(['t-2'])
  })

  it('a row reaches him stripped: amount and status stay, people, payout, receipt and notes go', async () => {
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
      canAttachReceipt: false,
      payKeepsReceipt: false,
      canConfirmPayout: false,
      canSettlePendingPayout: false,
      adminPeriod: false,
    })
  })

  // #1721: the list tells which pending payouts he may settle, from one read for all of them.
  describe('canSettlePendingPayout', () => {
    const iou = (id: string, projectId: string, over: object = {}) => ({
      ...tx(id, 'SENIOR_PENDING_PAYOUT', projectId),
      status: 'PENDING_PAYMENT',
      managerId: 'mgr-1',
      periodMonth: '2026-12',
      ...over,
    })

    it('one project read answers every pending payout of the list', async () => {
      const rows = ['p-1', 'p-2', 'p-3', 'p-1'].map((p, i) => iou(`t-${i}`, p))
      const live = [{ id: 'p-1' }, { id: 'p-3' }]
      const { svc, projectRead, select } = setup(rows, null, [], live)
      const out = await svc.findAll(manager, {})
      expect(out).toMatchObject(
        [true, false, true, true].map((canSettlePendingPayout) => ({ canSettlePendingPayout })),
      )
      expect(projectRead).toHaveBeenCalledTimes(1)
      // The former-partner lookup and the project read, whatever the number of rows.
      expect(select).toHaveBeenCalledTimes(2)
    })

    it('a list without a pending payout reads no project', async () => {
      const { svc, projectRead } = setup([iou('t-1', 'p-1', { status: 'PAID' })])
      const out = await svc.findAll(manager, {})
      expect(out).toMatchObject([{ canSettlePendingPayout: false }])
      expect(projectRead).not.toHaveBeenCalled()
    })

    it('an ADMIN list has no such field and reads no project', async () => {
      const { svc, projectRead } = setup([iou('t-1', 'p-1')])
      const [row] = await svc.findAll({ ...manager, role: 'ADMIN' } as SessionUser, {})
      expect(row).not.toHaveProperty('canSettlePendingPayout')
      expect(projectRead).not.toHaveBeenCalled()
    })
  })

  // QA-LOW-5 (#1721): the list tells which payouts he may confirm, from one read for all of them.
  describe('canConfirmPayout', () => {
    const payout = (id: string, over: object = {}) => ({
      ...tx(id, 'PAYOUT', 'p-1'),
      status: 'PENDING_PAYMENT',
      managerId: 'mgr-1',
      periodMonth: '2026-12',
      payoutRequestId: `req-${id}`,
      ...over,
    })

    it('one batch read answers every payout of the list', async () => {
      const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => payout(id))
      const archived = [{ id: 'income', payoutRequestId: 'req-b' }]
      const { svc, batchRead, select } = setup(rows, null, archived)
      const out = await svc.findAll(manager, {})
      expect(out).toMatchObject(
        [true, false, true, true, true].map((canConfirmPayout) => ({ canConfirmPayout })),
      )
      expect(batchRead).toHaveBeenCalledTimes(1)
      // The former-partner lookup and the batch read, whatever the number of payouts.
      expect(select).toHaveBeenCalledTimes(2)
    })

    it('a list without a payout he may confirm reads no batch', async () => {
      const rows = [tx('t-1', 'SENIOR_INCOME', 'p-1'), payout('a', { status: 'PAID' })]
      const { svc, batchRead } = setup(rows)
      const out = await svc.findAll(manager, {})
      expect(out).toMatchObject([{ canConfirmPayout: false }, { canConfirmPayout: false }])
      expect(batchRead).not.toHaveBeenCalled()
    })

    it('an ADMIN list has no such field and reads no batch', async () => {
      const { svc, batchRead } = setup([payout('a')])
      const [row] = await svc.findAll({ ...manager, role: 'ADMIN' } as SessionUser, {})
      expect(row).not.toHaveProperty('canConfirmPayout')
      expect(batchRead).not.toHaveBeenCalled()
    })
  })

  it('a seniorId filter does not narrow his rows by the hidden counterparty (item 12)', async () => {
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

  // #1667: a query uuid may arrive upper case; the stored ids are lower case.
  it('projectId and seniorId match in any letter case', async () => {
    const rows = [
      { ...tx('t-a', 'SENIOR_INCOME', 'p-1'), senderId: 'sen-a' },
      { ...tx('t-b', 'SENIOR_INCOME', 'p-2'), receiverId: 'sen-b' },
    ]
    const admin = { ...manager, role: 'ADMIN' } as SessionUser
    const ids = async (user: SessionUser, filters: { projectId?: string; seniorId?: string }) =>
      (await setup(rows).svc.findAll(user, filters)).map((t) => t.id)
    expect(await ids(admin, { projectId: 'P-1' })).toEqual(['t-a'])
    expect(await ids(manager, { projectId: 'P-2' })).toEqual(['t-b'])
    expect(await ids(admin, { seniorId: 'SEN-A' })).toEqual(['t-a'])
    expect(await ids(admin, { seniorId: 'SEN-B' })).toEqual(['t-b'])
  })

  it('a SENIOR (not a MANAGER) still gets the unstripped row of his own', async () => {
    const row = { ...tx('t-s', 'SENIOR_INCOME', 'p-1'), receiverId: 'mgr-1', notes: 'mine' }
    const { svc } = setup([row])
    const [dto] = await svc.findAll({ ...manager, role: 'SENIOR' } as SessionUser)
    expect(dto?.notes).toBe('mine')
  })

  // `UsersController.getUserTransactions`: the server-set party filter narrows a viewer's rows.
  it('a partyUserId filter keeps only the rows that user sends or receives', async () => {
    const rows = [
      { ...tx('t-a', 'SALARY', 'p-1'), receiverId: 'jun-a' },
      { ...tx('t-b', 'SALARY', 'p-1'), receiverId: 'jun-b' },
      { ...tx('t-c', 'PAYOUT', 'p-1'), senderId: 'jun-a' },
    ]
    const admin = { ...manager, role: 'ADMIN' } as SessionUser
    expect(
      (await setup(rows).svc.findAll(admin, { partyUserId: 'jun-a' })).map((t) => t.id),
    ).toEqual(['t-a', 't-c'])
    const own = rows.map((r) => ({
      ...r,
      receiverId: r.receiverId === 'jun-a' ? 'mgr-1' : r.receiverId,
      senderId: r.senderId === 'jun-a' ? 'mgr-1' : r.senderId,
    }))
    expect(
      (await setup(own).svc.findAll(manager, { partyUserId: 'mgr-1' })).map((t) => t.id),
    ).toEqual(['t-a', 't-c'])
  })

  it('only the ADMIN list says which incomes share one transfer (#1721)', async () => {
    const receiptExternalUrl = `0x${'a'.repeat(64)}`
    const rows = [
      {
        ...tx('t-a', 'SENIOR_INCOME', 'p-1'),
        receiverId: 'sen-1',
        fundingSource: null,
        receiptExternalUrl,
      },
      {
        ...tx('t-b', 'SENIOR_INCOME', 'p-1'),
        receiverId: 'sen-1',
        fundingSource: null,
        receiptExternalUrl,
      },
      { ...tx('t-c', 'SENIOR_INCOME', 'p-1'), receiverId: 'sen-1' },
    ]
    const as = (role: string, id: string) => ({ ...manager, id, role }) as SessionUser
    const admin = await setup(rows).svc.findAll(as('ADMIN', 'adm-1'))
    expect(admin).toMatchObject(
      [true, true, false].map((isTransferShared) => ({ isTransferShared })),
    )
    for (const viewer of [manager, as('SENIOR', 'sen-1')]) {
      const seen = await setup(rows).svc.findAll(viewer)
      expect(seen).toHaveLength(3)
      for (const t of seen) expect(t).not.toHaveProperty('isTransferShared')
    }
  })

  it('a MANAGER partyUserId filter on himself keeps the whole money scope in SQL', async () => {
    const { svc, findMany } = setup([])
    await svc.findAll(manager, { partyUserId: 'mgr-1' })
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(and(isNull(transactions.deletedAt), managerReadScope('mgr-1', false))),
    )
  })

  // PR #1640 fix round 3: a route uuid may arrive upper case; the session and stored ids are lower.
  it('a MANAGER partyUserId filter on himself in upper case is still himself (whole scope, his rows)', async () => {
    const rows = [
      { ...tx('t-a', 'SALARY', 'p-1'), receiverId: 'mgr-1' },
      { ...tx('t-b', 'SALARY', 'p-1'), receiverId: 'jun-b' },
    ]
    const { svc, findMany } = setup(rows)
    const out = await svc.findAll(manager, { partyUserId: 'MGR-1' })
    expect(out.map((t) => t.id)).toEqual(['t-a'])
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(and(isNull(transactions.deletedAt), managerReadScope('mgr-1', false))),
    )
  })

  it('a MANAGER partyUserId filter on another user in upper case binds the lower-case id', async () => {
    const { svc, findMany } = setup([{ ...tx('t-a', 'SALARY', 'p-1'), receiverId: 'jun-a' }])
    const out = await svc.findAll(manager, { partyUserId: 'JUN-A' })
    expect(out.map((t) => t.id)).toEqual(['t-a'])
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(
        and(
          isNull(transactions.deletedAt),
          managerSnapshotScope('mgr-1'),
          or(eq(transactions.senderId, 'jun-a'), eq(transactions.receiverId, 'jun-a')),
        ),
      ),
    )
  })

  // Owner decision A2 (2026-12-06): another user's rows are those of his snapshot only, never his
  // own party cash, and the party clause sits in SQL beside the scope (no widening in Node).
  it('a MANAGER partyUserId filter on another user: that user`s rows inside his snapshot scope, stripped', async () => {
    const rows = [
      { ...tx('t-a', 'SALARY', 'p-1'), receiverId: 'jun-a' },
      { ...tx('t-b', 'SALARY', 'p-1'), receiverId: 'jun-b' },
      { ...tx('t-c', 'PAYOUT', 'p-1'), senderId: 'jun-a' },
    ]
    const { svc, findMany } = setup(rows)
    const out = await svc.findAll(manager, { partyUserId: 'jun-a' })
    expect(out.map((t) => t.id)).toEqual(['t-a', 't-c'])
    expect(out.every((t) => t.senderId === null && t.receiverId === null)).toBe(true)
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(
        and(
          isNull(transactions.deletedAt),
          managerSnapshotScope('mgr-1'),
          or(eq(transactions.senderId, 'jun-a'), eq(transactions.receiverId, 'jun-a')),
        ),
      ),
    )
  })

  it('no client filter widens his view of another user (type, project, seniorId, deleted)', async () => {
    const { svc, findMany } = setup([])
    await svc.findAll(manager, {
      partyUserId: 'jun-a',
      seniorId: 'someone',
      includeDeleted: true,
      type: 'SALARY',
    })
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(
        and(
          isNull(transactions.deletedAt),
          managerSnapshotScope('mgr-1'),
          or(eq(transactions.senderId, 'jun-a'), eq(transactions.receiverId, 'jun-a')),
        ),
      ),
    )
  })

  it('other roles never get the manager money scope', async () => {
    for (const role of ['ADMIN', 'HR', 'SENIOR']) {
      const { svc, findMany, select } = setup([])
      await svc.findAll({ ...manager, role } as SessionUser)
      const { sql, params } = compileWhere(findMany.mock.calls[0]?.[0].where)
      expect(sql).toContain('"transactions"."deleted_at" is null')
      expect(sql).not.toContain('payment_type')
      expect(params).toEqual(role === 'ADMIN' ? [] : [manager.id, manager.id])
      expect(select).not.toHaveBeenCalled()
    }
  })
})

// Former partner history (design 2026-12-12 §5.1): a MANAGER with `admin_until` also lists every row
// up to the cutoff, with its parties, notes, hash and receipt (an allowlist) and `adminPeriod: true`.
describe('TransactionsService.findAll — former partner (MANAGER with admin_until)', () => {
  const adminEra = {
    ...tx('t-old', 'ADMIN_TRANSFER', 'p-1'),
    periodMonth: '2026-11',
    senderId: 'adm-1',
    receiverId: 'mgr-1',
    sender: { displayName: 'Admin', role: 'ADMIN' },
    receiver: { displayName: 'Partner', role: 'ADMIN' },
    notes: 'handover',
    createdBy: 'adm-1',
    validatedBy: 'adm-1',
    txFromAddress: '0xfrom',
    deletedAt: null,
  }
  const current = { ...adminEra, id: 't-new', periodMonth: '2026-12' }

  it('queries his read scope (the cutoff rows included), non-deleted', async () => {
    const { svc, findMany, select } = setup([], '2026-11-30')
    await svc.findAll(manager)
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(and(isNull(transactions.deletedAt), managerReadScope('mgr-1', true))),
    )
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('a row up to the cutoff shows its parties and notes, read-only; a later row stays stripped', async () => {
    const { svc } = setup([adminEra, current], '2026-11-30')
    const [old, now] = await svc.findAll(manager)
    expect(old).toMatchObject({
      id: 't-old',
      adminPeriod: true,
      senderName: 'Admin',
      receiverName: 'Partner',
      notes: 'handover',
      canAttachReceipt: false,
      payKeepsReceipt: false,
      // fix round 1 (F1): the list maps through the same allowlist; audit data stays null
      createdBy: null,
      validatedBy: null,
      txFromAddress: null,
      payoutRequest: null,
    })
    expect(now).toMatchObject({ id: 't-new', adminPeriod: false, notes: null, senderId: null })
  })

  it('a manager without admin_until keeps his own read scope (no history) and the stripped view', async () => {
    const { svc, findMany } = setup([adminEra], null)
    const [dto] = await svc.findAll(manager)
    expect(dto).toMatchObject({ adminPeriod: false, notes: null })
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(and(isNull(transactions.deletedAt), managerReadScope('mgr-1', false))),
    )
  })

  it('another user`s rows stay his snapshot scope only (no lookup, no cutoff rows)', async () => {
    const { svc, findMany, select } = setup([], '2026-11-30')
    await svc.findAll(manager, { partyUserId: 'jun-a' })
    expect(compileWhere(findMany.mock.calls[0]?.[0].where)).toEqual(
      compileWhere(
        and(
          isNull(transactions.deletedAt),
          managerSnapshotScope('mgr-1'),
          or(eq(transactions.senderId, 'jun-a'), eq(transactions.receiverId, 'jun-a')),
        ),
      ),
    )
    expect(select).not.toHaveBeenCalled()
  })
})
