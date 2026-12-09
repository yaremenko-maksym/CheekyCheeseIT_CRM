import { HttpException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import {
  computeDropAggregate,
  computeDropDistribution,
  countsForDropAggregate,
  DEFAULT_SENIOR_SHARE_PERCENT,
} from './drop-distribution.util'
import { DEFAULT_DROP_SHARE_PERCENT } from './drop-share-resolver'

const project = { id: 'p-1', dropId: 'drop-1' }
const drop = { id: 'drop-1', dropSharePercent: 5 }
const senior = { id: 'sn-1', seniorSharePercent: 26 }

describe('computeDropDistribution', () => {
  it('spec §8.1: income 1000, senior 26%, drop 5% -> 260 / 50', () => {
    expect(computeDropDistribution(1000, project, drop, senior)).toEqual({
      seniorShare: { amount: 260, percent: 26 },
      dropShare: { amount: 50, percent: 5 },
    })
  })

  it('defaults are 40 / 5 and applied when percents are null', () => {
    expect(DEFAULT_SENIOR_SHARE_PERCENT).toBe(40)
    expect(DEFAULT_DROP_SHARE_PERCENT).toBe(5)
    const r = computeDropDistribution(
      1000,
      project,
      { id: 'd', dropSharePercent: null },
      { id: 's', seniorSharePercent: null },
    )
    expect(r.seniorShare).toEqual({ amount: 400, percent: 40 })
    expect(r.dropShare).toEqual({ amount: 50, percent: 5 })
  })

  it('null senior only / null drop only fall back independently', () => {
    const a = computeDropDistribution(
      100,
      project,
      { id: 'd', dropSharePercent: 10 },
      { id: 's', seniorSharePercent: null },
    )
    expect(a.seniorShare.percent).toBe(40)
    expect(a.dropShare.percent).toBe(10)
    const b = computeDropDistribution(
      100,
      project,
      { id: 'd', dropSharePercent: null },
      { id: 's', seniorSharePercent: 33 },
    )
    expect(b.seniorShare.percent).toBe(33)
    expect(b.dropShare.percent).toBe(5)
  })

  it('explicit 0 percent is respected (not replaced by default)', () => {
    const r = computeDropDistribution(
      1000,
      project,
      { id: 'd', dropSharePercent: 0 },
      { id: 's', seniorSharePercent: 0 },
    )
    expect(r.seniorShare).toEqual({ amount: 0, percent: 0 })
    expect(r.dropShare).toEqual({ amount: 0, percent: 0 })
  })

  it('sum exactly 100 is allowed; 100.01 throws FINANCE_SHARES_SUM_EXCEEDS_100 (400)', () => {
    const ok = computeDropDistribution(
      200,
      project,
      { id: 'd', dropSharePercent: 50 },
      { id: 's', seniorSharePercent: 50 },
    )
    expect(ok.seniorShare.amount).toBe(100)
    expect(ok.dropShare.amount).toBe(100)

    let caught: unknown
    try {
      computeDropDistribution(
        200,
        project,
        { id: 'd', dropSharePercent: 50 },
        { id: 's', seniorSharePercent: 50.01 },
      )
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(HttpException)
    const ex = caught as HttpException
    expect(ex.getStatus()).toBe(400)
    expect((ex.getResponse() as { code: string }).code).toBe('FINANCE_SHARES_SUM_EXCEEDS_100')
  })

  it('guard also triggers when defaults push the sum over 100', () => {
    expect(() =>
      computeDropDistribution(
        100,
        project,
        { id: 'd', dropSharePercent: null },
        { id: 's', seniorSharePercent: 95.5 },
      ),
    ).toThrow()
  })

  it('rounds each share once to 6-dp minor units (boundary)', () => {
    const r = computeDropDistribution(
      0.01,
      project,
      { id: 'd', dropSharePercent: 1 },
      { id: 's', seniorSharePercent: 33.333333 },
    )
    expect(r.seniorShare.amount).toBe(0.003333)
    expect(r.dropShare.amount).toBe(0.0001)
    const t = computeDropDistribution(
      1.005,
      project,
      { id: 'd', dropSharePercent: 0 },
      { id: 's', seniorSharePercent: 100 },
    )
    expect(t.seniorShare.amount).toBe(1.005)
  })
})

describe('computeDropAggregate', () => {
  const D = { id: 'drop-1', displayName: 'Drop One', dropSharePercent: 7 }
  type Row = {
    type: string
    status: string
    amount: string
    currency?: string
    senderId: string | null
    receiverId: string | null
  }
  const tx = (over: Partial<Row>): Row => ({
    type: 'PAYOUT_DROP',
    status: 'PAID',
    amount: '0',
    senderId: null,
    receiverId: null,
    ...over,
  })

  it('empty ledger -> zeros, identity fields, drop share percent', () => {
    expect(computeDropAggregate(D, [])).toEqual({
      userId: 'drop-1',
      displayName: 'Drop One',
      balance: 0,
      dropSharePercent: 7,
      pendingCount: 0,
      debtToCompany: 0,
      pendingObligationAmount: 0,
      pendingObligationCount: 0,
      stale: false,
    })
  })

  it('null dropSharePercent falls back to default 5', () => {
    expect(computeDropAggregate({ ...D, dropSharePercent: null }, []).dropSharePercent).toBe(5)
  })

  it('balance = PAID PAYOUT_DROP received - sent; unpaid / other types / other drops ignored', () => {
    const rows = [
      tx({ amount: '100.50', receiverId: 'drop-1' }),
      tx({ amount: '20.25', senderId: 'drop-1' }),
      tx({ amount: '999', receiverId: 'drop-1', status: 'PENDING_PAYMENT' }),
      tx({ amount: '999', receiverId: 'drop-1', type: 'PAYOUT' }),
      tx({ amount: '999', senderId: 'drop-1', type: 'PAYOUT' }),
      tx({ amount: '999', receiverId: 'other' }),
      tx({ amount: '999', senderId: 'other' }),
    ]
    expect(computeDropAggregate(D, rows).balance).toBe(80.25)
  })

  it('balance can go negative and is float-drift free (0.1 + 0.2)', () => {
    expect(computeDropAggregate(D, [tx({ amount: '5', senderId: 'drop-1' })]).balance).toBe(-5)
    expect(
      computeDropAggregate(D, [
        tx({ amount: '0.1', receiverId: 'drop-1' }),
        tx({ amount: '0.2', receiverId: 'drop-1' }),
      ]).balance,
    ).toBe(0.3)
  })

  it('pendingCount counts DROP_INCOME to this drop in PENDING|VALIDATED only', () => {
    const inc = (status: string, receiverId = 'drop-1', type = 'DROP_INCOME') =>
      tx({ type, status, receiverId })
    const rows = [
      inc('PENDING'),
      inc('VALIDATED'),
      inc('PAID'),
      inc('REJECTED'),
      inc('PENDING', 'other'),
      inc('PENDING', 'drop-1', 'PAYOUT_DROP'),
    ]
    expect(computeDropAggregate(D, rows).pendingCount).toBe(2)
  })

  it('debtToCompany sums PAYOUT rows sent by drop in PENDING_PAYMENT only', () => {
    const rows = [
      tx({ type: 'PAYOUT', status: 'PENDING_PAYMENT', amount: '30.5', senderId: 'drop-1' }),
      tx({ type: 'PAYOUT', status: 'PENDING_PAYMENT', amount: '10', senderId: 'drop-1' }),
      tx({ type: 'PAYOUT', status: 'PAID', amount: '999', senderId: 'drop-1' }),
      tx({ type: 'PAYOUT', status: 'PENDING_PAYMENT', amount: '999', senderId: 'other' }),
      tx({ type: 'PAYOUT_DROP', status: 'PENDING_PAYMENT', amount: '999', senderId: 'drop-1' }),
    ]
    const a = computeDropAggregate(D, rows)
    expect(a.debtToCompany).toBe(40.5)
    expect(a.balance).toBe(0)
  })

  it('pending obligations: DROP_PENDING_PAYOUT received by drop in PENDING_PAYMENT; count + amount', () => {
    const o = (over: Partial<Row>) =>
      tx({ type: 'DROP_PENDING_PAYOUT', status: 'PENDING_PAYMENT', receiverId: 'drop-1', ...over })
    const rows = [
      o({ amount: '12.5' }),
      o({ amount: '7.5' }),
      o({ amount: '999', status: 'PAID' }),
      o({ amount: '999', receiverId: 'other' }),
      o({ amount: '999', type: 'PAYOUT_DROP' }),
    ]
    const a = computeDropAggregate(D, rows)
    expect(a.pendingObligationAmount).toBe(20)
    expect(a.pendingObligationCount).toBe(2)
    expect(a.balance).toBe(0)
  })

  it('without rates the amount is read as-is regardless of currency', () => {
    expect(
      computeDropAggregate(D, [tx({ amount: '10', currency: 'UAH', receiverId: 'drop-1' })])
        .balance,
    ).toBe(10)
  })

  it('with rates: UAH row converted to USD, USDT/absent currency identity', () => {
    const rates = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-01-01' }
    const a = computeDropAggregate(
      D,
      [
        tx({ amount: '400', currency: 'UAH', receiverId: 'drop-1' }),
        tx({ amount: '5', currency: 'USDT', receiverId: 'drop-1' }),
        tx({ amount: '2', receiverId: 'drop-1' }),
        tx({ amount: '44', currency: 'EUR', senderId: 'drop-1' }),
        tx({
          type: 'PAYOUT',
          status: 'PENDING_PAYMENT',
          amount: '80',
          currency: 'UAH',
          senderId: 'drop-1',
        }),
        tx({
          type: 'DROP_PENDING_PAYOUT',
          status: 'PENDING_PAYMENT',
          amount: '120',
          currency: 'UAH',
          receiverId: 'drop-1',
        }),
      ],
      rates,
    )
    // received 10 + 5 + 2 = 17 ; sent EUR 44 -> 44*44/40 = 48.4 ; balance = -31.4
    expect(a.balance).toBeCloseTo(-31.4, 6)
    expect(a.debtToCompany).toBe(2)
    expect(a.pendingObligationAmount).toBe(3)
  })

  // Manager-role plan PR 7b part 3 (AC 9, rest): a per-row rate map prices each row at the
  // NBU rate of its own business day; a row missing from the map falls back to `rates`.
  it('with a per-row rate map: every figure uses the row own rate, the rest uses `rates`', () => {
    const live = { usdUah: '40', usdtUah: '40', eurUah: '50', date: '2026-12-09' }
    const day = { usdUah: '80', usdtUah: '80', eurUah: '88', date: '20260302', stale: false }
    const received = tx({ amount: '800', currency: 'UAH', receiverId: 'drop-1' })
    const sent = tx({ amount: '10', currency: 'EUR', senderId: 'drop-1' })
    const debt = tx({
      type: 'PAYOUT',
      status: 'PENDING_PAYMENT',
      amount: '160',
      currency: 'UAH',
      senderId: 'drop-1',
    })
    const owed = tx({
      type: 'DROP_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      amount: '240',
      currency: 'UAH',
      receiverId: 'drop-1',
    })
    const liveOnly = tx({ amount: '40', currency: 'UAH', receiverId: 'drop-1' })
    const rowRates = new Map([
      [received, day],
      [sent, day],
      [debt, day],
      [owed, day],
    ])
    const a = computeDropAggregate(D, [received, sent, debt, owed, liveOnly], live, rowRates)
    // received 800/80 + 40/40 = 11 (today: 21) ; sent 10*88/80 = 11 (today: 12.5)
    expect(a.balance).toBe(0)
    expect(a.debtToCompany).toBe(2) // 160/80 (today: 4)
    expect(a.pendingObligationAmount).toBe(3) // 240/80 (today: 6)
  })

  // PR #1606 SO-1: the aggregate is stale only when a row IT reads took a stand-in rate.
  it('is stale only when a row the drop reads took a stand-in rate', () => {
    const live = { usdUah: '40', usdtUah: '40', eurUah: '50', date: '2026-12-09' }
    const day = { usdUah: '80', usdtUah: '80', eurUah: '88', date: '20260302', stale: false }
    const standIn = { ...live, stale: true }
    const received = tx({ amount: '800', currency: 'UAH', receiverId: 'drop-1' })
    const sent = tx({ amount: '10', currency: 'EUR', senderId: 'drop-1' })
    const otherDrop = tx({ amount: '40', currency: 'UAH', receiverId: 'drop-2' })
    const rows = [received, sent, otherDrop]
    const read = (rates: Map<unknown, typeof day>) =>
      computeDropAggregate(D, rows, live, rates as never)

    expect(
      read(
        new Map([
          [received, standIn],
          [sent, day],
        ]),
      ).stale,
    ).toBe(true)
    expect(
      read(
        new Map([
          [received, day],
          [sent, standIn],
        ]),
      ).stale,
    ).toBe(true)
    expect(
      read(
        new Map([
          [received, day],
          [sent, day],
          [otherDrop, standIn],
        ]),
      ).stale,
    ).toBe(false)
    expect(computeDropAggregate(D, rows, live).stale).toBe(false)
  })
})

describe('countsForDropAggregate', () => {
  const row = (
    over: Partial<{
      type: string
      status: string
      senderId: string | null
      receiverId: string | null
    }>,
  ) => ({
    type: 'PAYOUT_DROP',
    status: 'PAID',
    senderId: null,
    receiverId: null,
    ...over,
  })

  it.each([
    ['a PAID PAYOUT_DROP received', row({ receiverId: 'd1' })],
    ['a PAID PAYOUT_DROP sent', row({ senderId: 'd1' })],
    [
      'a PENDING_PAYMENT PAYOUT the drop owes',
      row({ type: 'PAYOUT', status: 'PENDING_PAYMENT', senderId: 'd1' }),
    ],
    [
      'a PENDING_PAYMENT DROP_PENDING_PAYOUT owed to the drop',
      row({ type: 'DROP_PENDING_PAYOUT', status: 'PENDING_PAYMENT', receiverId: 'd1' }),
    ],
  ])('counts %s', (_label, tx) => {
    expect(countsForDropAggregate(tx, 'd1')).toBe(true)
  })

  it.each([
    ['a PAYOUT_DROP of another drop', row({ receiverId: 'd2', senderId: 'd3' })],
    ['a PAYOUT_DROP not PAID', row({ status: 'PENDING', receiverId: 'd1' })],
    [
      'a PAYOUT the drop receives',
      row({ type: 'PAYOUT', status: 'PENDING_PAYMENT', receiverId: 'd1' }),
    ],
    ['a PAID PAYOUT the drop sent', row({ type: 'PAYOUT', senderId: 'd1' })],
    [
      'a DROP_PENDING_PAYOUT the drop sent',
      row({ type: 'DROP_PENDING_PAYOUT', status: 'PENDING_PAYMENT', senderId: 'd1' }),
    ],
    ['a PAID DROP_PENDING_PAYOUT', row({ type: 'DROP_PENDING_PAYOUT', receiverId: 'd1' })],
    [
      'a DROP_INCOME (counted, never priced)',
      row({ type: 'DROP_INCOME', status: 'PENDING', receiverId: 'd1' }),
    ],
    [
      'a PENDING_PAYMENT row of another type owed to the drop',
      row({ type: 'DROP_INCOME', status: 'PENDING_PAYMENT', receiverId: 'd1' }),
    ],
  ])('does not count %s', (_label, tx) => {
    expect(countsForDropAggregate(tx, 'd1')).toBe(false)
  })
})
