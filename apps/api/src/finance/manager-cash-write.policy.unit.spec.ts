import { ForbiddenException, HttpException } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { projects, transactions, users } from '../database/schema'

import {
  allowedCashPartySql,
  assertAdminOnlyCash,
  assertCashPartyAllowed,
  assertCashWriterRole,
  assertManagerCashParty,
  assertManagerCashPartyAllowed,
  assertManagerCashScope,
  assertManagerIouScope,
  assertManagerOwnReplay,
  assertManagerPayoutInScope,
  assertManagerPeriodOpen,
  assertManagerProjectInScope,
  assertManagerProjectLive,
  assertManagerRowInScope,
  assertManagerSalaryReceiver,
  assertManagerSettleRequest,
  isManagerOwnReceipt,
  isManagerSalaryReceiver,
  loadManagerRowFacts,
  type ManagerRowFacts,
  managerClaimPredicates,
  managerConfirmablePayoutIds,
  managerIouIdsInScope,
  managerPaidRowSql,
  managerPayoutIdsInScope,
  managerReceiptWriteGuard,
  receiptWriteGuard,
  managerSettleableIouIds,
  resolveCashWriteTxDate,
} from './manager-cash-write.policy'
import { managerWriteScope } from './manager-money-scope.util'

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as const
const MANAGER = { id: 'manager-1', role: 'MANAGER' } as const
const OTHER_ROLES = ['SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT', 'DROP'] as const

function codeOf(fn: () => unknown): { status: number; code: unknown } | null {
  try {
    fn()
    return null
  } catch (error) {
    if (!(error instanceof HttpException)) throw error
    const body = error.getResponse() as { code?: unknown }
    return { status: error.getStatus(), code: body.code }
  }
}

describe('assertCashWriterRole', () => {
  it('lets ADMIN and MANAGER through', () => {
    expect(() => assertCashWriterRole(ADMIN)).not.toThrow()
    expect(() => assertCashWriterRole(MANAGER)).not.toThrow()
  })

  it.each(OTHER_ROLES)('refuses %s with the bare ForbiddenException it always had', (role) => {
    expect(() => assertCashWriterRole({ id: 'x', role })).toThrow(ForbiddenException)
    expect(codeOf(() => assertCashWriterRole({ id: 'x', role }))?.code).toBeUndefined()
  })
})

describe('assertManagerCashScope', () => {
  const mine = { managerId: MANAGER.id, periodMonth: '2026-12' }

  it('lets ADMIN write any row, even a legacy one with no manager', () => {
    expect(() =>
      assertManagerCashScope(ADMIN, [{ managerId: null, periodMonth: '2026-01' }]),
    ).not.toThrow()
  })

  it('lets a MANAGER write a post-cutoff row of his own snapshot', () => {
    expect(() => assertManagerCashScope(MANAGER, [mine])).not.toThrow()
  })

  it.each([
    ['another manager snapshot', { managerId: 'manager-2', periodMonth: '2026-12' }],
    ['no manager snapshot', { managerId: null, periodMonth: '2026-12' }],
    ['his own row in the last legacy month', { managerId: MANAGER.id, periodMonth: '2026-11' }],
  ])('refuses a MANAGER on %s with the scope code (403)', (_label, row) => {
    expect(codeOf(() => assertManagerCashScope(MANAGER, [row]))).toEqual({
      status: 403,
      code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    })
  })

  it('refuses a MANAGER on an empty row set', () => {
    expect(codeOf(() => assertManagerCashScope(MANAGER, []))?.code).toBe(
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
  })

  it('refuses any other role with the scope code', () => {
    expect(codeOf(() => assertManagerCashScope({ id: 'x', role: 'SENIOR' }, [mine]))?.code).toBe(
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
  })
})

describe('assertManagerCashParty', () => {
  it('never constrains ADMIN', () => {
    expect(() => assertManagerCashParty(ADMIN, 'someone-else')).not.toThrow()
    expect(() => assertManagerCashParty(ADMIN, null)).not.toThrow()
  })

  it('lets a MANAGER name himself', () => {
    expect(() => assertManagerCashParty(MANAGER, MANAGER.id)).not.toThrow()
  })

  it('lets a MANAGER name himself in upper case (SO2-1: Zod `.uuid()` admits it)', () => {
    expect(() => assertManagerCashParty(MANAGER, MANAGER.id.toUpperCase())).not.toThrow()
  })

  it.each([
    ['another user', 'admin-1'],
    ['the company pool (no party)', null],
    ['an omitted party', undefined],
  ])('refuses a MANAGER naming %s (403)', (_label, party) => {
    expect(codeOf(() => assertManagerCashParty(MANAGER, party))).toEqual({
      status: 403,
      code: 'FINANCE_MANAGER_CASH_PARTY_NOT_SELF',
    })
  })
})

describe('assertAdminOnlyCash', () => {
  it('passes when the write is not ADMIN-only', () => {
    expect(() => assertAdminOnlyCash(MANAGER, false)).not.toThrow()
  })

  it('passes ADMIN on an ADMIN-only write', () => {
    expect(() => assertAdminOnlyCash(ADMIN, true)).not.toThrow()
  })

  it('refuses a MANAGER on an ADMIN-only write (403)', () => {
    expect(codeOf(() => assertAdminOnlyCash(MANAGER, true))).toEqual({
      status: 403,
      code: 'FINANCE_MANAGER_CASH_ADMIN_ONLY',
    })
  })
})

describe('assertManagerOwnReplay', () => {
  it('never constrains ADMIN, whoever made the row', () => {
    expect(() => assertManagerOwnReplay(ADMIN, { createdBy: 'someone-else' })).not.toThrow()
  })

  it('lets a MANAGER replay a row he made', () => {
    expect(() => assertManagerOwnReplay(MANAGER, { createdBy: MANAGER.id })).not.toThrow()
  })

  it.each([
    ['another user', 'admin-1'],
    ['no recorded author', null],
  ])('refuses a MANAGER replaying a row made by %s (403)', (_label, createdBy) => {
    expect(codeOf(() => assertManagerOwnReplay(MANAGER, { createdBy }))).toEqual({
      status: 403,
      code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    })
  })
})

describe('resolveCashWriteTxDate', () => {
  // 2026-12-20 12:00 Kyiv: the 31-day window reaches back to 2026-11-19.
  const now = new Date('2026-12-20T10:00:00.000Z')

  const dayOf = (
    user: typeof ADMIN | typeof MANAGER,
    txDate: string,
    backdateReason?: string,
    flow: 'EXECUTED' | 'PLANNED' = 'EXECUTED',
  ) =>
    resolveCashWriteTxDate(user, { txDate, backdateReason }, { now, flow })
      .txDate.toISOString()
      .slice(0, 10)

  it('asks an ADMIN for a reason when the date is older than the window', () => {
    expect(codeOf(() => dayOf(ADMIN, '2025-01-15'))).toEqual({
      status: 400,
      code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED',
    })
    expect(
      resolveCashWriteTxDate(
        ADMIN,
        { txDate: '2025-01-15', backdateReason: 'late invoice' },
        { now },
      ),
    ).toEqual({ txDate: new Date('2025-01-15T00:00:00.000Z'), backdateReason: 'late invoice' })
  })

  it('refuses an ADMIN future date, except on a planned row', () => {
    expect(codeOf(() => dayOf(ADMIN, '2026-12-25'))).toEqual({
      status: 400,
      code: 'FINANCE_TX_DATE_IN_FUTURE',
    })
    expect(dayOf(ADMIN, '2026-12-25', undefined, 'PLANNED')).toBe('2026-12-25')
  })

  it.each([ADMIN, MANAGER])('lets a $role date a row inside the window, with no reason', (user) => {
    expect(dayOf(user, '2026-12-10')).toBe('2026-12-10')
  })

  it('stamps today for a MANAGER who sends no date', () => {
    expect(resolveCashWriteTxDate(MANAGER, {}, { now })).toEqual({
      txDate: now,
      backdateReason: null,
    })
  })

  it('refuses a MANAGER date older than the window, as for any non-exempt role', () => {
    expect(codeOf(() => dayOf(MANAGER, '2026-10-01', 'a reason does not help'))).toEqual({
      status: 400,
      code: 'FINANCE_TX_DATE_TOO_OLD',
    })
  })

  it('refuses a MANAGER date in the future', () => {
    expect(codeOf(() => dayOf(MANAGER, '2026-12-25'))).toEqual({
      status: 400,
      code: 'FINANCE_TX_DATE_IN_FUTURE',
    })
  })
})

/** The WHERE of a recorded `findFirst` call, rendered by the real dialect. */
const whereOf = (findFirst: ReturnType<typeof vi.fn>) => {
  const args = findFirst.mock.calls[0]![0] as { where: unknown; columns: unknown }
  return { ...new PgDialect().sqlToQuery(args.where as never), columns: args.columns }
}

/** A query double: `findFirst` answers `row` for the one table the assert reads. */
const connWith = (table: 'projects' | 'transactions', row: unknown) => {
  const findFirst = vi.fn().mockResolvedValue(row)
  return { conn: { query: { [table]: { findFirst } } } as never, findFirst }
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

const OUT_OF_SCOPE = { status: 403, code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }

describe('assertManagerProjectLive', () => {
  it('passes a live project', async () => {
    const { conn, findFirst } = connWith('projects', { archivedAt: null })
    expect(await asyncCodeOf(assertManagerProjectLive(conn, 'p1'))).toBeNull()
    expect(findFirst).toHaveBeenCalledTimes(1)
    const read = whereOf(findFirst)
    expect(read.params).toEqual(['p1'])
    expect(read.sql).toContain(`"${projects.id.name}" = $1`)
    expect(read.columns).toEqual({ archivedAt: true })
  })

  it('refuses an archived project, a missing one, and no project, without a read for none', async () => {
    expect(
      await asyncCodeOf(
        assertManagerProjectLive(connWith('projects', { archivedAt: new Date() }).conn, 'p1'),
      ),
    ).toEqual(OUT_OF_SCOPE)
    expect(
      await asyncCodeOf(assertManagerProjectLive(connWith('projects', undefined).conn, 'p1')),
    ).toEqual(OUT_OF_SCOPE)
    const none = connWith('projects', { archivedAt: null })
    expect(await asyncCodeOf(assertManagerProjectLive(none.conn, null))).toEqual(OUT_OF_SCOPE)
    expect(none.findFirst).not.toHaveBeenCalled()
  })
})

// SO-2: the named project is read by id with exactly the columns the verdict needs.
describe('assertManagerProjectInScope', () => {
  it('passes his own live project, read by id with managerId + archivedAt', async () => {
    const { conn, findFirst } = connWith('projects', { managerId: MANAGER.id, archivedAt: null })
    expect(await asyncCodeOf(assertManagerProjectInScope(conn, MANAGER, 'p1'))).toBeNull()
    const read = whereOf(findFirst)
    expect(read.params).toEqual(['p1'])
    expect(read.sql).toContain(`"${projects.id.name}" = $1`)
    expect(read.columns).toEqual({ managerId: true, archivedAt: true })
  })

  it.each([
    ['unknown', undefined],
    ['archived', { managerId: MANAGER.id, archivedAt: new Date() }],
    ['another manager', { managerId: 'manager-2', archivedAt: null }],
  ])('refuses an %s project with the scope 403', async (_label, row) => {
    const { conn } = connWith('projects', row)
    expect(await asyncCodeOf(assertManagerProjectInScope(conn, MANAGER, 'p1'))).toEqual(
      OUT_OF_SCOPE,
    )
  })

  it('ADMIN: no read', async () => {
    const { conn, findFirst } = connWith('projects', undefined)
    expect(await asyncCodeOf(assertManagerProjectInScope(conn, ADMIN, 'p1'))).toBeNull()
    expect(findFirst).not.toHaveBeenCalled()
  })
})

/** A `select` double: records the WHERE and answers `rows`. */
const selectReturning = (rows: unknown[]) => {
  const wheres: unknown[] = []
  const select = vi.fn((_fields: unknown) => ({
    from: () => ({
      where: (w: unknown) => {
        wheres.push(w)
        return { limit: async () => rows }
      },
    }),
  }))
  return { conn: { select } as never, select, wheres }
}

// #1615 g3 (owner 2026-12-10): his archived project's rows are readable, never writable. The row
// facts feed the RECEIPT upload gate and his attach path, so they keep the archived-project clause.
describe('loadManagerRowFacts', () => {
  it('reads the row inside his scope with its project not archived', async () => {
    const wheres: unknown[] = []
    const chain = {
      from: () => chain,
      leftJoin: () => chain,
      where: (w: unknown) => {
        wheres.push(w)
        return { limit: async () => [] }
      },
    }
    const conn = { select: vi.fn(() => chain) } as never
    expect(await loadManagerRowFacts(conn, MANAGER.id, 'tx-1')).toBeUndefined()
    const read = new PgDialect().sqlToQuery(wheres[0] as never)
    expect(read.params).toEqual(expect.arrayContaining(['tx-1', MANAGER.id, '2026-11']))
    expect(read.sql).toContain('ap.archived_at is not null')
  })
})

describe('managerIouIdsInScope (SR-H-1: the project of the IOU)', () => {
  /** `row`: the source row the settle reads; `live`: the live projects the scope read finds. */
  const iouDb = (row: unknown, live: string[] = []) => {
    const wheres: unknown[] = []
    const findFirst = vi.fn().mockResolvedValue(row)
    const select = vi.fn((_fields: unknown) => ({
      from: () => ({
        where: async (w: unknown) => {
          wheres.push(w)
          return live.map((id) => ({ id }))
        },
      }),
    }))
    const conn = { select, query: { transactions: { findFirst } } } as never
    return { conn, select, findFirst, wheres }
  }
  const iou = (id: string, projectId: string | null, over: object = {}) => ({
    id,
    projectId,
    managerId: MANAGER.id,
    periodMonth: '2026-12',
    ...over,
  })

  it('reads the projects of all IOUs in one query and keeps the live ones', async () => {
    const h = iouDb(undefined, ['p-live'])
    const rows = [iou('a', 'p-live'), iou('b', 'p-archived'), iou('c', null), iou('d', 'p-live')]
    expect([...(await managerIouIdsInScope(h.conn, MANAGER, rows))]).toEqual(['a', 'c', 'd'])
    expect(h.select).toHaveBeenCalledTimes(1)
    expect(h.select).toHaveBeenCalledWith({ id: projects.id })
    const q = new PgDialect().sqlToQuery(h.wheres[0] as never)
    expect(q.sql).toBe('("projects"."id" in ($1, $2, $3) and "projects"."archived_at" is null)')
    expect(q.params).toEqual(['p-live', 'p-archived', 'p-live'])
  })

  it('leaves out an IOU outside his write scope, and never reads its project', async () => {
    const h = iouDb(undefined, ['p-1', 'p-2', 'p-3'])
    const rows = [
      iou('a', 'p-1'),
      iou('b', 'p-2', { managerId: 'manager-2' }),
      iou('c', 'p-3', { periodMonth: '2026-11' }),
      iou('d', null, { managerId: null }),
    ]
    expect([...(await managerIouIdsInScope(h.conn, MANAGER, rows))]).toEqual(['a'])
    expect(new PgDialect().sqlToQuery(h.wheres[0] as never).params).toEqual(['p-1'])
  })

  it.each([
    ['no IOU at all', [], []],
    ['only another manager’s IOU', [iou('a', 'p-1', { managerId: 'manager-2' })], []],
    ['his IOU with no project', [iou('a', null)], ['a']],
  ])('reads nothing for %s', async (_label, rows, expected) => {
    const h = iouDb(undefined)
    expect([...(await managerIouIdsInScope(h.conn, MANAGER, rows))]).toEqual(expected)
    expect(h.select).not.toHaveBeenCalled()
  })

  describe('assertManagerIouScope, the check of the settle', () => {
    it('never reads for ADMIN', async () => {
      const h = iouDb(undefined)
      expect(await asyncCodeOf(assertManagerIouScope(h.conn, ADMIN, 'tx-1'))).toBeNull()
      expect(h.findFirst).not.toHaveBeenCalled()
      expect(h.select).not.toHaveBeenCalled()
    })

    it('passes a MANAGER on his IOU of a live project, reading only its snapshot', async () => {
      const h = iouDb(iou('tx-1', 'p-1'), ['p-1'])
      expect(await asyncCodeOf(assertManagerIouScope(h.conn, MANAGER, 'tx-1'))).toBeNull()
      const read = whereOf(h.findFirst)
      expect(read.params).toEqual(['tx-1'])
      expect(read.sql).toContain(`"${transactions.id.name}" = $1`)
      expect(read.columns).toEqual({
        id: true,
        managerId: true,
        periodMonth: true,
        projectId: true,
      })
    })

    // PostgreSQL finds a uuid in any case; the row then carries it in lower case.
    it('passes him when the id came in upper case', async () => {
      const h = iouDb(iou('tx-1', 'p-1'), ['p-1'])
      expect(await asyncCodeOf(assertManagerIouScope(h.conn, MANAGER, 'TX-1'))).toBeNull()
    })

    it.each([
      ['an archived project', iou('tx-1', 'p-archived')],
      ['another manager, no project', iou('tx-1', null, { managerId: 'manager-2' })],
      ['another manager', iou('tx-1', 'p-1', { managerId: 'manager-2' })],
      ['a legacy month', iou('tx-1', 'p-1', { periodMonth: '2026-11' })],
      ['no snapshot', iou('tx-1', 'p-1', { managerId: null })],
      ['an unknown row', undefined],
    ])('refuses a MANAGER on %s (403)', async (_label, row) => {
      const h = iouDb(row, ['p-1'])
      expect(await asyncCodeOf(assertManagerIouScope(h.conn, MANAGER, 'tx-1'))).toEqual(
        OUT_OF_SCOPE,
      )
    })
  })

  it('managerSettleableIouIds, the flag of the reads, asks only for open IOUs', async () => {
    const open = { status: 'PENDING_PAYMENT' } as const
    const h = iouDb(undefined, ['p-1', 'p-2', 'p-3', 'p-4'])
    const rows = [
      { ...iou('senior', 'p-1'), ...open, type: 'SENIOR_PENDING_PAYOUT' as const },
      { ...iou('drop', 'p-2'), ...open, type: 'DROP_PENDING_PAYOUT' as const },
      { ...iou('paid', 'p-3'), status: 'PAID' as const, type: 'SENIOR_PENDING_PAYOUT' as const },
      { ...iou('payout', 'p-4'), ...open, type: 'PAYOUT' as const },
    ]
    expect([...(await managerSettleableIouIds(h.conn, MANAGER, rows))]).toEqual(['senior', 'drop'])
    expect(new PgDialect().sqlToQuery(h.wheres[0] as never).params).toEqual(['p-1', 'p-2'])
  })
})

describe('assertManagerSettleRequest', () => {
  const now = new Date('2026-12-20T10:00:00.000Z')
  const own = { fundingSource: 'ADMIN_PERSONAL' as const }

  it('never constrains ADMIN: company funding, another payer, an old date', () => {
    expect(
      codeOf(() =>
        assertManagerSettleRequest(
          ADMIN,
          { fundingSource: 'COMPANY_ACCOUNT', payerAdminId: 'a2', txDate: '2025-01-01' },
          now,
        ),
      ),
    ).toBeNull()
    expect(codeOf(() => assertManagerSettleRequest(ADMIN, undefined, now))).toBeNull()
    // Not even a malformed date: the ADMIN path validates it elsewhere, not here.
    expect(
      codeOf(() => assertManagerSettleRequest(ADMIN, { txDate: 'not-a-date' }, now)),
    ).toBeNull()
  })

  it('passes a MANAGER paying from his own pocket, by default or by naming himself, inside the window', () => {
    expect(codeOf(() => assertManagerSettleRequest(MANAGER, own, now))).toBeNull()
    expect(
      codeOf(() =>
        assertManagerSettleRequest(
          MANAGER,
          { ...own, payerAdminId: MANAGER.id, txDate: '2026-12-10' },
          now,
        ),
      ),
    ).toBeNull()
  })

  it('refuses a MANAGER with no funding or company funding (ADMIN only)', () => {
    const adminOnly = { status: 403, code: 'FINANCE_MANAGER_CASH_ADMIN_ONLY' }
    expect(codeOf(() => assertManagerSettleRequest(MANAGER, undefined, now))).toEqual(adminOnly)
    expect(
      codeOf(() => assertManagerSettleRequest(MANAGER, { fundingSource: 'COMPANY_ACCOUNT' }, now)),
    ).toEqual(adminOnly)
  })

  // D-SETTLE: the payer is the caller's check (`assertManagerCashPartyAllowed`), not this one.
  it('no longer checks the payer: a MANAGER naming an ADMIN payer passes here', () => {
    expect(
      codeOf(() => assertManagerSettleRequest(MANAGER, { ...own, payerAdminId: 'admin-1' }, now)),
    ).toBeNull()
  })

  it('measures the window from the given moment, not from the clock', () => {
    const longAgo = new Date('2025-06-10T10:00:00.000Z')
    expect(
      codeOf(() => assertManagerSettleRequest(MANAGER, { ...own, txDate: '2025-06-05' }, longAgo)),
    ).toBeNull()
  })

  it('refuses a MANAGER date older than the window', () => {
    expect(
      codeOf(() => assertManagerSettleRequest(MANAGER, { ...own, txDate: '2026-10-01' }, now)),
    ).toEqual({
      status: 400,
      code: 'FINANCE_TX_DATE_TOO_OLD',
    })
  })
})

describe('assertManagerRowInScope (SR-M-2: scope before not-found / type / status)', () => {
  const mine = { managerId: MANAGER.id, periodMonth: '2026-12' }

  it('never refuses ADMIN, even for a missing row', () => {
    expect(codeOf(() => assertManagerRowInScope(ADMIN, undefined))).toBeNull()
  })

  it('passes a MANAGER on his own post-cutoff row', () => {
    expect(codeOf(() => assertManagerRowInScope(MANAGER, mine))).toBeNull()
  })

  it.each([
    ['a missing row', undefined],
    ['another manager', { ...mine, managerId: 'manager-2' }],
    ['a legacy month', { ...mine, periodMonth: '2026-11' }],
  ])('refuses a MANAGER on %s with the same 403', (_label, row) => {
    expect(codeOf(() => assertManagerRowInScope(MANAGER, row))).toEqual(OUT_OF_SCOPE)
  })

  // Owner 2026-12-20: a salary without his snapshot passes the early gate only when the whole
  // `managerPayableSalaryScope` holds for it (`payableSalaryInScope`, read in SQL).
  it.each([
    ['no snapshot', null],
    ['another manager’s snapshot', 'manager-2'],
  ])('passes a MANAGER on a salary he may pay with %s', (_label, managerId) => {
    const row = { ...mine, managerId, payableSalaryInScope: true }
    expect(codeOf(() => assertManagerRowInScope(MANAGER, row))).toBeNull()
  })

  it.each([
    // Fix round 1, SR-M-1: a PAID, deleted or archived-receiver row reads `false`, so it answers the
    // scope 403 before any not-pending / receiver-archived error could tell it apart.
    ['a row outside the payable salary scope', { payableSalaryInScope: false }],
    ['an unread scope fact', {}],
    ['a null scope fact', { payableSalaryInScope: null }],
  ])('refuses a MANAGER on %s without his snapshot with the same 403', (_label, scopeFact) => {
    const row = { ...mine, managerId: 'manager-2', ...scopeFact }
    expect(codeOf(() => assertManagerRowInScope(MANAGER, row))).toEqual(OUT_OF_SCOPE)
  })
})

describe('isManagerSalaryReceiver / assertManagerSalaryReceiver (owner 2026-12-20)', () => {
  const JUNIOR = 'jr-1'

  it('reads one active JUNIOR or HR other than himself', async () => {
    const h = selectReturning([{ id: JUNIOR }])
    await expect(isManagerSalaryReceiver(h.conn, MANAGER.id, JUNIOR, '2026-12')).resolves.toBe(true)
    const q = new PgDialect().sqlToQuery(h.wheres[0] as never)
    expect(q.sql).toBe(
      '("users"."id" = $1 and "users"."id" <> $2 and "users"."role" in ($3, $4) and "users"."archived_at" is null)',
    )
    expect(q.params).toEqual([JUNIOR, MANAGER.id, 'JUNIOR', 'HR'])
    expect(h.select).toHaveBeenCalledWith({ id: users.id })
  })

  it('is false when no such person is read', async () => {
    const h = selectReturning([])
    await expect(isManagerSalaryReceiver(h.conn, MANAGER.id, JUNIOR, '2026-12')).resolves.toBe(
      false,
    )
  })

  it.each(['2026-11', '2025-01'])('is false for the legacy month %s, without a read', async (m) => {
    const h = selectReturning([{ id: JUNIOR }])
    await expect(isManagerSalaryReceiver(h.conn, MANAGER.id, JUNIOR, m)).resolves.toBe(false)
    expect(h.select).not.toHaveBeenCalled()
  })

  it('never constrains an ADMIN, and reads nothing for one', async () => {
    const h = selectReturning([])
    await expect(
      assertManagerSalaryReceiver(h.conn, ADMIN, JUNIOR, '2026-11'),
    ).resolves.toBeUndefined()
    expect(h.select).not.toHaveBeenCalled()
  })

  it('passes a MANAGER on a receiver inside the rule and is the scope 403 outside it', async () => {
    const inside = selectReturning([{ id: JUNIOR }])
    await expect(
      assertManagerSalaryReceiver(inside.conn, MANAGER, JUNIOR, '2026-12'),
    ).resolves.toBeUndefined()
    const outside = selectReturning([])
    await expect(
      assertManagerSalaryReceiver(outside.conn, MANAGER, JUNIOR, '2026-12'),
    ).rejects.toMatchObject({ status: 403, response: { code: OUT_OF_SCOPE.code } })
  })
})

describe('managerClaimPredicates (CR-H-2)', () => {
  it('adds nothing without a manager scope', () => {
    expect(managerClaimPredicates(undefined)).toEqual([])
  })

  it('matches his snapshot, a post-cutoff period and a live project (fix round 5, SO-4)', () => {
    const preds = managerClaimPredicates(MANAGER.id)
    expect(preds).toHaveLength(3)
    const [who, when, live] = preds.map((p) => new PgDialect().sqlToQuery(p))
    expect(who!.sql).toBe(`"transactions"."${transactions.managerId.name}" = $1`)
    expect(who!.params).toEqual([MANAGER.id])
    expect(when!.sql).toBe(`"transactions"."${transactions.periodMonth.name}" > $1`)
    expect(when!.params).toEqual(['2026-11'])
    expect(live!.sql).toBe(
      'not exists (select 1 from "projects" ap where ap.id = "transactions"."project_id" and ap.archived_at is not null)',
    )
    expect(live!.params).toEqual([])
  })
})

describe('managerReceiptWriteGuard (fix round 5, SO-4)', () => {
  const none = { receiptDocumentId: null, receiptExternalUrl: null }

  it('adds nothing for ADMIN', () => {
    expect(managerReceiptWriteGuard(ADMIN, { ...none, receiptDocumentId: 'd-1' })).toBeUndefined()
  })

  it('re-asserts his scope and that the row still has no receipt (a first attach)', () => {
    const q = new PgDialect().sqlToQuery(managerReceiptWriteGuard(MANAGER, none)!)
    expect(q.sql).toContain('"transactions"."manager_id" = $')
    expect(q.sql).toContain('"transactions"."receipt_document_id" is null')
    expect(q.sql).toContain('"transactions"."receipt_external_url" is null')
    expect(q.sql).not.toContain('"transactions"."status" <>')
    // Owner 2026-12-20: the whole write scope, so his pay of another manager's junior matches too.
    expect(q.sql).toContain(new PgDialect().sqlToQuery(managerWriteScope(MANAGER.id)).sql)
    // #1615 g3: his read scope now includes archived projects; the write still refuses them.
    expect(q.sql).toContain('ap.archived_at is not null')
  })

  it('compares-and-sets the receipt he read and refuses a row turned PAID (a replace)', () => {
    const q = new PgDialect().sqlToQuery(
      managerReceiptWriteGuard(MANAGER, { receiptDocumentId: 'd-1', receiptExternalUrl: null })!,
    )
    expect(q.sql).toContain('"transactions"."receipt_document_id" = $')
    expect(q.sql).toContain('"transactions"."receipt_external_url" is null')
    expect(q.sql).toContain('"transactions"."status" <> $')
    expect(q.params).toEqual(expect.arrayContaining([MANAGER.id, 'd-1', 'PAID']))
  })

  it('compares-and-sets a link he read', () => {
    const q = new PgDialect().sqlToQuery(
      managerReceiptWriteGuard(MANAGER, {
        receiptDocumentId: null,
        receiptExternalUrl: 'https://r',
      })!,
    )
    expect(q.sql).toContain('"transactions"."receipt_document_id" is null')
    expect(q.sql).toContain('"transactions"."receipt_external_url" = $')
    expect(q.params).toEqual(expect.arrayContaining(['https://r', 'PAID']))
  })
})

describe('receiptWriteGuard', () => {
  const none = { receiptDocumentId: null, receiptExternalUrl: null }
  const link = { ...none, receiptExternalUrl: 'https://r' }
  const AUTHOR = { id: 'senior-1', role: 'SENIOR' } as const

  it.each([link, { ...none, receiptDocumentId: 'd-1' }])(
    'an author replaces only while the row is not PAID (%o)',
    (prev) => {
      const q = new PgDialect().sqlToQuery(receiptWriteGuard(AUTHOR, prev)!)
      expect(q.sql).toBe('"transactions"."status" <> $1')
      expect(q.params).toEqual(['PAID'])
    },
  )

  it('adds nothing for an ADMIN, nor for the first receipt of an author', () => {
    expect(receiptWriteGuard(ADMIN, link)).toBeUndefined()
    expect(receiptWriteGuard(AUTHOR, none)).toBeUndefined()
  })
})

describe('assertManagerPeriodOpen (SO-1)', () => {
  it('never refuses ADMIN', () => {
    expect(codeOf(() => assertManagerPeriodOpen(ADMIN, '2026-11'))).toBeNull()
  })

  it('passes a MANAGER on the first post-cutoff month and refuses the legacy one', () => {
    expect(codeOf(() => assertManagerPeriodOpen(MANAGER, '2026-12'))).toBeNull()
    expect(codeOf(() => assertManagerPeriodOpen(MANAGER, '2026-11'))).toEqual(OUT_OF_SCOPE)
  })
})

describe('managerPayoutIdsInScope (SR-H-1: every project of the batch)', () => {
  const selectWith = (rows: unknown[]) => {
    const wheres: unknown[] = []
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      where: async (w: unknown) => {
        wheres.push(w)
        return rows
      },
    }
    const select = vi.fn((_fields: unknown) => chain)
    return { conn: { select } as never, select, wheres }
  }
  const payout = (id: string, payoutRequestId: string | null, over: object = {}) => ({
    id,
    payoutRequestId,
    managerId: MANAGER.id,
    periodMonth: '2026-12',
    ...over,
  })

  it('reads the batches of all payouts in one query and drops only the archived ones', async () => {
    // `req-1` holds an income of an archived project; `po-3` has no request and is archived itself.
    const h = selectWith([
      { id: 'income-9', payoutRequestId: 'req-1' },
      { id: 'po-3', payoutRequestId: null },
    ])
    const rows = [
      payout('po-1', 'req-1'),
      payout('po-2', 'req-2'),
      payout('po-3', null),
      payout('po-4', null),
    ]
    expect([...(await managerPayoutIdsInScope(h.conn, MANAGER, rows))]).toEqual(['po-2', 'po-4'])
    expect(h.select).toHaveBeenCalledTimes(1)
    expect(h.select).toHaveBeenCalledWith({
      id: transactions.id,
      payoutRequestId: transactions.payoutRequestId,
    })
    const q = new PgDialect().sqlToQuery(h.wheres[0] as never)
    expect(q.sql).toBe(
      '(("transactions"."payout_request_id" in ($1, $2, $3, $4) or "transactions"."id" in ($5, $6, $7, $8)) and "projects"."archived_at" is not null)',
    )
    const batches = ['req-1', 'req-2', 'po-3', 'po-4']
    expect(q.params).toEqual([...batches, ...batches])
  })

  it('leaves out a payout outside his write scope, and never reads its batch', async () => {
    const h = selectWith([])
    const rows = [
      payout('po-1', 'req-1'),
      payout('po-2', 'req-2', { managerId: 'manager-2' }),
      payout('po-3', 'req-3', { periodMonth: '2026-11' }),
    ]
    expect([...(await managerPayoutIdsInScope(h.conn, MANAGER, rows))]).toEqual(['po-1'])
    expect(new PgDialect().sqlToQuery(h.wheres[0] as never).params).toEqual(['req-1', 'req-1'])
  })

  it.each([
    ['no payout at all', []],
    ['only another manager’s payout', [payout('po-1', 'req-1', { managerId: 'manager-2' })]],
  ])('reads nothing for %s', async (_label, rows) => {
    const h = selectWith([])
    expect((await managerPayoutIdsInScope(h.conn, MANAGER, rows)).size).toBe(0)
    expect(h.select).not.toHaveBeenCalled()
  })

  describe('assertManagerPayoutInScope, the check of the confirmation', () => {
    it.each([
      ['a payout of no manager', payout('po-1', 'req-1', { managerId: null })],
      ['a missing row', undefined],
    ])('never reads or refuses for ADMIN: %s', async (_label, row) => {
      const h = selectWith([])
      expect(await asyncCodeOf(assertManagerPayoutInScope(h.conn, ADMIN, row))).toBeNull()
      expect(h.select).not.toHaveBeenCalled()
    })

    it('passes a MANAGER on his payout of a live batch', async () => {
      const h = selectWith([])
      const row = payout('po-1', 'req-1')
      expect(await asyncCodeOf(assertManagerPayoutInScope(h.conn, MANAGER, row))).toBeNull()
      expect(h.select).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['an archived project in the batch', payout('po-1', 'req-1')],
      ['another manager’s payout', payout('po-1', 'req-2', { managerId: 'manager-2' })],
      ['a missing row', undefined],
    ])('answers a MANAGER the scope 403 on %s', async (_label, row) => {
      const h = selectWith([{ id: 'income-9', payoutRequestId: 'req-1' }])
      expect(await asyncCodeOf(assertManagerPayoutInScope(h.conn, MANAGER, row))).toEqual(
        OUT_OF_SCOPE,
      )
    })
  })

  describe('managerConfirmablePayoutIds, the flag of the reads', () => {
    const awaiting = { type: 'PAYOUT', status: 'PENDING_PAYMENT' } as const

    it('asks the scope only for payouts that await the payment', async () => {
      const h = selectWith([{ id: 'income-9', payoutRequestId: 'req-2' }])
      const rows = [
        { ...payout('po-1', 'req-1'), ...awaiting },
        { ...payout('po-2', 'req-2'), ...awaiting },
        { ...payout('po-3', 'req-3'), ...awaiting, status: 'PAID' as const },
        { ...payout('po-4', 'req-4'), ...awaiting, type: 'SENIOR_PENDING_PAYOUT' as const },
      ]
      expect([...(await managerConfirmablePayoutIds(h.conn, MANAGER, rows))]).toEqual(['po-1'])
      expect(new PgDialect().sqlToQuery(h.wheres[0] as never).params).toEqual([
        'req-1',
        'req-2',
        'req-1',
        'req-2',
      ])
    })
  })
})

// D-SQL / D-ASSERT: the one allowed-cash-party predicate and its asserts.
describe('allowedCashPartySql (D-SQL)', () => {
  const PREDICATE =
    'exists (select 1 from "users" cp where cp.id = $1 and (cp.id = $2 or (cp.role = \'ADMIN\' and cp.archived_at is null and cp.admin_until is null)))'

  it('is the aliased exists over himself or an active ADMIN, both ids bound', () => {
    const q = new PgDialect().sqlToQuery(allowedCashPartySql(MANAGER.id, 'admin-1'))
    expect(q.sql).toBe(PREDICATE)
    expect(q.params).toEqual(['admin-1', MANAGER.id])
  })

  it('embeds a SQL party as given (a column of the outer query)', () => {
    const q = new PgDialect().sqlToQuery(
      allowedCashPartySql(MANAGER.id, sql`${transactions.senderId}`),
    )
    expect(q.sql).toContain('where cp.id = "transactions"."sender_id" and (cp.id = $1 or')
    expect(q.params).toEqual([MANAGER.id])
  })
})

/** A `select` double for the party read: records the fields and the WHERE, answers `rows`. */
const partyRead = (rows: unknown[]) => {
  const h = selectReturning(rows)
  const fields = () => h.select.mock.calls[0]![0] as { allowed: never }
  return { ...h, fields }
}
const NOT_ALLOWED = { status: 403, code: 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED' }

describe('assertCashPartyAllowed (D-ASSERT)', () => {
  it('passes an allowed party and selects the predicate on the given connection', async () => {
    const h = partyRead([{ allowed: true }])
    expect(await asyncCodeOf(assertCashPartyAllowed(h.conn, MANAGER.id, 'admin-1'))).toBeNull()
    expect(h.select).toHaveBeenCalledTimes(1)
    const allowed = new PgDialect().sqlToQuery(h.fields().allowed)
    expect(allowed.sql).toContain('exists (select 1 from "users" cp where cp.id = $1')
    expect(allowed.params).toEqual(['admin-1', MANAGER.id])
    const where = new PgDialect().sqlToQuery(h.wheres[0] as never)
    expect(where.params).toEqual(['admin-1'])
  })

  it('refuses a party the predicate rejects, or an unknown party, with 403 NOT_ALLOWED', async () => {
    expect(
      await asyncCodeOf(
        assertCashPartyAllowed(partyRead([{ allowed: false }]).conn, MANAGER.id, 'x'),
      ),
    ).toEqual(NOT_ALLOWED)
    expect(await asyncCodeOf(assertCashPartyAllowed(partyRead([]).conn, MANAGER.id, 'x'))).toEqual(
      NOT_ALLOWED,
    )
  })

  it('is role-agnostic: an ADMIN actor is checked too', async () => {
    const h = partyRead([{ allowed: false }])
    expect(await asyncCodeOf(assertCashPartyAllowed(h.conn, ADMIN.id, 'x'))).toEqual(NOT_ALLOWED)
  })
})

describe('assertManagerCashPartyAllowed (D-ASSERT)', () => {
  it.each([ADMIN, { id: 'senior-1', role: 'SENIOR' }])(
    'returns at once for $role, without a read',
    async (who) => {
      const h = partyRead([{ allowed: false }])
      expect(await asyncCodeOf(assertManagerCashPartyAllowed(h.conn, who, 'x'))).toBeNull()
      expect(h.select).not.toHaveBeenCalled()
    },
  )

  it('checks a MANAGER with his own id as the actor', async () => {
    const ok = partyRead([{ allowed: true }])
    expect(await asyncCodeOf(assertManagerCashPartyAllowed(ok.conn, MANAGER, 'admin-1'))).toBeNull()
    expect(new PgDialect().sqlToQuery(ok.fields().allowed).params).toEqual(['admin-1', MANAGER.id])
    const refused = partyRead([{ allowed: false }])
    expect(await asyncCodeOf(assertManagerCashPartyAllowed(refused.conn, MANAGER, 'x'))).toEqual(
      NOT_ALLOWED,
    )
  })
})

// D-RECEIPT: a PAID pay-writes row he paid with an ADMIN as the payer is his through his PAY entry.
describe('isManagerOwnReceipt (D-RECEIPT)', () => {
  const paidSalary = (over: Partial<ManagerRowFacts> = {}): ManagerRowFacts => ({
    type: 'SALARY',
    status: 'PAID',
    managerId: null,
    periodMonth: '2026-12',
    projectId: null,
    projectArchivedAt: null,
    receiverId: 'junior-1',
    receiverArchivedAt: null,
    createdBy: ADMIN.id,
    senderId: ADMIN.id,
    deletedAt: null,
    currency: 'USD',
    receiptDocumentId: null,
    receiptExternalUrl: 'https://example.com/r',
    receiptUploadedBy: undefined,
    receiptAttachActorId: MANAGER.id,
    paidByHim: true,
    ...over,
  })

  it('an ADMIN-sender PAID salary he paid whose latest receipt write is his is his receipt', () => {
    expect(isManagerOwnReceipt(paidSalary(), MANAGER.id)).toBe(true)
  })

  it('the same row without his PAY entry is not his, even with his journaled write (SO-1)', () => {
    expect(isManagerOwnReceipt(paidSalary({ paidByHim: false }), MANAGER.id)).toBe(false)
    const unread = paidSalary()
    delete unread.paidByHim
    expect(isManagerOwnReceipt(unread, MANAGER.id)).toBe(false)
  })

  it('the same row with no journaled receipt write is not his', () => {
    expect(isManagerOwnReceipt(paidSalary({ receiptAttachActorId: null }), MANAGER.id)).toBe(false)
  })

  it("the same row whose latest receipt write is someone else's is not his", () => {
    expect(isManagerOwnReceipt(paidSalary({ receiptAttachActorId: ADMIN.id }), MANAGER.id)).toBe(
      false,
    )
    expect(isManagerOwnReceipt(paidSalary({ receiptAttachActorId: '' }), MANAGER.id)).toBe(false)
  })
})

describe('managerPaidRowSql (D-RECEIPT, fix round 1 CR-H-1)', () => {
  it('matches only a PAY entry of this row naming him as the paying manager', () => {
    const q = new PgDialect().sqlToQuery(managerPaidRowSql(MANAGER.id))
    expect(q.sql).toContain(
      'from "transaction_audit_log" pb where pb.target_id = "transactions"."id"',
    )
    expect(q.sql).toContain("pb.action = 'PAY'")
    expect(q.sql).toContain("pb.metadata->>'payingManagerId' = $1")
    expect(q.params).toEqual([MANAGER.id])
  })
})
