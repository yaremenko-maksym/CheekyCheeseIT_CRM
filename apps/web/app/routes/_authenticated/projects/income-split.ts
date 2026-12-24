import { MONEY_SCALE, roundShareAmount } from '@crm/shared'

/** The income the example is worked out for. */
export const EXAMPLE_INCOME = 1000

export interface IncomeSplit {
  senior: number
  drop: number
  /** Two partners take the rest in halves. An odd last millionth goes to the first. */
  partners: [number, number]
}

/**
 * How one income is divided on a project with a drop, by the same rounding the API books with.
 * The parts always add up to the income: the rest is counted in whole millionths.
 */
export function splitIncome(
  income: number,
  seniorPercent: number,
  dropPercent: number,
): IncomeSplit {
  const senior = roundShareAmount(income, seniorPercent)
  const drop = roundShareAmount(income, dropPercent)
  const units = (value: number) => Math.round(value * MONEY_SCALE)
  const rest = units(income) - units(senior) - units(drop)
  const second = Math.trunc(rest / 2)
  return { senior, drop, partners: [(rest - second) / MONEY_SCALE, second / MONEY_SCALE] }
}
