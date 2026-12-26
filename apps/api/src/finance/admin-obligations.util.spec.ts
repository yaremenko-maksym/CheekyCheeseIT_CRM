import { MONEY_SCALE, roundShareAmount } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bookAdminObligations } from './admin-obligations.util'
import { resolveSoleAdmin } from './sole-admin'
import type { DrizzleTx } from '../database/types'
import { convertToUsdtMinor } from './usdt-conversion.util'

// Design note D11: unit specs stub the resolver; the real-DB 0 / 1 / 2 admin cases live in
// admin-obligations.integration.spec.ts.
vi.mock('./sole-admin', () => ({ resolveSoleAdmin: vi.fn() }))
const resolveSoleAdminMock = vi.mocked(resolveSoleAdmin)
beforeEach(() => {
  resolveSoleAdminMock.mockReset()
  resolveSoleAdminMock.mockResolvedValue({ id: 'admin-A', walletUsdtErc20: null })
})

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
  manager: { managerId: null, managerSharePercent: null, managerSharePercentSource: null },
}

describe('bookAdminObligations', () => {
  // manager-role plan PR 7a (design §4.4a): every IOU row copies the income's manager snapshot.
  it('copies the manager snapshot onto the senior and the drop IOU, split parts included', async () => {
    const { tx, inserted } = stubTx()
    const manager = {
      managerId: 'm1',
      managerSharePercent: 20,
      managerSharePercentSource: 'PROJECT',
    }
    await bookAdminObligations(tx, {
      ...base,
      periodMonth: '2026-12',
      manager,
      payerId: 'd',
      payerKeptAmount: 4,
      senior: { id: 's', role: 'SENIOR', shareSnapshot: { value: 30, source: 'TEAM' } },
      drop: { id: 'd', shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
    const iouRows = inserted.filter((row) => typeof row.type === 'string')
    expect(iouRows.map((row) => row.type)).toEqual([
      'SENIOR_PENDING_PAYOUT',
      'DROP_PENDING_PAYOUT',
      'DROP_PENDING_PAYOUT',
    ])
    for (const row of iouRows) expect(row).toMatchObject(manager)
  })

  it('books senior and drop IOUs with rounded shares', async () => {
    const { tx, inserted } = stubTx()
    const r = await bookAdminObligations(tx, {
      ...base,
      payoutRequestId: 'pr1',
      incomeTransactionId: 'inc1',
      senior: { id: 's', role: 'SENIOR', shareSnapshot: { value: 33.333, source: 'TEAM' } },
      drop: { id: 'd', shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
    expect(r).toEqual({ seniorAmount: 33.333, dropAmount: 10, retainedAmount: 0 })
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
      notes: 'Admin owes — senior IOU (debtor=ADMIN)',
      sourceIncomeTransactionId: 'inc1',
      companyNameSnapshot: 'Acme',
      periodMonth: '2026-11',
    })
    expect(inserted[1]).toMatchObject({
      creditorUserId: 's',
      debtorType: 'ADMIN',
      debtorUserId: 'admin-A',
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
      notes: 'Admin owes — drop IOU (debtor=ADMIN)',
      periodMonth: '2026-11',
    })
    expect(inserted[3]).toMatchObject({
      creditorUserId: 'd',
      debtorType: 'ADMIN',
      debtorUserId: 'admin-A',
      sourceTransactionId: 'row3',
      amount: '10',
      currency: 'USDT',
      status: 'PENDING',
      payoutRequestId: 'pr1',
    })
  })

  // Company-account removal S2 (design note D7): the IOUs are the sole ADMIN's debts, and the
  // visible pending row carries no sender, no 'COMPANY' label and no funding marker (S3a R1 shape).
  describe('sole-admin debtor (S2, D7)', () => {
    const senior = {
      id: 's',
      role: 'SENIOR',
      shareSnapshot: { value: 30, source: 'TEAM' as const },
    }
    const drop = { id: 'd', shareSnapshot: { value: 10, source: 'PROJECT' as const } }

    it('resolves the sole admin once, inside the caller transaction, before any write', async () => {
      const { tx, inserted } = stubTx()
      resolveSoleAdminMock.mockImplementation(async () => {
        expect(inserted).toHaveLength(0)
        return { id: 'admin-A', walletUsdtErc20: null }
      })
      await bookAdminObligations(tx, { ...base, senior, drop })
      expect(resolveSoleAdminMock).toHaveBeenCalledTimes(1)
      expect(resolveSoleAdminMock).toHaveBeenCalledWith(tx)
    })

    it('writes the pending rows with sender, label and funding all NULL', async () => {
      const { tx, inserted } = stubTx()
      await bookAdminObligations(tx, { ...base, payoutRequestId: 'pr1', senior, drop })
      const rows = inserted.filter((row) => typeof row.type === 'string')
      expect(rows).toHaveLength(2)
      for (const row of rows) {
        expect(row).toMatchObject({ status: 'PENDING_PAYMENT', fundingSource: null })
        expect(row.senderId ?? null).toBeNull()
        expect(row).toHaveProperty('senderLabel', null)
      }
    })

    it('books the retained part as ADMIN debt too (obligation CANCELLED)', async () => {
      const { tx, inserted } = stubTx()
      await bookAdminObligations(tx, { ...base, payerId: 'd', drop })
      expect(inserted[1]).toMatchObject({
        creditorUserId: 'd',
        debtorType: 'ADMIN',
        debtorUserId: 'admin-A',
        status: 'CANCELLED',
      })
    })

    it('refuses before any write when the resolver refuses (0 or 2+ admins)', async () => {
      const { tx, inserted } = stubTx()
      const refusal = new Error('FINANCE_SOLE_ADMIN_REQUIRED')
      resolveSoleAdminMock.mockRejectedValue(refusal)
      await expect(bookAdminObligations(tx, { ...base, senior, drop })).rejects.toBe(refusal)
      expect(inserted).toHaveLength(0)
    })

    it('does not resolve the admin when nothing is booked (ADMIN senior, no drop)', async () => {
      const { tx, inserted } = stubTx()
      resolveSoleAdminMock.mockRejectedValue(new Error('must not be called'))
      const r = await bookAdminObligations(tx, {
        ...base,
        senior: { id: 'a', role: 'ADMIN', shareSnapshot: { value: 50, source: 'USER_DEFAULT' } },
      })
      expect(r).toEqual({ seniorAmount: null, dropAmount: null, retainedAmount: 0 })
      expect(inserted).toHaveLength(0)
      expect(resolveSoleAdminMock).not.toHaveBeenCalled()
    })

    it('resolves the admin for a senior-only booking', async () => {
      const { tx } = stubTx()
      await bookAdminObligations(tx, { ...base, senior })
      expect(resolveSoleAdminMock).toHaveBeenCalledTimes(1)
    })

    it('resolves the admin for a drop-only booking', async () => {
      const { tx } = stubTx()
      await bookAdminObligations(tx, { ...base, drop })
      expect(resolveSoleAdminMock).toHaveBeenCalledTimes(1)
    })
  })

  it('skips the senior IOU for an ADMIN and marks no cascade origin without payoutRequestId', async () => {
    const { tx, inserted } = stubTx()
    const txDate = new Date('2026-01-02')
    const r = await bookAdminObligations(tx, {
      ...base,
      txDate,
      notePrefix: 'USDT income',
      senior: { id: 'a', role: 'ADMIN', shareSnapshot: { value: 50, source: 'USER_DEFAULT' } },
      drop: { id: 'd', shareSnapshot: { value: 10, source: 'USER_DEFAULT' } },
    })
    expect(r).toEqual({ seniorAmount: null, dropAmount: 10, retainedAmount: 0 })
    expect(inserted).toHaveLength(2)
    expect(inserted[0]).toMatchObject({
      dropCascadeOrigin: false,
      payoutRequestId: null,
      sourceIncomeTransactionId: null,
      txDate,
      notes: 'USDT income — drop IOU (debtor=ADMIN)',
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
        await bookAdminObligations(tx, { ...base, payoutRequestId: 'pr1', senior, drop })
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
    await bookAdminObligations(tx, {
      ...base,
      senior: { id: 's', role: 'SENIOR', shareSnapshot: { value: 10, source: 'TEAM' } },
      drop: { id: 'd', shareSnapshot: { value: 10, source: 'PROJECT' } },
    })
    expect(inserted).toHaveLength(2)
  })

  it('books nothing without senior or drop', async () => {
    const { tx, inserted } = stubTx()
    expect(await bookAdminObligations(tx, base)).toEqual({
      seniorAmount: null,
      dropAmount: null,
      retainedAmount: 0,
    })
    expect(inserted).toHaveLength(0)
  })
})

describe('bookAdminObligations — retained share (owner decision 2026-12-05)', () => {
  const ious = {
    ...base,
    payoutRequestId: 'pr1',
    senior: { id: 's', role: 'SENIOR', shareSnapshot: { value: 26, source: 'USER_DEFAULT' } },
    drop: { id: 'd', shareSnapshot: { value: 5, source: 'PROJECT' } },
  } as const

  it('the drop paid: its own IOU is booked settled-by-retention, the senior IOU stays open', async () => {
    const { tx, inserted } = stubTx()
    const r = await bookAdminObligations(tx, { ...ious, payerId: 'd' })
    expect(r).toEqual({ seniorAmount: 26, dropAmount: 5, retainedAmount: 5 })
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
    await bookAdminObligations(tx, { ...ious, payerId: 's' })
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
    const r = await bookAdminObligations(tx, { ...ious, payerId: 's', payerKeptAmount: 20 })
    expect(r).toEqual({ seniorAmount: 26, dropAmount: 5, retainedAmount: 20 })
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
        debtorType: 'ADMIN',
        debtorUserId: 'admin-A',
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
      await bookAdminObligations(tx, { ...ious, payerId: 'd', payerKeptAmount: kept })
      expect(inserted).toHaveLength(4)
      expect(inserted[2]).toMatchObject({ status: 'PAID', fundingSource: 'RETAINED', amount: '5' })
      expect(inserted[3]).toMatchObject({ status: 'CANCELLED', amount: '5' })
    }
  })

  it('SR-H-1: kept nothing: a $0 retained marker row, then the whole IOU open', async () => {
    const { tx, inserted } = stubTx()
    await bookAdminObligations(tx, { ...ious, payerId: 'd', payerKeptAmount: 0 })
    expect(inserted.slice(2)).toEqual([
      expect.objectContaining({ status: 'PAID', fundingSource: 'RETAINED', amount: '0' }),
      expect.objectContaining({ status: 'CANCELLED', amount: '0' }),
      expect.objectContaining({ status: 'PENDING_PAYMENT', fundingSource: null, amount: '5' }),
      expect.objectContaining({ status: 'PENDING', amount: '5' }),
    ])
  })

  it('a kept amount never caps an IOU to someone other than the payer', async () => {
    const { tx, inserted } = stubTx()
    await bookAdminObligations(tx, { ...ious, payerKeptAmount: 1 })
    expect(inserted.map((v) => v['amount'])).toEqual(['26', '26', '5', '5'])
  })

  it('no payer (admin USDT declaration): both IOUs stay open', async () => {
    const { tx, inserted } = stubTx()
    const r = await bookAdminObligations(tx, ious)
    expect(inserted.map((v) => v['status'])).toEqual([
      'PENDING_PAYMENT',
      'PENDING',
      'PENDING_PAYMENT',
      'PENDING',
    ])
    expect(r.retainedAmount).toBe(0)
  })

  // What createPayoutRequest stores as kept: per income, gross − round(gross × (100 − share%) / 100),
  // converted to USDT minor units, summed. The IOU is rounded once on the batch gross.
  const keptByRequest = (incomesMinor: number[], share: number, toUsdt = (m: number) => m) =>
    incomesMinor.reduce(
      (sum, m) => sum + toUsdt(m) - toUsdt(Math.round((m * (100 - share)) / 100)),
      0,
    ) / MONEY_SCALE
  const senior26 = {
    id: 's',
    role: 'SENIOR',
    shareSnapshot: { value: 26, source: 'USER_DEFAULT' as 'USER_DEFAULT' | 'TEAM' },
  }

  async function bookPayerSenior(incomeAmount: number, payerKeptAmount: number, share = senior26) {
    const { tx, inserted } = stubTx()
    const r = await bookAdminObligations(tx, {
      ...base,
      incomeAmount,
      payoutRequestId: 'pr1',
      payerId: 's',
      payerKeptAmount,
      senior: share,
    })
    return { r, inserted }
  }

  it('SO-1: two USDT incomes of 10.000001 at an unchanged 26%: a single retained row, no dust left open', async () => {
    const kept = keptByRequest([10_000_001, 10_000_001], 26)
    const iou = roundShareAmount(20.000002, 26)
    expect(iou - kept).toBeGreaterThan(0) // the rounding noise this guards against is real
    const { r, inserted } = await bookPayerSenior(20.000002, kept)
    expect(inserted).toHaveLength(2)
    expect(inserted[0]).toMatchObject({
      status: 'PAID',
      fundingSource: 'RETAINED',
      amount: String(iou),
    })
    expect(inserted[1]).toMatchObject({ status: 'CANCELLED', amount: String(iou) })
    expect(r.retainedAmount).toBe(iou)
  })

  it('SO-1: a UAH income of 40000.07 at an unchanged 26% (converted to USDT): a single retained row', async () => {
    const rates = { usdUah: 41.2345, eurUah: 45 }
    const toUsdt = (m: number) => convertToUsdtMinor(m, 'UAH', rates)
    const gross = toUsdt(40_000_070_000) / MONEY_SCALE
    const kept = keptByRequest([40_000_070_000], 26, toUsdt)
    const iou = roundShareAmount(gross, 26)
    expect(iou).not.toBe(kept) // per-income rounding before conversion leaves dust
    const { inserted } = await bookPayerSenior(gross, kept)
    expect(inserted).toHaveLength(2)
    expect(inserted[0]).toMatchObject({
      status: 'PAID',
      fundingSource: 'RETAINED',
      amount: String(iou),
    })
  })

  it('SO-1: a real share change (26 -> 40 on $1000) still splits: 260 retained, 140 open', async () => {
    const kept = keptByRequest([1_000_000_000], 26)
    const { r, inserted } = await bookPayerSenior(1000, kept, {
      ...senior26,
      shareSnapshot: { value: 40, source: 'TEAM' },
    })
    expect(inserted.map((v) => [v['status'], v['amount']])).toEqual([
      ['PAID', '260'],
      ['CANCELLED', '260'],
      ['PENDING_PAYMENT', '140'],
      ['PENDING', '140'],
    ])
    expect(r.retainedAmount).toBe(260)
  })

  it('SO-4: a payer together with a source income is a programming error, thrown before any write', async () => {
    const { tx, inserted } = stubTx()
    await expect(
      bookAdminObligations(tx, { ...ious, payerId: 'd', incomeTransactionId: 'inc-1' }),
    ).rejects.toThrow(/payerId.*incomeTransactionId/)
    expect(inserted).toEqual([])
    await expect(
      bookAdminObligations(tx, { ...ious, payerId: null, incomeTransactionId: 'inc-1' }),
    ).resolves.toMatchObject({ retainedAmount: 0 })
  })
})
