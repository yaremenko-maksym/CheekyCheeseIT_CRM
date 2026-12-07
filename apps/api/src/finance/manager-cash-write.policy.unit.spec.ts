import { ForbiddenException, HttpException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { projects, transactions } from '../database/schema'

import {
  assertAdminOnlyCash,
  assertCashWriterRole,
  assertManagerCashParty,
  assertManagerCashScope,
  assertManagerIouScope,
  assertManagerOwnReplay,
  assertManagerProjectLive,
  assertManagerSettleRequest,
  resolveCashWriteTxDate,
} from './manager-cash-write.policy'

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

  it('keeps the legacy resolver for ADMIN: an old date passes with no reason', () => {
    expect(resolveCashWriteTxDate(ADMIN, '2025-01-15', now).toISOString().slice(0, 10)).toBe(
      '2025-01-15',
    )
  })

  it('keeps the legacy resolver for ADMIN: a future date passes', () => {
    expect(resolveCashWriteTxDate(ADMIN, '2026-12-25', now).toISOString().slice(0, 10)).toBe(
      '2026-12-25',
    )
  })

  it('lets a MANAGER date a row inside the window', () => {
    expect(resolveCashWriteTxDate(MANAGER, '2026-12-10', now).toISOString().slice(0, 10)).toBe(
      '2026-12-10',
    )
  })

  it('stamps today for a MANAGER who sends no date', () => {
    expect(resolveCashWriteTxDate(MANAGER, undefined, now)).toEqual(now)
  })

  it('refuses a MANAGER date older than the window, as for any non-exempt role', () => {
    expect(codeOf(() => resolveCashWriteTxDate(MANAGER, '2026-10-01', now))).toEqual({
      status: 400,
      code: 'FINANCE_TX_DATE_TOO_OLD',
    })
  })

  it('refuses a MANAGER date in the future', () => {
    expect(codeOf(() => resolveCashWriteTxDate(MANAGER, '2026-12-25', now))).toEqual({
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

describe('assertManagerIouScope', () => {
  const mine = { managerId: MANAGER.id, periodMonth: '2026-12' }

  it('never reads for ADMIN', async () => {
    const { conn, findFirst } = connWith('transactions', undefined)
    expect(await asyncCodeOf(assertManagerIouScope(conn, ADMIN, 'tx-1'))).toBeNull()
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('passes a MANAGER on an IOU of his own post-cutoff snapshot, reading only its snapshot', async () => {
    const { conn, findFirst } = connWith('transactions', mine)
    expect(await asyncCodeOf(assertManagerIouScope(conn, MANAGER, 'tx-1'))).toBeNull()
    const read = whereOf(findFirst)
    expect(read.params).toEqual(['tx-1'])
    expect(read.sql).toContain(`"${transactions.id.name}" = $1`)
    expect(read.columns).toEqual({ managerId: true, periodMonth: true })
  })

  it.each([
    ['another manager', { ...mine, managerId: 'manager-2' }],
    ['a legacy month', { ...mine, periodMonth: '2026-11' }],
    ['no snapshot', { managerId: null, periodMonth: '2026-12' }],
    ['an unknown row', undefined],
  ])('refuses a MANAGER on %s (403)', async (_label, row) => {
    expect(
      await asyncCodeOf(assertManagerIouScope(connWith('transactions', row).conn, MANAGER, 'tx-1')),
    ).toEqual(OUT_OF_SCOPE)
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

  it('refuses a MANAGER naming another payer', () => {
    expect(
      codeOf(() => assertManagerSettleRequest(MANAGER, { ...own, payerAdminId: 'admin-1' }, now)),
    ).toEqual({
      status: 403,
      code: 'FINANCE_MANAGER_CASH_PARTY_NOT_SELF',
    })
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
