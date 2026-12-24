/**
 * Audit H: property tests on the production split and payout arithmetic (pure functions).
 * The service-level properties (both payout paths, edit + reversal) live in
 * `finance-split.property.integration.spec.ts`.
 *
 * Seed policy: one fixed seed, so a CI failure reproduces byte for byte. fast-check prints
 * the seed and the shrunk path on failure; replay it with `{ seed, path }` in `fc.assert`.
 * Edge values (one minor unit, one cent, the per-row ceiling, 0 % / 100 %, half-unit ties)
 * are pinned as `examples`, so a fixed seed still covers them on every run.
 */
import {
  createUsdtIncomeSchema,
  MAX_TRANSACTION_AMOUNT,
  MONEY_SCALE,
  roundShareAmount,
  updateProjectSchema,
} from '@crm/shared'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { convertToBase, type BalanceCurrency } from './balance.service'
import { computeDropDistribution } from './drop-distribution.util'
import type { ExchangeRateResult } from './nbu-currency.service'
import { legacyFigure, partnerBalance, summarizeEarned } from './partner-account'
import type { ManagerEarnedRowDetail } from './profit-layer-sql'
import { payerKeptBudgetMinor, splitPayerIou } from './retained-share.util'

const SEED = 20_261_223
const RUNS = 1_000
const CENT_MINOR = MONEY_SCALE / 100
const MAX_MINOR = MAX_TRANSACTION_AMOUNT * MONEY_SCALE
const opts = <T>(examples: T[] = []): fc.Parameters<T> => ({ seed: SEED, numRuns: RUNS, examples })

const toMinor = (amount: number): number => Math.round(amount * MONEY_SCALE)

/** One amount the API accepts for an income row: whole minor units, 0.000001 … MAX. */
const amountMinorArb = fc.integer({ min: 1, max: MAX_MINOR })
/** One share percent the API accepts (project override / user default): integer 0 … 100. */
const percentArb = fc.integer({ min: 0, max: 100 })
const CURRENCIES: BalanceCurrency[] = ['USDT', 'USD', 'EUR', 'UAH']

/** The generated amount must be one the production schema accepts: an assertion, never a filter. */
function assertApiAmount(minor: number): number {
  const amount = minor / MONEY_SCALE
  expect(createUsdtIncomeSchema.shape.amount.safeParse(amount).success).toBe(true)
  return amount
}

function assertApiShares(senior: number, drop: number): void {
  const parsed = updateProjectSchema.safeParse({
    seniorSharePercentOverride: senior,
    dropSharePercentOverride: drop,
  })
  expect(parsed.success).toBe(true)
}

const PROJECT = { id: 'p', dropId: 'd' }

describe('audit H — share split (roundShareAmount, computeDropDistribution)', () => {
  it('H1/H2: one share is the exact percent of the income to half a minor unit, within [0, income]', () => {
    fc.assert(
      fc.property(amountMinorArb, percentArb, (minor, percent) => {
        const income = assertApiAmount(minor)
        const shareMinor = toMinor(roundShareAmount(income, percent))
        expect(shareMinor).toBeGreaterThanOrEqual(0)
        expect(shareMinor).toBeLessThanOrEqual(minor)
        expect(Math.abs(shareMinor - (minor * percent) / 100)).toBeLessThanOrEqual(0.5)
      }),
      opts<[number, number]>([
        [1, 50],
        [1, 100],
        [CENT_MINOR, 50],
        [MAX_MINOR, 100],
        [MAX_MINOR, 1],
        [MAX_MINOR - 1, 99],
      ]),
    )
  })

  const dist = (income: number, senior: number, drop: number) =>
    computeDropDistribution(
      income,
      PROJECT,
      { id: 'd', dropSharePercent: drop },
      { id: 's', seniorSharePercent: senior },
    )
  /** Every (senior, drop) pair the API accepts, partitioned by the drop path's own guard. */
  const splitSharesArb = percentArb.chain((s) =>
    fc.tuple(fc.constant(s), fc.integer({ min: 0, max: 100 - s })),
  )
  const overSharesArb = fc
    .integer({ min: 1, max: 100 })
    .chain((s) => fc.tuple(fc.constant(s), fc.integer({ min: 101 - s, max: 100 })))

  it('H1/H2: senior + drop never exceed the income, except by one minor unit on a double half-unit tie', () => {
    fc.assert(
      fc.property(amountMinorArb, splitSharesArb, (minor, [senior, drop]) => {
        const income = assertApiAmount(minor)
        assertApiShares(senior, drop)
        const { seniorShare, dropShare } = dist(income, senior, drop)
        const seniorMinor = toMinor(seniorShare.amount)
        const dropMinor = toMinor(dropShare.amount)
        // The company keeps what is left (the PAYOUT row's funding marker), by construction.
        const companyMinor = minor - seniorMinor - dropMinor
        // Owner decision 2026-12-23 (F1): each share rounds half up on its own, so when BOTH
        // raw shares end in exactly half a minor unit the two parts may exceed the whole by
        // one minor unit (0.000001). That tie is the only accepted reason; anywhere else the
        // parts never exceed the whole, and more than one minor unit always fails.
        const doubleTie = (minor * senior) % 100 === 50 && (minor * drop) % 100 === 50
        expect(seniorMinor).toBeGreaterThanOrEqual(0)
        expect(dropMinor).toBeGreaterThanOrEqual(0)
        expect(companyMinor).toBeGreaterThanOrEqual(doubleTie ? -1 : 0)
        expect(Math.abs(companyMinor - (minor * (100 - senior - drop)) / 100)).toBeLessThan(
          CENT_MINOR,
        )
      }),
      opts<[number, [number, number]]>([
        [CENT_MINOR, [50, 50]],
        [MAX_MINOR, [60, 40]],
        [MAX_MINOR, [0, 0]],
        [1, [0, 100]],
        [3, [50, 50]],
        [5, [10, 90]],
      ]),
    )
  })

  it('H2: a senior + drop configuration over 100 % is refused on the drop path, never split', () => {
    fc.assert(
      fc.property(amountMinorArb, overSharesArb, (minor, [senior, drop]) => {
        const income = assertApiAmount(minor)
        assertApiShares(senior, drop)
        expect(() => dist(income, senior, drop)).toThrow(
          expect.objectContaining({
            response: expect.objectContaining({ code: 'FINANCE_SHARES_SUM_EXCEEDS_100' }),
          }),
        )
      }),
      opts<[number, [number, number]]>([
        [1, [1, 100]],
        [MAX_MINOR, [81, 20]],
      ]),
    )
  })
})

describe('audit H — payer-kept IOU split (splitPayerIou, payerKeptBudgetMinor)', () => {
  const keptArb = fc.option(fc.integer({ min: 0, max: MAX_MINOR }), { nil: null })

  it('H1/H2: retained + open equals the IOU exactly, neither part negative, open only past one cent', () => {
    fc.assert(
      fc.property(amountMinorArb, keptArb, fc.boolean(), (iouMinor, keptMinor, exact) => {
        const iou = assertApiAmount(iouMinor)
        const kept = keptMinor === null ? null : keptMinor / MONEY_SCALE
        const { retained, open } = splitPayerIou(iou, kept, exact)
        const retainedMinor = toMinor(retained)
        const openMinor = toMinor(open)
        expect(retainedMinor + openMinor).toBe(iouMinor)
        expect(retainedMinor).toBeGreaterThanOrEqual(0)
        expect(openMinor).toBeGreaterThanOrEqual(0)
        // No cap: nothing open. Exact: open is the shortfall. Otherwise: open is 0 or at least a cent.
        expect(keptMinor !== null || openMinor === 0).toBe(true)
        expect(
          !exact || keptMinor === null || openMinor === Math.max(0, iouMinor - keptMinor),
        ).toBe(true)
        expect(exact || openMinor === 0 || openMinor >= CENT_MINOR).toBe(true)
      }),
      opts<[number, number | null, boolean]>([
        [CENT_MINOR, CENT_MINOR - 1, false],
        [CENT_MINOR + 1, 1, false],
        [CENT_MINOR, 0, true],
        [MAX_MINOR, 0, false],
        [MAX_MINOR, null, false],
      ]),
    )
  })

  // What the batch caller (payout-settlement-drop) relies on, checked through the split it feeds:
  // null = the batch opens nothing, which is only allowed while an exact split would open dust;
  // a budget = spent with exact splits, it opens exactly what the payer did not keep (a negative
  // kept figure counts as nothing kept), at least a cent when kept >= 0, never a negative budget.
  it('H2: the batch kept budget opens nothing under one cent, else exactly the shortfall, never negative', () => {
    let clamped = 0
    fc.assert(
      fc.property(
        amountMinorArb,
        fc.integer({ min: -MAX_MINOR, max: MAX_MINOR }),
        (totalIouMinor, keptMinor) => {
          const total = totalIouMinor / MONEY_SCALE
          const budget = payerKeptBudgetMinor(totalIouMinor, keptMinor)
          if (budget !== null && keptMinor < 0) clamped += 1
          const keptOrNothing = keptMinor > 0 ? keptMinor : 0
          const wouldOpen = toMinor(splitPayerIou(total, keptMinor / MONEY_SCALE, true).open)
          const spent = budget === null ? null : splitPayerIou(total, budget / MONEY_SCALE, true)
          // null: the batch retains every group whole, allowed only while the shortfall is dust
          expect(budget !== null || wouldOpen < CENT_MINOR).toBe(true)
          expect(budget === null || (Number.isInteger(budget) && budget >= 0)).toBe(true)
          expect(budget === null || budget <= keptMinor || budget === 0).toBe(true)
          // A negative kept figure counts into the dust test, so an IOU under a cent can still
          // open whole (reported in the PR, not changed here); with kept >= 0 it is at least a cent.
          expect(spent === null || keptMinor < 0 || toMinor(spent.open) >= CENT_MINOR).toBe(true)
          expect(spent === null || toMinor(spent.open) === totalIouMinor - keptOrNothing).toBe(true)
          expect(spent === null || toMinor(spent.retained) === keptOrNothing).toBe(true)
        },
      ),
      opts<[number, number]>([
        [CENT_MINOR, 0], // a shortfall of exactly one cent is opened
        [CENT_MINOR - 1, 0], // one minor unit under a cent is dust
        [CENT_MINOR, 1], // dust
        [CENT_MINOR, -1], // negative kept: clamped to nothing kept, the whole IOU opens
        [1, -(CENT_MINOR - 2)], // negative kept, but the shortfall is still dust
        [1, -(CENT_MINOR - 1)], // negative kept, a cent short by the dust test: the 1-unit IOU opens
        [MAX_MINOR, -MAX_MINOR], // the clamp at the ceiling
        [MAX_MINOR, MAX_MINOR], // everything kept
        [MAX_MINOR, MAX_MINOR - CENT_MINOR], // exactly one cent short at the ceiling
      ]),
    )
    // The generator must reach the clamp, or the never-negative assertion proves nothing.
    expect(clamped).toBeGreaterThan(50)
  })
})

describe('audit H — two-partner account (legacyFigure, partnerBalance, summarizeEarned)', () => {
  // A HOLDING figure is a signed sum of many rows, so it can pass the per-row ceiling: ±1e3 × MAX.
  const holdingMinorArb = fc.integer({ min: -1_000 * MAX_MINOR, max: 1_000 * MAX_MINOR })
  const money = (minor: number) => ({ usd: minor / MONEY_SCALE, stale: false })

  it('H1: the legacy figure is antisymmetric and equalises the two partners to one minor unit', () => {
    fc.assert(
      fc.property(holdingMinorArb, holdingMinorArb, (ownerMinor, partnerMinor) => {
        const there = toMinor(legacyFigure(money(ownerMinor), money(partnerMinor)).usd)
        const back = toMinor(legacyFigure(money(partnerMinor), money(ownerMinor)).usd)
        expect(there + back).toBe(0)
        // Moving the figure from owner to partner leaves both within one minor unit (odd split).
        expect(Math.abs(ownerMinor - there - (partnerMinor + there))).toBeLessThanOrEqual(1)
      }),
      opts<[number, number]>([
        [1, 0],
        [0, 1],
        [-1, 0],
        [1_000 * MAX_MINOR, -1_000 * MAX_MINOR],
      ]),
    )
  })

  it('H1: the partner balance is legacy + earned − in hand, exactly, and flags a negative one', () => {
    fc.assert(
      fc.property(holdingMinorArb, holdingMinorArb, holdingMinorArb, (legacy, earned, inHand) => {
        const { balance, negative } = partnerBalance({
          legacy: legacy / MONEY_SCALE,
          earned: earned / MONEY_SCALE,
          inHand: inHand / MONEY_SCALE,
        })
        expect(toMinor(balance)).toBe(legacy + earned - inHand)
        expect(negative).toBe(legacy + earned - inHand < 0)
      }),
      opts<[number, number, number]>([[0, 0, 1]]),
    )
  })

  it('H1: the drill-down sums to the headline exactly, every row at its own currency and rate', () => {
    const live: ExchangeRateResult = {
      usdUah: '41.5',
      usdtUah: '41.5',
      eurUah: '44.8',
      date: '2026-12-01',
    }
    const rateArb = fc
      .record({
        usd: fc.integer({ min: 1_000, max: 100_000 }),
        eur: fc.integer({ min: 1_000, max: 100_000 }),
      })
      .map(({ usd, eur }) => ({
        ...live,
        usdUah: String(usd / 1_000),
        usdtUah: String(usd / 1_000),
        eurUah: String(eur / 1_000),
      }))
    const rowArb = fc.record({
      projectId: fc.constantFrom('p1', 'p2', null),
      periodMonth: fc.constantFrom('2026-10', '2026-11', '2026-12'),
      currency: fc.constantFrom(...CURRENCIES),
      earnedMinor: amountMinorArb,
      rate: fc.option(rateArb, { nil: undefined }),
    })
    fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 12 }), (spec) => {
        const rows: ManagerEarnedRowDetail[] = spec.map((r, i) => ({
          id: String(i),
          projectId: r.projectId,
          projectName: r.projectId,
          periodMonth: r.periodMonth,
          currency: r.currency,
          earned: (r.earnedMinor / MONEY_SCALE).toFixed(6),
          txDate: null,
        }))
        const rowRates = new Map(
          rows.flatMap((row, i) => (spec[i]!.rate ? [[row, spec[i]!.rate!] as const] : [])),
        )
        const { earned, drilldown } = summarizeEarned(rows, rowRates, live)
        const drillMinor = drilldown.reduce((sum, d) => sum + toMinor(d.earned), 0)
        expect(drillMinor).toBe(toMinor(earned))
        // And the headline is the sum of each row converted on its own (no double conversion).
        const perRow = rows.reduce(
          (sum, row) =>
            sum +
            toMinor(
              convertToBase(
                parseFloat(row.earned),
                row.currency as BalanceCurrency,
                'USD',
                rowRates.get(row) ?? live,
              ),
            ),
          0,
        )
        expect(toMinor(earned)).toBe(perRow)
      }),
      { seed: SEED, numRuns: 300 },
    )
  })
})
