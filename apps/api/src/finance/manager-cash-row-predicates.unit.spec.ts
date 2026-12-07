/**
 * PR 7b fix round 4: the two MANAGER row predicates every surface shares — `isManagerSalaryRow`
 * (D-PAYEE and the pay path, SO-4 + QA-MED-2) and `isManagerReceiptRow` (the RECEIPT upload gate
 * and the DTO receipt fields, SR-M-5 + SO-1 + QA-MED-3/4) — and the two DB gates built on them.
 * The real-DB proof is `documents.manager-scope.rbac.integration.spec.ts`; this is what the
 * mutation gate sees.
 */
import { HttpException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { projects, transactions, users } from '../database/schema'
import {
  assertManagerReceiptUpload,
  assertManagerSalaryPayable,
  isManagerReceiptRow,
  isManagerSalaryRow,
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
  receiverRole: 'JUNIOR',
  createdBy: 'admin-1',
  senderId: null,
  deletedAt: null,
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

describe('isManagerSalaryRow', () => {
  it.each([
    ['his salary on a live project', {}],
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
    ['a SENIOR receiver', { receiverRole: 'SENIOR' }],
    ['a receiver not read', { receiverRole: undefined }],
    ['no receiver', { receiverRole: null }],
    ['an archived project', { projectArchivedAt: new Date() }],
    ['a project read without its archive flag', { projectArchivedAt: undefined }],
  ])('is false for %s', (_label, over) => {
    expect(isManagerSalaryRow({ ...salary, ...over }, ME)).toBe(false)
  })
})

describe('isManagerReceiptRow', () => {
  const authored = { ...salary, type: 'ADMIN_TRANSFER', managerId: null, createdBy: ME }

  it.each([
    ['a live row he authored', authored],
    ['his salary he may pay', salary],
    ['his salary he paid', { ...salary, status: 'PAID', senderId: ME }],
  ])('is true for %s', (_label, row) => {
    expect(isManagerReceiptRow(row, ME)).toBe(true)
  })

  it.each([
    ['a deleted row he authored', { ...authored, deletedAt: new Date() }],
    ['a deleted salary of his', { ...salary, deletedAt: new Date() }],
    ['a party row an ADMIN booked to him', { ...authored, createdBy: 'admin-1' }],
    ['his salary an ADMIN paid', { ...salary, status: 'PAID', senderId: 'admin-1' }],
    ['his salary the company paid', { ...salary, status: 'PAID', senderId: null }],
    ['his salary of a SENIOR receiver', { ...salary, receiverRole: 'SENIOR' }],
    ['another manager’s salary', { ...salary, managerId: 'manager-2' }],
  ])('is false for %s', (_label, row) => {
    expect(isManagerReceiptRow(row, ME)).toBe(false)
  })
})

describe('assertManagerSalaryPayable', () => {
  const tx = { ...salary, receiverId: 'jr-1' } as const
  function conn(project: unknown, receiver: unknown) {
    const projectRead = vi.fn().mockResolvedValue(project)
    const userRead = vi.fn().mockResolvedValue(receiver)
    return {
      conn: { query: { projects: { findFirst: projectRead }, users: { findFirst: userRead } } },
      projectRead,
      userRead,
    } as never as { conn: never; projectRead: typeof projectRead; userRead: typeof userRead }
  }

  it('never reads for ADMIN', async () => {
    const h = conn(undefined, undefined)
    expect(
      await asyncCodeOf(assertManagerSalaryPayable(h.conn, { id: 'a', role: 'ADMIN' }, tx)),
    ).toBeNull()
    expect(h.projectRead).not.toHaveBeenCalled()
    expect(h.userRead).not.toHaveBeenCalled()
  })

  it('passes his salary, reading the project flag and the receiver role', async () => {
    const h = conn({ archivedAt: null }, { role: 'JUNIOR' })
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, tx))).toBeNull()
    const dialect = new PgDialect()
    const p = h.projectRead.mock.calls[0]![0] as { where: never; columns: unknown }
    expect(dialect.sqlToQuery(p.where).sql).toContain(`"${projects.id.name}" = $1`)
    expect(dialect.sqlToQuery(p.where).params).toEqual(['p-1'])
    expect(p.columns).toEqual({ archivedAt: true })
    const u = h.userRead.mock.calls[0]![0] as { where: never; columns: unknown }
    expect(dialect.sqlToQuery(u.where).sql).toContain(`"${users.id.name}" = $1`)
    expect(dialect.sqlToQuery(u.where).params).toEqual(['jr-1'])
    expect(u.columns).toEqual({ role: true })
  })

  it('passes his manual salary with no project, without a project read', async () => {
    const h = conn(undefined, { role: 'JUNIOR' })
    const manual = { ...tx, projectId: null }
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, manual))).toBeNull()
    expect(h.projectRead).not.toHaveBeenCalled()
  })

  it.each([
    ['an archived project', { archivedAt: new Date() }, { role: 'JUNIOR' }, tx],
    ['a project that is gone', undefined, { role: 'JUNIOR' }, tx],
    ['a SENIOR receiver', { archivedAt: null }, { role: 'SENIOR' }, tx],
  ])('is the scope 403 for %s', async (_label, project, receiver, row) => {
    const h = conn(project, receiver)
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, row))).toEqual(
      OUT_OF_SCOPE,
    )
  })

  it('is the scope 403 for no receiver, without a user read', async () => {
    const h = conn({ archivedAt: null }, { role: 'JUNIOR' })
    const row = { ...tx, receiverId: null }
    expect(await asyncCodeOf(assertManagerSalaryPayable(h.conn, MANAGER, row))).toEqual(
      OUT_OF_SCOPE,
    )
    expect(h.userRead).not.toHaveBeenCalled()
  })
})

describe('assertManagerReceiptUpload', () => {
  function selectReturning(rows: unknown[]) {
    const wheres: unknown[] = []
    const joins: unknown[] = []
    const chain = {
      from: () => chain,
      leftJoin: (table: unknown) => {
        joins.push(table)
        return chain
      },
      where: (w: unknown) => {
        wheres.push(w)
        return { limit: async () => rows }
      },
    }
    const select = vi.fn((_fields: Record<string, unknown>) => chain)
    return { conn: { select } as never, select, wheres, joins }
  }

  it('passes a receipt row of his, reading it through his read scope', async () => {
    const h = selectReturning([salary])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', undefined))).toBeNull()
    const read = new PgDialect().sqlToQuery(h.wheres[0] as never)
    expect(read.sql).toContain(`"${transactions.id.name}" = $1`)
    expect(read.params).toEqual(expect.arrayContaining(['tx-1', ME, '2026-11']))
    expect(read.sql).toContain('ap.archived_at is not null')
    expect(h.joins).toEqual([projects, users])
    const fields = h.select.mock.calls[0]![0]
    expect(fields).toMatchObject({
      projectArchivedAt: projects.archivedAt,
      receiverRole: users.role,
      createdBy: transactions.createdBy,
      senderId: transactions.senderId,
      deletedAt: transactions.deletedAt,
      status: transactions.status,
    })
  })

  it.each([
    ['no project named', undefined],
    ['a null project', null],
    ['the row’s own project', 'p-1'],
  ])('passes with %s', async (_label, projectId) => {
    const h = selectReturning([salary])
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', projectId))).toBeNull()
  })

  it.each([
    ['a row outside his read scope (or unknown)', [], undefined],
    [
      'a party row he did not author',
      [{ ...salary, type: 'ADMIN_TRANSFER', managerId: null }],
      undefined,
    ],
    ['a deleted row of his', [{ ...salary, deletedAt: new Date() }], undefined],
    ['another project than the row’s (SO-3)', [salary], 'p-2'],
    ['a project on a row with none (SO-3)', [{ ...salary, projectId: null }], 'p-1'],
  ])('is the scope 403 for %s', async (_label, rows, projectId) => {
    const h = selectReturning(rows)
    expect(await asyncCodeOf(assertManagerReceiptUpload(h.conn, ME, 'tx-1', projectId))).toEqual(
      OUT_OF_SCOPE,
    )
  })
})
