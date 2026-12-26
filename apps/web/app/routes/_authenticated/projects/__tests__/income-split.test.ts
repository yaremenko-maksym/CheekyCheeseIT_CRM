import { describe, expect, it } from 'vitest'
import { splitIncome } from '../income-split'

describe('splitIncome', () => {
  it.each([
    [1000, 26, 5, 260, 50, 690],
    [1000, 30, 10, 300, 100, 600],
    [1000, 33, 0, 330, 0, 670],
    // Nothing is lost, nothing is added.
    [0.000003, 0, 0, 0, 0, 0.000003],
    [0.3, 10, 20, 0.03, 0.06, 0.21],
  ])('%s at %s%% and %s%%', (income, senior, drop, toSenior, toDrop, rest) => {
    expect(splitIncome(income, senior, drop)).toEqual({ senior: toSenior, drop: toDrop, rest })
  })
})
