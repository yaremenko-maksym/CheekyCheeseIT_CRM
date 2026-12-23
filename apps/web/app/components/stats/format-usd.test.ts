import { describe, expect, it } from 'vitest'
import { formatUsd, isNegativeAmount } from './format-usd'

const plain = (text: string) => text.replace(/\s/g, ' ')

describe('formatUsd', () => {
  it.each([
    [0, '0,00 USD'],
    [1234.5, '1 234,50 USD'],
    [67985733, '67 985 733,00 USD'],
    [-67985724, '−67 985 724,00 USD'],
    // Rounds to zero, so no minus.
    [-0.004, '0,00 USD'],
    [-0.005, '−0,01 USD'],
    // An average with half a cent rounds up, though `0.575 * 100` is 57.49999999999999.
    [1.15 / 2, '0,58 USD'],
  ])('%s -> %s', (value, text) => {
    expect(plain(formatUsd(value, 'uk'))).toBe(text)
  })

  it.each([
    [6500, '+6 500,00 USD'],
    [-6500, '−6 500,00 USD'],
    [0.005, '+0,01 USD'],
    // Rounds to zero, so no plus.
    [0.004, '0,00 USD'],
    [0, '0,00 USD'],
  ])('signed: %s -> %s', (value, text) => {
    expect(plain(formatUsd(value, 'uk', { signed: true }))).toBe(text)
  })

  it('follows the language and never breaks between the amount and the currency', () => {
    expect(formatUsd(-1234.5, 'en')).toBe('−1,234.50\u00a0USD')
  })
})

describe('isNegativeAmount', () => {
  it('goes by the shown cents', () => {
    expect([-1, -0.005, -0.004, 0, 1].map(isNegativeAmount)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ])
  })
})
