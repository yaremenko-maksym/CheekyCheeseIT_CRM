/**
 * AdminEditService — unit-level (doubles for db, claim registry, edit cascade,
 * invoices).
 *
 * The cascade branch is pinned by `cascade-apply.unit.spec.ts` through the
 * TransactionsService facade. This file pins what is observable at the
 * collaborator seam on the NON-cascade path: the RBAC / row-type gates, which
 * columns an edit writes (and which it leaves alone), the receipt XOR rule, the
 * receipt-hash claim arguments, the audit-journal payloads and the returned id.
 */
import { ForbiddenException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { AdminEditService } from './admin-edit.service'

const consumeTxHashMock = vi.hoisted(() => vi.fn())
const assertBindableMock = vi.hoisted(() => vi.fn())

vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
}))
vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: assertBindableMock,
}))

const dialect = new PgDialect()
function paramsOf(where: unknown): unknown[] {
  return dialect.sqlToQuery(where as never).params
}

const ADMIN: SessionUser = {
  id: 'admin-caller',
  role: 'ADMIN',
  displayName: 'Admin Caller',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
  legalFullName: null,
}
const TX_ID = 'tx-1'

function txRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TX_ID,
    type: 'EXPENSE',
    status: 'PENDING',
    amount: '100.000000',
    currency: 'USDT',
    receiverLabel: 'Acme',
    receiverId: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    salaryMonth: null,
    salaryOrigin: null,
    settledAmount: null,
    deletedAt: null,
    payoutRequestId: null,
    txDate: new Date('2026-10-20T00:00:00.000Z'),
    createdAt: new Date('2026-10-20T08:00:00.000Z'),
    ...overrides,
  }
}

interface Written {
  table: string
  values: Record<string, unknown>
}

function tableOf(t: unknown): string {
  // Drizzle tables carry their SQL name under a well-known symbol; the public
  // `getTableName` is overkill for a double — compare by the column set.
  const cols = Object.keys(t as object)
  if (cols.includes('actorId')) return 'transaction_audit_log'
  if (cols.includes('sourceTransactionId')) return 'pending_obligations'
  return 'transactions'
}

function makeCtx(
  opts: {
    row?: Record<string, unknown> | undefined
    noRow?: boolean
    receiptDeleted?: boolean
  } = {},
) {
  const receiptLive = !opts.receiptDeleted
  const row = opts.noRow ? undefined : txRow(opts.row)
  const updates: Array<{ table: string; set: Record<string, unknown>; where: unknown }> = []
  const inserts: Written[] = []
  const findFirst = vi.fn(async (_args?: unknown) => row)

  const dbtx = {
    // PR #1598 CR-L-1: a cutoff move re-reads the row's manager share under `FOR UPDATE`.
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          for: () =>
            Object.assign(Promise.resolve(receiptLive ? [{ id: 'doc' }] : []), {
              limit: async () => (row ? [row] : []),
            }),
        }),
      }),
    })),
    update: vi.fn((t: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => {
          updates.push({ table: tableOf(t), set, where })
          // The default row is an EXPENSE: no open obligation stands behind it.
          const rows = tableOf(t) === 'pending_obligations' ? [] : [{ id: TX_ID }]
          return Object.assign(Promise.resolve(rows), {
            returning: () => Promise.resolve(rows),
          })
        },
      }),
    })),
    insert: vi.fn((t: unknown) => ({
      values: (values: Record<string, unknown>) => {
        inserts.push({ table: tableOf(t), values })
        return Promise.resolve([{ id: 'x' }])
      },
    })),
  }
  const db = {
    db: {
      query: { transactions: { findFirst } },
      transaction: vi.fn(async (cb: (tx: typeof dbtx) => Promise<unknown>) => cb(dbtx)),
      insert: dbtx.insert,
    },
  }

  const onChainClaim = {
    resolveReceiptHashTransition: vi.fn(async () => ({
      txHashPatch: {},
      claimHash: null as string | null,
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
  return { svc, db, findFirst, dbtx, updates, inserts, onChainClaim, invoices }
}

function txUpdate(ctx: ReturnType<typeof makeCtx>) {
  return ctx.updates.find((u) => u.table === 'transactions')!
}
function journal(ctx: ReturnType<typeof makeCtx>, action: string) {
  return ctx.inserts.filter(
    (i) => i.table === 'transaction_audit_log' && i.values.action === action,
  )
}

beforeEach(() => {
  consumeTxHashMock.mockReset()
  assertBindableMock.mockReset()
  assertBindableMock.mockResolvedValue(undefined)
  consumeTxHashMock.mockResolvedValue({ reclaimedAfterRelease: false })
})

describe('AdminEditService.adminUpdateTransaction — gates', () => {
  it('refuses a non-ADMIN before touching the database', async () => {
    const ctx = makeCtx()
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x' }, { ...ADMIN, role: 'SENIOR' }),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(ctx.findFirst).not.toHaveBeenCalled()
  })

  it('looks the row up by the requested id', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x' }, ADMIN)
    const args = ctx.findFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(args.where)).toEqual([TX_ID])
  })

  it('404s a missing row', async () => {
    const ctx = makeCtx({ noRow: true })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' } })
  })

  it.each(['PAYOUT', 'PAYOUT_ADMIN', 'PAYOUT_CONFIRMED'])(
    'refuses editing a %s row',
    async (type) => {
      const ctx = makeCtx({ row: { type } })
      await expect(
        ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x' }, ADMIN),
      ).rejects.toMatchObject({ response: { code: 'FINANCE_EDIT_PAYOUT_FORBIDDEN' } })
      expect(ctx.db.db.transaction).not.toHaveBeenCalled()
    },
  )

  it('refuses a row linked to a payout request', async () => {
    const ctx = makeCtx({ row: { payoutRequestId: 'pr-1' } })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN' },
    })
  })

  it('refuses a currency change on a PAID row', async () => {
    const ctx = makeCtx({ row: { status: 'PAID' } })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { currency: 'EUR' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: expect.any(String) } })
    expect(ctx.db.db.transaction).not.toHaveBeenCalled()
  })

  it('lets an unchanged currency / salaryMonth through on a PAID row (change-based guard)', async () => {
    const ctx = makeCtx({ row: { status: 'PAID', salaryMonth: '2026-08' } })
    await expect(
      ctx.svc.adminUpdateTransaction(
        TX_ID,
        { currency: 'USDT', salaryMonth: '2026-08', notes: 'n' },
        ADMIN,
      ),
    ).resolves.toEqual({ id: TX_ID })
  })
})

describe('AdminEditService.adminUpdateTransaction — written columns', () => {
  it('writes only the fields that were sent', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'hello' }, ADMIN)
    const set = txUpdate(ctx).set
    expect(Object.keys(set).sort()).toEqual(['notes', 'updatedAt'])
    expect(set.notes).toBe('hello')
  })

  it('an amount below the settled part is raised to what was paid', async () => {
    const ctx = makeCtx({ row: { settledAmount: '60.000000', settledCurrency: 'USDT' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { amount: 50 }, ADMIN)
    expect(Number(txUpdate(ctx).set.amount)).toBe(60)
  })

  it('a new currency alone raises a stored amount below the part settled in that currency', async () => {
    const ctx = makeCtx({
      row: {
        amount: '50.000000',
        currency: 'EUR',
        settledAmount: '60.000000',
        settledCurrency: 'USDT',
      },
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { currency: 'USDT' }, ADMIN)
    expect(Number(txUpdate(ctx).set.amount)).toBe(60)
    expect(txUpdate(ctx).set.currency).toBe('USDT')
  })

  it('writes currency, category and salaryMonth under their column names', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { currency: 'EUR', category: 'Beta', salaryMonth: '2026-09' },
      ADMIN,
    )
    const set = txUpdate(ctx).set
    expect(Object.keys(set).sort()).toEqual([
      'currency',
      'receiverLabel',
      'salaryMonth',
      'updatedAt',
    ])
    expect(set.currency).toBe('EUR')
    expect(set.receiverLabel).toBe('Beta')
    expect(set.salaryMonth).toBe('2026-09')
  })

  it('does not write a currency that was sent unchanged: it may have moved since the read', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { currency: 'USDT', notes: 'x' }, ADMIN)
    expect(Object.keys(txUpdate(ctx).set).sort()).toEqual(['notes', 'updatedAt'])
  })

  it('neither writes nor binds a note that was sent unchanged', async () => {
    const ctx = makeCtx({ row: { notes: 'read note' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { currency: 'EUR', notes: 'read note' }, ADMIN)
    expect(Object.keys(txUpdate(ctx).set).sort()).toEqual(['currency', 'updatedAt'])
    expect(paramsOf(txUpdate(ctx).where)).not.toContain('read note')
  })

  it('writes an explicit null note', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: null }, ADMIN)
    expect(txUpdate(ctx).set.notes).toBeNull()
  })

  it('merges the hash patch the claim registry resolved', async () => {
    const ctx = makeCtx()
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue({
      txHashPatch: { txHash: '0xabc' },
      claimHash: null,
      staleClaim: false,
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'https://x/0xabc' }, ADMIN)
    expect(txUpdate(ctx).set.txHash).toBe('0xabc')
  })
})

describe('AdminEditService.adminUpdateTransaction — receipt XOR', () => {
  it('no receipt field sent: no receipt columns, no hash transition', async () => {
    const ctx = makeCtx({ row: { receiptDocumentId: 'd0', receiptExternalUrl: 'u0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'n' }, ADMIN)
    const set = txUpdate(ctx).set
    expect('receiptDocumentId' in set).toBe(false)
    expect('receiptExternalUrl' in set).toBe(false)
    expect(ctx.onChainClaim.resolveReceiptHashTransition).not.toHaveBeenCalled()
    expect(assertBindableMock).not.toHaveBeenCalled()
  })

  it('a new document wipes the url', async () => {
    const ctx = makeCtx({ row: { receiptExternalUrl: 'u0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd1' }, ADMIN)
    const set = txUpdate(ctx).set
    expect(set.receiptDocumentId).toBe('d1')
    expect(set.receiptExternalUrl).toBeNull()
  })

  it('a new document that was deleted before the write is refused', async () => {
    const ctx = makeCtx({ receiptDeleted: true })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd1' }, ADMIN),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_NOT_FOUND' },
    })
  })

  it('a document that stays the same is not checked again', async () => {
    const ctx = makeCtx({ row: { receiptDocumentId: 'd0' }, receiptDeleted: true })
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'n', receiptDocumentId: 'd0' }, ADMIN)
    expect(txUpdate(ctx).set.receiptDocumentId ?? 'd0').toBe('d0')
  })

  it('clearing the document keeps the stored url', async () => {
    const ctx = makeCtx({ row: { receiptDocumentId: 'd0', receiptExternalUrl: 'u0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: null }, ADMIN)
    const set = txUpdate(ctx).set
    expect(set.receiptDocumentId).toBeNull()
    expect(set.receiptExternalUrl).toBe('u0')
  })

  it('a new url wipes the document', async () => {
    const ctx = makeCtx({ row: { receiptDocumentId: 'd0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u1' }, ADMIN)
    const set = txUpdate(ctx).set
    expect(set.receiptExternalUrl).toBe('u1')
    expect(set.receiptDocumentId).toBeNull()
  })

  it('clearing the url keeps the stored document', async () => {
    const ctx = makeCtx({ row: { receiptDocumentId: 'd0', receiptExternalUrl: 'u0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: null }, ADMIN)
    const set = txUpdate(ctx).set
    expect(set.receiptExternalUrl).toBeNull()
    expect(set.receiptDocumentId).toBe('d0')
  })

  it('both sent: each takes its own value', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { receiptDocumentId: 'd1', receiptExternalUrl: 'u1' },
      ADMIN,
    )
    const set = txUpdate(ctx).set
    expect(set.receiptDocumentId).toBe('d1')
    expect(set.receiptExternalUrl).toBe('u1')
  })

  // PR 7b fix round 5 (SO-1): a swap is journaled like an attach, so a MANAGER never owns it.
  it('journals a swap as REPLACE over a receipt and ATTACH onto none', async () => {
    const ctx = makeCtx({ row: { receiptExternalUrl: 'u0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd1' }, ADMIN)
    expect(journal(ctx, 'REPLACE')[0]!.values).toMatchObject({
      actorId: ADMIN.id,
      targetId: TX_ID,
      metadata: { oldDocId: null, oldExtUrl: 'u0', newDocId: 'd1', newExtUrl: null },
    })
    const ctx2 = makeCtx()
    await ctx2.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u9' }, ADMIN)
    expect(journal(ctx2, 'ATTACH')[0]!.values.metadata).toMatchObject({ newExtUrl: 'u9' })
    // A file swapped for another file leaves the link as it was: still a REPLACE.
    const ctx3 = makeCtx({ row: { receiptDocumentId: 'd0' } })
    await ctx3.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd1' }, ADMIN)
    expect(journal(ctx3, 'REPLACE')[0]!.values.metadata).toMatchObject({
      oldDocId: 'd0',
      newDocId: 'd1',
    })
  })

  it('asks the hash registry with the stored row and the resolved url', async () => {
    const ctx = makeCtx({ row: { receiptExternalUrl: 'u0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd1' }, ADMIN)
    expect(ctx.onChainClaim.resolveReceiptHashTransition).toHaveBeenCalledWith(
      expect.objectContaining({ id: TX_ID }),
      null,
      ADMIN,
    )
    const ctx2 = makeCtx()
    await ctx2.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u9' }, ADMIN)
    expect(ctx2.onChainClaim.resolveReceiptHashTransition).toHaveBeenCalledWith(
      expect.objectContaining({ id: TX_ID }),
      'u9',
      ADMIN,
    )
  })

  it('binds a changed document to the row receiver, falling back to the caller', async () => {
    const ctx = makeCtx({ row: { receiverId: 'recv-1' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd1' }, ADMIN)
    expect(assertBindableMock).toHaveBeenCalledWith(ctx.db.db, 'd1', ADMIN, {
      expectedOwnerId: 'recv-1',
    })
    assertBindableMock.mockClear()
    const ctx2 = makeCtx()
    await ctx2.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd1' }, ADMIN)
    expect(assertBindableMock).toHaveBeenCalledWith(ctx2.db.db, 'd1', ADMIN, {
      expectedOwnerId: ADMIN.id,
    })
  })

  it('does not re-bind an unchanged document', async () => {
    const ctx = makeCtx({ row: { receiptDocumentId: 'd0' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptDocumentId: 'd0' }, ADMIN)
    expect(assertBindableMock).not.toHaveBeenCalled()
  })
})

describe('AdminEditService.adminUpdateTransaction — audit journal', () => {
  it('writes no money-change entry for a metadata-only edit or unchanged values', async () => {
    const ctx = makeCtx({ row: { salaryMonth: '2026-08' } })
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { notes: 'n', currency: 'USDT', category: 'Acme', salaryMonth: '2026-08' },
      ADMIN,
    )
    expect(journal(ctx, 'AMOUNT_OR_RECEIVER_CHANGE')).toHaveLength(0)
  })

  it('journals a currency change with before/after, and nothing else', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { currency: 'EUR' }, ADMIN)
    const [entry] = journal(ctx, 'AMOUNT_OR_RECEIVER_CHANGE')
    expect(entry!.values.targetId).toBe(TX_ID)
    expect(entry!.values.metadata).toEqual({ currency: { before: 'USDT', after: 'EUR' } })
  })

  it('journals a receiver-label change with before/after, and nothing else', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { category: 'Beta' }, ADMIN)
    const [entry] = journal(ctx, 'AMOUNT_OR_RECEIVER_CHANGE')
    expect(entry!.values.metadata).toEqual({ receiverLabel: { before: 'Acme', after: 'Beta' } })
  })

  it('journals a salary-month change with before/after, and nothing else', async () => {
    const ctx = makeCtx({ row: { salaryMonth: '2026-08' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { salaryMonth: '2026-09' }, ADMIN)
    const [entry] = journal(ctx, 'AMOUNT_OR_RECEIVER_CHANGE')
    expect(entry!.values.metadata).toEqual({
      salaryMonth: { before: '2026-08', after: '2026-09' },
    })
  })

  it('attributes the journal row to the impersonator when there is one, else the caller', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { currency: 'EUR' },
      { ...ADMIN, impersonatorId: 'real-admin' },
    )
    expect(journal(ctx, 'AMOUNT_OR_RECEIVER_CHANGE')[0]!.values.actorId).toBe('real-admin')
    const ctx2 = makeCtx()
    await ctx2.svc.adminUpdateTransaction(TX_ID, { currency: 'EUR' }, ADMIN)
    expect(journal(ctx2, 'AMOUNT_OR_RECEIVER_CHANGE')[0]!.values.actorId).toBe(ADMIN.id)
  })
})

describe('AdminEditService.adminUpdateTransaction — on-chain claim', () => {
  it('claims nothing when the transition carries no hash', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u' }, ADMIN)
    expect(consumeTxHashMock).not.toHaveBeenCalled()
    expect(ctx.onChainClaim.recordReceiptClaimDivergence).not.toHaveBeenCalled()
  })

  it('consumes the resolved hash for this row, without a reclaim record on a fresh claim', async () => {
    const ctx = makeCtx()
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue({
      txHashPatch: {},
      claimHash: '0xabc',
      staleClaim: false,
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u' }, ADMIN)
    expect(consumeTxHashMock).toHaveBeenCalledWith(ctx.dbtx, {
      txHash: '0xabc',
      purpose: 'ADMIN_INCOME',
      referenceId: TX_ID,
      consumedByUserId: ADMIN.id,
    })
    expect(ctx.onChainClaim.recordReclaimAfterRelease).not.toHaveBeenCalled()
  })

  it('claims as a SALARY when the edited row is one (#1697)', async () => {
    const ctx = makeCtx({ row: { type: 'SALARY', status: 'PAID' } })
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue({
      txHashPatch: {},
      claimHash: '0xabc',
      staleClaim: false,
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u' }, ADMIN)
    expect(consumeTxHashMock).toHaveBeenCalledWith(
      ctx.dbtx,
      expect.objectContaining({ purpose: 'SALARY', referenceId: TX_ID }),
    )
  })

  it('records a reclaim-after-release against the actor', async () => {
    const ctx = makeCtx()
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue({
      txHashPatch: {},
      claimHash: '0xabc',
      staleClaim: false,
    })
    consumeTxHashMock.mockResolvedValue({ reclaimedAfterRelease: true })
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { receiptExternalUrl: 'u' },
      { ...ADMIN, impersonatorId: 'real-admin' },
    )
    const record = {
      path: 'adminUpdateTransaction',
      txHash: '0xabc',
      referenceId: TX_ID,
      actorId: 'real-admin',
    }
    expect(ctx.onChainClaim.recordReclaimAfterRelease).toHaveBeenCalledWith(ctx.dbtx, record)
    expect(ctx.onChainClaim.logReclaimAfterRelease).toHaveBeenCalledExactlyOnceWith(record)
  })

  it('does not log a reclaim whose transaction rolled back (#1697)', async () => {
    const ctx = makeCtx()
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue({
      txHashPatch: {},
      claimHash: '0xabc',
      staleClaim: true,
    })
    consumeTxHashMock.mockResolvedValue({ reclaimedAfterRelease: true })
    const failed = new Error('a later write failed')
    ctx.onChainClaim.recordReceiptClaimDivergence.mockRejectedValue(failed)
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u' }, ADMIN),
    ).rejects.toBe(failed)
    expect(ctx.onChainClaim.recordReclaimAfterRelease).toHaveBeenCalledTimes(1)
    expect(ctx.onChainClaim.logReclaimAfterRelease).not.toHaveBeenCalled()
  })

  it('a receipt bound to another transaction is a 409, not a raw database error', async () => {
    const ctx = makeCtx()
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue({
      txHashPatch: {},
      claimHash: null,
      staleClaim: true,
    })
    ctx.onChainClaim.recordReceiptClaimDivergence.mockRejectedValue(
      Object.assign(new Error('duplicate key'), {
        code: '23505',
        constraint: 'uq_transactions_receipt_document_id',
      }),
    )
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u' }, ADMIN),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND' },
    })
  })

  it('records a stale-claim divergence against the actor', async () => {
    const ctx = makeCtx()
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue({
      txHashPatch: {},
      claimHash: null,
      staleClaim: true,
    })
    await ctx.svc.adminUpdateTransaction(TX_ID, { receiptExternalUrl: 'u' }, ADMIN)
    expect(ctx.onChainClaim.recordReceiptClaimDivergence).toHaveBeenCalledWith(ctx.dbtx, {
      path: 'adminUpdateTransaction',
      transactionId: TX_ID,
      actorId: ADMIN.id,
    })
  })
})

describe('AdminEditService.adminUpdateTransaction — result', () => {
  it('returns just the edited id when no invoice step failed', async () => {
    const ctx = makeCtx()
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'n' }, ADMIN),
    ).resolves.toStrictEqual({
      id: TX_ID,
    })
  })

  it('flags a self-repairable invoice failure on the edited salary', async () => {
    const ctx = makeCtx({ row: { type: 'SALARY', status: 'PAID' } })
    ctx.invoices.reissueSalaryInvoiceIfVoided.mockResolvedValue('REISSUE_FAILED' as never)
    ctx.invoices.canRepairSalaryInvoice.mockResolvedValue(true)
    await expect(ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'n' }, ADMIN)).resolves.toEqual({
      id: TX_ID,
      invoiceReissueIncomplete: 'SELF_REPAIRABLE',
    })
    expect(journal(ctx, 'INVOICE_REISSUE_FAILED')[0]!.values.metadata).toEqual({
      stage: 'REISSUE',
    })
  })

  it('asks for a manual check when the repair probe cannot promise a fix or throws', async () => {
    const ctx = makeCtx({ row: { type: 'SALARY', status: 'PAID' } })
    ctx.invoices.reissueSalaryInvoiceIfVoided.mockResolvedValue('VOID_FAILED' as never)
    ctx.invoices.canRepairSalaryInvoice.mockRejectedValue(new Error('boom'))
    await expect(ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'n' }, ADMIN)).resolves.toEqual({
      id: TX_ID,
      invoiceReissueIncomplete: 'MANUAL_CHECK',
    })
  })
})

describe('AdminEditService.adminUpdateTransaction — business date', () => {
  const NOW = new Date('2026-11-01T10:00:00.000Z')

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const dateJournal = (ctx: ReturnType<typeof makeCtx>) =>
    journal(ctx, 'AMOUNT_OR_RECEIVER_CHANGE').filter(
      (j) => 'txDate' in (j.values.metadata as object),
    )
  const MONEY_COLUMNS = ['amount', 'currency', 'originalAmount', 'exchangeRate', 'settledAmount']

  it('leaves tx_date and the journal alone when the stored day is re-sent', async () => {
    // A legacy row far outside the backdating window must still take a notes edit.
    const ctx = makeCtx({ row: { txDate: new Date('2025-01-05T00:00:00.000Z') } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x', txDate: '2025-01-05' }, ADMIN)
    expect(txUpdate(ctx).set).not.toHaveProperty('txDate')
    expect(dialect.sqlToQuery(txUpdate(ctx).where as never).sql).not.toContain('"tx_date"')
    expect(dateJournal(ctx)).toHaveLength(0)
    expect(journal(ctx, 'TX_DATE_BACKDATED')).toHaveLength(0)
  })

  it('writes a changed day, journals before/after, and touches no money column', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-25' }, ADMIN)
    const set = txUpdate(ctx).set
    expect((set.txDate as Date).toISOString().slice(0, 10)).toBe('2026-10-25')
    for (const col of MONEY_COLUMNS) expect(set).not.toHaveProperty(col)
    // Of two edits that move the day, the second is refused: the UPDATE names the day it read.
    const { sql: where, params } = dialect.sqlToQuery(txUpdate(ctx).where as never)
    expect(where).toContain(`"tx_date") IS NOT DISTINCT FROM`)
    expect(params).toContain('2026-10-20T00:00:00.000Z')
    expect(dateJournal(ctx)).toHaveLength(1)
    expect(dateJournal(ctx)[0]!.values.metadata).toMatchObject({
      txDate: { before: '2026-10-20', after: '2026-10-25' },
    })
    expect(journal(ctx, 'TX_DATE_BACKDATED')).toHaveLength(0)
  })

  it('changes the date of a PAID row without touching amount, rate or accumulator', async () => {
    const ctx = makeCtx({ row: { status: 'PAID' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-22' }, ADMIN)
    const set = txUpdate(ctx).set
    expect((set.txDate as Date).toISOString().slice(0, 10)).toBe('2026-10-22')
    for (const col of MONEY_COLUMNS) expect(set).not.toHaveProperty(col)
    expect(ctx.updates.filter((u) => u.table === 'pending_obligations')).toHaveLength(0)
  })

  it('refuses a future day on an executed row', async () => {
    const ctx = makeCtx()
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-05' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_IN_FUTURE' } })
    expect(ctx.updates).toHaveLength(0)
  })

  it('allows a future day on a scheduled (PENDING) salary', async () => {
    const ctx = makeCtx({ row: { type: 'SALARY', status: 'PENDING', salaryMonth: '2026-10' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-05' }, ADMIN)
    expect((txUpdate(ctx).set.txDate as Date).toISOString().slice(0, 10)).toBe('2026-11-05')
  })

  it('demands a reason beyond the 31-day window and writes nothing without it', async () => {
    const ctx = makeCtx()
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-08-01' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_EDIT_REASON_REQUIRED' } })
    expect(ctx.updates).toHaveLength(0)
    expect(ctx.inserts).toHaveLength(0)
  })

  it('stores a reason-backed backdate and journals the reason', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { txDate: '2026-08-01', backdateReason: '  late bank statement  ' },
      ADMIN,
    )
    expect((txUpdate(ctx).set.txDate as Date).toISOString().slice(0, 10)).toBe('2026-08-01')
    const rows = journal(ctx, 'TX_DATE_BACKDATED')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.values).toMatchObject({
      targetId: TX_ID,
      actorId: ADMIN.id,
      metadata: { txDate: '2026-08-01', backdateReason: 'late bank statement' },
    })
  })

  it('refuses a future day on a PAID salary — only a PENDING salary is PLANNED', async () => {
    const ctx = makeCtx({ row: { type: 'SALARY', status: 'PAID', salaryMonth: '2026-10' } })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-11-05' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_IN_FUTURE' } })
    expect(ctx.updates).toHaveLength(0)
  })

  it('takes the oldest day of the 31-day window without a reason, one day older needs one', async () => {
    const edge = makeCtx()
    await edge.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-01' }, ADMIN)
    expect((txUpdate(edge).set.txDate as Date).toISOString().slice(0, 10)).toBe('2026-10-01')
    expect(journal(edge, 'TX_DATE_BACKDATED')).toHaveLength(0)

    const past = makeCtx()
    await expect(
      past.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-09-30' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_EDIT_REASON_REQUIRED' } })
  })

  it('treats a null date as "no date sent"', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x', txDate: null }, ADMIN)
    expect(txUpdate(ctx).set).not.toHaveProperty('txDate')
    expect(dateJournal(ctx)).toHaveLength(0)
  })

  it.each([
    ['an on-chain-verified row (claimed tx_hash)', { txHash: '0xabc' }],
    ['a company-account row', { fundingSource: 'COMPANY_ACCOUNT' }],
    ['a row that already carries settlements', { settledAmount: '40.000000' }],
  ])('locks the date of %s and writes nothing', async (_label, row) => {
    const ctx = makeCtx({ row: { status: 'PAID', ...row } })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-25' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_LOCKED_ROW' } })
    expect(ctx.updates).toHaveLength(0)
    expect(ctx.inserts).toHaveLength(0)
  })

  it('does not lock a locked row for an edit that sends its stored day', async () => {
    const ctx = makeCtx({ row: { status: 'PAID', txHash: '0xabc' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x', txDate: '2026-10-20' }, ADMIN)
    expect(txUpdate(ctx).set).not.toHaveProperty('txDate')
  })

  // SR-M-4 — the lock must also see a hash claimed by THIS request, not only a stored one.
  const claimingTransition = () => ({
    txHashPatch: { txHash: '0xfeed' },
    claimHash: '0xfeed',
    staleClaim: false,
  })

  it('refuses a changed day in the same request that claims an on-chain hash', async () => {
    const ctx = makeCtx({ row: { type: 'ADMIN_INCOME', status: 'PAID' } })
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue(claimingTransition())
    await expect(
      ctx.svc.adminUpdateTransaction(
        TX_ID,
        { receiptExternalUrl: 'https://etherscan.io/tx/0xfeed', txDate: '2026-10-25' },
        ADMIN,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_LOCKED_ROW' } })
    expect(ctx.updates).toHaveLength(0)
    expect(ctx.inserts).toHaveLength(0)
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('still claims a hash when the request re-sends the stored day', async () => {
    const ctx = makeCtx({ row: { type: 'ADMIN_INCOME', status: 'PAID' } })
    ctx.onChainClaim.resolveReceiptHashTransition.mockResolvedValue(claimingTransition())
    await ctx.svc.adminUpdateTransaction(
      TX_ID,
      { receiptExternalUrl: 'https://etherscan.io/tx/0xfeed', txDate: '2026-10-20' },
      ADMIN,
    )
    const set = txUpdate(ctx).set
    expect(set.txHash).toBe('0xfeed')
    expect(set).not.toHaveProperty('txDate')
    expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
  })

  it('binds a date move to a row that is still unclaimed and not company-funded', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-25' }, ADMIN)
    const query = dialect.sqlToQuery(txUpdate(ctx).where as never)
    expect(query.sql).toContain('"tx_hash" is null')
    expect(query.params).toContain('COMPANY_ACCOUNT')
  })

  it.each([
    { data: { currency: 'EUR' as const }, bound: true },
    { data: { amount: 77 }, bound: true },
    { data: { notes: 'x' }, bound: false },
  ])('the write of $data holds the amount and the currency as read: $bound', async (c) => {
    const ctx = makeCtx({ row: { amount: '100.000000' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, c.data, ADMIN)
    const { sql, params } = dialect.sqlToQuery(txUpdate(ctx).where as never)
    expect([sql.includes('."amount" = '), params.includes('100.000000')]).toEqual([
      c.bound,
      c.bound,
    ])
    expect([sql.includes('."currency" = '), params.includes('USDT')]).toEqual([c.bound, c.bound])
  })

  it('does not add the date-lock predicates to an edit that keeps the day', async () => {
    const ctx = makeCtx()
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x', txDate: '2026-10-20' }, ADMIN)
    const query = dialect.sqlToQuery(txUpdate(ctx).where as never)
    expect(query.sql).not.toContain('"tx_hash" is null')
    expect(query.params).not.toContain('COMPANY_ACCOUNT')
  })

  it.each([{ receiptExternalUrl: 'https://x/new' }, { receiptDocumentId: null }])(
    'binds a receipt change %j to the receipt it read',
    async (edit) => {
      const ctx = makeCtx({ row: { receiptDocumentId: 'd0', receiptExternalUrl: null } })
      await ctx.svc.adminUpdateTransaction(TX_ID, edit, ADMIN)
      const query = dialect.sqlToQuery(txUpdate(ctx).where as never)
      expect(query.sql).toContain('"receipt_external_url" is null')
      expect(query.params).toContain('d0')
    },
  )

  it('leaves the receipt out of the WHERE of an edit that does not touch it', async () => {
    const ctx = makeCtx({ row: { receiptDocumentId: 'd0', receiptExternalUrl: null } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x' }, ADMIN)
    expect(paramsOf(txUpdate(ctx).where)).not.toContain('d0')
  })

  it('voids and reissues the invoice after a date move', async () => {
    const ctx = makeCtx({ row: { status: 'PAID' } })
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-25' }, ADMIN),
    ).resolves.toEqual({ id: TX_ID })
    expect(ctx.invoices.voidAndReissueInvoiceForAmountEdit).toHaveBeenCalledTimes(1)
    expect(ctx.invoices.voidAndReissueInvoiceForAmountEdit).toHaveBeenCalledWith(TX_ID, ADMIN.id)
  })

  it('does not touch the invoice when the day is unchanged', async () => {
    const ctx = makeCtx({ row: { status: 'PAID' } })
    await ctx.svc.adminUpdateTransaction(TX_ID, { notes: 'x', txDate: '2026-10-20' }, ADMIN)
    expect(ctx.invoices.voidAndReissueInvoiceForAmountEdit).not.toHaveBeenCalled()
  })

  it('reports an incomplete invoice reissue after a date move instead of a clean success', async () => {
    const ctx = makeCtx({ row: { status: 'PAID' } })
    ctx.invoices.voidAndReissueInvoiceForAmountEdit.mockResolvedValue('VOID_FAILED' as never)
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-25' }, ADMIN),
    ).resolves.toMatchObject({ id: TX_ID, invoiceReissueIncomplete: 'MANUAL_CHECK' })
    expect(journal(ctx, 'INVOICE_REISSUE_FAILED')).toHaveLength(1)
  })

  it('still refuses a non-ADMIN who sends a date', async () => {
    const ctx = makeCtx()
    await expect(
      ctx.svc.adminUpdateTransaction(TX_ID, { txDate: '2026-10-25' }, { ...ADMIN, role: 'SENIOR' }),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(ctx.findFirst).not.toHaveBeenCalled()
  })
})

// manager-role plan PR 4 (AC 3): an ADMIN edit moves periodMonth only across the 2026-11 cutoff.
describe('AdminEditService.adminUpdateTransaction — periodMonth across the cutoff', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:00:00.000Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const edit = async (row: Record<string, unknown>, data: Record<string, unknown>) => {
    const ctx = makeCtx({ row })
    await ctx.svc.adminUpdateTransaction(TX_ID, data, ADMIN)
    return txUpdate(ctx).set
  }

  it('a November date moved into December is re-stamped 2026-12', async () => {
    const set = await edit(
      { txDate: new Date('2026-11-25T00:00:00.000Z') },
      { txDate: '2026-12-02' },
    )
    expect(set.periodMonth).toBe('2026-12')
  })

  it('a December date moved back into November is re-stamped 2026-11', async () => {
    const set = await edit(
      { txDate: new Date('2026-12-02T00:00:00.000Z') },
      { txDate: '2026-11-28' },
    )
    expect(set.periodMonth).toBe('2026-11')
  })

  it('a date edit on one side of the cutoff keeps the period (a November IOU settled in December)', async () => {
    const set = await edit(
      { txDate: new Date('2026-12-02T00:00:00.000Z'), periodMonth: '2026-11' },
      { txDate: '2026-12-03' },
    )
    expect(set).not.toHaveProperty('periodMonth')
  })

  it('an edit without a date or salary month change writes no period', async () => {
    const set = await edit({ txDate: new Date('2026-11-25T00:00:00.000Z') }, { notes: 'n' })
    expect(set).not.toHaveProperty('periodMonth')
  })

  it('SALARY: a salaryMonth edit across the cutoff re-stamps it', async () => {
    const set = await edit(
      { type: 'SALARY', status: 'PENDING', salaryMonth: '2026-11' },
      { salaryMonth: '2026-12' },
    )
    expect(set.periodMonth).toBe('2026-12')
  })

  // The month and the origin decide who owns the cron marker, and the period follows the month.
  it.each([
    ['a changed salary month', { salaryMonth: '2026-10' }, { salaryMonth: '2026-09' }, true],
    ['a moved period', { txDate: new Date('2026-11-25') }, { txDate: '2026-12-02' }, true],
    ['a note alone', { salaryMonth: '2026-10' }, { notes: 'n' }, false],
  ])(
    '%s decides whether the UPDATE names the salary month and origin it read',
    async (_n, row, data, bound) => {
      const ctx = makeCtx({ row })
      await ctx.svc.adminUpdateTransaction(TX_ID, data, ADMIN)
      const { sql: where } = dialect.sqlToQuery(txUpdate(ctx).where as never)
      expect(where.includes('"salary_month" IS NOT DISTINCT FROM')).toBe(bound)
      expect(where.includes('"salary_origin" IS NOT DISTINCT FROM')).toBe(bound)
      expect(where.includes(`"tx_date") IS NOT DISTINCT FROM`)).toBe(bound)
    },
  )
})
