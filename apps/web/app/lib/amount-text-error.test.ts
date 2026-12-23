import { beforeEach, describe, expect, it } from 'vitest'
import { i18n } from '@lingui/core'
import { loadCatalog } from '@/test/i18n'
import { amountTextError, UNFINISHED_GROUP } from './amount-text-error'
import { parseStrictAmount } from './utils'

const NOT_A_NUMBER =
  'Напишіть лише число, наприклад 1000,50 або 1 000,50 — без мінуса й валюти. Тисячі відділяйте пробілом.'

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
    ['01,000', '01,000', '1000', '1'],
    ['000,125', '000,125', '125', '0,125'],
  ])('%j can be read two ways and offers both', (text, shown, whole, decimal) => {
    expect(i18n._(amountTextError(text)!)).toBe(
      `Суму «${shown}» можна прочитати по-різному. Напишіть ${whole} або ${decimal}.`,
    )
  })

  it.each([
    ['20.125', '20125 або число, де не більше 2 знаків після крапки'],
    ['20.120', '20120 або 20.12'],
  ])('%j where the field takes two decimals: only amounts it accepts', (text, offered) => {
    expect(i18n._(amountTextError(text, 2)!)).toBe(
      `Суму «${text}» можна прочитати по-різному. Напишіть ${offered}.`,
    )
  })

  it('offers the limit itself where the other reading has too many decimals', () => {
    expect(i18n._(amountTextError('600.125', 2, 600_125)!)).toBe(
      'Суму «600.125» можна прочитати по-різному. Напишіть 600125 або число, де не більше 2 знаків після крапки.',
    )
  })

  // The limit itself is offered; one above it is not.
  it.each([
    ['500,000', undefined, '500000 або 500'],
    ['500,001', undefined, '500,0010 або суму до 500000'],
    ['600.500', 2, '600.5 або суму до 500000'],
    ['600.125', 2, 'суму до 500000, де не більше 2 знаків після крапки'],
  ])(
    '%j where the field takes at most 500000: only amounts it accepts',
    (text, decimals, offered) => {
      expect(i18n._(amountTextError(text, decimals, 500_000.9)!)).toBe(
        `Суму «${text}» можна прочитати по-різному. Напишіть ${offered}.`,
      )
    },
  )

  it.each(['-5', '1,000,000', '12 USD'])('%j is not a number', (text) => {
    expect(i18n._(amountTextError(text)!)).toBe(NOT_A_NUMBER)
  })

  // Every shape `AMBIGUOUS_AMOUNT` accepts: 1–3 digits (padded or not), a separator, three digits.
  const SHAPES = ['1', '9', '12', '45', '100', '999', '01', '001', '012', '00', '000'].flatMap(
    (int) =>
      ['000', '001', '010', '100', '125', '500', '999']
        .filter((fraction) => Number(int + fraction) > 0)
        .flatMap((fraction) => [',', '.'].map((separator) => ({ int, fraction, separator }))),
  )

  it.each([
    ['uk', /Напишіть (\S+) або (\S+)\.$/],
    ['en', /Write (\S+) or (\S+)\.$/],
  ] as const)(
    '%s: both suggested amounts are accepted and give the two readings',
    async (locale, message) => {
      await loadCatalog(locale)
      expect(SHAPES).toHaveLength(150)
      for (const { int, fraction, separator } of SHAPES) {
        const text = int + separator + fraction
        const [, whole = '', decimal = ''] = message.exec(i18n._(amountTextError(text)!)) ?? []
        expect([text, parseStrictAmount(whole), parseStrictAmount(decimal)]).toEqual([
          text,
          Number(int + fraction),
          Number(`${int}.${fraction}`),
        ])
      }
    },
  )
})

describe('UNFINISHED_GROUP: a thousands group still being typed', () => {
  it.each([
    '1 ',
    '1 0',
    '1 00',
    '12 0',
    '100 0',
    '1 000 0',
    '1 000 00',
    '1\u00a00',
    '1,000,0',
    '1.000.',
  ])('%j is unfinished', (text) => {
    expect(UNFINISHED_GROUP.test(text)).toBe(true)
  })

  it.each(['', '1', '1000', '1 000', '1,000', '-5', '-1 0', '0 0', '1000 0', '1 00 0', '1 0 USD'])(
    '%j is not',
    (text) => {
      expect(UNFINISHED_GROUP.test(text)).toBe(false)
    },
  )
})
