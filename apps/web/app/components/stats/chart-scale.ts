import { formatNumber, type Locale } from '@crm/shared'

import { MINUS } from './format-usd'

/** What one step of the axis labels stands for; the legend names it. */
export type ChartUnit = 1 | 1_000 | 1_000_000

export interface ChartScale {
  domain: [number, number]
  /** Round numbers, lowest first; zero is always one of them. */
  ticks: number[]
  unit: ChartUnit
}

/** The smallest round number (one digit, then zeros) that is not below `raw`. */
function roundStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(raw))
  return ([1, 2, 4, 5, 8].find((n) => n * power >= raw) ?? 10) * power
}

/**
 * Where a tick may stand, in steps from zero: a step is at least a quarter of the range. A fixed list,
 * not a computed length, so a wrong step draws a wrong axis and never builds millions of ticks.
 */
const TICK_INDEXES = [-4, -3, -2, -1, 0, 1, 2, 3, 4]

/** Axis of the monthly bars (USD): at most four steps across the range, zero included. */
export function chartScale(values: readonly number[]): ChartScale {
  const min = Math.min(0, ...values)
  const max = Math.max(0, ...values)
  const range = max - min
  if (range === 0) return { domain: [0, 1], ticks: [0], unit: 1 }

  const size = Math.max(max, -min)
  const unit = size >= 1_000_000 ? 1_000_000 : size >= 1_000 ? 1_000 : 1
  // Not finer than a cent, the smallest amount a label can show.
  const step = Math.max(roundStep(range / 4), 0.01)
  // The larger side gets a tick at or past its bar, the smaller one only the ticks it reaches.
  const last = -min > max ? Math.floor(max / step) : Math.ceil(max / step)
  // A loss always gets a negative tick, however small it is.
  const first = min < 0 ? Math.min(Math.ceil(min / step), -1) : 0
  return {
    // A tenth of the range under the lowest loss holds its value label.
    domain: [min < 0 ? Math.min(min - range / 10, first * step) : 0, Math.max(max, last * step)],
    ticks: TICK_INDEXES.filter((i) => i >= first && i <= last).map((i) => i * step),
    unit,
  }
}

/** Axis label in the unit: `8`, `−0,4`. */
export function formatTick(value: number, unit: ChartUnit, locale: Locale): string {
  return formatNumber(value / unit, locale, { maximumFractionDigits: 2 }).replace('-', MINUS)
}

/** Value label of a bar in the unit, `signed`: `+7,8`; one too small for the unit is a bare zero. */
export function formatBarValue(
  value: number,
  unit: ChartUnit,
  locale: Locale,
  signed: boolean,
): string {
  const digits =
    unit === 1
      ? { maximumFractionDigits: 2 }
      : { minimumFractionDigits: 1, maximumFractionDigits: 1 }
  return formatNumber(value / unit, locale, {
    ...digits,
    signDisplay: signed ? 'exceptZero' : 'negative',
  }).replace('-', MINUS)
}
