import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import { loadCatalog } from '@/test/i18n'
import { amountTextError } from './amount-text-error'

const NOT_A_NUMBER =
  'Напишіть лише число, наприклад 1000,50 — без розділювачів тисяч, мінуса й валюти.'

describe('amountTextError', () => {
  beforeEach(async () => {
    await loadCatalog('uk')
  })

  it.each(['', '  ', '1000', ' 12,5 ', '1 000,50'])('%j has no error', (text) => {
    expect(amountTextError(text)).toBeUndefined()
  })

  it.each([
    ['1,000', '1,000', '1000', '1'],
    [' 1.000 ', '1.000', '1000', '1'],
    ['45,125', '45,125', '45125', '45,1250'],
    ['45.125', '45.125', '45125', '45.1250'],
    ['100,500', '100,500', '100500', '100,5'],
  ])('%j can be read two ways and offers both', (text, shown, whole, decimal) => {
    expect(i18n._(amountTextError(text)!)).toBe(
      `Суму «${shown}» можна прочитати по-різному. Напишіть ${whole} або ${decimal}.`,
    )
  })

  it.each(['-5', '1,000,000', '12 USD'])('%j is not a number', (text) => {
    expect(i18n._(amountTextError(text)!)).toBe(NOT_A_NUMBER)
  })
})
