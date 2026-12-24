import { describe, expect, it } from 'vitest'
import { splitIncome } from '../income-split'

describe('splitIncome', () => {
  it.each([
    [1000, 26, 5, 260, 50, [345, 345]],
    [1000, 30, 10, 300, 100, [300, 300]],
    [1000, 33, 0, 330, 0, [335, 335]],
    // An odd millionth goes to the first partner: nothing is lost, nothing is added.
    [0.000003, 0, 0, 0, 0, [0.000002, 0.000001]],
    [0.3, 10, 20, 0.03, 0.06, [0.105, 0.105]],
  ])('%s at %s%% and %s%%', (income, senior, drop, toSenior, toDrop, partners) => {
    expect(splitIncome(income, senior, drop)).toEqual({ senior: toSenior, drop: toDrop, partners })
  })
})
