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

function makeService(
  rows: Row[],
  target?: { id: string; role: string },
  live: object = LIVE,
  staleDays: readonly string[] = [],
) {
  const db = {
    db: {
      query: { users: { findFirst: () => Promise.resolve(target) } },
      select: () => ({ from: () => ({ where: async () => rows }) }),
    },
  }
  const nbu = {
    getRates: vi.fn().mockResolvedValue(live),
    getRatesForDays: vi.fn((days: readonly string[], _live?: unknown) =>
      Promise.resolve(
        new Map(
          days.map((d) => [d, { stale: staleDays.includes(d), ...(BY_DAY[d] ?? LIVE), date: d }]),
        ),
      ),
    ),
  }
  return { svc: new BalanceService(db as never, nbu as never), nbu }
}

function batchDays(nbu: ReturnType<typeof makeService>['nbu']): string[] {
  expect(nbu.getRatesForDays).toHaveBeenCalledTimes(1)
  expect(nbu.getRatesForDays.mock.calls[0]![1]).toEqual(LIVE)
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
      stale: false,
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

  /** Today's rate with a broken EUR leg: converting any EUR row at it throws. */
  const NO_EUR_LIVE = { ...LIVE, eurUah: 'n/a' }

  it('getAdminBalance reads only its own rows, skips a non-numeric amount, prices no other row', async () => {
    const { svc } = makeService(
      [
        tx({ type: 'ADMIN_INCOME', amount: '100', receiverId: 'a1', txDate: D_JUN_01 }),
        tx({ type: 'ADMIN_INCOME', amount: 'abc', receiverId: 'a1', txDate: D_JUN_01 }),
        tx({ type: 'DIVIDEND_TO_ADMIN', amount: '7', recipientId: 'a2', txDate: D_JUN_01 }),
        tx({ type: 'EXPENSE', amount: '5', senderId: 'a2', txDate: D_JUN_01 }),
        tx({ type: 'EXPENSE', status: 'PENDING', amount: '4', senderId: 'a1', txDate: D_JUN_01 }),
        tx({ type: 'PAYOUT', amount: '3', senderId: 'a1', txDate: D_JUN_01 }),
        // read by no figure: converting it at today's broken EUR rate would throw
        tx({ type: 'PAYOUT', amount: '9', currency: 'EUR', receiverId: 'a1', txDate: D_JUL_01 }),
      ],
      undefined,
      NO_EUR_LIVE,
    )
    expect(await svc.getAdminBalance('a1')).toEqual({
      balance: 100,
      currency: 'USD',
      breakdown: { income: 100, dividends: 0, expenses: 0 },
      stale: false,
    })
  })

  it('getSeniorBalance reads only its own rows, skips a non-numeric amount, prices no other row', async () => {
    const { svc } = makeService(
      [
        tx({ type: 'SENIOR_INCOME', amount: '50', receiverId: 's1', txDate: D_JUN_01 }),
        tx({ type: 'SENIOR_INCOME', amount: 'abc', receiverId: 's1', txDate: D_JUN_01 }),
        tx({ type: 'SENIOR_INCOME_CRYPTO', amount: '7', recipientId: 's2', txDate: D_JUN_01 }),
        tx({ type: 'EXPENSE', amount: '5', senderId: 's2', txDate: D_JUN_01 }),
        tx({ type: 'EXPENSE', status: 'PENDING', amount: '4', senderId: 's1', txDate: D_JUN_01 }),
        tx({ type: 'PAYOUT', amount: '3', senderId: 's1', txDate: D_JUN_01 }),
        tx({ type: 'PAYOUT', amount: '9', currency: 'EUR', receiverId: 's1', txDate: D_JUL_01 }),
      ],
      undefined,
      NO_EUR_LIVE,
    )
    expect(await svc.getSeniorBalance('s1')).toEqual({
      balance: 50,
      currency: 'USD',
      breakdown: { crypto_income: 0, paid_income: 0, platform_income: 50, expenses: 0 },
      stale: false,
    })
  })

  it('getTotalEarned reads only the role rows, skips a non-numeric amount, names its key', async () => {
    const junior = makeService(
      [
        tx({ type: 'SALARY', amount: '16', receiverId: 'j1', txDate: D_JUN_01 }),
        tx({ type: 'SALARY', amount: 'abc', receiverId: 'j1', txDate: D_JUN_01 }),
        tx({ type: 'PAYOUT', amount: '5', receiverId: 'j1', txDate: D_JUN_01 }),
      ],
      { id: 'j1', role: 'JUNIOR' },
    )
    const j = await junior.svc.getTotalEarned('j1')
    expect(j.totalEarned).toBe(16)
    expect(j.breakdown).toEqual({ salary: 16 })

    const admin = makeService(
      [tx({ type: 'PAYOUT_ADMIN', amount: '12', recipientId: 'a1', txDate: D_JUN_01 })],
      { id: 'a1', role: 'ADMIN' },
    )
    expect((await admin.svc.getTotalEarned('a1')).breakdown).toEqual({ admin_income: 12 })
  })

  it.each([
    ['getAdminBalance', (s: BalanceService) => s.getAdminBalance('a1')],
    ['getSeniorBalance', (s: BalanceService) => s.getSeniorBalance('a1')],
    ['getTotalEarned', (s: BalanceService) => s.getTotalEarned('a1')],
  ] as const)(
    '%s fails loud, naming itself, on a NULL txDate it must price',
    async (name, read) => {
      const row = {
        ...tx({ type: 'EXPENSE', amount: '1', currency: 'UAH', senderId: 'a1', txDate: D_JUN_01 }),
        id: 'tx-null',
        txDate: null,
      }
      const income = { ...row, type: 'PAYOUT_ADMIN', senderId: null, recipientId: 'a1' }
      const { svc } = makeService([name === 'getTotalEarned' ? income : row], {
        id: 'a1',
        role: 'ADMIN',
      })
      await expect(read(svc)).rejects.toThrow(`${name}: transaction tx-null has a NULL tx_date`)
    },
  )
})

/**
 * PR #1606 SO-1: a read whose own rows took a stand-in rate (a day the NBU could not answer)
 * says so with `stale: true`. A stale day on a row the read never prices leaves it `false`.
 */
describe('BalanceService — SO-1: a stand-in rate marks the read stale', () => {
  const ADMIN_ROWS = (): Row[] => [
    // 4000 UAH / 80 = 50
    tx({
      type: 'ADMIN_INCOME',
      amount: '4000',
      currency: 'UAH',
      receiverId: 'a1',
      txDate: D_MAR_02,
    }),
    // 800 UAH / 50 = 16
    tx({ type: 'EXPENSE', amount: '800', currency: 'UAH', senderId: 'a1', txDate: D_JUN_01 }),
    // read by no branch: never priced
    tx({ type: 'PAYOUT', amount: '999', currency: 'UAH', receiverId: 'a1', txDate: D_JUL_01 }),
  ]
  const SENIOR_ROWS = (): Row[] => [
    // 8000 UAH / 80 = 100 gross, 25% share = 25
    tx({
      type: 'SENIOR_INCOME',
      amount: '8000',
      currency: 'UAH',
      receiverId: 's1',
      seniorSharePercent: 25,
      txDate: D_MAR_02,
    }),
    // 800 UAH / 50 = 16
    tx({ type: 'EXPENSE', amount: '800', currency: 'UAH', senderId: 's1', txDate: D_JUN_01 }),
    // not PAID: read by no branch, never priced
    tx({
      type: 'SENIOR_INCOME',
      status: 'PENDING',
      amount: '1',
      currency: 'UAH',
      receiverId: 's1',
      txDate: D_JUL_01,
    }),
  ]
  const JUNIOR_ROWS = (): Row[] => [
    // 4000 UAH / 80 = 50
    tx({ type: 'SALARY', amount: '4000', currency: 'UAH', receiverId: 'j1', txDate: D_MAR_02 }),
    // 800 UAH / 50 = 16
    tx({ type: 'SALARY', amount: '800', currency: 'UAH', receiverId: 'j1', txDate: D_JUN_01 }),
    // another junior's salary: never priced
    tx({ type: 'SALARY', amount: '800', currency: 'UAH', receiverId: 'j2', txDate: D_JUL_01 }),
  ]

  it.each([
    ['20260302', true],
    ['20260601', true],
    ['20260701', false],
  ] as const)('getAdminBalance: stale day %s gives stale %s', async (day, stale) => {
    const { svc } = makeService(ADMIN_ROWS(), undefined, LIVE, [day])
    const r = await svc.getAdminBalance('a1')
    expect(r).toEqual({
      balance: 34,
      currency: 'USD',
      breakdown: { income: 50, dividends: 0, expenses: 16 },
      stale,
    })
  })

  it.each([
    ['20260302', true],
    ['20260601', true],
    ['20260701', false],
  ] as const)('getSeniorBalance: stale day %s gives stale %s', async (day, stale) => {
    const { svc } = makeService(SENIOR_ROWS(), undefined, LIVE, [day])
    const r = await svc.getSeniorBalance('s1')
    expect(r.balance).toBe(9)
    expect(r.stale).toBe(stale)
  })

  it.each([
    ['20260302', true],
    ['20260601', true],
    ['20260701', false],
  ] as const)('getTotalEarned: stale day %s gives stale %s', async (day, stale) => {
    const { svc } = makeService(JUNIOR_ROWS(), { id: 'j1', role: 'JUNIOR' }, LIVE, [day])
    const r = await svc.getTotalEarned('j1')
    expect(r.totalEarned).toBe(66)
    expect(r.stale).toBe(stale)
  })
})
