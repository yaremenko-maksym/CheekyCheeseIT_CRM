/** `tValues` falls back to the source message; `safeToUsd` converts into USD. */
import { describe, expect, it } from 'vitest'
import { amountInputText } from '@/lib/utils'
import { fmtInUsd, fmtRate, safeToUsd, tValues } from '../constants'

describe('constants helpers', () => {
  it('tValues renders the source message when the catalog lacks the id', () => {
    expect(tValues({ id: 'test.not-in-catalog', message: 'Показати {count}' }, { count: 3 })).toBe(
      'Показати 3',
    )
  })

  it('safeToUsd converts a hryvnia amount into dollars', () => {
    const rates = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-12-01' }
    expect(safeToUsd(400, 'UAH', rates)).toBe(10)
  })
})

describe('amounts as text', () => {
  const rates = { usdUah: '40', usdtUah: '40', eurUah: '44', date: '2026-12-01' }

  it('fmtInUsd names the dollars of another currency only, and only with a rate', () => {
    expect(fmtInUsd(400, 'UAH', rates)?.replace(/\s/g, ' ')).toBe('10,00 USD')
    expect(fmtInUsd(400, 'USD', rates)).toBeNull()
    expect(fmtInUsd(400, 'USDT', rates)).toBeNull()
    expect(fmtInUsd(400, 'UAH', undefined)).toBeNull()
  })

  it('fmtRate says the rate with every digit, in the decimal mark of the language', () => {
    expect(fmtRate('EUR', rates, 'uk')).toBe('1 EUR = 1,1000 USD')
    expect(fmtRate('EUR', rates, 'en')).toBe('1 EUR = 1.1000 USD')
    expect(fmtRate('UAH', rates, 'uk')).toBe('1 USD = 40,00 UAH')
    expect(fmtRate('USD', rates, 'uk')).toBeNull()
    expect(fmtRate('EUR', undefined, 'uk')).toBeNull()
  })

  it('amountInputText writes the decimal mark of the language', () => {
    expect(amountInputText(1060.5, 'uk')).toBe('1060,50')
    expect(amountInputText(1060.5, 'en')).toBe('1060.50')
  })
})
