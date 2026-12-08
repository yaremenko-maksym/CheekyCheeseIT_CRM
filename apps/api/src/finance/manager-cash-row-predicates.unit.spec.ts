/**
 * The MANAGER row predicates every surface shares — `isManagerSalaryRow` (D-PAYEE and the pay
 * path; owner D-PAY-SCOPE, fix round 5), `isManagerSalaryPayable` (the whole pay predicate, SO-3),
 * `isManagerOwnReceipt` (the DTO receipt fields, SO-1) and `isManagerReceiptBindable` (the one
 * predicate of the RECEIPT upload gate and the attach path, SO-2 + SO-5) — and the DB gates built
 * on them. The real-DB proof is the `manager-cash-*.rbac.integration.spec.ts` set; this is what the
 * mutation gate sees.
 */
import { HttpException } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { documents, projects, transactions } from '../database/schema'
import {
  assertManagerReceiptUpload,
  assertManagerSalaryPayable,
  isManagerOwnReceipt,
  isManagerReceiptBindable,
  isManagerSalaryPayable,
  isManagerSalaryRow,
  receiptAttachActorSql,
  type ManagerRowFacts,
} from './manager-cash-write.policy'

const ME = 'manager-1'
const MANAGER = { id: ME, role: 'MANAGER' } as const
const OUT_OF_SCOPE = { status: 403, code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }

const salary: ManagerRowFacts = {
  type: 'SALARY',
  status: 'PENDING',
  managerId: ME,
  periodMonth: '2026-12',
  projectId: 'p-1',
  projectArchivedAt: null,
  receiverId: 'jr-1',
  receiverArchivedAt: null,
  createdBy: 'admin-1',
  senderId: null,
  deletedAt: null,
  currency: 'UAH',
  receiptDocumentId: null,
  receiptExternalUrl: null,
  receiptUploadedBy: null,
  receiptAttachActorId: null,
}
// A party row he booked himself (no salary snapshot).
const authored: ManagerRowFacts = {
  ...salary,
  type: 'ADMIN_TRANSFER',
  managerId: null,
  receiverId: 'admin-1',
  createdBy: ME,
}

async function asyncCodeOf(promise: Promise<unknown>) {
  try {
    await promise
    return null
  } catch (error) {
    if (!(error instanceof HttpException)) throw error
    return { status: error.getStatus(), code: (error.getResponse() as { code?: unknown }).code }
  }
}

describe('isManagerSalaryRow (D-PAY-SCOPE)', () => {
  it.each([
    ['his salary on a live project (a JUNIOR receiver)', {}],
    ['an HR receiver', { receiverId: 'hr-1' }],
    ['an ACCOUNTANT receiver', { receiverId: 'acc-1' }],
    ['a SENIOR receiver', { receiverId: 'sr-1' }],
    ['his manual salary with no project', { projectId: null, projectArchivedAt: undefined }],
    ['his PAID salary', { status: 'PAID' }],
    ['his deleted salary (the pay path refuses it by its own check)', { deletedAt: new Date() }],
  ])('is true for %s', (_label, over) => {
    expect(isManagerSalaryRow({ ...salary, ...over }, ME)).toBe(true)
  })

  it.each([
    ['a non-salary row', { type: 'PAYOUT' }],
    ['another manager’s snapshot', { managerId: 'manager-2' }],
    ['no snapshot', { managerId: null }],
    ['the last legacy month', { periodMonth: '2026-11' }],
    ['his own salary', { receiverId: ME }],
    ['no receiver', { receiverId: null }],
    ['an archived project', { projectArchivedAt: new Date() }],
    ['a project read without its archive flag', { projectArchivedAt: undefined }],
    // Fix round 6 (SO-3): no Pay button, no name, no upload on an archived receiver.
    ['an archived receiver', { receiverArchivedAt: new Date() }],
    ['a receiver read without its archive flag', { receiverArchivedAt: undefined }],
  ])('is false for %s', (_label, over) => {
    expect(isManagerSalaryRow({ ...salary, ...over }, ME)).toBe(false)
  })
})

describe('isManagerSalaryPayable (SO-3)', () => {
  it('is true for his PENDING salary of a live receiver', () => {
    expect(isManagerSalaryPayable(salary, ME)).toBe(true)
  })

  it.each([
    ['a PAID salary', { status: 'PAID' }],
    ['a deleted salary', { deletedAt: new Date() }],
    ['an archived receiver', { receiverArchivedAt: new Date() }],
    ['a receiver read without its archive flag', { receiverArchivedAt: undefined }],
    ['his own salary', { receiverId: ME }],
    ['an archived project', { projectArchivedAt: new Date() }],
  ])('is false for %s', (_label, over) => {
    expect(isManagerSalaryPayable({ ...salary, ...over }, ME)).toBe(false)
  })
})

describe('isManagerOwnReceipt (SO-1)', () => {
  const link = 'https://explorer/tx'
  it.each([
    ['a file he uploaded', { ...salary, receiptDocumentId: 'd-1', receiptUploadedBy: ME }],
    ['a link on a row he authored', { ...authored, receiptExternalUrl: link }],
    [
      'a link on his authored row he attached himself',
      { ...authored, receiptExternalUrl: link, receiptAttachActorId: ME },
    ],
    [
      'a link on a party row he paid',
      { ...authored, createdBy: 'admin-1', status: 'PAID', senderId: ME, receiptExternalUrl: link },
    ],
    [
      'a link on a salary he paid',
      { ...salary, status: 'PAID', senderId: ME, receiptExternalUrl: link },
    ],
    // Only a PAID pay-writes row is decided by its payer: his unpaid salary and his paid income
    // row are decided by their author.
    [
      'a link on his unpaid salary he authored',
      { ...salary, createdBy: ME, senderId: 'admin-1', receiptExternalUrl: link },
    ],
    [
      'a link on his paid income row he authored',
      { ...authored, type: 'ADMIN_INCOME', status: 'PAID', receiptExternalUrl: link },
    ],
    ...(['SENIOR_INCOME', 'PAYOUT_DROP'] as const).map(
      (type) =>
        [
          `a link on a ${type} he settled himself`,
          { ...authored, type, status: 'PAID', senderId: ME, receiptExternalUrl: link },
        ] as const,
    ),
  ])('is true for %s', (_label, row) => {
    expect(isManagerOwnReceipt(row, ME)).toBe(true)
  })

  // Security note (fix round 5): the settle's PAY audit row is best-effort after commit. A paid
  // pay-writes row is decided by its payer alone, so his older ATTACH never vouches for the
  // receipt the settle wrote.
  it.each(['SALARY', 'SENIOR_INCOME', 'PAYOUT_DROP'] as const)(
    'is false for a paid %s he authored and attached, settled by another payer',
    (type) => {
      for (const senderId of [null, 'admin-1']) {
        const row = {
          ...authored,
          type,
          status: 'PAID',
          senderId,
          receiptExternalUrl: link,
          receiptAttachActorId: ME,
        }
        expect(isManagerOwnReceipt(row, ME)).toBe(false)
      }
    },
  )

  it.each([
    ['a row with no receipt', authored],
    ['a row with no receipt that he paid', { ...authored, status: 'PAID', senderId: ME }],
    [
      'a file an ADMIN put on a salary he paid',
      {
        ...salary,
        status: 'PAID',
        senderId: ME,
        receiptDocumentId: 'd-1',
        receiptUploadedBy: 'admin-1',
      },
    ],
    [
      'a file on his salary an ADMIN paid',
      {
        ...salary,
        status: 'PAID',
        senderId: 'admin-1',
        receiptDocumentId: 'd-1',
        receiptUploadedBy: 'admin-1',
      },
    ],
    [
      'a file whose uploader was not read',
      { ...authored, receiptDocumentId: 'd-1', receiptUploadedBy: undefined },
    ],
    [
      'a link on his salary the company account paid',
      { ...salary, status: 'PAID', senderId: 'company-1', receiptExternalUrl: link },
    ],
    [
      'a link on a salary he authored but an ADMIN paid',
      { ...salary, createdBy: ME, status: 'PAID', senderId: 'admin-1', receiptExternalUrl: link },
    ],
    [
      'a link on an unpaid row he did not author',
      { ...authored, createdBy: 'admin-1', senderId: ME, receiptExternalUrl: link },
    ],
    [
      'a link on a paid party row neither authored nor paid by him',
      {
        ...authored,
        createdBy: 'admin-1',
        status: 'PAID',
        senderId: 'admin-1',
        receiptExternalUrl: link,
      },
    ],
    [
      'a link an ADMIN attached later on his row',
      { ...authored, receiptExternalUrl: link, receiptAttachActorId: 'admin-1' },
    ],
    [
      'a link on his row an ADMIN settled (PAY)',
      { ...authored, status: 'PAID', receiptExternalUrl: link, receiptAttachActorId: 'admin-1' },
    ],
    [
      'a link on his row whose last writer was removed',
      { ...authored, receiptExternalUrl: link, receiptAttachActorId: '' },
    ],
    [
      'a link on his row whose attach actor was not read',
      { ...authored, receiptExternalUrl: link, receiptAttachActorId: undefined },
    ],
  ])('is false for %s', (_label, row) => {
    expect(isManagerOwnReceipt(row, ME)).toBe(false)
  })

  // SO-5 (fix round 6): a reverted IOU keeps the receipt its company settle wrote. With no journal
  // entry left (the best-effort PAY was lost) his authorship never vouches for it; his own
  // matching attach still does.
  it.each(['SENIOR_PENDING_PAYOUT', 'DROP_PENDING_PAYOUT'] as const)(
    'a link on his reverted %s: false with no entry, true when his entry matches',
    (type) => {
      const row = { ...authored, type, status: 'PENDING_PAYMENT', receiptExternalUrl: link }
      expect(isManagerOwnReceipt({ ...row, receiptAttachActorId: null }, ME)).toBe(false)
      expect(isManagerOwnReceipt({ ...row, receiptAttachActorId: ME }, ME)).toBe(true)
    },
  )
})

describe('isManagerReceiptBindable (SO-2, SO-5: one predicate for upload and attach)', () => {
  const ownLink = { ...authored, receiptExternalUrl: 'https://r' }
  const adminFile = { ...authored, receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' }

  it.each([
    ['a live row he authored', authored, true, true],
    ['his PAID row with no receipt yet', { ...authored, status: 'PAID' }, true, true],
    ['his unpaid row with his own receipt (a replace)', ownLink, true, true],
    ['his unpaid row with his own file', { ...adminFile, receiptUploadedBy: ME }, true, true],
    [
      'a USDT row he authored (a file never binds to it)',
      { ...authored, currency: 'USDT' },
      true,
      false,
    ],
    ['his salary while PENDING (the pay path binds it)', salary, false, true],
    ['his salary of an HR receiver while PENDING', { ...salary, receiverId: 'hr-1' }, false, true],
    ['his USDT salary while PENDING', { ...salary, currency: 'USDT' }, false, true],
    ['his unpaid row with an ADMIN’s file (SO-2)', adminFile, false, false],
    [
      'his unpaid row with a link an ADMIN replaced (SO-2)',
      { ...ownLink, receiptAttachActorId: 'admin-1' },
      false,
      false,
    ],
    ['a deleted row he authored', { ...authored, deletedAt: new Date() }, false, false],
    ['his PAID row with his own receipt', { ...ownLink, status: 'PAID' }, false, false],
    ['his salary he paid', { ...salary, status: 'PAID', senderId: ME }, false, false],
    ['a deleted salary of his', { ...salary, deletedAt: new Date() }, false, false],
    ['his own salary (SO-3)', { ...salary, receiverId: ME }, false, false],
    [
      'a salary of an archived receiver (SO-3)',
      { ...salary, receiverArchivedAt: new Date() },
      false,
      false,
    ],
    ['a party row an ADMIN booked to him', { ...authored, createdBy: 'admin-1' }, false, false],
    ['another manager’s salary', { ...salary, managerId: 'manager-2' }, false, false],
  ])('%s: attach %s, upload %s', (_label, row, attach, upload) => {
    expect(isManagerReceiptBindable(row, ME, 'attach')).toBe(attach)
    expect(isManagerReceiptBindable(row, ME, 'upload')).toBe(upload)
  })
})

describe('receiptAttachActorSql', () => {
  it('reads the latest receipt-write actor only when its recorded value is the row receipt (SO-4)', () => {
    const q = new PgDialect().sqlToQuery(receiptAttachActorSql)
    expect(q.sql).toBe(
      `(select case when (tal.metadata->>'newDocId') is not distinct from "transactions"."receipt_document_id"::text and (tal.metadata->>'newExtUrl') is not distinct from "transactions"."receipt_external_url" then coalesce(tal.actor_id::text, '') else '' end from "transaction_audit_log" tal where tal.target_id = "transactions"."id" and tal.action in ('ATTACH', 'REPLACE', 'PAY') order by tal.created_at desc limit 1)`,
    )
  })
})

describe('assertManagerSalaryPayable (D-PAY-SCOPE)', () => {
  function conn(project: unknown) {
    const projectRead = vi.fn().mockResolvedValue(project)
    return {
      conn: { query: { projects: { findFirst: projectRead } } } as never,
      projectRead,
    }
  }

  it('never reads for ADMIN', async () => {
    const h = conn(undefined)
    expect(
      await asyncCodeOf(assertManagerSalaryPayable(h.conn, { id: 'a', role: 'ADMIN' }, salary)),
    ).toBeNull()
    expect(h.projectRead).not.toHaveBeenCalled()
  })

  it.each([
    ['a JUNIOR receiver', 'jr-1'],
    ['an HR receiver', 'hr-1'],
    ['an ACCOUNTANT receiver', 'acc-1'],
  ])('passes his salary of %s, reading only the project flag', async (_label, receiverId) => {
    const h = conn({ archivedAt: null })
    const row = { ...salary, receiverId }
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, row))).toBeNull()
    const p = h.projectRead.mock.calls[0]![0] as { where: never; columns: unknown }
    const where = new PgDialect().sqlToQuery(p.where)
    expect(where.sql).toContain(`"${projects.id.name}" = $1`)
    expect(where.params).toEqual(['p-1'])
    expect(p.columns).toEqual({ archivedAt: true })
  })

  it('passes his manual salary with no project, without a project read', async () => {
    const h = conn(undefined)
    const manual = { ...salary, projectId: null }
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, manual))).toBeNull()
    expect(h.projectRead).not.toHaveBeenCalled()
  })

  it.each([
    ['an archived project', { archivedAt: new Date() }, salary],
    ['a project that is gone', undefined, salary],
    ['his own salary', { archivedAt: null }, { ...salary, receiverId: ME }],
    ['no receiver', { archivedAt: null }, { ...salary, receiverId: null }],
    ['another manager’s salary', { archivedAt: null }, { ...salary, managerId: 'manager-2' }],
  ])('is the scope 403 for %s', async (_label, project, row) => {
    const h = conn(project)
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, row))).toEqual(
      OUT_OF_SCOPE,
    )
  })
})

describe('assertManagerReceiptUpload', () => {
  function selectReturning(rows: unknown[]) {
    const wheres: unknown[] = []
    const joins: unknown[] = []
    const joinOns: unknown[] = []
    const chain = {
      from: () => chain,
      leftJoin: (table: unknown, on: unknown) => {
        joins.push(table)
        joinOns.push(on)
        return chain
      },
      where: (w: unknown) => {
        wheres.push(w)
        return { limit: async () => rows }
      },
    }
    const select = vi.fn((_fields: Record<string, unknown>) => chain)
    return { conn: { select } as never, select, wheres, joins, joinOns }
  }

  it('passes his payable salary, reading every fact through his read scope', async () => {
    const h = selectReturning([salary])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', undefined))).toBeNull()
    const dialect = new PgDialect()
    const read = dialect.sqlToQuery(h.wheres[0] as never)
    expect(read.sql).toContain(`"${transactions.id.name}" = $1`)
    expect(read.params).toEqual(expect.arrayContaining(['tx-1', ME, '2026-11']))
    expect(read.sql).toContain('ap.archived_at is not null')
    expect(h.joins).toHaveLength(3)
    expect(h.joins[0]).toBe(projects)
    expect(h.joins[2]).toBe(documents)
    const ons = h.joinOns.map((on) => dialect.sqlToQuery(on as never).sql)
    expect(ons).toEqual([
      '"projects"."id" = "transactions"."project_id"',
      '"facts_receiver"."id" = "transactions"."receiver_id"',
      '"documents"."id" = "transactions"."receipt_document_id"',
    ])
    const fields = h.select.mock.calls[0]![0]
    expect(fields).toMatchObject({
      type: transactions.type,
      status: transactions.status,
      managerId: transactions.managerId,
      periodMonth: transactions.periodMonth,
      projectId: transactions.projectId,
      projectArchivedAt: projects.archivedAt,
      receiverId: transactions.receiverId,
      createdBy: transactions.createdBy,
      senderId: transactions.senderId,
      deletedAt: transactions.deletedAt,
      currency: transactions.currency,
      receiptDocumentId: transactions.receiptDocumentId,
      receiptExternalUrl: transactions.receiptExternalUrl,
      receiptUploadedBy: documents.uploadedBy,
      receiptAttachActorId: receiptAttachActorSql,
    })
    expect(dialect.sqlToQuery(sql`${fields.receiverArchivedAt}`).sql).toBe(
      '"facts_receiver"."archived_at"',
    )
  })

  it.each([
    ['no project named', undefined],
    ['a null project', null],
    ['the row’s own project', 'p-1'],
  ])('passes with %s', async (_label, projectId) => {
    const h = selectReturning([salary])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', projectId))).toBeNull()
  })

  it('passes his authored row with no receipt', async () => {
    const h = selectReturning([authored])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', undefined))).toBeNull()
  })

  it.each([
    ['a row outside his read scope (or unknown)', [], undefined],
    ['a party row he did not author', [{ ...authored, createdBy: 'admin-1' }], undefined],
    ['a deleted row of his', [{ ...authored, deletedAt: new Date() }], undefined],
    ['his salary he paid', [{ ...salary, status: 'PAID', senderId: ME }], undefined],
    ['his own salary (SO-3)', [{ ...salary, receiverId: ME }], undefined],
    [
      'a salary of an archived receiver (SO-3)',
      [{ ...salary, receiverArchivedAt: new Date() }],
      undefined,
    ],
    [
      'his unpaid row with an ADMIN’s file (SO-2)',
      [{ ...authored, receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' }],
      undefined,
    ],
    ['a USDT row he authored', [{ ...authored, currency: 'USDT' }], undefined],
    ['another project than the row’s', [salary], 'p-2'],
    ['a project on a row with none', [{ ...authored, projectId: null }], 'p-1'],
  ])('is the scope 403 for %s', async (_label, rows, projectId) => {
    const h = selectReturning(rows)
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', projectId))).toEqual(
      OUT_OF_SCOPE,
    )
  })
})
