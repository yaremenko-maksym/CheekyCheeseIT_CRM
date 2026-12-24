import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { documents } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { assertReceiptDocumentLive } from './receipt.util'

function make(found: Array<{ id: string }>) {
  const lock = vi.fn(async (_strength: string) => found)
  const where = vi.fn((_w: SQL | undefined) => ({ for: lock }))
  const from = vi.fn((_table: unknown) => ({ where }))
  const select = vi.fn((_cols: unknown) => ({ from }))
  return { dbtx: { select } as unknown as Pick<DrizzleTx, 'select'>, select, from, where, lock }
}

describe('assertReceiptDocumentLive', () => {
  it('locks the live document row and accepts it', async () => {
    const h = make([{ id: 'doc-1' }])
    await expect(assertReceiptDocumentLive(h.dbtx, 'doc-1')).resolves.toBeUndefined()
    expect(h.select).toHaveBeenCalledWith({ id: documents.id })
    expect(h.from).toHaveBeenCalledWith(documents)
    expect(new PgDialect().sqlToQuery(h.where.mock.calls[0]![0]!)).toMatchObject({
      sql: '("documents"."id" = $1 and "documents"."deleted_at" is null)',
      params: ['doc-1'],
    })
    expect(h.lock).toHaveBeenCalledWith('share')
  })

  it('refuses a document that is deleted or gone', async () => {
    await expect(assertReceiptDocumentLive(make([]).dbtx, 'doc-1')).rejects.toMatchObject({
      status: 404,
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_NOT_FOUND' },
    })
  })

  it.each([null, undefined])('reads nothing without a document (%s)', async (docId) => {
    const h = make([])
    await assertReceiptDocumentLive(h.dbtx, docId)
    expect(h.select).not.toHaveBeenCalled()
  })
})
