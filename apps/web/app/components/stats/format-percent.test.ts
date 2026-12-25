import { describe, expect, it } from 'vitest'

import { formatPercent } from './format-percent'

const ONE = { minimumFractionDigits: 1, maximumFractionDigits: 1 }

describe('formatPercent', () => {
  it.each([
    ['uk', '33,2\u00a0%'],
    ['en', '33.2%'],
  ] as const)('%s: the separator of the language', (locale, text) => {
    expect(formatPercent(33.2, locale, ONE)).toBe(text)
  })

  it('a whole share has no decimals', () => {
    expect(formatPercent(40, 'uk')).toBe('40\u00a0%')
    expect(formatPercent(40, 'en')).toBe('40%')
  })

  it('a loss has a U+2212 minus, a zero after rounding has none', () => {
    expect(formatPercent(-8, 'uk', ONE)).toBe('−8,0\u00a0%')
    expect(formatPercent(-0.04, 'uk', ONE)).toBe('0,0\u00a0%')
    expect(formatPercent(-0.04, 'en', ONE)).toBe('0.0%')
  })

  it('a change: a plus before a growth, no sign before a zero', () => {
    const change = { ...ONE, signDisplay: 'exceptZero' } as const
    expect(formatPercent(50, 'en', change)).toBe('+50.0%')
    expect(formatPercent(-0.04, 'en', change)).toBe('0.0%')
  })
})
