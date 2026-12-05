import { describe, expect, it, vi } from 'vitest'
import type { DatabaseService } from '../database/database.service'
import {
  assertNotRetainedShareIou,
  isRetainedShareIou,
  payerKeepsShare,
  RETAINED_SHARE_FUNDING_SOURCE,
} from './retained-share.util'

const CODE = 'FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE'

describe('payerKeepsShare', () => {
  it('true only when the payer is the creditor', () => {
    expect(payerKeepsShare('u1', 'u1')).toBe(true)
    expect(payerKeepsShare('u1', 'u2')).toBe(false)
  })

  it('false when the payer is unknown, even against an unknown creditor', () => {
    expect(payerKeepsShare(null, null)).toBe(false)
    expect(payerKeepsShare(undefined, undefined)).toBe(false)
    expect(payerKeepsShare(null, 'u1')).toBe(false)
  })
})

describe('isRetainedShareIou', () => {
  const iou = (type: string, fundingSource: string | null = null) => ({
    type,
    recipientId: 'drop',
    fundingSource,
  })

  it('a row booked settled-by-retention is retained whatever the payer', () => {
    expect(RETAINED_SHARE_FUNDING_SOURCE).toBe('RETAINED')
    expect(isRetainedShareIou(iou('DROP_PENDING_PAYOUT', 'RETAINED'), null)).toBe(true)
  })

  it.each(['DROP_PENDING_PAYOUT', 'SENIOR_PENDING_PAYOUT'])(
    'an old open %s to the payer is retained; to anyone else it is not',
    (type) => {
      expect(isRetainedShareIou(iou(type), 'drop')).toBe(true)
      expect(isRetainedShareIou(iou(type), 'senior')).toBe(false)
      expect(isRetainedShareIou(iou(type), null)).toBe(false)
    },
  )

  it('a row of any other type is never retained by the payer rule', () => {
    expect(isRetainedShareIou(iou('PAYOUT_DROP'), 'drop')).toBe(false)
    expect(isRetainedShareIou(iou('SENIOR_INCOME', 'COMPANY_ACCOUNT'), 'drop')).toBe(false)
  })
})

describe('assertNotRetainedShareIou', () => {
  function db(
    tx: Record<string, unknown> | undefined,
    payout: Record<string, unknown> | undefined,
  ) {
    const payoutFind = vi.fn(async () => payout)
    return {
      handle: {
        query: {
          transactions: { findFirst: vi.fn(async () => tx) },
          payoutRequests: { findFirst: payoutFind },
        },
      } as unknown as DatabaseService['db'],
      payoutFind,
    }
  }
  const openDropIou = {
    type: 'DROP_PENDING_PAYOUT',
    recipientId: 'drop',
    fundingSource: null,
    payoutRequestId: 'pr-tx',
  }
  const refusal = expect.objectContaining({
    status: 400,
    response: expect.objectContaining({ code: CODE, statusCode: 400 }),
  })

  it('refuses a row booked settled-by-retention without reading the payout', async () => {
    const { handle } = db(
      { ...openDropIou, fundingSource: 'RETAINED', payoutRequestId: null },
      undefined,
    )
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
  })

  it("refuses an old open IOU whose recipient paid the payout, via the obligation's link first", async () => {
    const { handle, payoutFind } = db(openDropIou, { seniorId: 'drop' })
    await expect(assertNotRetainedShareIou(handle, 'iou', 'pr-ob')).rejects.toEqual(refusal)
    expect(payoutFind).toHaveBeenCalledTimes(1)
  })

  it('reads only the columns the predicate needs (no money fields, no PII)', async () => {
    const { handle, payoutFind } = db(openDropIou, { seniorId: 'drop' })
    await expect(assertNotRetainedShareIou(handle, 'iou', 'pr-ob')).rejects.toEqual(refusal)
    expect(handle.query.transactions.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        columns: { type: true, recipientId: true, fundingSource: true, payoutRequestId: true },
      }),
    )
    expect(payoutFind).toHaveBeenCalledWith(
      expect.objectContaining({ columns: { seniorId: true } }),
    )
  })

  it("uses the obligation's link when the IOU's own link was reset", async () => {
    const { handle } = db({ ...openDropIou, payoutRequestId: null }, { seniorId: 'drop' })
    await expect(assertNotRetainedShareIou(handle, 'iou', 'pr-ob')).rejects.toEqual(refusal)
  })

  it("falls back to the IOU's own payout link", async () => {
    const { handle } = db(openDropIou, { seniorId: 'drop' })
    await expect(assertNotRetainedShareIou(handle, 'iou')).rejects.toEqual(refusal)
  })

  it('passes an IOU owed to someone other than the payer', async () => {
    const { handle } = db(openDropIou, { seniorId: 'senior' })
    await expect(assertNotRetainedShareIou(handle, 'iou')).resolves.toBeUndefined()
  })

  it('passes when the payout link is gone (payer unknown) without reading a payout', async () => {
    const { handle, payoutFind } = db(
      { ...openDropIou, payoutRequestId: null },
      { seniorId: 'drop' },
    )
    await expect(assertNotRetainedShareIou(handle, 'iou')).resolves.toBeUndefined()
    expect(payoutFind).not.toHaveBeenCalled()
  })

  it('passes an obligation without a source transaction without reading anything', async () => {
    const { handle, payoutFind } = db(openDropIou, { seniorId: 'drop' })
    await expect(assertNotRetainedShareIou(handle, null, 'pr-ob')).resolves.toBeUndefined()
    expect(handle.query.transactions.findFirst).not.toHaveBeenCalled()
    expect(payoutFind).not.toHaveBeenCalled()
  })

  it('passes an unknown source transaction (the caller answers 404)', async () => {
    const { handle, payoutFind } = db(undefined, { seniorId: 'drop' })
    await expect(assertNotRetainedShareIou(handle, 'missing')).resolves.toBeUndefined()
    expect(payoutFind).not.toHaveBeenCalled()
  })
})
