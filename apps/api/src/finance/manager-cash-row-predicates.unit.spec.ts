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
  carriesForeignReceipt,
  isManagerOwnReceipt,
  isManagerPayKeepingReceipt,
  isManagerReceiptBindable,
  isManagerSalaryPayable,
  isManagerSalaryRow,
  managerPayKeepsReceipt,
  receiptAttachActorSql,
  type ManagerRowFacts,
} from './manager-cash-write.policy'
import { managerWriteScope } from './manager-money-scope.util'

const ME = 'manager-1'
const MANAGER = { id: ME, role: 'MANAGER' } as const
const OUT_OF_SCOPE = { status: 403, code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }
const RECEIPT_CHANGED = { status: 409, code: 'FINANCE_MANAGER_RECEIPT_CHANGED' }
// A fixed deleted / archived stamp: `it.each` prints it into the test name, and the mutation gate
// matches tests by name, so a `new Date()` here makes the killing test unreachable to it.
const GONE = new Date('2026-12-01T00:00:00.000Z')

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
// A senior IOU of his snapshot the company still owes (his settle flips it to SENIOR_INCOME).
const iou: ManagerRowFacts = {
  ...salary,
  type: 'SENIOR_PENDING_PAYOUT',
  status: 'PENDING_PAYMENT',
  receiverId: 'sr-1',
  currency: 'USDT',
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
    ['his deleted salary (the pay path refuses it by its own check)', { deletedAt: GONE }],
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
    ['an archived project', { projectArchivedAt: GONE }],
    ['a project read without its archive flag', { projectArchivedAt: undefined }],
    // Fix round 6 (SO-3): no Pay button, no name, no upload on an archived receiver.
    ['an archived receiver', { receiverArchivedAt: GONE }],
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
    ['a deleted salary', { deletedAt: GONE }],
    ['an archived receiver', { receiverArchivedAt: GONE }],
    ['a receiver read without its archive flag', { receiverArchivedAt: undefined }],
    ['his own salary', { receiverId: ME }],
    ['an archived project', { projectArchivedAt: GONE }],
  ])('is false for %s', (_label, over) => {
    expect(isManagerSalaryPayable({ ...salary, ...over }, ME)).toBe(false)
  })
})

// Owner 2026-12-20: the salary of any JUNIOR or HR but himself, whatever snapshot the row carries.
describe('isManagerSalaryRow / isManagerSalaryPayable — any employee', () => {
  const junior: ManagerRowFacts = { ...salary, managerId: null, receiverRole: 'JUNIOR' }

  it.each([
    ['a junior, no snapshot', {}],
    ['a junior, no project', { projectId: null, projectArchivedAt: undefined }],
    ['a junior, another manager’s snapshot', { managerId: 'manager-2' }],
    ['a junior, his own snapshot', { managerId: ME }],
    ['an HR, no snapshot', { receiverRole: 'HR' }],
    ['an HR, another manager’s snapshot', { receiverRole: 'HR', managerId: 'manager-2' }],
    ['a SENIOR of his own snapshot (D-PAY-SCOPE)', { receiverRole: 'SENIOR', managerId: ME }],
  ])('pays the PENDING post-cutoff salary of %s', (_label, over) => {
    expect(isManagerSalaryRow({ ...junior, ...over }, ME)).toBe(true)
    expect(isManagerSalaryPayable({ ...junior, ...over }, ME)).toBe(true)
  })

  // A row someone else paid gives him no name; one he paid himself keeps it.
  it.each([
    ['he sent', { senderId: ME }, true],
    ['his PAY entry names him on, paid by an ADMIN he chose', { paidByHim: true }, true],
    ['an ADMIN paid', { senderId: 'admin-1', paidByHim: false }, false],
    ['nobody read the payer of', { senderId: null }, false],
  ])('a PAID salary %s is his row: %s', (_label, over, expected) => {
    expect(isManagerSalaryRow({ ...junior, status: 'PAID', ...over }, ME)).toBe(expected)
  })

  it.each([
    ['a pre-cutoff period', { periodMonth: '2026-11' }],
    ['a SENIOR receiver', { receiverRole: 'SENIOR' }],
    ['a DROP receiver', { receiverRole: 'DROP' }],
    ['an ADMIN receiver', { receiverRole: 'ADMIN' }],
    ['another MANAGER as the receiver', { receiverRole: 'MANAGER' }],
    ['an unread receiver role', { receiverRole: undefined }],
    ['a null receiver role', { receiverRole: null }],
    ['an archived row project', { projectArchivedAt: GONE }],
    ['an unread row project', { projectArchivedAt: undefined }],
    ['an archived receiver', { receiverArchivedAt: GONE }],
    ['himself as the receiver', { receiverId: ME }],
    ['no receiver', { receiverId: null }],
    ['a non-SALARY row', { type: 'SENIOR_PENDING_PAYOUT' }],
  ])('is not his row for %s', (_label, over) => {
    expect(isManagerSalaryRow({ ...junior, ...over } as ManagerRowFacts, ME)).toBe(false)
  })

  it.each([
    ['PAID', { status: 'PAID' }],
    ['deleted', { deletedAt: GONE }],
  ])('is not payable once %s', (_label, over) => {
    expect(isManagerSalaryPayable({ ...junior, ...over } as ManagerRowFacts, ME)).toBe(false)
  })
})

describe('isManagerOwnReceipt (SO-1)', () => {
  const link = 'https://explorer/tx'
  it.each<readonly [string, Parameters<typeof isManagerOwnReceipt>[0]]>([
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
    ['a deleted row he authored', { ...authored, deletedAt: GONE }, false, false],
    ['his PAID row with his own receipt', { ...ownLink, status: 'PAID' }, false, false],
    ['his salary he paid', { ...salary, status: 'PAID', senderId: ME }, false, false],
    ['a deleted salary of his', { ...salary, deletedAt: GONE }, false, false],
    ['his own salary (SO-3)', { ...salary, receiverId: ME }, false, false],
    [
      'a salary of an archived receiver (SO-3)',
      { ...salary, receiverArchivedAt: GONE },
      false,
      false,
    ],
    ['a party row an ADMIN booked to him', { ...authored, createdBy: 'admin-1' }, false, false],
    ['another manager’s salary', { ...salary, managerId: 'manager-2' }, false, false],
    // Owner decision 2026-12-08 (SO-1): his pay keeps a receipt he did not bind, so no file of his
    // is ever bound there (no orphaned upload).
    [
      'his PENDING salary with an ADMIN’s file',
      { ...salary, receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' },
      false,
      false,
    ],
    [
      'his PENDING salary with an ADMIN’s link',
      { ...salary, receiptExternalUrl: 'https://r', receiptAttachActorId: 'admin-1' },
      false,
      false,
    ],
    [
      'his PENDING salary with his own file',
      { ...salary, receiptDocumentId: 'd-1', receiptUploadedBy: ME },
      false,
      true,
    ],
    // SO-2 (fix round 7): his settle keeps an IOU's foreign receipt, so no file of his binds there,
    // even on an IOU he authored.
    [
      'his pending IOU with an ADMIN’s file',
      { ...iou, createdBy: ME, receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' },
      false,
      false,
    ],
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

  it.each([
    ['a JUNIOR, no snapshot', null, 'JUNIOR'],
    ['an HR, no snapshot', null, 'HR'],
    ['a JUNIOR, another manager’s snapshot', 'manager-2', 'JUNIOR'],
  ])('passes the salary of %s', async (_label, managerId, role) => {
    const h = conn({ archivedAt: null })
    const row = { ...salary, managerId, receiver: { role } }
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, row))).toBeNull()
  })

  it.each([
    ['a SENIOR receiver', { receiver: { role: 'SENIOR' } }],
    ['an unread receiver', {}],
    ['a receiver that is gone', { receiver: null }],
    ['a pre-cutoff junior salary', { receiver: { role: 'JUNIOR' }, periodMonth: '2026-11' }],
    ['a junior salary an ADMIN paid', { receiver: { role: 'JUNIOR' }, status: 'PAID' }],
  ])('is the scope 403 without his snapshot for %s', async (_label, over) => {
    const h = conn({ archivedAt: null })
    const row = { ...salary, managerId: null, ...over }
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, row))).toEqual(
      OUT_OF_SCOPE,
    )
  })

  it('passes his manual salary with no project, without a project read', async () => {
    const h = conn(undefined)
    const manual = { ...salary, projectId: null }
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, manual))).toBeNull()
    expect(h.projectRead).not.toHaveBeenCalled()
  })

  it.each([
    ['an archived project', { archivedAt: GONE }, salary],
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

  it('reads the receiver role and widens the scope to every salary he may pay', async () => {
    const h = selectReturning([{ ...salary, managerId: 'manager-2', receiverRole: 'JUNIOR' }])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', undefined))).toBeNull()
    const dialect = new PgDialect()
    const read = dialect.sqlToQuery(h.wheres[0] as never)
    const scope = dialect.sqlToQuery(managerWriteScope(ME))
    expect(read.params).toEqual(expect.arrayContaining(scope.params))
    expect(read.sql).toContain('re.role in (')
    const fields = h.select.mock.calls[0]![0]
    expect(dialect.sqlToQuery(sql`${fields.receiverRole}`).sql).toBe('"facts_receiver"."role"')
    expect(fields.projectManagerId).toBe(projects.managerId)
  })

  // The row he reads hides that project, so naming it must not answer "yes, it is that one".
  it.each([
    ['another manager’s project', 'manager-2', OUT_OF_SCOPE],
    ['a project he manages', ME, null],
  ])('a salary without his snapshot: naming %s', async (_label, projectManagerId, expected) => {
    const row = { ...salary, managerId: 'manager-2', receiverRole: 'JUNIOR', projectManagerId }
    const h = selectReturning([row])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', 'p-1'))).toEqual(
      expected,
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
    ['a deleted row of his', [{ ...authored, deletedAt: GONE }], undefined],
    ['his salary he paid', [{ ...salary, status: 'PAID', senderId: ME }], undefined],
    ['his own salary (SO-3)', [{ ...salary, receiverId: ME }], undefined],
    [
      'a salary of an archived receiver (SO-3)',
      [{ ...salary, receiverArchivedAt: GONE }],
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

  // Fix round 10 (CPY-L-1): his payable salary refused only for the receipt now on it (a stale
  // dialog) is the 409, not the scope 403; a mismatched project stays the 403.
  it.each([
    ['an ADMIN’s file', { receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' }],
    ['an ADMIN’s link', { receiptExternalUrl: 'https://r', receiptAttachActorId: 'admin-1' }],
  ])('his payable salary carrying %s is the 409', async (_label, receipt) => {
    const h = selectReturning([{ ...salary, ...receipt }])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', undefined))).toEqual(
      RECEIPT_CHANGED,
    )
    const mismatch = selectReturning([{ ...salary, ...receipt }])
    expect(await asyncCodeOf(assertManagerReceiptUpload(mismatch.conn, ME, 'tx-1', 'p-2'))).toEqual(
      OUT_OF_SCOPE,
    )
  })

  it('a PAID salary carrying an ADMIN’s file stays the scope 403', async () => {
    const row = {
      ...salary,
      status: 'PAID',
      receiptDocumentId: 'd-1',
      receiptUploadedBy: 'admin-1',
    }
    const h = selectReturning([row])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', undefined))).toEqual(
      OUT_OF_SCOPE,
    )
  })
})

describe('carriesForeignReceipt (owner decision 2026-12-08)', () => {
  it.each([
    [
      'an ADMIN’s file',
      { ...salary, receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' },
      true,
    ],
    [
      'a link an ADMIN attached',
      { ...salary, receiptExternalUrl: 'https://r', receiptAttachActorId: 'admin-1' },
      true,
    ],
    [
      'a file whose uploader was not read',
      { ...salary, receiptDocumentId: 'd-1', receiptUploadedBy: undefined },
      true,
    ],
    ['no receipt', salary, false],
    ['his own file', { ...salary, receiptDocumentId: 'd-1', receiptUploadedBy: ME }, false],
    ['his own link', { ...authored, receiptExternalUrl: 'https://r' }, false],
  ])('%s: %s', (_label, row, expected) => {
    expect(carriesForeignReceipt(row, ME)).toBe(expected)
  })
})

describe('isManagerPayKeepingReceipt (the per-row payKeepsReceipt flag; fix round 7)', () => {
  const adminFile = { receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' }
  const adminLink = { receiptExternalUrl: 'https://r', receiptAttachActorId: 'admin-1' }
  it.each([
    ['his PENDING salary with an ADMIN’s file', { ...salary, ...adminFile }, true],
    ['his PENDING salary with an ADMIN’s link', { ...salary, ...adminLink }, true],
    ['his pending senior IOU with an ADMIN’s link', { ...iou, ...adminLink }, true],
    [
      'his pending drop IOU with an ADMIN’s file',
      { ...iou, type: 'DROP_PENDING_PAYOUT', ...adminFile },
      true,
    ],
    ['his PENDING salary with no receipt', salary, false],
    ['his pending IOU with no receipt', iou, false],
    [
      'his PENDING salary with his own file',
      { ...salary, ...adminFile, receiptUploadedBy: ME },
      false,
    ],
    ['his salary already PAID', { ...salary, ...adminFile, status: 'PAID', senderId: ME }, false],
    ['another manager’s salary', { ...salary, ...adminFile, managerId: 'manager-2' }, false],
    ['another manager’s IOU', { ...iou, ...adminLink, managerId: 'manager-2' }, false],
    ['a settled IOU', { ...iou, ...adminLink, status: 'PAID' }, false],
    ['a deleted IOU', { ...iou, ...adminLink, deletedAt: GONE }, false],
    ['a party row with an ADMIN’s file', { ...authored, ...adminFile }, false],
  ])('%s: %s', (_label, row, expected) => {
    expect(isManagerPayKeepingReceipt(row, ME)).toBe(expected)
  })
})

describe('managerPayKeepsReceipt (owner decision 2026-12-08; SO-1, SO-2)', () => {
  const adminLink = { receiptExternalUrl: 'https://admin/r', receiptAttachActorId: 'admin-1' }
  const read = (over: Partial<ManagerRowFacts>) => ({
    id: 'tx-1',
    status: 'PENDING',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  })
  function facts(row: ManagerRowFacts | undefined) {
    const wheres: unknown[] = []
    const chain = {
      from: () => chain,
      leftJoin: () => chain,
      where: (w: unknown) => (wheres.push(w), { limit: async () => (row ? [row] : []) }),
    }
    const select = vi.fn(() => chain)
    return { conn: { select } as never, select, wheres }
  }
  const none = { receiptDocumentId: null, receiptExternalUrl: null }

  it('keeps a foreign link when he sends no receipt, reading the row in his scope', async () => {
    const h = facts({ ...salary, ...adminLink })
    const out = await managerPayKeepsReceipt(h.conn, ME, 'tx-1', none, read(adminLink))
    expect(out).toEqual({
      keep: true,
      prev: { receiptDocumentId: null, receiptExternalUrl: 'https://admin/r' },
    })
    const where = new PgDialect().sqlToQuery(h.wheres[0] as never)
    expect(where.params).toEqual(expect.arrayContaining(['tx-1', ME]))
  })

  it('keeps a foreign file when he sends no receipt', async () => {
    const file = { receiptDocumentId: 'd-1', receiptUploadedBy: 'admin-1' }
    const h = facts({ ...salary, ...file })
    expect(
      await managerPayKeepsReceipt(
        h.conn,
        ME,
        'tx-1',
        { ...none, receiptExternalUrl: '' },
        read(file),
      ),
    ).toEqual({ keep: true, prev: { receiptDocumentId: 'd-1', receiptExternalUrl: null } })
  })

  it.each([
    ['a link', { ...none, receiptExternalUrl: 'https://his/r' }],
    ['a file', { ...none, receiptDocumentId: 'd-his' }],
  ])('a foreign receipt plus %s he sends (a stale dialog) is the 409', async (_l, sent) => {
    const h = facts({ ...salary, ...adminLink })
    expect(
      await asyncCodeOf(managerPayKeepsReceipt(h.conn, ME, 'tx-1', sent, read(adminLink))),
    ).toEqual(RECEIPT_CHANGED)
  })

  it('a row with no receipt reads nothing and takes the receipt he sends', async () => {
    const h = facts(undefined)
    expect(await managerPayKeepsReceipt(h.conn, ME, 'tx-1', none, read({}))).toEqual({
      keep: false,
      prev: none,
    })
    expect(h.select).not.toHaveBeenCalled()
  })

  it('his own receipt is not kept: the mandatory receipt applies', async () => {
    const own = { receiptDocumentId: 'd-1', receiptUploadedBy: ME }
    const h = facts({ ...salary, ...own })
    expect(await managerPayKeepsReceipt(h.conn, ME, 'tx-1', none, read(own))).toEqual({
      keep: false,
      prev: { receiptDocumentId: 'd-1', receiptExternalUrl: null },
    })
  })

  it('a row outside his scope is the scope 403, whatever he sends', async () => {
    for (const sent of [none, { ...none, receiptExternalUrl: 'https://his/r' }]) {
      expect(
        await asyncCodeOf(
          managerPayKeepsReceipt(facts(undefined).conn, ME, 'tx-1', sent, read(adminLink)),
        ),
      ).toEqual(OUT_OF_SCOPE)
    }
  })

  const NOT_PENDING = { status: 400, code: 'FINANCE_TRANSACTION_NOT_PENDING' }
  it.each([
    [
      'a receipt that moved since the caller read it',
      { ...salary, ...adminLink },
      read({ receiptExternalUrl: 'https://old/r' }),
      RECEIPT_CHANGED,
    ],
    ['a receipt removed since the caller read it', salary, read(adminLink), RECEIPT_CHANGED],
    [
      'a status that moved since the caller read it',
      { ...salary, ...adminLink, status: 'PAID' },
      read(adminLink),
      NOT_PENDING,
    ],
    [
      'a row deleted and re-receipted since the caller read it',
      { ...salary, receiptExternalUrl: 'https://new/r', deletedAt: GONE },
      read(adminLink),
      NOT_PENDING,
    ],
  ])('%s: the not-pending 400 first, else the 409', async (_l, row, caller, expected) => {
    const h = facts(row)
    expect(await asyncCodeOf(managerPayKeepsReceipt(h.conn, ME, 'tx-1', none, caller))).toEqual(
      expected,
    )
  })

  it('a salary no longer PENDING whose kept receipt he overrides is the not-pending 400', async () => {
    const h = facts({ ...salary, ...adminLink, status: 'PAID' })
    const sent = { ...none, receiptExternalUrl: 'https://his/r' }
    expect(await asyncCodeOf(managerPayKeepsReceipt(h.conn, ME, 'tx-1', sent))).toEqual(NOT_PENDING)
  })

  it('with no caller read (a settle) the facts decide and are the compare base', async () => {
    const h = facts({
      ...salary,
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      ...adminLink,
    })
    expect(await managerPayKeepsReceipt(h.conn, ME, 'tx-1', none)).toEqual({
      keep: true,
      prev: { receiptDocumentId: null, receiptExternalUrl: 'https://admin/r' },
    })
    const empty = facts({ ...salary, type: 'SENIOR_PENDING_PAYOUT' })
    expect(await managerPayKeepsReceipt(empty.conn, ME, 'tx-1', none)).toEqual({
      keep: false,
      prev: none,
    })
    expect(
      await asyncCodeOf(managerPayKeepsReceipt(facts(undefined).conn, ME, 'tx-1', none)),
    ).toEqual(OUT_OF_SCOPE)
  })

  describe('a settle (fix round 10, CPY-L-1)', () => {
    const pendingIou = { ...iou, ...adminLink }
    const his = { ...none, receiptExternalUrl: 'https://his/r' }
    it.each([
      ['his live IOU (a stale dialog)', pendingIou, RECEIPT_CHANGED],
      [
        'his settled IOU',
        { ...pendingIou, status: 'PAID' },
        { status: 400, code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING' },
      ],
      [
        'his deleted IOU',
        { ...pendingIou, deletedAt: GONE },
        { status: 400, code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING' },
      ],
    ])('a receipt he sends over a foreign one on %s', async (_l, row, expected) => {
      expect(await asyncCodeOf(managerPayKeepsReceipt(facts(row).conn, ME, 'tx-1', his))).toEqual(
        expected,
      )
    })

    it('his own receipt replaced by his new one is no refusal', async () => {
      const own = { ...iou, receiptDocumentId: 'd-1', receiptUploadedBy: ME }
      expect(await managerPayKeepsReceipt(facts(own).conn, ME, 'tx-1', his)).toEqual({
        keep: false,
        prev: { receiptDocumentId: 'd-1', receiptExternalUrl: null },
      })
    })
  })
})
