/**
 * Manager-role plan PR 7b part 3 (AC 9, rest): every `getSummary` figure — the totals, the
 * monthly series and the drop aggregates, not only the admin HOLDING balance — converts a
 * non-USD row at the NBU rate of ITS OWN business day, in ONE `getRatesForDays` batch per
 * read that is handed the summary's own live rate.
 *
 * Every expected figure is hand-computed from the per-day rates below; the comment beside it
 * shows what today's (live) rate would have given, so a regression to `getRates()` fails.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { adminSummary } from './__test-helpers__/admin-summary'
import { collectParamValues } from './__test-helpers__/drizzle-where-introspection'
import { pendingObligations } from '../database/schema'
import { SummaryService } from './summary.service'

type Row = Record<string, unknown>

/** Today's (live) rate: 1 USD = 40 UAH, 1 EUR = 50 UAH. */
const LIVE = { usdUah: '40', usdtUah: '40', eurUah: '50', date: '2026-12-09' }
/** 2026-03-02: 1 USD = 80 UAH, 1 EUR = 88 UAH (EUR/USD 1.1). */
const MAR_02 = { usdUah: '80', usdtUah: '80', eurUah: '88' }
/** 2026-06-01: 1 USD = 50 UAH, 1 EUR = 60 UAH (EUR/USD 1.2). */
const JUN_01 = { usdUah: '50', usdtUah: '50', eurUah: '60' }

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Test ADMIN',
  email: 'admin-1@test.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

interface Data {
  txs?: Row[]
  admins?: Row[]
  drops?: Row[]
  ratesByDay?: Record<string, { usdUah: string; usdtUah: string; eurUah: string; stale?: boolean }>
  live?: object
}

function makeDb(data: Data) {
  const db = {
    query: {
      transactions: { findMany: () => Promise.resolve(data.txs ?? []) },
      users: {
        findMany: (args?: { where?: unknown }) => {
          const params = collectParamValues(args?.where)
          if (params.includes('ADMIN')) return Promise.resolve(data.admins ?? [])
          if (params.includes('DROP')) return Promise.resolve(data.drops ?? [])
          return Promise.resolve([])
        },
      },
    },
    select: () => ({
      from: (table: unknown) => {
        if (table !== pendingObligations) throw new Error('unexpected select')
        return { where: () => Promise.resolve([]) }
      },
    }),
  }
  const nbu = {
    getRates: vi.fn().mockResolvedValue(data.live ?? LIVE),
    getRatesForDays: vi.fn((days: readonly string[], _live?: unknown) =>
      Promise.resolve(
        new Map(days.map((d) => [d, { stale: false, ...(data.ratesByDay?.[d] ?? LIVE), date: d }])),
      ),
    ),
  }
  return { svc: new SummaryService({ db } as never, nbu as never), nbu }
}

let seq = 0
function tx(o: Row & { type: string; txDate: Date }): Row {
  seq += 1
  return {
    id: `pd-${seq}`,
    status: 'PAID',
    amount: '0',
    currency: 'USD',
    senderId: null,
    receiverId: null,
    fundingSource: null,
    createdAt: o.txDate,
    // PR 9: the admin HOLDING reads `periodMonth <= '2026-11'` rows only; every fixture day is legacy.
    periodMonth: o.txDate.toISOString().slice(0, 7),
    sender: null,
    receiver: null,
    project: null,
    ...o,
  }
}

const D_MAR_02 = new Date('2026-03-02T00:00:00Z')
const D_JUN_01 = new Date('2026-06-01T00:00:00Z')

describe('getSummary — PR 7b part 3: per-day rate for totals, monthly and drops', () => {
  it('prices the totals and the monthly series at each row own day rate, in one batch', async () => {
    const { svc, nbu } = makeDb({
      txs: [
        // 4000 UAH / 80 = 50 (today: 100)
        tx({
          type: 'ADMIN_INCOME',
          amount: '4000',
          currency: 'UAH',
          receiverId: 'x',
          txDate: D_MAR_02,
        }),
        // 100 EUR * 60 / 50 = 120 (today: 125)
        tx({ type: 'SENIOR_INCOME', amount: '100', currency: 'EUR', txDate: D_JUN_01 }),
        // USD needs no rate
        tx({ type: 'DROP_INCOME', amount: '30', currency: 'USD', txDate: D_JUN_01 }),
        // 10 EUR * 88 / 80 = 11 (today: 12.5)
        tx({ type: 'EXPENSE', amount: '10', currency: 'EUR', senderId: 'y', txDate: D_MAR_02 }),
        // 800 UAH / 50 = 16 (today: 20)
        tx({ type: 'SALARY', amount: '800', currency: 'UAH', senderId: 'y', txDate: D_JUN_01 }),
      ],
      ratesByDay: { '20260302': MAR_02, '20260601': JUN_01 },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))

    expect(r.totalIncome).toBe(200) // 50 + 120 + 30 (today: 255)
    expect(r.totalExpenses).toBe(11)
    expect(r.totalSalaries).toBe(16)
    expect(r.netBalance).toBe(173)
    expect(r.monthly).toEqual([
      { month: '2026-03', income: 50, expenses: 11, salaries: 0, profit: 39, stale: false },
      { month: '2026-06', income: 150, expenses: 0, salaries: 16, profit: 134, stale: false },
    ])
    expect(nbu.getRates).toHaveBeenCalledTimes(1)
    expect(nbu.getRatesForDays).toHaveBeenCalledTimes(1)
    const [days, live] = nbu.getRatesForDays.mock.calls[0]!
    expect([...new Set(days)].sort()).toEqual(['20260302', '20260601'])
    expect(live).toBe(LIVE)
  })

  it('prices the drop balance at each row own day rate', async () => {
    const { svc } = makeDb({
      txs: [
        // received: 4000 UAH / 80 = 50 (today: 100)
        tx({
          type: 'PAYOUT_DROP',
          amount: '4000',
          currency: 'UAH',
          receiverId: 'd1',
          txDate: D_MAR_02,
        }),
        // sent: 10 EUR * 60 / 50 = 12 (today: 12.5)
        tx({
          type: 'PAYOUT_DROP',
          amount: '10',
          currency: 'EUR',
          senderId: 'd1',
          txDate: D_JUN_01,
        }),
      ],
      drops: [{ id: 'd1', displayName: 'Dan', dropSharePercent: 7 }],
      ratesByDay: { '20260302': MAR_02, '20260601': JUN_01 },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(r.dropBalances).toEqual([
      {
        userId: 'd1',
        displayName: 'Dan',
        balance: 38,
        dropSharePercent: 7,
        pendingCount: 0,
        stale: false,
      },
    ])
  })

  it('shares ONE batch between the admin HOLDING, the totals and the drop rows', async () => {
    const { svc, nbu } = makeDb({
      txs: [
        tx({
          type: 'ADMIN_INCOME',
          amount: '800',
          currency: 'UAH',
          receiverId: 'a1',
          txDate: D_MAR_02,
        }),
        tx({
          type: 'PAYOUT_DROP',
          amount: '500',
          currency: 'UAH',
          receiverId: 'd1',
          txDate: D_JUN_01,
        }),
      ],
      admins: [{ id: 'a1', displayName: 'Alice' }],
      drops: [{ id: 'd1', displayName: 'Dan', dropSharePercent: 5 }],
      ratesByDay: { '20260302': MAR_02, '20260601': JUN_01 },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(r.adminBalances).toEqual([
      { userId: 'a1', displayName: 'Alice', balance: 10, stale: false },
    ])
    expect(r.totalIncome).toBe(10) // 800 / 80 (today: 20)
    expect(r.dropBalances[0]!.balance).toBe(10) // 500 / 50 (today: 12.5)
    expect(nbu.getRatesForDays).toHaveBeenCalledTimes(1)
    expect([...new Set(nbu.getRatesForDays.mock.calls[0]![0])].sort()).toEqual([
      '20260302',
      '20260601',
    ])
  })

  it('a stale day on a row only the totals read never marks an admin balance stale', async () => {
    const { svc } = makeDb({
      txs: [
        tx({ type: 'SENIOR_INCOME', amount: '800', currency: 'UAH', txDate: D_MAR_02 }),
        tx({
          type: 'ADMIN_INCOME',
          amount: '9',
          currency: 'USD',
          receiverId: 'a1',
          txDate: D_JUN_01,
        }),
      ],
      admins: [{ id: 'a1', displayName: 'Alice' }],
      ratesByDay: { '20260302': { ...MAR_02, stale: true } },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(r.totalIncome).toBe(19) // 800 / 80 + 9
    expect(r.adminBalances).toEqual([
      { userId: 'a1', displayName: 'Alice', balance: 9, stale: false },
    ])
  })

  it('never prices a non-USD row that no summary figure reads', async () => {
    const { svc, nbu } = makeDb({
      txs: [
        // not PAID: no total, no monthly bucket, no HOLDING row
        tx({
          type: 'ADMIN_INCOME',
          status: 'PENDING',
          amount: '800',
          currency: 'UAH',
          txDate: D_MAR_02,
        }),
        // CR-L-1: HOLDING reads PAID rows only, so a PENDING expense an ADMIN sent and a
        // PENDING transfer he received are read by no figure
        tx({
          type: 'EXPENSE',
          status: 'PENDING',
          amount: '80',
          currency: 'UAH',
          senderId: 'a1',
          txDate: D_MAR_02,
        }),
        tx({
          type: 'ADMIN_TRANSFER',
          status: 'PENDING',
          amount: '8',
          currency: 'EUR',
          receiverId: 'a1',
          txDate: D_MAR_02,
        }),
        // a PAYOUT between non-admin, non-drop parties is read by no figure
        tx({ type: 'PAYOUT', amount: '415', currency: 'UAH', receiverId: 'x', txDate: D_JUN_01 }),
        // a pending drop PAYOUT for a user who is not a DROP is read by no figure
        tx({
          type: 'PAYOUT',
          status: 'PENDING_PAYMENT',
          amount: '5',
          currency: 'EUR',
          senderId: 'x',
          txDate: D_JUN_01,
        }),
      ],
      admins: [{ id: 'a1', displayName: 'Alice' }],
      drops: [{ id: 'd1', displayName: 'Dan', dropSharePercent: 5 }],
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(nbu.getRatesForDays).not.toHaveBeenCalled()
    expect(r.totalIncome).toBe(0)
    expect(r.monthly).toEqual([
      { month: '2026-06', income: 0, expenses: 0, salaries: 0, profit: 0, stale: false },
    ])
  })

  // SO-1: a per-day stand-in (stale or fallback) is never silent. Each figure is `stale` only
  // when a row IT reads was priced on such a rate.
  it('marks the totals, the month and the drop balance stale only from their own rows', async () => {
    const { svc } = makeDb({
      txs: [
        tx({ type: 'SENIOR_INCOME', amount: '800', currency: 'UAH', txDate: D_MAR_02 }),
        tx({ type: 'EXPENSE', amount: '100', currency: 'UAH', txDate: D_JUN_01 }),
        tx({
          type: 'PAYOUT_DROP',
          amount: '880',
          currency: 'EUR',
          receiverId: 'd1',
          txDate: D_MAR_02,
        }),
        tx({
          type: 'PAYOUT_DROP',
          amount: '6',
          currency: 'EUR',
          receiverId: 'd2',
          txDate: D_JUN_01,
        }),
      ],
      drops: [
        { id: 'd1', displayName: 'Dan', dropSharePercent: 5 },
        { id: 'd2', displayName: 'Eve', dropSharePercent: 5 },
      ],
      ratesByDay: { '20260302': { ...MAR_02, stale: true }, '20260601': JUN_01 },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(r.stale).toBe(true)
    expect(r.monthly.map((m) => [m.month, m.stale])).toEqual([
      ['2026-03', true],
      ['2026-06', false],
    ])
    expect(r.dropBalances.map((d) => [d.userId, d.balance, d.stale])).toEqual([
      ['d1', 968, true], // 880 × 88 / 80
      ['d2', 7.2, false], // 6 × 60 / 50
    ])
  })

  it('a stale day on a row only a drop reads never marks the totals stale', async () => {
    const { svc } = makeDb({
      txs: [
        tx({ type: 'EXPENSE', amount: '100', currency: 'UAH', txDate: D_JUN_01 }),
        tx({
          type: 'PAYOUT_DROP',
          amount: '880',
          currency: 'EUR',
          receiverId: 'd1',
          txDate: D_MAR_02,
        }),
      ],
      drops: [{ id: 'd1', displayName: 'Dan', dropSharePercent: 5 }],
      ratesByDay: { '20260302': { ...MAR_02, stale: true }, '20260601': JUN_01 },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(r.totalExpenses).toBe(2) // 100 / 50
    expect(r.stale).toBe(false)
    expect(r.monthly.map((m) => m.stale)).toEqual([false, false])
  })

  it('fails loud on a NULL txDate in a totals row that needs its own day rate', async () => {
    const { svc } = makeDb({
      txs: [
        {
          ...tx({ type: 'EXPENSE', amount: '10', currency: 'EUR', txDate: D_MAR_02 }),
          id: 'tx-null',
          txDate: null,
        },
      ],
    })
    await expect(svc.getSummary(ADMIN)).rejects.toThrow(
      'getSummary: transaction tx-null has a NULL tx_date',
    )
  })

  it('prices a row only an admin HOLDING reads at its own day rate', async () => {
    const { svc } = makeDb({
      txs: [
        // PAYOUT_ADMIN feeds no total, only the HOLDING: 800 UAH / 80 = 10 (today: 20)
        tx({
          type: 'PAYOUT_ADMIN',
          amount: '800',
          currency: 'UAH',
          receiverId: 'a1',
          txDate: D_MAR_02,
        }),
      ],
      admins: [{ id: 'a1', displayName: 'Alice' }],
      ratesByDay: { '20260302': MAR_02 },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(r.totalIncome).toBe(0)
    expect(r.adminBalances).toEqual([
      { userId: 'a1', displayName: 'Alice', balance: 10, stale: false },
    ])
  })

  it('never converts a PAID row the monthly series does not read', async () => {
    const { svc } = makeDb({
      txs: [
        tx({ type: 'EXPENSE', amount: '6', currency: 'USD', txDate: D_JUN_01 }),
        // read by no figure: converting it at today's broken EUR rate would throw
        tx({ type: 'PAYOUT', amount: '5', currency: 'EUR', receiverId: 'x', txDate: D_JUN_01 }),
      ],
      live: { ...LIVE, eurUah: 'n/a' },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    expect(r.monthly).toEqual([
      { month: '2026-06', income: 0, expenses: 6, salaries: 0, profit: -6, stale: false },
    ])
  })
})

// Moved from `summary.service.spec.ts` (PR #1606 review SO-6 / SPEC-L-1: that spec must not grow);
// both tests are the PR 8 HOLDING tests this PR changed, ported to this file's harness.
describe('getSummary — admin HOLDING per day (PR 8), with the totals on the same batch', () => {
  const ADMINS = [
    { id: 'a1', displayName: 'Alice' },
    { id: 'a2', displayName: 'Bob' },
  ]

  it("converts each admin HOLDING row at its own day's rate, in one batch per distinct day", async () => {
    const { svc, nbu } = makeDb({
      txs: [
        tx({
          type: 'ADMIN_INCOME',
          amount: '4000',
          currency: 'UAH',
          receiverId: 'a1',
          txDate: D_MAR_02,
        }),
        tx({
          type: 'ADMIN_INCOME',
          amount: '1000',
          currency: 'UAH',
          receiverId: 'a1',
          txDate: D_JUN_01,
        }),
        tx({ type: 'EXPENSE', amount: '20', currency: 'EUR', senderId: 'a1', txDate: D_JUN_01 }),
        tx({
          type: 'PAYOUT_ADMIN',
          amount: '7',
          currency: 'USDT',
          receiverId: 'a2',
          txDate: D_JUN_01,
        }),
      ],
      admins: ADMINS,
      ratesByDay: {
        '20260302': { usdUah: '40', usdtUah: '40', eurUah: '44' },
        '20260601': { usdUah: '50', usdtUah: '50', eurUah: '55' },
      },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    // a1: 4000/40 + 1000/50 - 20*55/50 = 100 + 20 - 22 = 98 (today's rate would give 100)
    expect(r.adminBalances).toEqual([
      { userId: 'a1', displayName: 'Alice', balance: 98, stale: false },
      { userId: 'a2', displayName: 'Bob', balance: 7, stale: false },
    ])
    // one batch: each distinct day of a non-USD row; never the USDT row's day
    expect(nbu.getRatesForDays).toHaveBeenCalledTimes(1)
    expect([...new Set(nbu.getRatesForDays.mock.calls[0]![0])].sort()).toEqual([
      '20260302',
      '20260601',
    ])
    // CR-M-1: the summary hands over its own live rate, so the prefetch never asks NBU again
    expect(nbu.getRates).toHaveBeenCalledTimes(1)
    expect(nbu.getRatesForDays.mock.calls[0]![1]).toBe(LIVE)
    // PR 7b part 3: the totals read the same per-day rates (today's would give 125 / 25):
    // 4000/40 + 1000/50 = 120 income, 20*55/50 = 22 expenses
    expect(r.totalIncome).toBe(120)
    expect(r.totalExpenses).toBe(22)
    expect(r.stale).toBe(false)
  })

  // CR-M-3: a row HOLDING ignores never marks the balance stale; one no figure reads is never priced.
  it('a non-USD row the admin balance ignores never marks it stale; one no figure reads is never priced', async () => {
    const { svc, nbu } = makeDb({
      txs: [
        // company-account income goes to the shared pool, not the admin's balance
        tx({
          type: 'ADMIN_INCOME',
          amount: '4150',
          currency: 'UAH',
          receiverId: 'a1',
          fundingSource: 'COMPANY_ACCOUNT',
          txDate: D_MAR_02,
        }),
        // a plain PAYOUT received by an admin is not a HOLDING credit either
        tx({
          type: 'PAYOUT',
          amount: '415',
          currency: 'UAH',
          receiverId: 'a2',
          txDate: new Date('2026-03-03T00:00:00Z'),
        }),
        tx({
          type: 'PAYOUT_ADMIN',
          amount: '9',
          currency: 'USD',
          receiverId: 'a1',
          txDate: D_JUN_01,
        }),
      ],
      admins: ADMINS,
      ratesByDay: {
        '20260302': { usdUah: '41.5', usdtUah: '41.5', eurUah: '44.8', stale: true },
        '20260303': { usdUah: '41.5', usdtUah: '41.5', eurUah: '44.8', stale: true },
      },
    })
    const r = await adminSummary(svc.getSummary(ADMIN))
    // the company-account income still counts in totalIncome, so its day is priced
    // (4150 / 41.5 = 100) and its stale rate marks the totals — but the PAYOUT no figure reads never is.
    expect(nbu.getRatesForDays).toHaveBeenCalledTimes(1)
    expect([...new Set(nbu.getRatesForDays.mock.calls[0]![0])]).toEqual(['20260302'])
    expect(r.totalIncome).toBe(100)
    expect(r.stale).toBe(true)
    expect(r.adminBalances).toEqual([
      { userId: 'a1', displayName: 'Alice', balance: 9, stale: false },
      { userId: 'a2', displayName: 'Bob', balance: 0, stale: false },
    ])
  })
})
