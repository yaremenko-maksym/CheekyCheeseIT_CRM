import type { UserProfileDto } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { salaryText } from '../money-changes'
import { isSalaryChanged } from '../payloads'

const text = (...args: Parameters<typeof salaryText>) => salaryText(...args)?.replace(/\s/g, ' ')

describe('salaryText', () => {
  it('the typed amount, with the USD of the request for another currency', () => {
    expect(text('48000', 'UAH', 1200)).toMatch(/^48 ?000,00 UAH \(1 ?200,00 USD\)$/)
    expect(text('1200', 'USD', 1200)).toMatch(/^1 ?200,00 USD$/)
  })

  it('without a USD amount the typed one stands alone; without an amount there is no text', () => {
    expect(text('48000', 'UAH', undefined)).toMatch(/^48 ?000,00 UAH$/)
    expect(text('48000', 'UAH', null)).toMatch(/^48 ?000,00 UAH$/)
    expect(salaryText('', 'UAH', 1200)).toBeNull()
  })
})

describe('isSalaryChanged', () => {
  const USD = 'USD' as const
  it.each<[string, unknown, 'USD' | 'UAH', object | null, boolean]>([
    ['the same amount in other digits', '1000', USD, { monthlySalary: '1000.00' }, false],
    ['another amount', '1001', USD, { monthlySalary: '1000.00' }, true],
    ['another currency', '1000', 'UAH', { monthlySalary: '1000', salaryCurrency: USD }, true],
    ['a cleared one', '', USD, { monthlySalary: '1000' }, true],
    ['a first one', '1000', USD, { monthlySalary: null }, true],
    ['blanks over none', '  ', USD, { monthlySalary: null }, false],
    ['none over none', null, USD, { monthlySalary: null }, false],
    ['nothing typed, no user', '', USD, null, false],
    ['typed, no user', '1000', USD, null, true],
  ])('%s', (_, monthlySalary, salaryCurrency, user, changed) => {
    expect(isSalaryChanged({ monthlySalary, salaryCurrency }, user as UserProfileDto | null)).toBe(
      changed,
    )
  })
})
