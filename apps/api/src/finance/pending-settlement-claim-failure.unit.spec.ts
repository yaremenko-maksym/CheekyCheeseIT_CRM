/**
 * Fix round 8 (SO7 SO-2), round 9 (CPY-M-2): a settle whose source flip matched zero rows answers
 * the MANAGER 409 `FINANCE_MANAGER_RECEIPT_CHANGED` only when his source row is still live and
 * PENDING_PAYMENT and its receipt moved from the one his keep decision read; every other cause
 * stays the 400 `CLOSE_SOURCE_NOT_PENDING`. A source date moved from the one the settle's own date was
 * checked against is named as well.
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
const live = { status: 'PENDING_PAYMENT', deletedAt: null, txDate: null, ...prev }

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
      'txDate',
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

describe('throwSettleClaimFailure: the source date moved', () => {
  const READ = new Date('2026-11-05T00:00:00.000Z')
  const MOVED = new Date('2026-11-20T00:00:00.000Z')
  const DATE_MOVED = { status: 400, code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' }
  const settle = (h: ReturnType<typeof fakeTx>, read: Date | null, receipt?: typeof prev) =>
    codeOf(throwSettleClaimFailure(h.tx, SOURCE, receipt, undefined, read))

  it.each([
    ['to another day', READ, MOVED],
    ['from no date to a day', null, MOVED],
    ['from a day to no date', READ, null],
  ])('%s: the answer names the edit', async (_l, read, now) => {
    expect(await settle(fakeTx([{ ...live, txDate: now }]), read)).toEqual(DATE_MOVED)
  })

  it.each([
    ['the date is the same day read anew', READ, { ...live, txDate: new Date(READ) }],
    ['there was no date and there is none', null, live],
    ['the source is already PAID', READ, { ...live, status: 'PAID', txDate: MOVED }],
    ['the source is deleted', READ, { ...live, deletedAt: GONE, txDate: MOVED }],
  ])('%s: the other 400 stays', async (_l, read, fresh) => {
    expect(await settle(fakeTx([fresh]), read)).toEqual(NOT_PENDING)
  })

  it('a receipt that moved too is named first', async () => {
    const fresh = { ...live, txDate: MOVED, receiptExternalUrl: 'https://other/r' }
    expect(await settle(fakeTx([fresh]), READ, prev)).toEqual(RECEIPT_CHANGED)
  })

  it('a settle that writes no date does not look at it', async () => {
    const h = fakeTx([{ ...live, txDate: MOVED }])
    expect(await codeOf(throwSettleClaimFailure(h.tx, SOURCE, prev))).toEqual(NOT_PENDING)
  })
})

// D-CLAIM (task-manager-finance-parity): a MANAGER's payer revoked between the pre-check and the
// flip is checked first and answers the 403, whatever the receipt read would say.
describe('throwSettleClaimFailure: the MANAGER payer (D-CLAIM)', () => {
  const NOT_ALLOWED = { status: 403, code: 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED' }
  const party = { managerId: 'manager-1', payerId: 'admin-1' }

  function partyTx(allowed: boolean, rows: unknown[]) {
    const partyWhere = vi.fn((_w: SQL) => ({ limit: async () => [{ allowed }] }))
    const where = vi.fn((_w: SQL) => Promise.resolve(rows))
    const select = vi.fn((cols: Record<string, unknown>) =>
      'allowed' in cols ? { from: () => ({ where: partyWhere }) } : { from: () => ({ where }) },
    )
    return { tx: { select } as never, select, partyWhere, where }
  }

  it('a payer no longer allowed is the 403, before the receipt read', async () => {
    const h = partyTx(false, [{ ...live, receiptExternalUrl: 'https://other/r' }])
    expect(await codeOf(throwSettleClaimFailure(h.tx, SOURCE, prev, party))).toEqual(NOT_ALLOWED)
    expect(h.where).not.toHaveBeenCalled()
    const allowedSql = new PgDialect().sqlToQuery(h.select.mock.calls[0]![0]['allowed'] as SQL)
    expect(allowedSql.params).toEqual([party.payerId, party.managerId])
    expect(new PgDialect().sqlToQuery(h.partyWhere.mock.calls[0]![0]).params).toEqual([
      party.payerId,
    ])
  })

  it('a payer no longer allowed is the 403 also without a kept receipt', async () => {
    const h = partyTx(false, [live])
    expect(await codeOf(throwSettleClaimFailure(h.tx, SOURCE, undefined, party))).toEqual(
      NOT_ALLOWED,
    )
  })

  it('a payer still allowed leaves the receipt answers as they were', async () => {
    const moved = partyTx(true, [{ ...live, receiptExternalUrl: 'https://other/r' }])
    expect(await codeOf(throwSettleClaimFailure(moved.tx, SOURCE, prev, party))).toEqual(
      RECEIPT_CHANGED,
    )
    const same = partyTx(true, [live])
    expect(await codeOf(throwSettleClaimFailure(same.tx, SOURCE, prev, party))).toEqual(NOT_PENDING)
  })
})
