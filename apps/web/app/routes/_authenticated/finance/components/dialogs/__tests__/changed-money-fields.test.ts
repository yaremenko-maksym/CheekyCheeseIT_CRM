import { describe, expect, it } from 'vitest'
import { changedMoneyFields } from '../changed-money-fields'

const TX = {
  amount: '500.000000',
  currency: 'USD',
  notes: 'lunch',
} as const
const FORM = { amount: 500, currency: 'USD', notes: 'lunch' } as const

describe('changedMoneyFields', () => {
  it('sends nothing for an untouched form', () => {
    expect(changedMoneyFields(TX, FORM)).toEqual({})
    expect(changedMoneyFields({ ...TX, notes: null }, { ...FORM, notes: '' })).toEqual({})
  })

  it.each([
    ['amount', { amount: 600 }, { amount: 600, currency: 'USD' }],
    ['currency', { currency: 'EUR' }, { amount: 500, currency: 'EUR' }],
    ['notes', { notes: 'dinner' }, { notes: 'dinner' }],
    ['cleared notes', { notes: '' }, { notes: null }],
  ] as const)('sends only the changed %s', (_field, change, sent) => {
    expect(changedMoneyFields(TX, { ...FORM, ...change })).toEqual(sent)
  })
})
