import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Currency } from '@/components/ui/amount-currency-input'
import type { Role } from '../../constants'

const apiGet = vi.hoisted(() => vi.fn())
vi.mock('@/lib/axios', () => ({ api: { get: apiGet } }))

import {
  defaultPaymentMethod,
  fetchUsersForDialog,
  ibanPattern,
  managerShareError,
  monthlySalaryError,
  phoneFieldSchema,
  rnokppPattern,
  seniorRolesError,
  telegramFieldSchema,
  toUsd,
  usdtWalletPattern,
  type ExchangeRates,
} from '../validation'

beforeEach(() => apiGet.mockReset())

describe('defaultPaymentMethod', () => {
  // exhaustive: a new role must be listed here (manager-role plan PR 2 — MANAGER is not USDT-only)
  const EXPECTED: Record<Role, string> = {
    SENIOR: 'USDT_ERC20',
    ADMIN: 'USDT_ERC20',
    JUNIOR: 'BANK_UAH_FOP',
    HR: 'BANK_UAH_FOP',
    DROP: 'BANK_UAH_FOP',
    MANAGER: 'BANK_UAH_FOP',
  }
  it.each(Object.entries(EXPECTED) as [Role, string][])('%s -> %s', (role, expected) => {
    expect(defaultPaymentMethod(role)).toBe(expected)
  })
})

describe('toUsd', () => {
  const rates: ExchangeRates = { usdUah: '40', usdtUah: '39', eurUah: '44', date: '2026-01-01' }

  it('passes USD and USDT through unchanged', () => {
    expect(toUsd(123.45, 'USD', rates)).toBe(123.45)
    expect(toUsd(123.45, 'USDT', rates)).toBe(123.45)
  })
  it('converts EUR via eurUah / usdUah', () => {
    expect(toUsd(100, 'EUR', rates)).toBeCloseTo(110, 10)
  })
  it('converts UAH by dividing by usdUah', () => {
    expect(toUsd(400, 'UAH', rates)).toBe(10)
  })
  it('returns the amount for an unknown currency', () => {
    expect(toUsd(7, 'XXX' as Currency, rates)).toBe(7)
  })
})

describe('fetchUsersForDialog', () => {
  it('GETs /users and unwraps the response data', async () => {
    const users = [{ id: 'u1' }]
    apiGet.mockResolvedValue({ data: users })
    await expect(fetchUsersForDialog()).resolves.toBe(users)
    expect(apiGet).toHaveBeenCalledWith('/users')
  })
})

describe('field patterns', () => {
  it('usdtWalletPattern accepts a 0x + 40 hex address and rejects malformed ones', () => {
    const ok = '0x' + 'aB09'.repeat(10)
    expect(usdtWalletPattern.test(ok)).toBe(true)
    expect(usdtWalletPattern.test(ok.slice(2))).toBe(false) // no 0x
    expect(usdtWalletPattern.test(ok.slice(0, -1))).toBe(false) // 39 hex
    expect(usdtWalletPattern.test(ok + '0')).toBe(false) // 41 hex
    expect(usdtWalletPattern.test('x' + ok)).toBe(false) // leading junk
    expect(usdtWalletPattern.test('0x' + 'g'.repeat(40))).toBe(false) // non-hex
  })
  it('ibanPattern accepts UA + 27 digits and rejects malformed ones', () => {
    const ok = 'UA' + '1'.repeat(27)
    expect(ibanPattern.test(ok)).toBe(true)
    expect(ibanPattern.test('1'.repeat(29))).toBe(false)
    expect(ibanPattern.test('UA' + '1'.repeat(26))).toBe(false)
    expect(ibanPattern.test(ok + '1')).toBe(false)
    expect(ibanPattern.test(' ' + ok)).toBe(false)
    expect(ibanPattern.test('UA' + 'a'.repeat(27))).toBe(false)
  })
  it('rnokppPattern accepts exactly 10 digits', () => {
    expect(rnokppPattern.test('1234567890')).toBe(true)
    expect(rnokppPattern.test('123456789')).toBe(false)
    expect(rnokppPattern.test('12345678901')).toBe(false)
    expect(rnokppPattern.test(' 1234567890')).toBe(false)
    expect(rnokppPattern.test('12345a7890')).toBe(false)
  })
})

describe('field schemas', () => {
  it('telegramFieldSchema accepts a valid handle and rejects a bad format with the code', () => {
    expect(telegramFieldSchema.safeParse('@valid_name').success).toBe(true)
    const bad = telegramFieldSchema.safeParse('ab')
    expect(bad.success).toBe(false)
    expect(bad.error?.issues[0]?.message).toBe('zod.TELEGRAM_FORMAT')
  })
  it('phoneFieldSchema caps at 30 characters', () => {
    expect(phoneFieldSchema.safeParse('1'.repeat(30)).success).toBe(true)
    expect(phoneFieldSchema.safeParse('1'.repeat(31)).success).toBe(false)
  })
})

describe('seniorRolesError (shared SENIOR role floor, SENIOR_MIN_ROLES)', () => {
  const MIN_ROLES_UK = 'Сеньйору потрібна щонайменше одна технічна роль'

  it('flags a SENIOR with no roles, with the translated SENIOR_MIN_ROLES message', () => {
    expect(seniorRolesError('SENIOR', [])).toBe(MIN_ROLES_UK)
  })

  it('passes a SENIOR with a role, and every other role with none', () => {
    expect(seniorRolesError('SENIOR', ['BACKEND_ENGINEER'])).toBeUndefined()
    expect(seniorRolesError('JUNIOR', [])).toBeUndefined()
    expect(seniorRolesError('HR', [])).toBeUndefined()
    expect(seniorRolesError('MANAGER', [])).toBeUndefined()
  })

  it('edit of a legacy SENIOR with no roles: unchanged passes (Review Focus 4)', () => {
    expect(seniorRolesError('SENIOR', [], { role: 'SENIOR', technicalRoles: [] })).toBeUndefined()
  })

  it('edit of a SENIOR that clears the roles is checked', () => {
    const senior = { role: 'SENIOR', technicalRoles: ['BACKEND_ENGINEER'] }
    expect(seniorRolesError('SENIOR', [], senior)).toBe(MIN_ROLES_UK)
    expect(seniorRolesError('SENIOR', ['QA_ENGINEER'], senior)).toBeUndefined()
  })

  it('edit promoting a JUNIOR to SENIOR without roles is checked', () => {
    expect(seniorRolesError('SENIOR', [], { role: 'JUNIOR', technicalRoles: [] })).toBe(
      MIN_ROLES_UK,
    )
  })
})

describe('monthlySalaryError (every JUNIOR / HR has a monthly salary, MONTHLY_SALARY_REQUIRED)', () => {
  const REQUIRED_UK = 'Вкажіть місячну зарплату більше нуля для джуніора та HR'

  it.each(['JUNIOR', 'HR'])('flags a new %s with an empty or zero salary', (role) => {
    for (const raw of ['', '0', '0.00', '   ', null, undefined]) {
      expect(monthlySalaryError(role, raw)).toBe(REQUIRED_UK)
    }
  })

  it.each([
    ['1,000', 'Суму «1,000» можна прочитати по-різному. Напишіть 1000 або 1.'],
    ['abc', 'Напишіть лише число, наприклад 1000,50 — без розділювачів тисяч, мінуса й валюти.'],
    ['0,001', 'Сума занадто мала — мінімум 0.01'],
    ['1000.555', 'Не більше 2 знаків після крапки — інакше суму буде округлено'],
  ])('any role: %s is refused with its reason', (raw, message) => {
    expect(monthlySalaryError('JUNIOR', raw)).toBe(message)
    expect(monthlySalaryError('MANAGER', raw)).toBe(message)
  })

  it('passes a new JUNIOR / HR with a salary above zero, and any other role without one', () => {
    expect(monthlySalaryError('JUNIOR', '0.01')).toBeUndefined()
    expect(monthlySalaryError('HR', '1500')).toBeUndefined()
    for (const role of ['SENIOR', 'ACCOUNTANT', 'MANAGER', 'DROP', 'ADMIN']) {
      expect(monthlySalaryError(role, '')).toBeUndefined()
    }
  })

  it('on edit: a promotion to JUNIOR / HR and a cleared salary are flagged', () => {
    expect(monthlySalaryError('HR', '', { role: 'SENIOR', monthlySalary: '900.00' })).toBe(
      REQUIRED_UK,
    )
    expect(monthlySalaryError('JUNIOR', '', { role: 'JUNIOR', monthlySalary: '900.00' })).toBe(
      REQUIRED_UK,
    )
  })

  it('on edit: a legacy JUNIOR / HR saved without a salary may still save unrelated edits', () => {
    expect(
      monthlySalaryError('JUNIOR', '', { role: 'JUNIOR', monthlySalary: null }),
    ).toBeUndefined()
    expect(monthlySalaryError('HR', '0', { role: 'HR', monthlySalary: '0.00' })).toBeUndefined()
    expect(
      monthlySalaryError('JUNIOR', '  ', { role: 'JUNIOR', monthlySalary: null }),
    ).toBeUndefined()
  })

  it('QA-L-2: on edit, typing 0 over a legacy NULL salary (or clearing a stored 0) is refused', () => {
    // the edit PATCH sends 0 for "0" and null for an empty field, so both are a salary write
    expect(monthlySalaryError('JUNIOR', '0', { role: 'JUNIOR', monthlySalary: null })).toBe(
      REQUIRED_UK,
    )
    expect(monthlySalaryError('HR', '', { role: 'HR', monthlySalary: '0.00' })).toBe(REQUIRED_UK)
  })

  it('an unset field value (null / undefined) on a legacy NULL salary is the same NULL, not refused', () => {
    const legacy = { role: 'JUNIOR', monthlySalary: null }
    expect(monthlySalaryError('JUNIOR', null, legacy)).toBeUndefined()
    expect(monthlySalaryError('JUNIOR', undefined, legacy)).toBeUndefined()
  })
})

describe('managerShareError', () => {
  it.each([1, 40, 100])('accepts a whole share of %s', (value) => {
    expect(managerShareError(value)).toBeUndefined()
  })

  it.each([undefined, 0, 101, 40.5])('refuses a share of %s', (value) => {
    expect(managerShareError(value)).toEqual(expect.any(String))
  })
})
