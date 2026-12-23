import { describe, expect, it, vi } from 'vitest'
import { formatUsd, formatUsdTick } from './format-usd'

describe('formatUsd', () => {
  it.each([
    [0, '$0.00'],
    [1234.5, '$1,234.50'],
    [67985733, '$67,985,733.00'],
    [-67985724, '−$67,985,724.00'],
    // Rounds to zero, so no minus.
    [-0.004, '$0.00'],
    [-0.005, '−$0.01'],
    // An average with half a cent rounds up, though `0.575 * 100` is 57.49999999999999.
    [1.15 / 2, '$0.58'],
  ])('%s -> %s', (value, text) => {
    expect(formatUsd(value)).toBe(text)
  })

  it('keeps the minus before the dollar sign in uk', () => {
    expect(formatUsd(-1234.5, 'uk').replace(/\s/g, ' ')).toBe('−$1 234,50')
  })

  it('defaults to English, not to the locale of the machine', () => {
    const RealNumberFormat = Intl.NumberFormat
    // A machine set to Ukrainian: no locale tag means `uk-UA`.
    const ukrainianMachine = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (
      tag = 'uk-UA',
      options,
    ) {
      return new RealNumberFormat(tag, options)
    })
    try {
      expect(formatUsd(1234.5)).toBe('$1,234.50')
    } finally {
      ukrainianMachine.mockRestore()
    }
  })
})

describe('formatUsdTick', () => {
  it.each([
    [0, '$0'],
    [-0, '$0'],
    [52.5, '$52.5'],
    [950, '$950'],
    [1500, '$1.5K'],
    [-5000, '−$5K'],
    [10500000, '$10.5M'],
    [-74686397, '−$74.7M'],
  ])('%s -> %s', (value, text) => {
    expect(formatUsdTick(value)).toBe(text)
  })
})
