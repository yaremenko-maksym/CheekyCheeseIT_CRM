/**
 * Manager-role plan PR 7b, fix round 2 (item 3) at the IncomeReceiptService seam: a MANAGER attaches
 * a receipt to a row he authored only while the row is still in his read scope. The answer is the
 * `findOne` read-back, so a row that left his scope (its project archived since) must be refused
 * before the write, never committed and then answered with 403. The real-DB proof is
 * `manager-cash-income.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { HttpException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { liveReceiptSelect } from './__test-helpers__/live-receipt-select'
import { IncomeReceiptService } from './income-receipt.service'
import { isManagerReceiptBindable, type ManagerRowFacts } from './manager-cash-write.policy'

const MANAGER = { id: 'manager-1', role: 'MANAGER' } as unknown as SessionUser
const ADMIN = { id: 'admin-1', role: 'ADMIN' } as unknown as SessionUser
const REACHED_WRITE = new Error('reached the write')
const OUT = 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE'

const baseRow = {
  id: 'tx-1',
  type: 'ADMIN_INCOME',
  status: 'PAID',
  createdBy: MANAGER.id,
  senderId: null,
  currency: 'USD',
  receiptDocumentId: null as string | null,
  receiptExternalUrl: null as string | null,
  deletedAt: null,
}

/**
 * `row`: the transaction both reads see (the scope facts read and `findFirst`); `inScope: false`
 * leaves the facts read empty. `updated` given: the transaction runs and its guarded UPDATE matches
 * those rows (SO-3).
 */
function make(
  over: Partial<typeof baseRow> & Partial<ManagerRowFacts> = {},
  opts: {
    missing?: boolean
    inScope?: boolean
    updated?: unknown[]
    // What his scope read finds when the UPDATE matched nothing; default: the row he read.
    fresh?: unknown[]
    // What `findFirst` sees when a write committed after the scope facts read (SR-H-1).
    second?: Partial<typeof baseRow>
  } = {},
) {
  const row = { ...baseRow, ...over }
  const facts: ManagerRowFacts = {
    managerId: null,
    periodMonth: '2026-12',
    projectId: null,
    projectArchivedAt: undefined,
    receiverId: MANAGER.id,
    receiverArchivedAt: null,
    receiptUploadedBy: null,
    receiptAttachActorId: null,
    ...row,
  }
  const chain = {
    from: () => chain,
    leftJoin: () => chain,
    where: () => ({ limit: async () => (opts.inScope === false ? [] : [facts]) }),
  }
  const select = vi.fn(() => chain)
  const update: { where?: unknown } = {}
  const deleteDoc = vi.fn(() => ({ where: async () => undefined }))
  const audit: unknown[] = []
  const freshChain = {
    from: () => freshChain,
    leftJoin: () => freshChain,
    where: () => Object.assign(Promise.resolve([]), { limit: async () => opts.fresh ?? [facts] }),
  }
  const dbtx = {
    select: opts.updated?.length === 0 ? () => freshChain : liveReceiptSelect,
    delete: deleteDoc,
    insert: () => ({ values: async (v: unknown) => void audit.push(v) }),
    update: () => ({
      set: () => ({
        where: (w: unknown) => {
          update.where = w
          return { returning: async () => opts.updated ?? [] }
        },
      }),
    }),
  }
  const transaction = vi.fn(async (cb: (tx: typeof dbtx) => Promise<void>) => {
    if (opts.updated === undefined) throw REACHED_WRITE
    await cb(dbtx)
  })
  const findFirst = vi.fn(async () => (opts.missing ? undefined : { ...row, ...opts.second }))
  const findDoc = vi.fn(async () => ({ s3Key: 'k', thumbnailS3Key: null }))
  const db = {
    db: {
      query: { transactions: { findFirst }, documents: { findFirst: findDoc } },
      select,
      transaction,
    },
  }
  const onChainClaim = {
    resolveReceiptHashTransition: vi.fn(async () => ({
      txHashPatch: {},
      claimHash: null,
      staleClaim: false,
    })),
    logReclaimAfterRelease: vi.fn(),
  }
  const documentsService = { deleteS3Keys: vi.fn(async () => undefined) }
  const svc = new IncomeReceiptService(
    db as never,
    documentsService as never,
    onChainClaim as never,
  )
  return {
    svc,
    select,
    transaction,
    findFirst,
    update,
    facts,
    deleteDoc,
    findDoc,
    documentsService,
    audit,
  }
}

async function outcome(promise: Promise<unknown>) {
  try {
    await promise
    return 'resolved'
  } catch (error) {
    if (error === REACHED_WRITE) return 'write'
    if (!(error instanceof HttpException)) throw error
    return (error.getResponse() as { code?: unknown }).code
  }
}

const URL = { receiptExternalUrl: 'https://example.com/receipt' }

describe('attachOrReplaceReceipt — MANAGER (PR 7b, item 3)', () => {
  it('reaches the write on his own row inside his read scope', async () => {
    const h = make()
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe('write')
    expect(h.select).toHaveBeenCalledTimes(1)
  })

  it('refuses his own row once it left his read scope, before any write', async () => {
    const h = make({}, { inScope: false })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('answers an unknown id with the same scope 403 as a foreign row, before any read (SO-2)', async () => {
    const h = make({}, { missing: true, inScope: false })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    expect(h.findFirst).not.toHaveBeenCalled()
  })

  it('re-asserts his scope in the UPDATE: 0 rows is the scope 403, not a deleted row (SO-3)', async () => {
    const h = make({}, { updated: [] })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    const where = compileWhere(h.update.where)
    expect(where.sql).toContain('ap.archived_at is not null')
    expect(where.sql).toContain('"transactions"."manager_id" = ')
    expect(where.params).toContain(MANAGER.id)
  })

  it('an in-scope row by another author is still ATTACH_FORBIDDEN', async () => {
    const h = make({ createdBy: 'someone-else' })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(
      'FINANCE_RECEIPT_ATTACH_FORBIDDEN',
    )
  })

  it('leaves ADMIN unchanged: no scope read', async () => {
    const h = make({ createdBy: 'someone-else' }, { inScope: false })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, ADMIN))).toBe('write')
    expect(h.select).not.toHaveBeenCalled()
  })

  it('leaves ADMIN unchanged: his UPDATE carries no scope, 0 rows is the deleted-row answer', async () => {
    const h = make({ createdBy: 'someone-else' }, { inScope: false, updated: [] })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, ADMIN))).toBe(
      'FINANCE_TRANSACTION_DELETED_RESTORE_FIRST',
    )
    expect(compileWhere(h.update.where).sql).not.toContain('manager_id')
  })
})

describe('attachOrReplaceReceipt — MANAGER replace (fix round 5, SO-2 / SO-4 / SO-5)', () => {
  const unpaid = { status: 'PENDING' }

  it('replaces his own unpaid link', async () => {
    const h = make({ ...unpaid, receiptExternalUrl: 'https://r/old' })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe('write')
  })

  it.each([
    ['an ADMIN’s file', { receiptDocumentId: 'doc-1', receiptUploadedBy: ADMIN.id }],
    [
      'a link an ADMIN replaced',
      { receiptExternalUrl: 'https://r/old', receiptAttachActorId: ADMIN.id },
    ],
  ])('refuses to replace %s on his unpaid row, before any write (SO-2)', async (_label, over) => {
    const h = make({ ...unpaid, ...over })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('compares-and-sets the receipt he read and refuses a row turned PAID (SO-4)', async () => {
    const h = make({ ...unpaid, receiptExternalUrl: 'https://r/old' }, { updated: [] })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    const where = compileWhere(h.update.where)
    expect(where.sql).toContain('"transactions"."receipt_external_url" = ')
    expect(where.sql).toContain('"transactions"."receipt_document_id" is null')
    expect(where.sql).toContain('"transactions"."status" <> ')
    expect(where.params).toEqual(expect.arrayContaining(['https://r/old', 'PAID']))
  })

  it('a first attach re-asserts that the row still has no receipt (SO-4)', async () => {
    const h = make({}, { updated: [] })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    const where = compileWhere(h.update.where)
    expect(where.sql).toContain('"transactions"."receipt_external_url" is null')
    expect(where.sql).not.toContain('"transactions"."status" <> ')
  })

  it.each([
    ['paid', [{ status: 'PAID', deletedAt: null }], 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'],
    ['given another receipt', [{ status: 'PENDING', deletedAt: null }], OUT],
    ['paid and deleted', [{ status: 'PAID', deletedAt: new Date() }], OUT],
    ['paid and moved out of his scope', [], OUT],
  ])('a salary %s after his read', async (_label, fresh, code) => {
    const h = make(
      { type: 'SALARY', status: 'PENDING', managerId: MANAGER.id, receiverId: 'hr-1' },
      { updated: [], fresh },
    )
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(code)
  })

  // SO-5 = SPEC-M-4: the attach path and the RECEIPT upload gate answer from one predicate.
  it.each([
    ['his row with no receipt', {}],
    ['his unpaid row with his own link', { ...unpaid, receiptExternalUrl: 'https://r/old' }],
    [
      'his unpaid row with his own file',
      { ...unpaid, receiptDocumentId: 'd', receiptUploadedBy: MANAGER.id },
    ],
    [
      'his unpaid row with an ADMIN’s file',
      { ...unpaid, receiptDocumentId: 'd', receiptUploadedBy: ADMIN.id },
    ],
    [
      'his unpaid row with a link of a removed writer',
      { ...unpaid, receiptExternalUrl: 'https://r', receiptAttachActorId: '' },
    ],
  ])('answers %s as `isManagerReceiptBindable(…, attach)` does', async (_label, over) => {
    const h = make(over)
    const expected = isManagerReceiptBindable(h.facts, MANAGER.id, 'attach') ? 'write' : OUT
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(expected)
  })
})

describe('attachOrReplaceReceipt — MANAGER, one read (fix round 6, SR-H-1 = CR-H-1 = SO-1)', () => {
  const unpaid = { status: 'PENDING' }
  const adminDoc = { receiptDocumentId: 'doc-admin' }

  it.each([
    ['an ADMIN attach of a file to his receipt-less row', {}, adminDoc],
    [
      'an ADMIN replace of his own link with a file',
      { ...unpaid, receiptExternalUrl: 'https://r/his' },
      { ...adminDoc, receiptExternalUrl: null },
    ],
    [
      'an ADMIN replace of his own link with another link',
      { ...unpaid, receiptExternalUrl: 'https://r/his' },
      { receiptExternalUrl: 'https://r/admin' },
    ],
    [
      'an ADMIN confirm of his row',
      { ...unpaid, receiptExternalUrl: 'https://r/his' },
      { status: 'PAID' },
    ],
  ])('refuses when %s lands between his two reads, before any write', async (_l, over, second) => {
    const h = make(over, { second, updated: [{ id: 'tx-1' }] })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.findDoc).not.toHaveBeenCalled()
    expect(h.deleteDoc).not.toHaveBeenCalled()
    expect(h.documentsService.deleteS3Keys).not.toHaveBeenCalled()
  })

  it('an ADMIN replace after both reads: the compare-and-set on the read he checked matches 0 rows, nothing deleted', async () => {
    const h = make(
      { ...unpaid, receiptDocumentId: 'doc-his', receiptUploadedBy: MANAGER.id },
      { updated: [] },
    )
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    const where = compileWhere(h.update.where)
    expect(where.sql).toContain('"transactions"."receipt_document_id" = ')
    expect(where.params).toContain('doc-his')
    expect(h.deleteDoc).not.toHaveBeenCalled()
    expect(h.documentsService.deleteS3Keys).not.toHaveBeenCalled()
  })

  it('his own file replace deletes exactly the file he read', async () => {
    const h = make(
      { ...unpaid, receiptDocumentId: 'doc-his', receiptUploadedBy: MANAGER.id },
      { updated: [{ id: 'tx-1' }] },
    )
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe('resolved')
    expect(h.deleteDoc).toHaveBeenCalledTimes(1)
    expect(h.findDoc).toHaveBeenCalledTimes(1)
    expect(h.documentsService.deleteS3Keys).toHaveBeenCalledWith('k', null)
    expect(h.audit).toEqual([
      expect.objectContaining({
        action: 'REPLACE',
        metadata: expect.objectContaining({ oldDocId: 'doc-his', oldExtUrl: null }),
      }),
    ])
  })
})

describe('attachOrReplaceReceipt — MANAGER on a PAID row (fix round 6, SO-2 = CR-L-1 = QA-MED-6)', () => {
  it.each([
    ['an ADMIN’s file', { receiptDocumentId: 'doc-1', receiptUploadedBy: ADMIN.id }],
    ['a link an ADMIN wrote', { receiptExternalUrl: 'https://r', receiptAttachActorId: ADMIN.id }],
  ])('a foreign receipt (%s) is the scope 403, not REPLACE_AFTER_PAID', async (_l, over) => {
    const h = make(over)
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
  })

  it('his own receipt keeps the replace-after-PAID answer', async () => {
    const h = make({ receiptExternalUrl: 'https://r/his' })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(
      'FINANCE_RECEIPT_REPLACE_AFTER_PAID_FORBIDDEN',
    )
  })

  // Only a PAID row keeps that answer: a row his scope read saw deleted (restored before the
  // second read) is not bindable, and his own receipt on it is still the scope 403.
  it('his own receipt on an unpaid row his scope read saw deleted is the scope 403', async () => {
    const deleted = { deletedAt: new Date('2026-12-05T00:00:00.000Z') as never }
    const h = make(
      { status: 'PENDING', receiptExternalUrl: 'https://r/his', ...deleted },
      { second: { deletedAt: null } },
    )
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(OUT)
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('leaves ADMIN unchanged: no scope read, his replace on a PAID row reaches the write', async () => {
    const h = make({ receiptDocumentId: 'doc-1', createdBy: 'someone-else' }, { inScope: false })
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, ADMIN))).toBe('write')
  })
})
