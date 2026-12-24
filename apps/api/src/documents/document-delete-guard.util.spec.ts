/**
 * The queries behind the delete guard. The rule against a real database, races included:
 * documents-transaction-owned.integration.spec.ts.
 */
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'

import { documents, transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { assertNotOwnedByTransaction, lockDocumentForDelete } from './document-delete-guard.util'

function makeTx(rows: unknown[]) {
  const calls = {
    select: vi.fn(),
    from: vi.fn(),
    where: vi.fn(),
    for: vi.fn(async () => rows),
    limit: vi.fn(async () => rows),
  }
  const chain = {
    from: (table: unknown) => (calls.from(table), chain),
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
    '("transactions"."receipt_document_id" = $1 or "transactions"."invoice_document_id" = $2)'

  it.each([
    ['live', `(${LINKS} and "transactions"."deleted_at" is null)`],
    [undefined, LINKS],
  ] as const)('%s: asks for a receipt or an invoice link', async (scope, sql) => {
    const { tx, calls } = makeTx([])
    await expect(assertNotOwnedByTransaction(tx, 'd1', scope)).resolves.toBeUndefined()
    expect(calls.select).toHaveBeenCalledWith({ id: transactions.id })
    expect(calls.from).toHaveBeenCalledWith(transactions)
    expect(calls.where.mock.calls[0]?.[0]).toMatchObject({ sql, params: ['d1', 'd1'] })
  })

  it('a link → 409', async () => {
    const { tx } = makeTx([{ id: 't1' }])
    await expect(assertNotOwnedByTransaction(tx, 'd1', 'live')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DOCUMENT_OWNED_BY_TRANSACTION', statusCode: 409 }),
    })
  })
})
