/**
 * The queries behind the delete guard. The rule against a real database, races included:
 * documents-transaction-owned.integration.spec.ts.
 */
import { type SQL, sql, type SQLWrapper } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { documents, transactionAuditLog, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import {
  assertNotOwnedByTransaction,
  findHeldByTransaction,
  isEarlierReceipt,
  lockDocumentForDelete,
} from './document-delete-guard.util'

/** `rows` answers the first read, `journal` the read of the journal. */
function makeTx(rows: unknown[], journal: unknown[] = []) {
  const calls = {
    select: vi.fn(),
    from: vi.fn(),
    innerJoin: vi.fn(),
    where: vi.fn(),
    for: vi.fn(async () => rows),
    limit: vi.fn(async () =>
      calls.from.mock.lastCall?.[0] === transactionAuditLog ? journal : rows,
    ),
  }
  const chain = {
    from: (table: unknown) => (calls.from(table), chain),
    innerJoin: (table: unknown, on: SQL) => (
      calls.innerJoin(table, new PgDialect().sqlToQuery(on)),
      chain
    ),
    where: (condition: SQL) => (calls.where(new PgDialect().sqlToQuery(condition)), chain),
    for: calls.for,
    limit: calls.limit,
  }
  const tx = { select: (columns?: unknown) => (calls.select(columns), chain) }
  return { tx: tx as unknown as DrizzleTx, calls }
}

describe('lockDocumentForDelete', () => {
  it('reads the document row FOR UPDATE', async () => {
    const { tx, calls } = makeTx([{ id: 'd1' }])
    await expect(lockDocumentForDelete(tx, 'd1')).resolves.toEqual({ id: 'd1' })
    expect(calls.from).toHaveBeenCalledWith(documents)
    expect(calls.where.mock.calls[0]?.[0]).toMatchObject({
      sql: '"documents"."id" = $1',
      params: ['d1'],
    })
    expect(calls.for).toHaveBeenCalledWith('update')
  })

  it('no row → 404', async () => {
    const { tx } = makeTx([])
    await expect(lockDocumentForDelete(tx, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_NOT_FOUND', statusCode: 404 }),
    })
  })
})

describe('assertNotOwnedByTransaction', () => {
  const LINKS =
    '("transactions"."receipt_document_id" in ($1) or "transactions"."invoice_document_id" in ($2))'

  it.each([
    ['live', `(${LINKS} and "transactions"."deleted_at" is null)`],
    [undefined, LINKS],
  ] as const)('%s: asks for a receipt or an invoice link', async (scope, sql) => {
    const { tx, calls } = makeTx([])
    await expect(assertNotOwnedByTransaction(tx, 'd1', scope)).resolves.toBeUndefined()
    expect(calls.select).toHaveBeenCalledWith({ id: transactions.id })
    // The link first, the journal second: the other order can miss a receipt that is replaced between.
    expect(calls.from.mock.calls).toEqual([[transactions], [transactionAuditLog]])
    expect(calls.where.mock.calls[0]?.[0]).toMatchObject({ sql, params: ['d1', 'd1'] })
    expect(calls.where.mock.calls[1]?.[0].sql.includes('"deleted_at" is null')).toBe(
      scope === 'live',
    )
  })

  it('a link → 409', async () => {
    const { tx } = makeTx([{ id: 't1' }])
    await expect(assertNotOwnedByTransaction(tx, 'd1', 'live')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_OWNED_BY_TRANSACTION', statusCode: 409 }),
    })
  })

  it('only the journal names it → 409', async () => {
    const { tx } = makeTx([], [{ id: 'j1' }])
    await expect(assertNotOwnedByTransaction(tx, 'd1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_OWNED_BY_TRANSACTION', statusCode: 409 }),
    })
  })
})

describe('isEarlierReceipt', () => {
  const NAMED =
    `("transaction_audit_log"."metadata"->>'oldDocId' in ($1)` +
    ` or "transaction_audit_log"."metadata"->'before'->>'receiptDocumentId' in ($2))`

  it.each([
    ['live', `(${NAMED} and "transactions"."deleted_at" is null)`],
    [undefined, NAMED],
  ] as const)('%s: asks the journal for a replaced or a reopened receipt', async (scope, sql) => {
    const { tx, calls } = makeTx([])
    await expect(isEarlierReceipt(tx, 'd1', scope)).resolves.toBe(false)
    expect(calls.select).toHaveBeenCalledWith({ id: transactionAuditLog.id })
    expect(calls.innerJoin).toHaveBeenCalledWith(
      transactions,
      expect.objectContaining({
        sql: '"transactions"."id" = "transaction_audit_log"."target_id"',
      }),
    )
    expect(calls.where.mock.calls[0]?.[0]).toMatchObject({ sql, params: ['d1', 'd1'] })
    expect(calls.limit).toHaveBeenCalledWith(1)
  })

  it('an entry names it → true', async () => {
    const { tx } = makeTx([], [{ id: 'j1' }])
    await expect(isEarlierReceipt(tx, 'd1')).resolves.toBe(true)
  })
})

describe('findHeldByTransaction', () => {
  /** `links` answers the read of the transactions, `journal` the read of the journal. */
  function makeDb(links: unknown[], journal: unknown[]) {
    const where = vi.fn()
    const innerJoin = vi.fn()
    const from = (table: unknown) => {
      const chain = {
        innerJoin: (joined: unknown, on: SQL) => (
          innerJoin(joined, new PgDialect().sqlToQuery(on).sql),
          chain
        ),
        where: async (condition: SQL) => {
          where(new PgDialect().sqlToQuery(condition))
          return table === transactions ? links : journal
        },
      }
      return chain
    }
    const select = vi.fn((_columns: Record<string, SQLWrapper>) => ({ from }))
    return { db: { select } as unknown as DrizzleTx, select, where, innerJoin }
  }

  it('no documents: nothing is read', async () => {
    const { db, select } = makeDb([], [])
    expect(await findHeldByTransaction(db, [])).toEqual(new Set())
    expect(select).not.toHaveBeenCalled()
  })

  it('names the receipt and the invoice of a transaction, and an earlier receipt of it', async () => {
    const { db } = makeDb(
      [{ receipt: 'd1', invoice: 'd2' }],
      [
        { replaced: 'd3', reopened: null },
        { replaced: null, reopened: 'd4' },
      ],
    )
    const held = await findHeldByTransaction(db, ['d1', 'd2', 'd3', 'd4', 'd5'])
    expect(['d1', 'd2', 'd3', 'd4', 'd5'].filter((id) => held.has(id))).toEqual([
      'd1',
      'd2',
      'd3',
      'd4',
    ])
  })

  it('reads each column under the name the result is built from', async () => {
    const { db, select } = makeDb([], [])
    await findHeldByTransaction(db, ['d1'])
    const columnSql = (column: SQLWrapper) => new PgDialect().sqlToQuery(sql`${column}`).sql
    expect(
      select.mock.calls.map(([columns]) =>
        Object.fromEntries(Object.entries(columns).map(([name, c]) => [name, columnSql(c)])),
      ),
    ).toEqual([
      {
        receipt: '"transactions"."receipt_document_id"',
        invoice: '"transactions"."invoice_document_id"',
      },
      {
        replaced: `"transaction_audit_log"."metadata"->>'oldDocId'`,
        reopened: `"transaction_audit_log"."metadata"->'before'->>'receiptDocumentId'`,
      },
    ])
  })

  it('asks for the listed documents only, a deleted transaction included', async () => {
    const { db, where, innerJoin } = makeDb([], [])
    await findHeldByTransaction(db, ['d1', 'd2'])
    expect(where.mock.calls.map(([query]) => query)).toMatchObject([
      {
        sql: '("transactions"."receipt_document_id" in ($1, $2) or "transactions"."invoice_document_id" in ($3, $4))',
        params: ['d1', 'd2', 'd1', 'd2'],
      },
      {
        sql:
          `("transaction_audit_log"."metadata"->>'oldDocId' in ($1, $2)` +
          ` or "transaction_audit_log"."metadata"->'before'->>'receiptDocumentId' in ($3, $4))`,
        params: ['d1', 'd2', 'd1', 'd2'],
      },
    ])
    expect(innerJoin).toHaveBeenCalledWith(
      transactions,
      '"transactions"."id" = "transaction_audit_log"."target_id"',
    )
  })
})
