/**
 * Fix round 8 (SO7 SO-2), round 9 (CPY-M-2): a settle whose source flip matched zero rows answers
 * the MANAGER 409 `FINANCE_MANAGER_RECEIPT_CHANGED` only when his source row is still live and
 * PENDING_PAYMENT and its receipt moved from the one his keep decision read; every other cause
 * stays the 400 `CLOSE_SOURCE_NOT_PENDING`.
 */
import { describe, expect, it, vi } from 'vitest'
import { HttpException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { throwSettleClaimFailure } from './pending-settlement-tx.util'

const SOURCE = 'source-tx-1'
const RECEIPT_CHANGED = { status: 409, code: 'FINANCE_MANAGER_RECEIPT_CHANGED' }
const NOT_PENDING = { status: 400, code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING' }
const GONE = new Date('2026-12-01T00:00:00.000Z')

const prev = { receiptDocumentId: null, receiptExternalUrl: 'https://admin/r' }
const live = { status: 'PENDING_PAYMENT', deletedAt: null, ...prev }

function fakeTx(rows: unknown[]) {
  const where = vi.fn((_w: SQL) => Promise.resolve(rows))
  const from = vi.fn(() => ({ where }))
  const select = vi.fn((_cols: Record<string, unknown>) => ({ from }))
  return { tx: { select } as never, select, where }
}

async function codeOf(promise: Promise<unknown>) {
  try {
    await promise
    return null
  } catch (error) {
    if (!(error instanceof HttpException)) throw error
    return { status: error.getStatus(), code: (error.getResponse() as { code?: unknown }).code }
  }
}

describe('throwSettleClaimFailure (SO7 SO-2)', () => {
  it.each([
    ['a link replaced the one he read', { ...live, receiptExternalUrl: 'https://other/r' }],
    ['a file joined the link he read', { ...live, receiptDocumentId: 'd-new' }],
    ['the receipt he read was removed', { ...live, receiptExternalUrl: null }],
  ])('a live pending source whose receipt moved (%s) is the 409', async (_l, fresh) => {
    const h = fakeTx([fresh])
    expect(await codeOf(throwSettleClaimFailure(h.tx, SOURCE, prev))).toEqual(RECEIPT_CHANGED)
  })

  it.each([
    ['the receipt is unchanged', live],
    ['the source is already PAID', { ...live, status: 'PAID', receiptExternalUrl: 'https://o/r' }],
    ['the source is deleted', { ...live, deletedAt: GONE, receiptExternalUrl: 'https://o/r' }],
  ])('%s: the 400 stays', async (_l, fresh) => {
    const h = fakeTx([fresh])
    expect(await codeOf(throwSettleClaimFailure(h.tx, SOURCE, prev))).toEqual(NOT_PENDING)
  })

  it('a source row that is gone is the 400', async () => {
    const h = fakeTx([])
    expect(await codeOf(throwSettleClaimFailure(h.tx, SOURCE, prev))).toEqual(NOT_PENDING)
  })

  it('reads exactly the source row, by its id', async () => {
    const h = fakeTx([live])
    await codeOf(throwSettleClaimFailure(h.tx, SOURCE, prev))
    expect(Object.keys(h.select.mock.calls[0]![0])).toEqual([
      'status',
      'deletedAt',
      'receiptDocumentId',
      'receiptExternalUrl',
    ])
    const where = new PgDialect().sqlToQuery(h.where.mock.calls[0]![0])
    expect(where.sql).toBe('"transactions"."id" = $1')
    expect(where.params).toEqual([SOURCE])
  })

  it('an ADMIN claim (no kept receipt) is the 400 without any read', async () => {
    const h = fakeTx([{ ...live, receiptExternalUrl: 'https://other/r' }])
    expect(await codeOf(throwSettleClaimFailure(h.tx, SOURCE, undefined))).toEqual(NOT_PENDING)
    expect(h.select).not.toHaveBeenCalled()
  })
})
