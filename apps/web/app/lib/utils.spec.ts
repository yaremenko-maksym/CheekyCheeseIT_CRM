import { describe, expect, it } from 'vitest'
import { amountFieldText, cn, parseStrictAmount, parseWholeNumber } from './utils'

describe('cn', () => {
  it('merges class names', () => {
    expect(cn('foo', 'bar')).toBe('foo bar')
  })

  it('deduplicates conflicting tailwind classes (last wins)', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4')
  })

  it('handles conditional classes', () => {
    expect(cn('base', false && 'skipped', 'added')).toBe('base added')
  })

  it('handles undefined and null gracefully', () => {
    expect(cn(undefined, null, 'valid')).toBe('valid')
  })

  it('handles empty input', () => {
    expect(cn()).toBe('')
  })
})

describe('parseStrictAmount: the amount as typed, or NaN', () => {
  it.each([
    // plain, with either decimal separator
    ['1000', 1000],
    ['1000.50', 1000.5],
    ['1,5', 1.5],
    ['1.5', 1.5],
    ['1,00', 1],
    // half-typed: the reading does not change with the next digit
    ['5,', 5],
    ['5.', 5],
    [',5', 0.5],
    ['.5', 0.5],
    [',25', 0.25],
    // three or more decimals are legal for USDT when there is one reading only
    ['0,125', 0.125],
    ['0,000', 0],
    ['00,000', 0],
    ['0.001', 0.001],
    ['1,0005', 1.0005],
    ['45.1250', 45.125],
    ['0.000001', 0.000001],
    ['1000,500', 1000.5],
    ['1234.567', 1234.567],
    // both separators: the last one is the decimal one, US and EU
    ['1,000.50', 1000.5],
    ['1.000,50', 1000.5],
    ['12.345,50', 12345.5],
    ['1,000,000.50', 1000000.5],
    ['1.000.000,50', 1000000.5],
    ['1,000.', 1000],
    ['12,345.678', 12345.678],
    // spaces only ever group: plain, no-break and narrow no-break
    ['1 000', 1000],
    ['1 000 000', 1000000],
    ['1 000,50', 1000.5],
    ['1 000.500', 1000.5],
    ['1\u00a0000,50', 1000.5],
    ['1\u202f000,50', 1000.5],
    // outer spaces
    [' 12,5 ', 12.5],
    ['\u00a012\u00a0', 12],
  ])('%j is %d', (text, amount) => {
    expect(parseStrictAmount(text)).toBe(amount)
  })

  it.each([
    // one separator and three digits: 1000 or 1?
    '1,000',
    '1.000',
    '45,500',
    '45.125',
    '100,000',
    '01,000',
    '001.000',
    '000,125',
    '0001,000',
    '0012,500',
    '00001.000',
    '045.125',
    ' 1,000 ',
    // one separator repeated
    '12,345,678',
    '1,000,000',
    '1.2.3',
    // groups that are not groups
    '12,34.56',
    '1234,567.80',
    '1234.567,80',
    '1234 567',
    '0 1 000',
    '1,000.50,20',
    '1.000,50.20',
    '0,001.50',
    '0.001,50',
    '1 00',
    '1 0000',
    '0 500',
    '1  000',
    // not an amount
    '',
    ' ',
    ',',
    '.',
    '-5',
    '$12.50',
    '12 USD',
    '12abc',
    'abc12',
    '1e5',
    'Infinity',
  ])('%j is refused', (text) => {
    expect(parseStrictAmount(text)).toBeNaN()
  })
})

describe('amountFieldText: a stored amount shown in a field reads back as itself', () => {
  it.each([
    ['1000.000000', '1000'],
    ['45.500000', '45.5'],
    ['45.125000', '45.1250'],
    ['0.125000', '0.125'],
    ['1000.125000', '1000.125'],
    ['0.000001', '0.000001'],
  ])('%s is shown as %s', (stored, text) => {
    expect(amountFieldText(stored)).toBe(text)
    expect(parseStrictAmount(text)).toBe(Number(stored))
  })
})

describe('parseWholeNumber', () => {
  it.each([
    ['12', 12],
    [' 12 ', 12],
    ['\u00a012', 12],
    ['0', 0],
  ])('%j is %d', (text, amount) => {
    expect(parseWholeNumber(text)).toBe(amount)
  })

  it.each(['1,000', '1.000', '1 000', '-5', '', ' ', '12a'])('%j is refused', (text) => {
    expect(parseWholeNumber(text)).toBeNaN()
  })
})
