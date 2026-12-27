/**
 * Manager-role plan PR 5a (AC 3, AC 4) at the AdminEditService seam: an ADMIN edit that moves an
 * income across the 2026-11 cutoff re-snapshots the manager share from its project as it is now
 * and journals old and new; every other edit leaves the stored snapshot alone. The rule itself is
 * pinned by `manager-share-resnapshot.util.spec.ts`; this file pins the wiring (the UPDATE patch,
 * the journal metadata, and that nothing is read when nothing moves).
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { pendingObligations, transactions } from '../database/schema'
import { AdminEditService } from './admin-edit.service'
import { migrateSalaryMonthMarker } from './admin-edit-salary-month.helper'

vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: vi.fn(async () => ({ reclaimedAfterRelease: false })),
}))
const juniorAttributionMock = vi.hoisted(() => vi.fn())
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: juniorAttributionMock,
}))
// The salary-month marker move has its own specs; this file pins only the manager snapshot.
vi.mock('./admin-edit-salary-month.helper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./admin-edit-salary-month.helper')>()),
  migrateSalaryMonthMarker: vi.fn(async () => undefined),
}))
vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: vi.fn(async () => undefined),
}))
// Manager-role plan PR 7a (AC 6): the income's IOU cascade has its own spec
// (`income-cash-resnapshot.util.spec.ts`); this file pins only where the edit calls it.
const cashLockMock = vi.hoisted(() =>
  vi.fn(async (): Promise<{ ids: string[]; moneyMoved: boolean } | null> => ({
    ids: [],
    moneyMoved: false,
  })),
)
const cashWriteMock = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('./income-cash-resnapshot.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./income-cash-resnapshot.util')>()),
  lockIncomeCashRowsForResnapshot: cashLockMock,
  resnapshotIncomeCashRows: cashWriteMock,
}))

const ADMIN: SessionUser = {
  id: 'admin-caller',
  role: 'ADMIN',
  displayName: 'Admin Caller',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}
const TX_ID = 'tx-1'
const PROJECT_ID = 'e0000000-0000-4000-8000-000000000001'
const OLD_MANAGER = 'e0000000-0000-4000-8000-000000000002'
const NEW_MANAGER = 'e0000000-0000-4000-8000-000000000003'

const STORED = {
  managerId: OLD_MANAGER,
  managerSharePercent: 30,
  managerSharePercentSource: 'PROJECT',
}
const CURRENT = {
  managerId: NEW_MANAGER,
  managerSharePercent: 40,
  managerSharePercentSource: 'PROJECT',
}

function makeCtx(row: Record<string, unknown>, locked?: Record<string, unknown>) {
  const tx = {
    id: TX_ID,
    type: 'ADMIN_INCOME',
    status: 'PAID',
    amount: '100.000000',
    currency: 'USDT',
    receiverLabel: null,
    receiverId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    salaryMonth: null,
    salaryOrigin: null,
    settledAmount: null,
    deletedAt: null,
    payoutRequestId: null,
    projectId: PROJECT_ID,
    ...STORED,
    txDate: new Date('2026-11-25T00:00:00.000Z'),
    createdAt: new Date('2026-11-25T08:00:00.000Z'),
    ...row,
  }
  const updates: Record<string, unknown>[] = []
  const updateWheres: unknown[] = []
  const inserts: Record<string, unknown>[] = []
  // The write order inside the edit transaction: which table each UPDATE hits, and the row lock.
  const ops: string[] = []
  const lockModes: string[] = []
  // CR-L-1 / SR-L-1: the row as it is under the row lock (default: as read).
  const lockedRow = { ...tx, ...locked }
  const projectsFindFirst = vi.fn(async () => ({
    id: PROJECT_ID,
    managerId: NEW_MANAGER,
    managerSharePercentOverride: 40,
    seniorId: null,
    dropId: null,
  }))
  const dbtx = {
    // CR-L-2 / SR-L-1 (#1578): the re-snapshot reads the project and the manager on the edit's
    // own transaction; the base connection below has no such tables to read.
    query: {
      projects: { findFirst: projectsFindFirst },
      users: {
        findFirst: vi.fn(async () => ({
          managerSharePercent: 15,
          archivedAt: null,
          role: 'MANAGER',
        })),
      },
      teamMembers: { findMany: vi.fn(async () => []) },
    },
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          for: (mode: string) => {
            lockModes.push(mode)
            ops.push('lock')
            return { limit: async () => [lockedRow] }
          },
        }),
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => {
          updateWheres.push(where)
          ops.push(
            table === transactions
              ? 'update:transactions'
              : table === pendingObligations
                ? 'update:pending_obligations'
                : 'update:other',
          )
          updates.push(set)
          const rows = [{ id: TX_ID, currency: 'USDT' }]
          return Object.assign(Promise.resolve(rows), { returning: () => Promise.resolve(rows) })
        },
      }),
    })),
    insert: vi.fn(() => ({
      values: (values: Record<string, unknown>) => {
        inserts.push(values)
        return Promise.resolve([{ id: 'x' }])
      },
    })),
  }
  const db = {
    db: {
      query: {
        transactions: { findFirst: vi.fn(async () => tx) },
      },
      transaction: vi.fn(async (cb: (t: typeof dbtx) => Promise<unknown>) => cb(dbtx)),
      insert: dbtx.insert,
    },
  }
  const onChainClaim = {
    resolveReceiptHashTransition: vi.fn(async () => ({
      txHashPatch: {},
      claimHash: null,
      staleClaim: false,
    })),
    consumedRefusal: vi.fn(async () => new Error('refused')),
    recordReclaimAfterRelease: vi.fn(async (_tx: unknown, record: unknown) => record),
    logReclaimAfterRelease: vi.fn(),
    recordReceiptClaimDivergence: vi.fn(async () => undefined),
  }
  const invoices = {
    voidAndReissueInvoiceForAmountEdit: vi.fn(async () => 'NOT_NEEDED'),
    reissueSalaryInvoiceIfVoided: vi.fn(async () => 'NOT_NEEDED'),
    canRepairSalaryInvoice: vi.fn(async () => false),
  }
  const svc = new AdminEditService(
    db as never,
    onChainClaim as never,
    {} as never,
    invoices as never,
  )
  const journal = () =>
    inserts
      .filter((v) => v.action === 'AMOUNT_OR_RECEIVER_CHANGE')
      .map((v) => v.metadata as Record<string, unknown>)
  return {
    svc,
    updates,
    updateWheres,
    journal,
    projectsFindFirst,
    ops,
    lockModes,
    inserts,
    invoices,
  }
}

describe('AdminEditService.adminUpdateTransaction — manager share snapshot (PR 5a)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    { type: 'ADMIN_INCOME', status: 'PAID' },
    { type: 'SENIOR_INCOME', status: 'PENDING' },
    { type: 'DROP_INCOME', status: 'PENDING' },
  ])('a $type moved across the cutoff is re-snapshotted and journalled', async (row) => {
    const ctx = makeCtx(row)
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02' }, ADMIN)
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-12', ...CURRENT })
    const [metadata] = ctx.journal()
    expect(metadata!.managerShare).toEqual({ before: STORED, after: CURRENT })
    expect(ctx.projectsFindFirst).toHaveBeenCalledTimes(1)
  })

  it('a date edit on one side of the cutoff keeps the stored snapshot and reads no project', async () => {
    const ctx = makeCtx({ txDate: new Date('2026-12-02T00:00:00.000Z') })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-03' }, ADMIN)
    const set = ctx.updates[0]!
    expect(set).not.toHaveProperty('managerId')
    expect(set).not.toHaveProperty('managerSharePercent')
    expect(set).not.toHaveProperty('managerSharePercentSource')
    expect(ctx.journal()[0]).not.toHaveProperty('managerShare')
    expect(ctx.projectsFindFirst).not.toHaveBeenCalled()
    expect(ctx.lockModes).toEqual(['update'])
  })

  // CR-L-1 / SR-L-1 / SO1-6 (PR #1598 round 1): the re-snapshot overwrites the row's attribution,
  // so it reads the attribution it replaces under the row lock, never from the pre-transaction
  // read. A concurrent ADMIN row edit that committed in between is the audit `before`.
  it('a cutoff move locks the row and journals the attribution read under the lock', async () => {
    const ADMIN_SET = {
      managerId: 'e0000000-0000-4000-8000-000000000009',
      managerSharePercent: 12,
      managerSharePercentSource: 'ADMIN',
    }
    const ctx = makeCtx({ type: 'SENIOR_INCOME', status: 'PENDING' }, ADMIN_SET)
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02' }, ADMIN)
    expect(ctx.lockModes).toEqual(['update'])
    expect(ctx.journal()[0]!.managerShare).toEqual({ before: ADMIN_SET, after: CURRENT })
    expect(ctx.updates.at(-1)).toMatchObject({ periodMonth: '2026-12', ...CURRENT })
  })

  // Lock order: the edit's `pending_obligations` UPDATE, then the `transactions` row lock, then
  // the `transactions` UPDATE: the order `settleByAdmin` and the edit cascade take.
  it('the row lock comes after the obligation update and before the row update', async () => {
    const ctx = makeCtx({ type: 'SENIOR_INCOME', status: 'PENDING' })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02', amount: 90 }, ADMIN)
    expect(ctx.ops).toEqual(['update:pending_obligations', 'lock', 'update:transactions'])
  })

  it('a non-date edit keeps the stored snapshot', async () => {
    const ctx = makeCtx({})
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'n' }, ADMIN)
    expect(ctx.updates[0]).not.toHaveProperty('managerId')
    expect(ctx.journal()).toEqual([])
    expect(ctx.projectsFindFirst).not.toHaveBeenCalled()
    expect(ctx.lockModes).toEqual([])
  })

  it('an EXPENSE moved across the cutoff gets no manager share', async () => {
    const ctx = makeCtx({ type: 'EXPENSE', status: 'PENDING', projectId: null })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02' }, ADMIN)
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-12' })
    expect(ctx.updates[0]).not.toHaveProperty('managerId')
    expect(ctx.journal()[0]).not.toHaveProperty('managerShare')
    expect(ctx.projectsFindFirst).not.toHaveBeenCalled()
    expect(ctx.lockModes).toEqual(['update'])
  })

  // Manager-role plan PR 5c, AC 4.
  it('a PROJECT expense moved across the cutoff is re-snapshotted from its project', async () => {
    const ctx = makeCtx({ type: 'EXPENSE', status: 'PENDING', expenseScope: 'PROJECT' })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02' }, ADMIN)
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-12', ...CURRENT })
    expect(ctx.journal()[0]!.managerShare).toEqual({ before: STORED, after: CURRENT })
    expect(ctx.lockModes).toEqual(['update'])
  })

  // Manager-role plan PR 5c, AC 1: the junior attribution for the EDITED salary month.
  it('a SALARY whose month moves across the cutoff is re-derived for the new month', async () => {
    const JUNIOR = 'e0000000-0000-4000-8000-000000000004'
    const JUNIOR_SNAPSHOT = {
      managerId: NEW_MANAGER,
      managerSharePercent: 20,
      managerSharePercentSource: 'USER_DEFAULT',
    }
    juniorAttributionMock.mockResolvedValue(JUNIOR_SNAPSHOT)
    const ctx = makeCtx({
      type: 'SALARY',
      status: 'PENDING',
      projectId: null,
      receiverId: JUNIOR,
      salaryMonth: '2026-11',
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { salaryMonth: '2026-12' }, ADMIN)
    expect(juniorAttributionMock).toHaveBeenCalledWith(expect.anything(), JUNIOR, '2026-12')
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-12', ...JUNIOR_SNAPSHOT })
    expect(ctx.lockModes).toEqual(['update'])
  })
})

describe('AdminEditService.adminUpdateTransaction — income IOU re-snapshot cascade (PR 7a, AC 6)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'))
    cashLockMock.mockClear()
    cashWriteMock.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a cutoff move locks the income IOUs before the row and writes them the new snapshot and period', async () => {
    const ctx = makeCtx({})
    cashLockMock.mockImplementationOnce(async () => {
      ctx.ops.push('lock:cash')
      return { ids: ['iou-1', 'iou-2'], moneyMoved: false }
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02' }, ADMIN)
    expect(cashLockMock).toHaveBeenCalledWith(expect.anything(), TX_ID)
    expect(ctx.ops).toEqual(['lock:cash', 'lock', 'update:transactions'])
    expect(cashWriteMock).toHaveBeenCalledWith(
      expect.anything(),
      ['iou-1', 'iou-2'],
      expect.objectContaining(CURRENT),
      '2026-12',
    )
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-12', ...CURRENT })
  })

  it('an edited row that is itself an IOU keeps its income snapshot', async () => {
    cashLockMock.mockResolvedValueOnce(null)
    const ctx = makeCtx({})
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02' }, ADMIN)
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-12' })
    expect(ctx.updates[0]).not.toHaveProperty('managerId')
    expect(ctx.projectsFindFirst).not.toHaveBeenCalled()
    expect(cashWriteMock).not.toHaveBeenCalled()
    expect(ctx.journal()[0]).not.toHaveProperty('managerShare')
  })

  it('a date edit on one side of the cutoff touches no IOU', async () => {
    const ctx = makeCtx({ txDate: new Date('2026-12-02T00:00:00.000Z') })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-03' }, ADMIN)
    expect(cashLockMock).not.toHaveBeenCalled()
    expect(cashWriteMock).not.toHaveBeenCalled()
  })

  it('a SALARY re-snapshot takes no IOU lock (no IOU ever points at a salary)', async () => {
    juniorAttributionMock.mockResolvedValue(CURRENT)
    const ctx = makeCtx({
      type: 'SALARY',
      status: 'PENDING',
      projectId: null,
      receiverId: 'e0000000-0000-4000-8000-000000000004',
      salaryMonth: '2026-11',
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { salaryMonth: '2026-12' }, ADMIN)
    expect(cashLockMock).not.toHaveBeenCalled()
    expect(cashWriteMock).not.toHaveBeenCalled()
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-12', ...CURRENT })
  })

  it('a settled IOU refuses the edit before anything is written', async () => {
    cashLockMock.mockResolvedValueOnce({ ids: ['iou-1'], moneyMoved: true })
    const ctx = makeCtx({})
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-02' }, ADMIN),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_EDIT_INCOME_CASH_SETTLED' },
    })
    expect(ctx.updates).toEqual([])
    expect(cashWriteMock).not.toHaveBeenCalled()
  })
})

// CD-2 of #1990: another ADMIN edit commits between the read of the row and its lock.
describe('AdminEditService.adminUpdateTransaction: the row changed before the lock', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'))
    cashLockMock.mockClear()
    cashWriteMock.mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const NOVEMBER = new Date('2026-11-25T00:00:00.000Z')
  const DECEMBER = new Date('2026-12-02T00:00:00.000Z')

  it('journals the date, the label and the month of the locked row as `before`', async () => {
    const ctx = makeCtx(
      { type: 'EXPENSE', status: 'PENDING', receiverLabel: 'stored', salaryMonth: '2026-08' },
      { txDate: DECEMBER, receiverLabel: 'first', salaryMonth: '2026-09' },
    )
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { txDate: '2026-12-03', category: 'second', salaryMonth: '2026-10' },
      ADMIN,
    )
    expect(ctx.journal()).toEqual([
      {
        txDate: { before: '2026-12-02', after: '2026-12-03' },
        receiverLabel: { before: 'first', after: 'second' },
        salaryMonth: { before: '2026-09', after: '2026-10' },
      },
    ])
    expect(ctx.updates[0]).toMatchObject({ receiverLabel: 'second', salaryMonth: '2026-10' })
  })

  it.each([
    [{ category: 'second' }, { receiverLabel: { before: 'first', after: 'second' } }],
    [{ salaryMonth: '2026-10' }, { salaryMonth: { before: '2026-09', after: '2026-10' } }],
  ])('locks the row for %j alone', async (edit, metadata) => {
    const ctx = makeCtx(
      { type: 'EXPENSE', status: 'PENDING', receiverLabel: 'stored', salaryMonth: '2026-08' },
      { receiverLabel: 'first', salaryMonth: '2026-09' },
    )
    await ctx.svc.adminUpdateTransaction(TX_ID, edit, ADMIN)
    expect(ctx.lockModes).toEqual(['update'])
    expect(ctx.journal()).toEqual([metadata])
  })

  it('an amount or a currency alone takes no row lock: the UPDATE binds both', async () => {
    const ctx = makeCtx({ type: 'EXPENSE', status: 'PENDING', currency: 'USD' })
    await ctx.svc.adminUpdateTransaction(TX_ID, { amount: 90, currency: 'USDT' }, ADMIN)
    expect(ctx.lockModes).toEqual([])
    expect(ctx.journal()).toEqual([
      {
        amount: { before: '100.000000', after: '90' },
        currency: { before: 'USD', after: 'USDT' },
      },
    ])
    expect(ctx.updates.at(-1)).not.toHaveProperty('periodMonth')
  })

  // The other edit already stored what this one sends.
  const BACKDATED = {
    txDate: '2026-08-10',
    backdateReason: 'the day on the bank statement',
    category: 'second',
    salaryMonth: '2026-10',
  }
  const SAME_AS_BACKDATED = {
    txDate: new Date('2026-08-10T00:00:00.000Z'),
    receiverLabel: 'second',
    salaryMonth: '2026-10',
  }
  const STORED_FIELDS = {
    type: 'EXPENSE',
    status: 'PENDING',
    projectId: null,
    receiverLabel: 'stored',
    salaryMonth: '2026-08',
  }

  it('journals and writes nothing for the values the locked row already holds', async () => {
    const ctx = makeCtx(STORED_FIELDS, SAME_AS_BACKDATED)
    await ctx.svc.adminUpdateTransaction(TX_ID, { ...BACKDATED, notes: 'n' }, ADMIN)
    expect(ctx.inserts).toEqual([])
    expect(ctx.updates).toHaveLength(1)
    expect(ctx.updates[0]).toEqual({ notes: 'n', updatedAt: expect.any(Date) })
    expect(ctx.invoices.voidAndReissueInvoiceForAmountEdit).not.toHaveBeenCalled()
  })

  it('takes no new manager share for a cutoff the locked income already crossed, settled IOU or not', async () => {
    const ctx = makeCtx({}, { txDate: new Date('2026-12-04T00:00:00.000Z') })
    cashLockMock.mockResolvedValueOnce({ ids: ['iou-1'], moneyMoved: true })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-04', notes: 'n' }, ADMIN)
    expect(cashLockMock).toHaveBeenCalledTimes(1)
    expect(cashWriteMock).not.toHaveBeenCalled()
    expect(ctx.updates).toEqual([{ notes: 'n', updatedAt: expect.any(Date) }])
    expect(ctx.inserts).toEqual([])
  })

  it('a settled IOU does not refuse a new date on the side of the cutoff the locked income is on', async () => {
    const ctx = makeCtx({}, { txDate: DECEMBER, periodMonth: '2026-12' })
    cashLockMock.mockResolvedValueOnce({ ids: ['iou-1'], moneyMoved: true })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-04' }, ADMIN)
    expect(cashWriteMock).not.toHaveBeenCalled()
    expect(ctx.updates).toHaveLength(1)
    expect(ctx.updates[0]).not.toHaveProperty('managerSharePercent')
  })

  it.each([
    ['txDate', NOVEMBER, { before: '2026-11-25', after: '2026-08-10' }],
    ['receiverLabel', 'first', { before: 'first', after: 'second' }],
    ['salaryMonth', '2026-09', { before: '2026-09', after: '2026-10' }],
  ])('journals %s alone when the locked row holds the rest', async (field, locked, change) => {
    const ctx = makeCtx(STORED_FIELDS, { ...SAME_AS_BACKDATED, [field]: locked })
    await ctx.svc.adminUpdateTransaction(TX_ID, BACKDATED, ADMIN)
    expect(ctx.journal()).toEqual([{ [field]: change }])
    // The backdate reason is journaled only with the date it justifies.
    expect(ctx.inserts).toHaveLength(field === 'txDate' ? 2 : 1)
    const written = Object.keys(ctx.updates[0]!)
    const fields = ['txDate', 'receiverLabel', 'salaryMonth']
    expect(written.filter((key) => fields.includes(key))).toEqual([field])
  })

  it.each([
    ['a SALARY moved to another month', 'SALARY', '2026-08', { moves: true, bound: true }],
    ['a SALARY already moved there', 'SALARY', '2026-09', { moves: false, bound: false }],
    ['a row without a month marker', 'EXPENSE', '2026-08', { moves: true, bound: false }],
  ])('%s: moves the marker and binds the month it read', async (_what, type, locked, expected) => {
    vi.mocked(migrateSalaryMonthMarker).mockClear()
    const ctx = makeCtx(
      { type, status: 'PENDING', projectId: null, salaryMonth: '2026-08' },
      { salaryMonth: locked },
    )
    await ctx.svc.adminUpdateTransaction(TX_ID, { salaryMonth: '2026-09' }, ADMIN)
    expect(vi.mocked(migrateSalaryMonthMarker).mock.calls.map((args) => args[3])).toEqual([
      expected.moves,
    ])
    const { sql } = new PgDialect().sqlToQuery(ctx.updateWheres[0] as never)
    expect(sql.includes('"salary_month" IS NOT DISTINCT FROM')).toBe(expected.bound)
    expect(ctx.journal()).toHaveLength(expected.moves ? 1 : 0)
    expect('salaryMonth' in ctx.updates[0]!).toBe(expected.moves)
  })

  it('does not write a label or a month the edit only re-sends', async () => {
    const ctx = makeCtx({ type: 'EXPENSE', receiverLabel: 'stored', salaryMonth: '2026-08' })
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { txDate: '2026-11-26', category: 'stored', salaryMonth: '2026-08' },
      ADMIN,
    )
    expect(ctx.updates[0]).not.toHaveProperty('receiverLabel')
    expect(ctx.updates[0]).not.toHaveProperty('salaryMonth')
  })

  it.each([
    ['the stored note', 'stored', 'stored', {}],
    ['no note over none', null, null, {}],
    ['an empty note over none', null, '', {}],
    ['no note over an empty one', '', null, {}],
    ['another note', 'stored', 'new', { notes: 'new' }],
    ['no note over a stored one', 'stored', null, { notes: null }],
    ['a first note', null, 'new', { notes: 'new' }],
  ])('writes the note only when it changes: %s', async (_what, stored, sent, written) => {
    const ctx = makeCtx({ notes: stored }, { notes: 'first' })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-26', notes: sent }, ADMIN)
    const { txDate: _txDate, updatedAt: _updatedAt, ...rest } = ctx.updates[0]!
    expect(rest).toEqual(written)
  })

  it('an edit without a note writes none', async () => {
    const ctx = makeCtx({ notes: 'stored' })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-26' }, ADMIN)
    expect(ctx.updates[0]).not.toHaveProperty('notes')
  })

  // 23:00 UTC on the last day of November is December in Kyiv.
  it('a day the locked row already holds moves no period', async () => {
    const ctx = makeCtx(
      { type: 'EXPENSE', projectId: null, txDate: DECEMBER },
      { txDate: new Date('2026-11-30T23:00:00.000Z') },
    )
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-30', notes: 'n' }, ADMIN)
    expect(ctx.updates).toEqual([{ notes: 'n', updatedAt: expect.any(Date) }])
  })

  it('moves the period from the side of the cutoff the locked row is on', async () => {
    const ctx = makeCtx({ type: 'EXPENSE', projectId: null }, { txDate: DECEMBER })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-26' }, ADMIN)
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-11' })
  })

  it('a re-sent month does not move back the period another edit moved', async () => {
    const ctx = makeCtx(
      { type: 'SALARY', projectId: null, salaryMonth: '2026-11' },
      { salaryMonth: '2026-12' },
    )
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { category: 'second', salaryMonth: '2026-11' },
      ADMIN,
    )
    expect(ctx.updates[0]).toMatchObject({ receiverLabel: 'second' })
    expect(ctx.updates[0]).not.toHaveProperty('periodMonth')
    expect(ctx.updates[0]).not.toHaveProperty('salaryMonth')
  })

  it.each([
    { type: 'ADMIN_INCOME', status: 'PAID' },
    { type: 'SENIOR_INCOME', status: 'PENDING' },
    { type: 'DROP_INCOME', status: 'PENDING' },
  ])('refuses a $type whose period only the locked row moves: IOUs not locked', async (row) => {
    const ctx = makeCtx({ ...row, txDate: NOVEMBER }, { txDate: DECEMBER })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-26' }, ADMIN),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
    expect(cashLockMock).not.toHaveBeenCalled()
    expect(ctx.updates).toEqual([])
    expect(ctx.journal()).toEqual([])
  })

  it('a PROJECT expense whose period only the locked row moves is re-snapshotted: it has no IOUs', async () => {
    const ctx = makeCtx(
      { type: 'EXPENSE', status: 'PENDING', expenseScope: 'PROJECT', txDate: NOVEMBER },
      { txDate: DECEMBER },
    )
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-26' }, ADMIN)
    expect(ctx.updates[0]).toMatchObject({ periodMonth: '2026-11', ...CURRENT })
    expect(ctx.journal()).toEqual([
      {
        txDate: { before: '2026-12-02', after: '2026-11-26' },
        managerShare: { before: STORED, after: CURRENT },
      },
    ])
    expect(cashLockMock).not.toHaveBeenCalled()
  })

  it('keeps the stored manager share when the locked row is already on the new side', async () => {
    cashLockMock.mockResolvedValueOnce({ ids: ['iou-1'], moneyMoved: false })
    const ctx = makeCtx({ txDate: NOVEMBER }, { txDate: DECEMBER })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-12-03' }, ADMIN)
    expect(ctx.updates[0]).not.toHaveProperty('managerId')
    expect(ctx.updates[0]).not.toHaveProperty('periodMonth')
    expect(ctx.journal()[0]).not.toHaveProperty('managerShare')
    expect(cashWriteMock).not.toHaveBeenCalled()
  })
})

// PR 7b fix round 5 (SO-1): a receipt an ADMIN edit swaps is journaled like an attach, in the edit's
// own transaction, so a MANAGER's DTO never reads that receipt as his own.
describe('AdminEditService.adminUpdateTransaction — receipt journal (PR 7b fix round 5)', () => {
  const receiptJournal = (inserts: Record<string, unknown>[]) =>
    inserts.filter((v) => v.action === 'ATTACH' || v.action === 'REPLACE')

  it('journals a first receipt as an ATTACH by the editing ADMIN', async () => {
    const ctx = makeCtx({ currency: 'UAH' })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'https://r/new' }, ADMIN)
    expect(receiptJournal(ctx.inserts)).toEqual([
      {
        actorId: ADMIN.id,
        targetId: TX_ID,
        action: 'ATTACH',
        metadata: {
          path: 'adminUpdateTransaction',
          oldDocId: null,
          oldExtUrl: null,
          newDocId: null,
          newExtUrl: 'https://r/new',
        },
      },
    ])
  })

  it.each([
    ['a link', { receiptExternalUrl: 'https://r/old' }],
    ['a file', { receiptDocumentId: 'doc-old' }],
  ])('journals a swap of %s as a REPLACE', async (_label, stored) => {
    const ctx = makeCtx({ currency: 'UAH', ...stored })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'https://r/new' }, ADMIN)
    const [entry] = receiptJournal(ctx.inserts)
    expect(entry).toMatchObject({ action: 'REPLACE', actorId: ADMIN.id })
  })

  it('journals the impersonating ADMIN as the actor', async () => {
    const ctx = makeCtx({ currency: 'UAH' })
    const acting = { ...ADMIN, id: 'acted-as', impersonatorId: 'admin-real' }
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'https://r/new' }, acting)
    expect(receiptJournal(ctx.inserts)[0]).toMatchObject({ actorId: 'admin-real' })
  })

  it.each([
    ['the same link sent again', { receiptExternalUrl: 'https://r/old' }],
    ['an edit that names no receipt', { notes: 'n' }],
  ])('journals nothing for %s', async (_label, data) => {
    const ctx = makeCtx({ currency: 'UAH', receiptExternalUrl: 'https://r/old' })
    await ctx.svc.adminUpdateTransaction(TX_ID, data, ADMIN)
    expect(receiptJournal(ctx.inserts)).toEqual([])
  })
})
