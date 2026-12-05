import { describe, expect, it, vi } from 'vitest'
import { bookCompanyObligations } from './company-obligations.util'
import type { DrizzleTx } from '../database/types'

function stubTx() {
  const inserted: Array<Record<string, unknown>> = []
  let n = 0
  const tx = {
    insert: vi.fn(() => ({
      values: vi.fn((v: Record<string, unknown>) => {
        inserted.push(v)
        const row = { id: `row${++n}` }
        const p = Promise.resolve([row]) as unknown as Promise<unknown[]> & {
          returning: () => unknown
        }
        p.returning = () => Promise.resolve([row])
        return p
      }),
    })),
  } as unknown as DrizzleTx
  return { tx, inserted }
}

const base = {
  incomeAmount: 100,
  projectId: 'p1',
  companyName: 'Acme',
  createdBy: 'admin',
  periodMonth: '2026-11',
}

describe('bookCompanyObligations', () => {
  it('books senior and drop IOUs with rounded shares', async () => {
    const { tx, inserted } = stubTx()
    const r = await bookCompanyObligations(tx, {
      ...base,
      payoutRequestId: 'pr1',
      incomeTransactionId: 'inc1',
      senior: { id: 's', role: 'SENIOR', shareSnapshot: { value: 33.333, source: 'TEAM' } },
      drop: { id: 'd', shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
    expect(r).toEqual({ seniorAmount: 33.333, dropAmount: 10 })
    expect(inserted).toHaveLength(4)
    expect(inserted[0]).toMatchObject({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      amount: '33.333',
      currency: 'USDT',
      receiverId: 's',
      payoutRequestId: 'pr1',
      seniorSharePercent: 33.333,
      seniorSharePercentSource: 'TEAM',
      notes: 'Company owes — senior IOU (debtor=COMPANY)',
      sourceIncomeTransactionId: 'inc1',
      companyNameSnapshot: 'Acme',
      periodMonth: '2026-11',
    })
    expect(inserted[1]).toMatchObject({
      creditorUserId: 's',
      debtorType: 'COMPANY',
      debtorUserId: null,
      sourceTransactionId: 'row1',
      amount: '33.333',
      currency: 'USDT',
      status: 'PENDING',
      payoutRequestId: 'pr1',
    })
    expect(inserted[2]).toMatchObject({
      type: 'DROP_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      currency: 'USDT',
      amount: '10',
      dropCascadeOrigin: true,
      dropSharePercent: 10,
      dropSharePercentSource: 'PROJECT',
      notes: 'Company owes — drop IOU (debtor=COMPANY)',
      periodMonth: '2026-11',
    })
    expect(inserted[3]).toMatchObject({
      creditorUserId: 'd',
      debtorType: 'COMPANY',
      debtorUserId: null,
      sourceTransactionId: 'row3',
      amount: '10',
      currency: 'USDT',
      status: 'PENDING',
      payoutRequestId: 'pr1',
    })
  })

  it('skips the senior IOU for an ADMIN and marks no cascade origin without payoutRequestId', async () => {
    const { tx, inserted } = stubTx()
    const txDate = new Date('2026-01-02')
    const r = await bookCompanyObligations(tx, {
      ...base,
      txDate,
      notePrefix: 'USDT income',
      senior: { id: 'a', role: 'ADMIN', shareSnapshot: { value: 50, source: 'USER_DEFAULT' } },
      drop: { id: 'd', shareSnapshot: { value: 10, source: 'USER_DEFAULT' } },
    })
    expect(r).toEqual({ seniorAmount: null, dropAmount: 10 })
    expect(inserted).toHaveLength(2)
    expect(inserted[0]).toMatchObject({
      dropCascadeOrigin: false,
      payoutRequestId: null,
      sourceIncomeTransactionId: null,
      txDate,
      notes: 'USDT income — drop IOU (debtor=COMPANY)',
    })
    expect(inserted[1]).toMatchObject({ payoutRequestId: null, status: 'PENDING' })
  })

  // SR-H-1 (PR #1158): a drop-project payout paid without a date passed `txDate: undefined`,
  // and both IOU rows were written with NULL tx_date. The fallback is the Kyiv business day
  // of "now", as for every other writer (resolveTransactionDate).
  describe('without a txDate', () => {
    const senior = {
      id: 's',
      role: 'SENIOR',
      shareSnapshot: { value: 10, source: 'TEAM' as const },
    }
    const drop = { id: 'd', shareSnapshot: { value: 10, source: 'PROJECT' as const } }

    async function bookAt(now: string) {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(now))
      try {
        const { tx, inserted } = stubTx()
        await bookCompanyObligations(tx, { ...base, payoutRequestId: 'pr1', senior, drop })
        return [inserted[0], inserted[2]].map((row) =>
          (row?.['txDate'] as Date | undefined)?.toISOString(),
        )
      } finally {
        vi.useRealTimers()
      }
    }

    it('dates both IOU rows with the current instant on an ordinary day', async () => {
      expect(await bookAt('2026-10-15T10:00:00.000Z')).toEqual([
        '2026-10-15T10:00:00.000Z',
        '2026-10-15T10:00:00.000Z',
      ])
    })

    it('dates both IOU rows with the Kyiv day when Kyiv is already a day ahead', async () => {
      // 22:30Z on 31 Oct = 00:30 on 1 Nov in Kyiv.
      expect(await bookAt('2026-10-31T22:30:00.000Z')).toEqual([
        '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z',
      ])
    })
  })

  it('writes no obligation row when the IOU insert returns no row', async () => {
    const inserted: Array<Record<string, unknown>> = []
    const tx = {
      insert: vi.fn(() => ({
        values: vi.fn((v: Record<string, unknown>) => {
          inserted.push(v)
          const p = Promise.resolve([]) as unknown as Promise<unknown[]> & {
            returning: () => unknown
          }
          p.returning = () => Promise.resolve([])
          return p
        }),
      })),
    } as unknown as DrizzleTx
    await bookCompanyObligations(tx, {
      ...base,
      senior: { id: 's', role: 'SENIOR', shareSnapshot: { value: 10, source: 'TEAM' } },
      drop: { id: 'd', shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
    expect(inserted).toHaveLength(2)
  })

  it('books nothing without senior or drop', async () => {
    const { tx, inserted } = stubTx()
    expect(await bookCompanyObligations(tx, base)).toEqual({
      seniorAmount: null,
      dropAmount: null,
    })
    expect(inserted).toHaveLength(0)
  })
})

describe('bookCompanyObligations — retained share (owner decision 2026-12-05)', () => {
  const ious = {
    ...base,
    payoutRequestId: 'pr1',
    senior: { id: 's', role: 'SENIOR', shareSnapshot: { value: 26, source: 'USER_DEFAULT' } },
    drop: { id: 'd', shareSnapshot: { value: 5, source: 'PROJECT' } },
  } as const

  it('the drop paid: its own IOU is booked settled-by-retention, the senior IOU stays open', async () => {
    const { tx, inserted } = stubTx()
    const r = await bookCompanyObligations(tx, { ...ious, payerId: 'd' })
    expect(r).toEqual({ seniorAmount: 26, dropAmount: 5 })
    expect(inserted[0]).toMatchObject({ status: 'PENDING_PAYMENT', fundingSource: null })
    expect(inserted[1]).toMatchObject({ status: 'PENDING' })
    expect(inserted[2]).toMatchObject({
      type: 'DROP_PENDING_PAYOUT',
      status: 'PAID',
      fundingSource: 'RETAINED',
      amount: '5',
    })
    expect(inserted[3]).toMatchObject({ creditorUserId: 'd', status: 'CANCELLED', amount: '5' })
  })

  it('the senior paid: its own IOU is booked settled-by-retention, the drop IOU stays open', async () => {
    const { tx, inserted } = stubTx()
    await bookCompanyObligations(tx, { ...ious, payerId: 's' })
    expect(inserted[0]).toMatchObject({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PAID',
      fundingSource: 'RETAINED',
    })
    expect(inserted[1]).toMatchObject({ creditorUserId: 's', status: 'CANCELLED' })
    expect(inserted[2]).toMatchObject({ status: 'PENDING_PAYMENT', fundingSource: null })
    expect(inserted[3]).toMatchObject({ status: 'PENDING' })
  })

  it('SR-H-1: kept less than the IOU: the kept part is retained, the remainder is an open IOU', async () => {
    const { tx, inserted } = stubTx()
    // Senior IOU 26 (live share); the senior kept only 20 when it created the request.
    const r = await bookCompanyObligations(tx, { ...ious, payerId: 's', payerKeptAmount: 20 })
    expect(r).toEqual({ seniorAmount: 26, dropAmount: 5 })
    expect(inserted.slice(0, 4)).toEqual([
      expect.objectContaining({
        type: 'SENIOR_PENDING_PAYOUT',
        status: 'PAID',
        fundingSource: 'RETAINED',
        amount: '20',
        recipientId: 's',
        payoutRequestId: 'pr1',
      }),
      expect.objectContaining({ creditorUserId: 's', status: 'CANCELLED', amount: '20' }),
      expect.objectContaining({
        type: 'SENIOR_PENDING_PAYOUT',
        status: 'PENDING_PAYMENT',
        fundingSource: null,
        amount: '6',
        recipientId: 's',
        payoutRequestId: 'pr1',
        seniorSharePercent: 26,
      }),
      expect.objectContaining({
        creditorUserId: 's',
        debtorType: 'COMPANY',
        status: 'PENDING',
        amount: '6',
        payoutRequestId: 'pr1',
      }),
    ])
    // The other party's IOU is untouched by the cap.
    expect(inserted.slice(4)).toEqual([
      expect.objectContaining({
        type: 'DROP_PENDING_PAYOUT',
        status: 'PENDING_PAYMENT',
        amount: '5',
      }),
      expect.objectContaining({ creditorUserId: 'd', status: 'PENDING', amount: '5' }),
    ])
  })

  it('SR-H-1: kept equal to or more than the IOU: one retained row at the IOU amount, no remainder', async () => {
    for (const kept of [5, 9]) {
      const { tx, inserted } = stubTx()
      await bookCompanyObligations(tx, { ...ious, payerId: 'd', payerKeptAmount: kept })
      expect(inserted).toHaveLength(4)
      expect(inserted[2]).toMatchObject({ status: 'PAID', fundingSource: 'RETAINED', amount: '5' })
      expect(inserted[3]).toMatchObject({ status: 'CANCELLED', amount: '5' })
    }
  })

  it('SR-H-1: kept nothing: a $0 retained marker row, then the whole IOU open', async () => {
    const { tx, inserted } = stubTx()
    await bookCompanyObligations(tx, { ...ious, payerId: 'd', payerKeptAmount: 0 })
    expect(inserted.slice(2)).toEqual([
      expect.objectContaining({ status: 'PAID', fundingSource: 'RETAINED', amount: '0' }),
      expect.objectContaining({ status: 'CANCELLED', amount: '0' }),
      expect.objectContaining({ status: 'PENDING_PAYMENT', fundingSource: null, amount: '5' }),
      expect.objectContaining({ status: 'PENDING', amount: '5' }),
    ])
  })

  it('a kept amount never caps an IOU to someone other than the payer', async () => {
    const { tx, inserted } = stubTx()
    await bookCompanyObligations(tx, { ...ious, payerKeptAmount: 1 })
    expect(inserted.map((v) => v['amount'])).toEqual(['26', '26', '5', '5'])
  })

  it('no payer (admin USDT declaration): both IOUs stay open', async () => {
    const { tx, inserted } = stubTx()
    await bookCompanyObligations(tx, ious)
    expect(inserted.map((v) => v['status'])).toEqual([
      'PENDING_PAYMENT',
      'PENDING',
      'PENDING_PAYMENT',
      'PENDING',
    ])
  })
})
