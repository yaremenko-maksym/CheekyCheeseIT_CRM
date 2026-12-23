import { describe, expect, it } from 'vitest'
import {
  indexForKey,
  metricTotal,
  monthIndexAt,
  monthsInPeriod,
  shortMonth,
  strongestMonths,
  yDomain,
  type SummaryMonth,
} from './chart-months'

const month = (i: number, over: Partial<SummaryMonth> = {}): SummaryMonth => ({
  month: `2026-${String(i).padStart(2, '0')}`,
  income: i * 100,
  expenses: i * 10,
  salaries: i,
  profit: i * 89,
  ...over,
})
const YEAR = Array.from({ length: 12 }, (_, i) => month(i + 1))
const LONG = [month(11, { month: '2025-11' }), month(12, { month: '2025-12' }), ...YEAR]

describe('monthsInPeriod', () => {
  it.each([
    ['6', 6, '2026-07'],
    ['12', 12, '2026-01'],
    ['all', 14, '2025-11'],
  ] as const)('%s keeps the newest months, oldest first', (period, length, first) => {
    const shown = monthsInPeriod(LONG, period)
    expect(shown).toHaveLength(length)
    expect(shown[0]?.month).toBe(first)
    expect(shown.at(-1)?.month).toBe('2026-12')
  })

  it('a history shorter than the period is shown whole', () => {
    expect(monthsInPeriod(YEAR.slice(0, 2), '6')).toHaveLength(2)
  })
})

describe('metricTotal', () => {
  it('sums one figure over the shown months', () => {
    const months = [month(1, { profit: 30.25 }), month(2, { profit: -10 })]
    expect(metricTotal(months, 'profit')).toBe(20.25)
    expect(metricTotal(months, 'income')).toBe(300)
    expect(metricTotal([], 'income')).toBe(0)
  })
})

// The same inputs and results `FinanceChart` had before the redesign (#1762).
describe('yDomain', () => {
  it.each<[string, number[], [number, number]]>([
    ['income', [100, 200], [0, 210]],
    ['profit', [30, 90], [0, 96]],
    ['expenses', [40, 50], [0, 51]],
    ['every month a loss: zero stays on the axis', [-1000000, -1005000, -1010000], [-1011000, 0]],
    ['a loss and a profit', [-100, 200], [-130, 230]],
    ['one month', [50], [0, 55]],
    ['one loss month', [-50], [-55, 0]],
    ['all zero', [0, 0], [0, 10]],
    ['no months', [], [0, 10]],
  ])('%s', (_name, values, domain) => {
    expect(yDomain(values)).toEqual(domain)
  })
})

describe('monthIndexAt', () => {
  // Axis 56 px on the left, 12 px on the right: 300 px of plot for 3 months.
  it.each([
    [55, null],
    [56, 0],
    [155, 0],
    [156, 1],
    [355, 2],
    [356, null],
  ])('offset %d -> %s', (offset, index) => {
    expect(monthIndexAt(offset, 368, 3)).toBe(index)
  })
})

describe('indexForKey', () => {
  it.each([
    ['ArrowRight', 1, 2],
    ['ArrowRight', 2, 2],
    ['ArrowRight', 0, 1],
    ['ArrowLeft', 1, 0],
    ['ArrowLeft', 0, 0],
    ['Home', 2, 0],
    ['End', 0, 2],
    ['Escape', 1, null],
    // Nothing selected yet: either arrow starts at the newest month.
    ['ArrowRight', -1, 2],
    ['ArrowLeft', -1, 2],
    ['a', 1, undefined],
    ['Tab', 1, undefined],
  ])('%s from %d -> %s', (key, from, to) => {
    expect(indexForKey(key, from, 3)).toBe(to)
  })
})

describe('strongestMonths', () => {
  it('names the best and the worst month of the metric', () => {
    const months = [month(1, { profit: 5 }), month(2, { profit: -9 }), month(3, { profit: 7 })]
    const { best, worst } = strongestMonths(months, 'profit')
    expect([best.month, worst.month]).toEqual(['2026-03', '2026-02'])
  })

  it('on equal values keeps the older month, as the best-month figure does', () => {
    const months = [month(1, { income: 5 }), month(2, { income: 5 })]
    const { best, worst } = strongestMonths(months, 'income')
    expect([best.month, worst.month]).toEqual(['2026-01', '2026-01'])
  })
})

describe('shortMonth', () => {
  it('has no trailing dot and does not slip to the neighbour month', () => {
    expect(shortMonth('2026-10', 'uk')).toBe('жовт')
    expect(shortMonth('2026-01', 'en')).toBe('Jan')
  })
})
