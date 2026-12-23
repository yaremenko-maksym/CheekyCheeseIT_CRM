import { describe, expect, it } from 'vitest'
import { averageMoney, sumMoney } from './sum-money'

describe('sumMoney', () => {
  // The float results are 0.8049999999999999, 0.30000000000000004 and 0.3000000000000001.
  it.each([
    [[0.7, 0.105], 0.805],
    [[0.1, 0.2], 0.3],
    [[1.1, -0.8], 0.3],
    [[0.000001, 0.000002], 0.000003],
    [[], 0],
  ])('%j -> %d', (values, sum) => {
    expect(sumMoney(values)).toBe(sum)
  })
})

describe('averageMoney', () => {
  it.each([
    [[0.7, 0.105], 0.4025],
    [[10, 20, 60], 30],
    [[-0.1, -0.2], -0.15],
  ])('%j -> %d', (values, average) => {
    expect(averageMoney(values)).toBe(average)
  })
})
