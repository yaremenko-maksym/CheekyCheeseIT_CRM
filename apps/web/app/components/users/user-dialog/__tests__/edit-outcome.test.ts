import { TECHNICAL_ROLE_LABELS, type UserProfileDto } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { conflictNotes, editOutcome } from '../edit-outcome'
import { PAYMENT_METHOD_LABELS } from '../money-changes'
import type { EditRequest, UserFormValue } from '../requests'

const profile = (over: object = {}) =>
  ({
    displayName: 'Ірина',
    email: 'iryna@example.com',
    telegram: null,
    monthlySalary: '1000.00',
    salaryCurrency: 'USD',
    seniorSharePercent: 30,
    techStack: ['React', 'Node'],
    ...over,
  }) as unknown as UserProfileDto
const request = (over: object) => over as EditRequest

describe('editOutcome', () => {
  it.each<[string, object, object, string]>([
    [
      'every changed field landed',
      { displayName: 'Ірена', monthlySalary: 1200 },
      { displayName: 'Ірена', monthlySalary: '1200.00' },
      'saved',
    ],
    ['none did', { displayName: 'Ірена', monthlySalary: 1200 }, {}, 'unchanged'],
    [
      'only a part did (the share is a second write)',
      { displayName: 'Ірена', managerSharePercent: 40 },
      { displayName: 'Ірена' },
      'unchanged',
    ],
    ['a third value', { displayName: 'Ірена' }, { displayName: 'Ірма' }, 'conflict'],
    [
      'a third value beside a landed one',
      { displayName: 'Ірена', phone: '+380671234567' },
      { displayName: 'Ірена', phone: '+380670000000' },
      'conflict',
    ],
    // Sent with every save, changed by nobody here: someone else’s edit of it is not lost.
    [
      'an unchanged field that someone else changed',
      { displayName: 'Ірина', phone: '+380671234567' },
      { displayName: 'Ірма', phone: '+380671234567' },
      'saved',
    ],
    [
      'the server’s own spelling',
      { telegram: '@iryna', email: 'New@Example.com', techStack: ['Go', 'Java'] },
      { telegram: 'iryna', email: 'new@example.com', techStack: ['Java', 'Go'] },
      'saved',
    ],
    [
      'a field that was not sent',
      { displayName: 'Ірена', email: undefined },
      { displayName: 'Ірена' },
      'saved',
    ],
    ['a cleared value', { monthlySalary: null }, { monthlySalary: null }, 'saved'],
    ['an emptied list', { techStack: [] }, { techStack: null }, 'saved'],
    [
      'a senior share that waits for the senior',
      { seniorSharePercent: 40 },
      { pendingSeniorShare: { percent: 40 } },
      'saved',
    ],
    [
      'another proposal',
      { seniorSharePercent: 40 },
      { pendingSeniorShare: { percent: 35 } },
      'unchanged',
    ],
    [
      'a proposal is nothing to another field',
      { displayName: '40' },
      { pendingSeniorShare: { percent: 40 } },
      'unchanged',
    ],
    [
      'a share in the digits of the database',
      { seniorSharePercent: 40, dropSharePercent: 5, managerSharePercent: 7 },
      { seniorSharePercent: '40.00', dropSharePercent: '5.00', managerSharePercent: '7.00' },
      'saved',
    ],
    ['a senior share without any proposal', { seniorSharePercent: 40 }, {}, 'unchanged'],
    [
      'fields that say nothing beside a landed one',
      { displayName: 'Ірена', phone: '', seniorSharePercent: undefined },
      { displayName: 'Ірена' },
      'saved',
    ],
    ['the case of a name is a change', { displayName: 'ІРИНА' }, { displayName: 'ІРИНА' }, 'saved'],
    ['only the first «@» of a telegram', { telegram: 'a@b' }, { telegram: 'ab' }, 'conflict'],
    ['only the HR, which the profile does not carry', { hrIds: ['hr-1'] }, {}, 'unchanged'],
    [
      'the HR beside a landed field',
      { hrIds: ['hr-1'], displayName: 'Ірена', phone: undefined },
      { displayName: 'Ірена', phone: '+1' },
      'saved',
    ],
  ])('%s', (_, sent, now, outcome) => {
    expect(editOutcome(request(sent), profile(), profile(now))).toBe(outcome)
  })
})

describe('conflictNotes', () => {
  const value = { monthlySalary: '48000', salaryCurrency: 'UAH' } as UserFormValue

  it('says the own value where the server has another one, and nothing elsewhere', () => {
    const notes = conflictNotes(
      request({
        displayName: 'Ірена',
        email: 'IRYNA@example.com',
        telegram: null,
        phone: undefined,
        hrIds: ['hr-1'],
        techStack: ['Go'],
        seniorSharePercent: 40,
        salaryCurrency: 'UAH',
      }),
      value,
      profile({ phone: '+1' }),
      profile(),
    )
    expect(notes).toEqual({
      displayName: ['Ірена'],
      techStack: ['Go'],
      seniorSharePercent: ['40%'],
    })
  })

  it('a salary as typed with its USD amount, roles and the payment method by their names', () => {
    const notes = conflictNotes(
      request({
        monthlySalary: 1200,
        technicalRoles: ['BACKEND_ENGINEER'],
        paymentMethod: 'BANK_UAH_FOP',
        phone: '+2',
      }),
      value,
      profile({ paymentMethod: 'USDT_ERC20' }),
      profile(),
    )
    expect(notes.monthlySalary?.[0]).toMatch(/48.000.*\(.*1.200.*\)/)
    expect(notes.technicalRoles).toEqual([TECHNICAL_ROLE_LABELS.BACKEND_ENGINEER])
    expect(notes.paymentMethod).toEqual([PAYMENT_METHOD_LABELS.BANK_UAH_FOP])
    expect(notes.phone).toEqual(['+2'])
  })

  it('a value the person cleared is an empty note', () => {
    const empty = { monthlySalary: '', salaryCurrency: 'USD' } as UserFormValue
    const now = profile({ technicalRoles: ['BACKEND_ENGINEER'], phone: '+1' })
    expect(
      conflictNotes(
        request({ monthlySalary: null, technicalRoles: null, phone: null }),
        empty,
        now,
        now,
      ),
    ).toEqual({ monthlySalary: [], technicalRoles: [], phone: [''] })
  })

  it('payout details go as a set: only the typed one is a value of the person', () => {
    const before = profile({ paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0x1' })
    const sent = request({
      paymentMethod: 'USDT_ERC20',
      walletUsdtErc20: '0x1',
      walletUsdtLabel: 'основний',
    })
    expect(
      conflictNotes(
        sent,
        value,
        profile({ paymentMethod: 'USDT_ERC20', walletUsdtErc20: '0x2' }),
        before,
      ),
    ).toEqual({ walletUsdtLabel: ['основний'] })
    // Another method hides the field, so what was typed there stands with the method.
    expect(
      conflictNotes(sent, value, profile({ paymentMethod: 'BANK_UAH_FOP' }), before).paymentMethod,
    ).toEqual([PAYMENT_METHOD_LABELS.USDT_ERC20, 'основний'])
  })
})
