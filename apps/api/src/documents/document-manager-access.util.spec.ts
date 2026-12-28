import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentCategory } from '@crm/shared'

const scope = vi.hoisted(() => ({
  getManagerScope: vi.fn(),
  getManagerProjectIds: vi.fn(),
}))
vi.mock('../common/manager-scope', () => scope)
const writes = vi.hoisted(() => ({ assertManagerMayWriteUser: vi.fn() }))
vi.mock('../users/manager-user-writes', () => writes)
// D-RECEIPT: the receipt row gate, spied; the real refusal shape is kept.
const cash = vi.hoisted(() => ({ assertManagerReceiptUpload: vi.fn() }))
vi.mock('../finance/manager-cash-write.policy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../finance/manager-cash-write.policy')>()),
  assertManagerReceiptUpload: cash.assertManagerReceiptUpload,
}))
// The real upload matrix, spied: a MANAGER and an unnamed role are refused alike, so only the
// recorded role shows which one the gate asked for.
vi.mock('./document-upload-rbac.util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./document-upload-rbac.util')>()
  return { ...actual, assertCanUpload: vi.fn(actual.assertCanUpload) }
})

import { nonDeletedTransactions, projects, users } from '../database/schema'
import {
  assertManagerMayUpload,
  formerPartnerReadsReceipt,
  getManagerDocumentScope,
  managerSeesDocument,
  managerVisibilityClauses,
} from './document-manager-access.util'
import { assertCanUpload } from './document-upload-rbac.util'

const dialect = new PgDialect()
const render = (q: SQL) => {
  const { sql, params } = dialect.sqlToQuery(q)
  return { sql, params }
}
const CAT = '"documents"."category"'
const OWN = '"documents"."owner_id"'
const PROJ = '"documents"."project_id"'

const MGR = 'mgr-1'
const SCOPE = { userIds: ['u-1', 'u-2'], projectIds: ['p-1'] }
const EMPTY = { userIds: [], projectIds: [] }

function makeDb(rows: { id: string; role: string }[]) {
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue(rows),
  }
  const select = vi.fn(() => chain)
  return { db: { db: { select } }, select, chain }
}

beforeEach(() => {
  scope.getManagerScope.mockReset()
  scope.getManagerProjectIds.mockReset()
  writes.assertManagerMayWriteUser.mockReset()
  cash.assertManagerReceiptUpload.mockReset()
})

describe('getManagerDocumentScope', () => {
  it('keeps the readable users of a role he may read, and his live projects', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set(['u-1', 'adm', 'u-2']) })
    scope.getManagerProjectIds.mockResolvedValue(['p-1'])
    const { db, select, chain } = makeDb([
      { id: 'u-1', role: 'JUNIOR' },
      { id: 'adm', role: 'ADMIN' },
      { id: 'u-2', role: 'SENIOR' },
    ])
    expect(await getManagerDocumentScope(db as never, MGR)).toEqual({
      userIds: ['u-1', 'u-2'],
      projectIds: ['p-1'],
    })
    expect(scope.getManagerScope).toHaveBeenCalledWith(db, MGR)
    expect(scope.getManagerProjectIds).toHaveBeenCalledWith(db, MGR)
    expect(select).toHaveBeenCalledWith({ id: expect.anything(), role: expect.anything() })
    expect(chain.where).toHaveBeenCalledTimes(1)
    expect(render(chain.where.mock.calls[0]![0] as SQL).params).toEqual(['u-1', 'adm', 'u-2'])
  })

  it('an empty read scope never queries the users', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set() })
    scope.getManagerProjectIds.mockResolvedValue([])
    const { db, select } = makeDb([])
    expect(await getManagerDocumentScope(db as never, MGR)).toEqual(EMPTY)
    expect(select).not.toHaveBeenCalled()
  })
})

describe('managerVisibilityClauses', () => {
  const sqls = (s: typeof SCOPE, c?: DocumentCategory) =>
    managerVisibilityClauses(s, c).map((q) => render(q))

  it('no category: RESUME and SCAN of his people, CONTRACT of his projects, every LOGO', () => {
    expect(sqls(SCOPE)).toEqual([
      { sql: `(${CAT} = $1 and ${OWN} in ($2, $3))`, params: ['RESUME', 'u-1', 'u-2'] },
      { sql: `(${CAT} = $1 and ${OWN} in ($2, $3))`, params: ['SCAN', 'u-1', 'u-2'] },
      { sql: `(${CAT} = $1 and ${PROJ} in ($2))`, params: ['CONTRACT', 'p-1'] },
      { sql: `${CAT} = $1`, params: ['LOGO'] },
    ])
  })

  it.each([
    ['RESUME', 'RESUME'],
    ['SCAN', 'SCAN'],
    ['CONTRACT', 'CONTRACT'],
    ['LOGO', 'LOGO'],
  ] as const)('category %s: only its own clause', (category, param) => {
    const r = sqls(SCOPE, category)
    expect(r).toHaveLength(1)
    expect(r[0]!.params[0]).toBe(param)
  })

  it.each(['RECEIPT', 'AVATAR', 'INVOICE'] as const)(
    'category %s: no clause (his own rows come from the shared clauses)',
    (category) => {
      expect(sqls(SCOPE, category)).toEqual([])
    },
  )

  it('an empty scope: only the LOGO clause, never an empty IN list', () => {
    expect(sqls(EMPTY)).toEqual([{ sql: `${CAT} = $1`, params: ['LOGO'] }])
  })
})

describe('managerSeesDocument', () => {
  const doc = (category: DocumentCategory, ownerId = 'u-1', projectId: string | null = null) => ({
    category,
    ownerId,
    projectId,
  })

  it.each([
    ['RESUME of his person', doc('RESUME'), true],
    ['SCAN of his person', doc('SCAN', 'u-2'), true],
    ['RESUME of someone else', doc('RESUME', 'x'), false],
    ['SCAN of someone else', doc('SCAN', 'x'), false],
    ['CONTRACT of his project', doc('CONTRACT', 'x', 'p-1'), true],
    ['CONTRACT of another project', doc('CONTRACT', 'u-1', 'p-x'), false],
    ['CONTRACT without a project', doc('CONTRACT', 'u-1', null), false],
    ['LOGO', doc('LOGO', 'x'), true],
    ['RECEIPT of his person', doc('RECEIPT'), false],
    ['AVATAR of his person', doc('AVATAR'), false],
    ['INVOICE of his person', doc('INVOICE'), false],
  ] as const)('%s → %s', (_n, d, expected) => {
    expect(managerSeesDocument(SCOPE, d)).toBe(expected)
  })

  it('CONTRACT: any one of his projects is enough; no project of his sees none', () => {
    const two = { userIds: [], projectIds: ['p-1', 'p-2'] }
    expect(managerSeesDocument(two, doc('CONTRACT', 'x', 'p-2'))).toBe(true)
    expect(managerSeesDocument(EMPTY, doc('CONTRACT', 'x', 'p-1'))).toBe(false)
  })
})

describe('assertManagerMayUpload', () => {
  const refused = new Error('not exclusive')

  it.each(['RESUME', 'SCAN'] as const)(
    '%s for another user of a role he reads asks the exclusively-mine gate',
    async (category) => {
      writes.assertManagerMayWriteUser.mockResolvedValue(undefined)
      const { db, select, chain } = makeDb([{ id: 'u-1', role: 'JUNIOR' }])
      await expect(assertManagerMayUpload(db as never, MGR, category, 'u-1')).resolves.toBe(
        undefined,
      )
      expect(writes.assertManagerMayWriteUser).toHaveBeenCalledWith(db, MGR, 'u-1')
      expect(select).toHaveBeenCalledWith({ role: expect.anything() })
      expect(render(chain.where.mock.calls[0]![0] as SQL).params).toEqual(['u-1'])
    },
  )

  it('a refused gate is his refusal', async () => {
    writes.assertManagerMayWriteUser.mockRejectedValue(refused)
    const { db } = makeDb([{ id: 'u-1', role: 'JUNIOR' }])
    await expect(assertManagerMayUpload(db as never, MGR, 'RESUME', 'u-1')).rejects.toBe(refused)
  })

  // #1595 SO-1: the exclusively-mine gate passes, but he could not read the document afterwards.
  it.each([
    ['RESUME', [{ id: 'u-1', role: 'ADMIN' }]],
    ['SCAN', [{ id: 'u-1', role: 'ACCOUNTANT' }]],
    ['RESUME', []],
  ] as const)(
    '%s for an owner he may not read (%j) is refused like a stranger',
    async (category, rows) => {
      writes.assertManagerMayWriteUser.mockResolvedValue(undefined)
      const { db } = makeDb([...rows])
      await expect(assertManagerMayUpload(db as never, MGR, category, 'u-1')).rejects.toMatchObject(
        {
          response: expect.objectContaining({
            code: 'MANAGER_USER_NOT_EXCLUSIVE',
            statusCode: 403,
          }),
        },
      )
    },
  )

  it('his own avatar passes the upload matrix', async () => {
    await expect(assertManagerMayUpload({} as never, MGR, 'AVATAR', MGR)).resolves.toBe(undefined)
    expect(writes.assertManagerMayWriteUser).not.toHaveBeenCalled()
    expect(assertCanUpload).toHaveBeenLastCalledWith('MANAGER', MGR, 'AVATAR', MGR)
  })

  it.each([
    ['RESUME', MGR, 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN'],
    ['CONTRACT', 'u-1', 'DOCUMENT_UPLOAD_CONTRACT_RESTRICTED'],
    ['LOGO', 'u-1', 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN'],
    ['INVOICE', MGR, 'DOCUMENT_UPLOAD_INVOICE_FORBIDDEN'],
    ['AVATAR', 'u-1', 'DOCUMENT_UPLOAD_AVATAR_SELF_ONLY'],
  ] as const)('%s for %s: refused by the upload matrix (%s)', async (category, owner, code) => {
    await expect(assertManagerMayUpload({} as never, MGR, category, owner)).rejects.toMatchObject({
      response: expect.objectContaining({ code, statusCode: 403 }),
    })
    expect(writes.assertManagerMayWriteUser).not.toHaveBeenCalled()
  })
})

// Owner D-RECEIPT (PR 7b; fix round 4 SR-M-5 + SO-3): a MANAGER uploads a RECEIPT file for himself on
// a row a bind path accepts for him (`isManagerReceiptBindable(…, 'upload')`), naming no project but
// that row's own, before any storage write. No row named is out of scope.
describe('assertManagerMayUpload — RECEIPT (D-RECEIPT)', () => {
  const db = { db: { tag: 'drizzle' } }
  const OUT_OF_SCOPE = {
    response: expect.objectContaining({
      code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
      statusCode: 403,
    }),
  }

  it('his own receipt on a receipt row of his passes through the receipt row gate', async () => {
    await expect(
      assertManagerMayUpload(db as never, MGR, 'RECEIPT', MGR, 'tx-1', 'p-1'),
    ).resolves.toBeUndefined()
    expect(cash.assertManagerReceiptUpload).toHaveBeenCalledWith(db.db, MGR, 'tx-1', 'p-1')
  })

  it('a refused row is the refusal of that gate', async () => {
    const refused = new Error('scope')
    cash.assertManagerReceiptUpload.mockRejectedValue(refused)
    await expect(assertManagerMayUpload(db as never, MGR, 'RECEIPT', MGR, 'tx-9')).rejects.toBe(
      refused,
    )
  })

  it('no row named is the scope 403, without a read', async () => {
    await expect(assertManagerMayUpload(db as never, MGR, 'RECEIPT', MGR)).rejects.toMatchObject(
      OUT_OF_SCOPE,
    )
    expect(cash.assertManagerReceiptUpload).not.toHaveBeenCalled()
  })

  it('a receipt for another owner is refused before any read', async () => {
    await expect(
      assertManagerMayUpload(db as never, MGR, 'RECEIPT', 'u-1', 'tx-1'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'DOCUMENT_UPLOAD_RECEIPT_SELF_ONLY',
        statusCode: 403,
      }),
    })
    expect(cash.assertManagerReceiptUpload).not.toHaveBeenCalled()
  })

  it('a row id changes nothing for another category', async () => {
    await expect(
      assertManagerMayUpload({} as never, MGR, 'AVATAR', MGR, 'tx-1'),
    ).resolves.toBeUndefined()
    expect(cash.assertManagerReceiptUpload).not.toHaveBeenCalled()
  })
})

// Former partner history (design 2026-12-12 §5.1, fix round 1 F2): the read-only RECEIPT exception.
// Owner 2026-12-27: a MANAGER uploads a logo for a project they manage.
describe('assertManagerMayUpload: LOGO', () => {
  // Like Postgres, the double answers only the selected columns.
  const projectDb = (rows: { managerId: string | null; archivedAt: Date | null }[]) => {
    const where = vi.fn()
    const from = vi.fn(() => ({ where }))
    const select = vi.fn((cols: object) => {
      where.mockResolvedValue(
        rows.map((row) => Object.fromEntries(Object.entries(row).filter(([k]) => k in cols))),
      )
      return { from }
    })
    return { db: { db: { select } } as never, select, from, where }
  }
  const OUT_OF_SCOPE = {
    response: expect.objectContaining({ code: 'MANAGER_PROJECT_OUT_OF_SCOPE', statusCode: 403 }),
  }

  it('a live project of the manager passes, read by the id the upload names', async () => {
    const { db, from, where } = projectDb([{ managerId: MGR, archivedAt: null }])
    await expect(
      assertManagerMayUpload(db, MGR, 'LOGO', MGR, undefined, 'p-1'),
    ).resolves.toBeUndefined()
    expect(from).toHaveBeenCalledWith(projects)
    expect(render(where.mock.calls[0]![0] as SQL)).toEqual({
      sql: '"projects"."id" = $1',
      params: ['p-1'],
    })
  })

  it.each([
    ["another manager's project", [{ managerId: 'mgr-2', archivedAt: null }]],
    ['a project without a manager', [{ managerId: null, archivedAt: null }]],
    ['an archived project of the manager', [{ managerId: MGR, archivedAt: new Date(0) }]],
    ['an unknown project', []],
  ])('%s is the scope 403', async (_name, rows) => {
    const { db } = projectDb(rows)
    await expect(
      assertManagerMayUpload(db, MGR, 'LOGO', MGR, undefined, 'p-1'),
    ).rejects.toMatchObject(OUT_OF_SCOPE)
  })

  it.each([undefined, null])('no project (%s) passes without a read', async (projectId) => {
    const { db, select } = projectDb([])
    await expect(
      assertManagerMayUpload(db, MGR, 'LOGO', MGR, undefined, projectId),
    ).resolves.toBeUndefined()
    expect(select).not.toHaveBeenCalled()
  })

  it.each([
    ['LOGO', 'u-1', 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN'],
    ['CONTRACT', MGR, 'DOCUMENT_UPLOAD_CONTRACT_RESTRICTED'],
    ['INVOICE', MGR, 'DOCUMENT_UPLOAD_INVOICE_FORBIDDEN'],
    ['RESUME', MGR, 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN'],
    ['SCAN', MGR, 'DOCUMENT_UPLOAD_CATEGORY_FORBIDDEN'],
  ] as const)('a live project of the manager opens no %s for %s', async (category, owner, code) => {
    const { db, select } = projectDb([{ managerId: MGR, archivedAt: null }])
    await expect(
      assertManagerMayUpload(db, MGR, category, owner, undefined, 'p-1'),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code, statusCode: 403 }) })
    expect(select).not.toHaveBeenCalled()
  })
})

describe('formerPartnerReadsReceipt', () => {
  /** `adminUntil`: his `users` row; `txRows`: what the pre-cutoff receipt-row lookup finds. */
  function receiptDb(adminUntil: string | null, txRows: { id: string }[]) {
    const wheres: SQL[] = []
    const tables: unknown[] = []
    const select = vi.fn(() => ({
      from: (table: unknown) => ({
        where: (where: SQL) => ({
          limit: async () => {
            tables.push(table)
            if (table === users) return [{ adminUntil }]
            wheres.push(where)
            return txRows
          },
        }),
      }),
    }))
    return { db: { db: { select } }, select, wheres, tables }
  }
  const receipt = { id: 'doc-1', category: 'RECEIPT' as DocumentCategory }

  it('a former partner reads the receipt of a live pre-cutoff row, whoever uploaded it', async () => {
    const { db, select, wheres, tables } = receiptDb('2026-11-30', [{ id: 'tx-1' }])
    await expect(formerPartnerReadsReceipt(db as never, MGR, receipt)).resolves.toBe(true)
    expect(wheres).toHaveLength(1)
    // the VIEW, so a deleted row never admits its receipt
    expect(tables).toEqual([users, nonDeletedTransactions])
    // The lookup projects the row id only (the real-DB proof: manager-money-read.rbac.integration).
    const cols = (select.mock.lastCall as unknown[] | undefined)?.[0] as Record<string, unknown>
    expect(Object.keys(cols)).toEqual(['id'])
    // A view column is a fresh proxy per access: compare its name, not its identity.
    expect((cols.id as { name?: string }).name).toBe('id')
    const { sql, params } = render(wheres[0]!)
    expect(sql).toBe(
      '("non_deleted_transactions"."receipt_document_id" = $1 and "non_deleted_transactions"."period_month" <= $2)',
    )
    expect(params).toEqual(['doc-1', '2026-11'])
  })

  it('no live pre-cutoff row carries it: refused', async () => {
    const { db } = receiptDb('2026-11-30', [])
    await expect(formerPartnerReadsReceipt(db as never, MGR, receipt)).resolves.toBe(false)
  })

  it('a plain manager (no admin_until) is refused before any receipt lookup', async () => {
    const { db, wheres } = receiptDb(null, [{ id: 'tx-1' }])
    await expect(formerPartnerReadsReceipt(db as never, MGR, receipt)).resolves.toBe(false)
    expect(wheres).toHaveLength(0)
  })

  it.each(['RESUME', 'SCAN', 'CONTRACT', 'AVATAR', 'INVOICE', 'LOGO'] as const)(
    'a %s document is never his through this rule, without a read',
    async (category) => {
      const { db, select } = receiptDb('2026-11-30', [{ id: 'tx-1' }])
      await expect(
        formerPartnerReadsReceipt(db as never, MGR, { id: 'doc-1', category }),
      ).resolves.toBe(false)
      expect(select).not.toHaveBeenCalled()
    },
  )
})
