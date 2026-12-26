import { MONEY_SCALE } from '@crm/shared'

/** Whole millionths: adding the amounts themselves drifts (0.70 + 0.105 would print 0.80, not 0.81). */
const scaledSum = (values: readonly number[]): number =>
  values.reduce((sum, value) => sum + Math.round(value * MONEY_SCALE), 0)

export const sumMoney = (values: readonly number[]): number => scaledSum(values) / MONEY_SCALE

/** `values` is not empty. */
export const averageMoney = (values: readonly number[]): number =>
  scaledSum(values) / (MONEY_SCALE * values.length)
