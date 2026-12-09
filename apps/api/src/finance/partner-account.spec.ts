import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'

import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import type { HoldingRates, LegacyHolding, Money } from './holding'
import type { ExchangeRateResult } from './nbu-currency.service'
import {
  buildPartnerAccount,
  hasPartnerAccount,
  legacyFigure,
  partnerAccountDeps,
  partnerBalance,
  readPartnerAccount,
  resolveLegacyOwner,
  summarizeEarned,
  type PartnerAccountDeps,
  type PartnerAccountTarget,
} from './partner-account'
import type { ManagerEarnedRowDetail } from './profit-layer-sql'
import { users } from '../database/schema'

/**
 * Manager-role plan PR 9a (AC 1, 2, 4, 5, 7): the partner-account arithmetic. Unit doubles only;
 * `partner-accounts.integration.spec.ts` proves the same rules on real Postgres.
 */

const LIVE: ExchangeRateResult = {
  usdUah: '40',
  usdtUah: '40',
  eurUah: '44',
  date: 'live',
  stale: false,
}
const DAY_RATE: ExchangeRateResult = { ...LIVE, usdUah: '50', date: '2026-12-02' }
const STALE_RATE: ExchangeRateResult = { ...LIVE, usdUah: '50', date: '2026-12-03', stale: true }

const money = (usd: number, stale = false): Money => ({ usd, stale })
const legacy = (usd: number, stale = false): LegacyHolding => ({ usd, stale, lateRows: [] })

let seq = 0
function earnedRow(over: Partial<ManagerEarnedRowDetail> = {}): ManagerEarnedRowDetail {
  seq += 1
  return {
    id: `tx-${seq}`,
    projectId: 'p-1',
    projectName: 'Alpha',
    periodMonth: '2026-12',
    currency: 'USD',
    earned: '10',
    txDate: new Date('2026-12-02T00:00:00Z'),
    ...over,
  }
}

describe('legacyFigure (AC 1: (HOLDING(owner) − HOLDING(partner)) / 2, signed)', () => {
  it('is positive when the owner holds more: the owner owes the partner', () => {
    expect(legacyFigure(money(300), money(100))).toEqual({ usd: 100, stale: false })
  })

  it('is negative when the partner holds more: the partner owes the owner', () => {
    expect(legacyFigure(money(100), money(300))).toEqual({ usd: -100, stale: false })
  })

  it('halves on scaled integers (no float drift)', () => {
    expect(legacyFigure(money(0.3), money(0.1)).usd).toBe(0.1)
  })

  it('is stale when either HOLDING is stale', () => {
    expect(legacyFigure(money(1, true), money(0)).stale).toBe(true)
    expect(legacyFigure(money(1), money(0, true)).stale).toBe(true)
  })
})

describe('partnerBalance (AC 2, AC 5)', () => {
  it('is legacy + earned − in hand', () => {
    expect(partnerBalance({ legacy: 100, earned: 50, inHand: 30 })).toEqual({
      balance: 120,
      negative: false,
    })
  })

  it('is returned signed with a flag when below zero (never clamped)', () => {
    expect(partnerBalance({ legacy: 0, earned: 10, inHand: 30.5 })).toEqual({
      balance: -20.5,
      negative: true,
    })
  })

  it('zero is not negative', () => {
    expect(partnerBalance({ legacy: 0, earned: 10, inHand: 10 }).negative).toBe(false)
  })
})

describe('hasPartnerAccount (AC 2: the owner has no partner account)', () => {
  it('only a MANAGER has one', () => {
    expect(hasPartnerAccount({ role: 'MANAGER' })).toBe(true)
    for (const role of ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP'] as const) {
      expect(hasPartnerAccount({ role })).toBe(false)
    }
  })
})

describe('resolveLegacyOwner (partners = ADMIN or adminUntil set)', () => {
  const owner = { id: 'owner', role: 'ADMIN' as const, adminUntil: null }
  const kostya = { id: 'kostya', role: 'MANAGER' as const, adminUntil: '2026-11-30' }

  it('is the one other partner', () => {
    expect(resolveLegacyOwner([owner, kostya], 'kostya')).toBe(owner)
  })

  it('ignores a user who is neither ADMIN nor has adminUntil', () => {
    const later = { id: 'later', role: 'MANAGER' as const, adminUntil: null }
    expect(resolveLegacyOwner([owner, kostya, later], 'kostya')).toBe(owner)
  })

  it('fails loud (409) with no other partner', () => {
    const err = captureHttp(() => resolveLegacyOwner([kostya], 'kostya'))
    expect(err.getStatus()).toBe(409)
    expect(err.getResponse()).toMatchObject({ code: 'PARTNER_ACCOUNT_LEGACY_OWNER_AMBIGUOUS' })
  })

  it('fails loud (409) with two other partners: the split is two-partner only', () => {
    const second = { id: 'second', role: 'ADMIN' as const, adminUntil: null }
    const err = captureHttp(() => resolveLegacyOwner([owner, second, kostya], 'kostya'))
    expect(err.getStatus()).toBe(409)
  })

  it('counts another former admin (MANAGER with adminUntil) as a partner, so the split is ambiguous', () => {
    const formerToo = { id: 'former', role: 'MANAGER' as const, adminUntil: '2026-10-31' }
    const err = captureHttp(() => resolveLegacyOwner([owner, formerToo, kostya], 'kostya'))
    expect(err.getStatus()).toBe(409)
  })
})

describe('summarizeEarned (AC 4 drill-down, AC 7 per-day rate)', () => {
  it('converts each row at its own day rate and sums on scaled integers', () => {
    const usd = earnedRow({ earned: '10' })
    const uah = earnedRow({ currency: 'UAH', earned: '500' })
    const rates = new Map([[uah, DAY_RATE]])
    const out = summarizeEarned([usd, uah], rates, LIVE)
    // 500 UAH at the row day's 50 UAH/USD = 10 USD (not 12.5 at the live 40).
    expect(out.earned).toBe(20)
    expect(out.stale).toBe(false)
  })

  it('groups by project and period, and the drill-down sums to the headline', () => {
    const rows = [
      earnedRow({ projectId: 'p-1', projectName: 'Alpha', periodMonth: '2026-12', earned: '1.1' }),
      earnedRow({ projectId: 'p-1', projectName: 'Alpha', periodMonth: '2026-12', earned: '2.2' }),
      earnedRow({ projectId: 'p-2', projectName: 'Beta', periodMonth: '2026-12', earned: '-0.7' }),
      earnedRow({ projectId: null, projectName: null, periodMonth: '2027-01', earned: '-5' }),
    ]
    const out = summarizeEarned(rows, new Map(), LIVE)
    expect(out.drilldown).toEqual([
      { projectId: 'p-1', projectName: 'Alpha', periodMonth: '2026-12', earned: 3.3 },
      { projectId: 'p-2', projectName: 'Beta', periodMonth: '2026-12', earned: -0.7 },
      { projectId: null, projectName: null, periodMonth: '2027-01', earned: -5 },
    ])
    const sum = out.drilldown.reduce((s, r) => s + Math.round(r.earned * 1_000_000), 0)
    expect(sum / 1_000_000).toBe(out.earned)
    expect(out.earned).toBe(-2.4)
  })

  it('is stale when a row was priced on a stale or fallback rate', () => {
    const uah = earnedRow({ currency: 'UAH', earned: '500' })
    expect(summarizeEarned([uah], new Map([[uah, STALE_RATE]]), LIVE).stale).toBe(true)
  })

  it('is zero with an empty drill-down when he earned nothing', () => {
    expect(summarizeEarned([], new Map(), LIVE)).toEqual({ earned: 0, stale: false, drilldown: [] })
  })
})

describe('buildPartnerAccount', () => {
  const OWNER = { id: 'owner', role: 'ADMIN' as const, adminUntil: null }
  const KOSTYA: PartnerAccountTarget = {
    id: 'kostya',
    displayName: 'K',
    role: 'MANAGER',
    adminUntil: '2026-11-30',
  }
  const HIRED_LATER: PartnerAccountTarget = {
    id: 'later',
    displayName: 'L',
    role: 'MANAGER',
    adminUntil: null,
  }

  function deps(over: Partial<PartnerAccountDeps> = {}): PartnerAccountDeps {
    return {
      earnedRows: vi.fn(async () => [earnedRow({ earned: '50' })]),
      inHand: vi.fn(async () => money(30)),
      legacyHolding: vi.fn(async (userId: string) =>
        userId === 'owner' ? legacy(300) : legacy(100),
      ),
      legacyPartners: vi.fn(async () => [OWNER, KOSTYA]),
      rowRates: vi.fn(async () => new Map()),
      live: LIVE,
      ...over,
    }
  }

  it('balance = legacy + earned − in hand for a partner with adminUntil', async () => {
    const d = deps()
    const acc = await buildPartnerAccount(KOSTYA, d, { includeLateRows: false })
    expect(acc).toMatchObject({
      userId: 'kostya',
      legacy: 100,
      earned: 50,
      inHand: 30,
      balance: 120,
      negative: false,
      stale: false,
    })
    // Both partners' legacy HOLDING is read through the `<= '2026-11'` reader.
    expect(d.legacyHolding).toHaveBeenCalledWith('owner')
    expect(d.legacyHolding).toHaveBeenCalledWith('kostya')
    expect(d.inHand).toHaveBeenCalledWith('kostya')
  })

  it('a manager hired after the cutoff has legacy 0 and no legacy read', async () => {
    const d = deps()
    const acc = await buildPartnerAccount(HIRED_LATER, d, { includeLateRows: true })
    expect(acc.legacy).toBe(0)
    expect(acc.balance).toBe(20)
    expect(d.legacyHolding).not.toHaveBeenCalled()
    expect(d.legacyPartners).not.toHaveBeenCalled()
    expect(acc.lateLegacyRows).toEqual([])
    expect(acc.stale).toBe(false)
  })

  it('flags a negative balance and still returns it', async () => {
    const acc = await buildPartnerAccount(HIRED_LATER, deps({ inHand: async () => money(80) }), {
      includeLateRows: false,
    })
    expect(acc).toMatchObject({ balance: -30, negative: true })
  })

  it('is stale when any of earned / in hand / legacy is stale', async () => {
    const opts = { includeLateRows: false }
    expect(
      (await buildPartnerAccount(KOSTYA, deps({ inHand: async () => money(1, true) }), opts)).stale,
    ).toBe(true)
    expect(
      (
        await buildPartnerAccount(
          KOSTYA,
          deps({ legacyHolding: async () => legacy(1, true) }),
          opts,
        )
      ).stale,
    ).toBe(true)
    const uah = earnedRow({ currency: 'UAH', earned: '500' })
    expect(
      (
        await buildPartnerAccount(
          KOSTYA,
          deps({
            earnedRows: async () => [uah],
            rowRates: async () => new Map([[uah, STALE_RATE]]),
          }),
          opts,
        )
      ).stale,
    ).toBe(true)
  })

  it('lists both partners’ late November rows only when asked (ADMIN viewer)', async () => {
    const late = {
      transactionId: 'tx-late',
      userId: 'owner',
      type: 'SALARY',
      periodMonth: '2026-11',
      txDate: '2026-12-05',
      amount: '100',
      currency: 'USD',
      usd: -100,
    }
    const d = deps({
      legacyHolding: async (userId: string) =>
        userId === 'owner' ? { ...legacy(300), lateRows: [late] } : legacy(100),
    })
    expect(
      (await buildPartnerAccount(KOSTYA, d, { includeLateRows: true })).lateLegacyRows,
    ).toEqual([late])
    expect(
      (await buildPartnerAccount(KOSTYA, d, { includeLateRows: false })).lateLegacyRows,
    ).toBeUndefined()
  })

  it('refuses a target that has no partner account (404)', async () => {
    const err = await buildPartnerAccount(
      { id: 'owner', displayName: 'O', role: 'ADMIN', adminUntil: null },
      deps(),
      { includeLateRows: false },
    ).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(404)
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'PARTNER_ACCOUNT_NOT_FOUND',
    })
  })
})

describe('readPartnerAccount (the database wiring)', () => {
  /** `users` reads are answered from a queue, in call order; every other table is his HOLDING rows. */
  function dbStub(usersReads: unknown[][], earnedRows: Record<string, unknown>[]) {
    const queue = [...usersReads]
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: () => Promise.resolve(table === users ? (queue.shift() ?? []) : []),
        }),
      }),
      execute: vi.fn(() => Promise.resolve({ rows: earnedRows })),
    }
    return db
  }
  const nbu = {
    getRatesForDays: vi.fn((days: readonly string[], live: ExchangeRateResult) =>
      Promise.resolve(new Map(days.map((d) => [d, { ...live, usdUah: '50', date: d }] as const))),
    ),
  }
  const RATES = { nbu, live: LIVE }
  const later = { id: 'm1', displayName: 'M', role: 'MANAGER', adminUntil: null }

  it('404 PARTNER_ACCOUNT_NOT_FOUND for an unknown user', async () => {
    const err = await readPartnerAccount(dbStub([[]], []) as never, RATES, 'nobody', {
      includeLateRows: false,
    }).then(
      () => null,
      (e: unknown) => e,
    )
    expect((err as HttpException).getStatus()).toBe(404)
    expect((err as HttpException).getResponse()).toMatchObject({
      code: 'PARTNER_ACCOUNT_NOT_FOUND',
    })
  })

  it('maps his earned rows and prices each at its own day rate', async () => {
    const db = dbStub(
      [[later]],
      [
        {
          id: 't1',
          project_id: 'p1',
          project_name: 'Alpha',
          period_month: '2026-12',
          effect_currency: 'UAH',
          earned: '500',
          tx_date: new Date('2026-12-02T00:00:00Z'),
        },
        {
          id: 't2',
          project_id: null,
          project_name: null,
          period_month: '2027-01',
          effect_currency: 'USD',
          earned: '2.5',
          tx_date: new Date('2027-01-03T00:00:00Z'),
        },
      ],
    )
    const acc = await readPartnerAccount(db as never, RATES, 'm1', { includeLateRows: false })
    expect(acc).toMatchObject({ userId: 'm1', earned: 12.5, inHand: 0, legacy: 0, balance: 12.5 })
    expect(acc.drilldown).toEqual([
      { projectId: 'p1', projectName: 'Alpha', periodMonth: '2026-12', earned: 10 },
      { projectId: null, projectName: null, periodMonth: '2027-01', earned: 2.5 },
    ])
    expect(db.execute).toHaveBeenCalledTimes(1)
  })

  it('reads the legacy partners for a former admin and fails loud when the owner is ambiguous', async () => {
    const kostya = { id: 'k', displayName: 'K', role: 'MANAGER', adminUntil: '2026-11-30' }
    const owner = { id: 'o', role: 'ADMIN', adminUntil: null }
    const ok = await readPartnerAccount(
      dbStub([[kostya], [owner, kostya]], []) as never,
      RATES,
      'k',
      { includeLateRows: true },
    )
    expect(ok).toMatchObject({ legacy: 0, balance: 0, lateLegacyRows: [] })
    const err = await readPartnerAccount(
      dbStub(
        [[kostya], [owner, { id: 'o2', role: 'ADMIN', adminUntil: null }, kostya]],
        [],
      ) as never,
      RATES,
      'k',
      { includeLateRows: false },
    ).then(
      () => null,
      (e: unknown) => e,
    )
    expect((err as HttpException).getStatus()).toBe(409)
  })
})

function captureHttp(fn: () => unknown): HttpException {
  try {
    fn()
  } catch (e) {
    if (e instanceof HttpException) return e
    throw e
  }
  throw new Error('expected an HttpException')
}

describe('partnerAccountDeps', () => {
  const rates = (): HoldingRates => ({
    nbu: { getRatesForDays: vi.fn().mockResolvedValue(new Map()) },
    live: LIVE,
  })

  it('legacyPartners reads id, role and adminUntil of ADMIN or adminUntil users', async () => {
    const selections: unknown[] = []
    const wheres: unknown[] = []
    const db = {
      select: (columns: unknown) => {
        selections.push(columns)
        return {
          from: () => ({
            where: (w: unknown) => {
              wheres.push(w)
              return Promise.resolve([])
            },
          }),
        }
      },
    }
    await partnerAccountDeps(db as never, rates()).legacyPartners()
    expect(selections).toEqual([{ id: users.id, role: users.role, adminUntil: users.adminUntil }])
    const where = compileWhere(wheres[0])
    expect(where.sql).toContain('"role" = $1')
    expect(where.sql).toContain('"admin_until" is not null')
    expect(where.sql).toMatch(/ or /)
    expect(where.params).toEqual(['ADMIN'])
  })

  it('rowRates names the earned caller on a row without tx_date', async () => {
    const deps = partnerAccountDeps({} as never, rates())
    await expect(
      deps.rowRates([{ id: 'row-x', currency: 'UAH', txDate: null }] as never),
    ).rejects.toThrow('partnerAccount.earned: transaction row-x has a NULL tx_date')
  })
})
