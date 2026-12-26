import { MONEY_SCALE, roundShareAmount } from '@crm/shared'

/** The income the example is worked out for. */
export const EXAMPLE_INCOME = 1000

export interface IncomeSplit {
  senior: number
  drop: number
  /**
   * One sum: how it is divided further depends on the share of the manager, which the project does
   * not carry and the senior and the drop may not see.
   */
  rest: number
}

/**
 * How one income is divided on a project with a drop, by the same rounding the API books with.
 * The parts always add up to the income: what is left is counted in whole millionths.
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
  return { senior, drop, rest: rest / MONEY_SCALE }
}
