/**
 * Manager-role plan PR 7b part 3 (AC 9, rest): `BalanceService` (admin balance, senior balance,
 * total earned) converts each row it reads at the NBU rate of ITS OWN business day, in ONE
 * `getRatesForDays` batch per read that is handed the read's own live rate, into the caller's
 * target currency. Every expected figure is hand-computed; the comment beside it shows what
 * today's (live) rate would have given, so a regression to `getRates()` fails.
 */
import { describe, expect, it, vi } from 'vitest'
import { BalanceService } from './balance.service'

type Row = Record<string, unknown>

/** Today's (live) rate: 1 USD = 40 UAH, 1 EUR = 50 UAH. */
const LIVE = { usdUah: '40', usdtUah: '40', eurUah: '50', date: '2026-12-09' }
/** 2026-03-02: 1 USD = 80 UAH, 1 EUR = 88 UAH. */
const MAR_02 = { usdUah: '80', usdtUah: '80', eurUah: '88' }
/** 2026-06-01: 1 USD = 50 UAH, 1 EUR = 60 UAH. */
const JUN_01 = { usdUah: '50', usdtUah: '50', eurUah: '60' }
const BY_DAY: Record<string, typeof MAR_02> = { '20260302': MAR_02, '20260601': JUN_01 }

const D_MAR_02 = new Date('2026-03-02T00:00:00Z')
const D_JUN_01 = new Date('2026-06-01T00:00:00Z')
const D_JUL_01 = new Date('2026-07-01T00:00:00Z')

let seq = 0
function tx(o: Row & { type: string; txDate: Date }): Row {
  seq += 1
  return {
    id: `bpd-${seq}`,
    status: 'PAID',
    amount: '0',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    recipientId: null,
    fundingSource: null,
    seniorSharePercent: null,
    ...o,
  }
}

function makeService(rows: Row[], target?: { id: string; role: string }) {
  const db = {
    db: {
      query: { users: { findFirst: () => Promise.resolve(target) } },
      select: () => ({ from: () => Promise.resolve(rows) }),
    },
  }
  const nbu = {
    getRates: vi.fn().mockResolvedValue(LIVE),
    getRatesForDays: vi.fn((days: readonly string[]) =>
      Promise.resolve(
        new Map(days.map((d) => [d, { stale: false, ...(BY_DAY[d] ?? LIVE), date: d }])),
      ),
    ),
  }
  return { svc: new BalanceService(db as never, nbu as never), nbu }
}

function batchDays(nbu: ReturnType<typeof makeService>['nbu']): string[] {
  expect(nbu.getRatesForDays).toHaveBeenCalledTimes(1)
  expect(nbu.getRatesForDays.mock.calls[0]![1]).toBe(LIVE)
  return [...new Set(nbu.getRatesForDays.mock.calls[0]![0])].sort()
}

describe('BalanceService — PR 7b part 3: per-day rate', () => {
  it('getAdminBalance prices income, dividends and expenses at each row own day', async () => {
    const { svc, nbu } = makeService([
      // 4000 UAH / 80 = 50 (today: 100)
      tx({
        type: 'ADMIN_INCOME',
        amount: '4000',
        currency: 'UAH',
        receiverId: 'a1',
        txDate: D_MAR_02,
      }),
      // 10 EUR * 60 / 50 = 12 (today: 12.5)
      tx({
        type: 'DIVIDEND_TO_ADMIN',
        amount: '10',
        currency: 'EUR',
        recipientId: 'a1',
        txDate: D_JUN_01,
      }),
      // 800 UAH / 50 = 16 (today: 20)
      tx({ type: 'EXPENSE', amount: '800', currency: 'UAH', senderId: 'a1', txDate: D_JUN_01 }),
      // read by no branch: never priced
      tx({ type: 'PAYOUT', amount: '999', currency: 'UAH', receiverId: 'a1', txDate: D_JUL_01 }),
    ])
    const r = await svc.getAdminBalance('a1')
    expect(r).toEqual({
      balance: 46,
      currency: 'USD',
      breakdown: { income: 50, dividends: 12, expenses: 16 },
    })
    expect(batchDays(nbu)).toEqual(['20260302', '20260601'])
  })

  it('getAdminBalance into UAH prices a USD row at its own day and a UAH row at none', async () => {
    const { svc, nbu } = makeService([
      // 100 USD * 80 = 8000 UAH (today: 4000)
      tx({
        type: 'ADMIN_INCOME',
        amount: '100',
        currency: 'USD',
        receiverId: 'a1',
        txDate: D_MAR_02,
      }),
      tx({
        type: 'ADMIN_INCOME',
        amount: '500',
        currency: 'UAH',
        receiverId: 'a1',
        txDate: D_JUN_01,
      }),
    ])
    const r = await svc.getAdminBalance('a1', 'UAH')
    expect(r.balance).toBe(8500)
    expect(batchDays(nbu)).toEqual(['20260302'])
  })

  it('getSeniorBalance prices the share of a gross row and an expense at their own day', async () => {
    const { svc, nbu } = makeService([
      // 8000 UAH / 80 = 100 gross, 25% share = 25 (today: 50)
      tx({
        type: 'SENIOR_INCOME',
        amount: '8000',
        currency: 'UAH',
        receiverId: 's1',
        seniorSharePercent: 25,
        txDate: D_MAR_02,
      }),
      // 10 EUR * 60 / 50 = 12 (today: 12.5)
      tx({ type: 'EXPENSE', amount: '10', currency: 'EUR', senderId: 's1', txDate: D_JUN_01 }),
      // not PAID: read by no branch, never priced
      tx({
        type: 'SENIOR_INCOME',
        status: 'PENDING',
        amount: '1',
        currency: 'UAH',
        receiverId: 's1',
        txDate: D_JUL_01,
      }),
    ])
    const r = await svc.getSeniorBalance('s1')
    expect(r.balance).toBe(13)
    expect(r.breakdown).toMatchObject({ platform_income: 25, expenses: 12 })
    expect(batchDays(nbu)).toEqual(['20260302', '20260601'])
  })

  it('getTotalEarned (DROP) prices the payout legs and direct income at their own day', async () => {
    const { svc, nbu } = makeService(
      [
        // 4000 UAH / 80 = 50 received (today: 100)
        tx({
          type: 'PAYOUT_DROP',
          amount: '4000',
          currency: 'UAH',
          receiverId: 'd1',
          txDate: D_MAR_02,
        }),
        // 10 EUR * 60 / 50 = 12 direct income (today: 12.5)
        tx({
          type: 'DROP_INCOME',
          amount: '10',
          currency: 'EUR',
          senderId: 'x',
          receiverId: 'd1',
          txDate: D_JUN_01,
        }),
        // a gross DROP_INCOME (no sender) is not counted: never priced
        tx({
          type: 'DROP_INCOME',
          amount: '7',
          currency: 'UAH',
          receiverId: 'd1',
          txDate: D_JUL_01,
        }),
      ],
      { id: 'd1', role: 'DROP' },
    )
    const r = await svc.getTotalEarned('d1')
    expect(r.totalEarned).toBe(62)
    expect(r.breakdown).toEqual({ payout: 50, income: 12 })
    expect(batchDays(nbu)).toEqual(['20260302', '20260601'])
  })

  it('getTotalEarned (JUNIOR) prices a salary at its own day', async () => {
    const { svc, nbu } = makeService(
      [
        // 800 UAH / 50 = 16 (today: 20)
        tx({ type: 'SALARY', amount: '800', currency: 'UAH', receiverId: 'j1', txDate: D_JUN_01 }),
        tx({ type: 'SALARY', amount: '800', currency: 'UAH', receiverId: 'j2', txDate: D_JUL_01 }),
      ],
      { id: 'j1', role: 'JUNIOR' },
    )
    const r = await svc.getTotalEarned('j1')
    expect(r.totalEarned).toBe(16)
    expect(batchDays(nbu)).toEqual(['20260601'])
  })

  it('getTotalEarned (SENIOR and ADMIN) prices the counted rows at their own day', async () => {
    const senior = makeService(
      [
        // 4000 UAH / 80 = 50 net (today: 100)
        tx({
          type: 'SENIOR_INCOME',
          amount: '4000',
          currency: 'UAH',
          receiverId: 's1',
          txDate: D_MAR_02,
        }),
      ],
      { id: 's1', role: 'SENIOR' },
    )
    expect((await senior.svc.getTotalEarned('s1')).totalEarned).toBe(50)
    expect(batchDays(senior.nbu)).toEqual(['20260302'])

    const admin = makeService(
      [
        // 10 EUR * 60 / 50 = 12 (today: 12.5)
        tx({
          type: 'PAYOUT_ADMIN',
          amount: '10',
          currency: 'EUR',
          recipientId: 'a1',
          txDate: D_JUN_01,
        }),
      ],
      { id: 'a1', role: 'ADMIN' },
    )
    expect((await admin.svc.getTotalEarned('a1')).totalEarned).toBe(12)
    expect(batchDays(admin.nbu)).toEqual(['20260601'])
  })

  it('a USD / USDT-only ledger is unchanged and makes no historical rate lookup', async () => {
    const { svc, nbu } = makeService([
      tx({
        type: 'ADMIN_INCOME',
        amount: '100',
        currency: 'USDT',
        receiverId: 'a1',
        txDate: D_MAR_02,
      }),
      tx({ type: 'EXPENSE', amount: '30.5', currency: 'USD', senderId: 'a1', txDate: D_JUN_01 }),
    ])
    expect((await svc.getAdminBalance('a1')).balance).toBe(69.5)
    expect(nbu.getRatesForDays).not.toHaveBeenCalled()
  })
})
