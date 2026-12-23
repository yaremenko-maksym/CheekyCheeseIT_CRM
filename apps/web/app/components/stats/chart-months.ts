import type { FinanceSummaryDto, Locale } from '@crm/shared'

export type SummaryMonth = FinanceSummaryDto['monthly'][number]
export type ChartMetric = 'income' | 'profit' | 'expenses' | 'salaries'
export type ChartPeriod = '6' | '12' | 'all'

/** Plot insets in px, shared by the drawing and the hit test. */
export const PLOT_LEFT = 56
export const PLOT_RIGHT = 12

/** The newest months of the period, oldest first (the order the API returns). */
export function monthsInPeriod(
  monthly: readonly SummaryMonth[],
  period: ChartPeriod,
): SummaryMonth[] {
  // Stryker disable next-line ConditionalExpression,StringLiteral: without the check `slice(-NaN)` also returns every month.
  return period === 'all' ? [...monthly] : monthly.slice(-Number(period))
}

export function metricTotal(months: readonly SummaryMonth[], metric: ChartMetric): number {
  return months.reduce((sum, m) => sum + m[metric], 0)
}

export function yDomain(values: readonly number[]): [number, number] {
  const min = values.length ? Math.min(...values) : 0
  const max = values.length ? Math.max(...values) : 0
  const pad = (max - min) * 0.1 || Math.abs(min) * 0.1 || 10
  // Zero stays on the axis when every month is a loss: ticks around a narrow band share a label.
  return min < 0
    ? [Math.floor(min - pad), Math.max(0, Math.ceil(max + pad))]
    : [0, Math.ceil(max + pad)]
}

/** The month whose band holds this x offset inside the plot; null on the axis or past the edge. */
export function monthIndexAt(offsetX: number, width: number, count: number): number | null {
  const band = (width - PLOT_LEFT - PLOT_RIGHT) / count
  const index = Math.floor((offsetX - PLOT_LEFT) / band)
  return index >= 0 && index < count ? index : null
}

/** Where a key moves the selection: an index, null to clear it, undefined when the key is not ours. */
export function indexForKey(
  key: string,
  current: number,
  count: number,
): number | null | undefined {
  const last = count - 1
  switch (key) {
    case 'ArrowLeft':
      return current < 0 ? last : Math.max(0, current - 1)
    case 'ArrowRight':
      return current < 0 ? last : Math.min(last, current + 1)
    case 'Home':
      return 0
    case 'End':
      return last
    case 'Escape':
      return null
    // Stryker disable next-line ConditionalExpression: falling out of the switch returns undefined too.
    default:
      return undefined
  }
}

/** Best and worst month of the metric; `months` is not empty. */
export function strongestMonths(
  months: readonly SummaryMonth[],
  metric: ChartMetric,
): { best: SummaryMonth; worst: SummaryMonth } {
  return {
    best: months.reduce((a, b) => (b[metric] > a[metric] ? b : a)),
    worst: months.reduce((a, b) => (b[metric] < a[metric] ? b : a)),
  }
}

/** Axis label: «жовт», "Oct". The date is built and read in UTC, so no month slips. */
export function shortMonth(month: string, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' })
    .format(new Date(`${month}-01T00:00:00Z`))
    .replace('.', '')
}
