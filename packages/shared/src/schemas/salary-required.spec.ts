import { describe, expect, it } from 'vitest'
import { hasMonthlySalary, isMonthlySalaryMissing, SALARY_REQUIRED_ROLES } from './salary-required'
import { createUserSchema, managerCreateUserSchema } from './users'

describe('hasMonthlySalary', () => {
  it('is true only for a finite amount above zero (number or numeric string)', () => {
    expect(hasMonthlySalary(1500)).toBe(true)
    expect(hasMonthlySalary('0.01')).toBe(true)
    expect(hasMonthlySalary('1500.00')).toBe(true)
  })

  it('is false for null, undefined, empty, zero, negative and non-numeric values', () => {
    for (const v of [null, undefined, '', '  ', 0, '0', '0.00', -5, 'abc', Number.NaN]) {
      expect(hasMonthlySalary(v)).toBe(false)
    }
  })
})

describe('isMonthlySalaryMissing', () => {
  it('covers exactly JUNIOR and HR', () => {
    expect([...SALARY_REQUIRED_ROLES]).toEqual(['JUNIOR', 'HR'])
  })

  it('on create (no stored row): JUNIOR / HR without a salary is missing', () => {
    expect(isMonthlySalaryMissing('JUNIOR', null)).toBe(true)
    expect(isMonthlySalaryMissing('HR', 0)).toBe(true)
    expect(isMonthlySalaryMissing('JUNIOR', 1000)).toBe(false)
    expect(isMonthlySalaryMissing('HR', '700')).toBe(false)
  })

  it('never applies to other roles', () => {
    for (const role of ['ADMIN', 'SENIOR', 'DROP', 'MANAGER', 'ACCOUNTANT']) {
      expect(isMonthlySalaryMissing(role, null)).toBe(false)
      expect(isMonthlySalaryMissing(role, null, { role: 'JUNIOR', monthlySalary: '900' })).toBe(
        false,
      )
    }
  })

  it('a role change to JUNIOR / HR needs a salary', () => {
    expect(isMonthlySalaryMissing('JUNIOR', null, { role: 'SENIOR', monthlySalary: null })).toBe(
      true,
    )
    expect(isMonthlySalaryMissing('HR', null, { role: 'JUNIOR', monthlySalary: null })).toBe(true)
    expect(isMonthlySalaryMissing('HR', '800', { role: 'SENIOR', monthlySalary: '800' })).toBe(
      false,
    )
  })

  it('clearing or zeroing a stored salary of a JUNIOR / HR is missing', () => {
    expect(isMonthlySalaryMissing('JUNIOR', null, { role: 'JUNIOR', monthlySalary: '900' })).toBe(
      true,
    )
    expect(isMonthlySalaryMissing('HR', 0, { role: 'HR', monthlySalary: '900.00' })).toBe(true)
  })

  it('a legacy JUNIOR / HR with no stored salary that keeps role and has no salary is NOT missing', () => {
    expect(isMonthlySalaryMissing('JUNIOR', null, { role: 'JUNIOR', monthlySalary: null })).toBe(
      false,
    )
    expect(isMonthlySalaryMissing('HR', 0, { role: 'HR', monthlySalary: '0.00' })).toBe(false)
    expect(isMonthlySalaryMissing('HR', '0', { role: 'HR', monthlySalary: '0.00' })).toBe(false)
  })

  it('QA-L-2: a legacy JUNIOR / HR whose missing salary is CHANGED to another missing value is missing', () => {
    // NULL -> 0 writes a value: the write touches the salary, so the rule applies.
    expect(isMonthlySalaryMissing('JUNIOR', 0, { role: 'JUNIOR', monthlySalary: null })).toBe(true)
    expect(isMonthlySalaryMissing('HR', '0', { role: 'HR', monthlySalary: undefined })).toBe(true)
    // 0.00 -> NULL clears it.
    expect(isMonthlySalaryMissing('HR', null, { role: 'HR', monthlySalary: '0.00' })).toBe(true)
    // A non-numeric value is not the stored NULL either.
    expect(isMonthlySalaryMissing('JUNIOR', NaN, { role: 'JUNIOR', monthlySalary: null })).toBe(
      true,
    )
  })
})

const ADMIN_CREATE_BASE = {
  email: 'new.junior@example.com',
  displayName: 'New Junior',
  legalFullName: 'Іваненко Іван Іванович',
  paymentMethod: 'BANK_UAH_FOP',
  bankUahRecipient: 'Іваненко Іван',
  bankUahIban: 'UA213223130000026007233566001',
  bankUahRnokpp: '1234567890',
} as const

function salaryIssues(result: { success: boolean; error?: { issues: unknown[] } }) {
  return (result.error?.issues ?? []).filter(
    (i) => (i as { message: string }).message === 'zod.MONTHLY_SALARY_REQUIRED',
  ) as { path: unknown[]; code: string }[]
}

describe('createUserSchema — monthly salary required for JUNIOR / HR', () => {
  it.each(['JUNIOR', 'HR'] as const)('refuses %s without a salary on monthlySalary', (role) => {
    const r = createUserSchema.safeParse({ ...ADMIN_CREATE_BASE, role })
    expect(r.success).toBe(false)
    const issues = salaryIssues(r)
    expect(issues).toHaveLength(1)
    expect(issues[0]?.path).toEqual(['monthlySalary'])
    expect(issues[0]?.code).toBe('custom')
  })

  it.each(['JUNIOR', 'HR'] as const)('refuses %s with a zero salary', (role) => {
    const r = createUserSchema.safeParse({ ...ADMIN_CREATE_BASE, role, monthlySalary: 0 })
    expect(salaryIssues(r)).toHaveLength(1)
  })

  it.each(['JUNIOR', 'HR'] as const)('accepts %s with a salary', (role) => {
    const r = createUserSchema.safeParse({ ...ADMIN_CREATE_BASE, role, monthlySalary: 1200 })
    expect(r.success).toBe(true)
  })

  it('does not require a salary for an ACCOUNTANT', () => {
    const r = createUserSchema.safeParse({ ...ADMIN_CREATE_BASE, role: 'ACCOUNTANT' })
    expect(salaryIssues(r)).toHaveLength(0)
  })
})

describe('managerCreateUserSchema — monthly salary required for JUNIOR / HR', () => {
  const MANAGER_BASE = {
    email: 'new.hr@example.com',
    displayName: 'New HR',
    legalFullName: 'Петренко Петро Петрович',
  }

  it.each(['JUNIOR', 'HR'] as const)('refuses %s without a salary', (role) => {
    const r = managerCreateUserSchema.safeParse({ ...MANAGER_BASE, role })
    expect(r.success).toBe(false)
    expect(salaryIssues(r)[0]?.path).toEqual(['monthlySalary'])
  })

  it.each(['JUNIOR', 'HR'] as const)('accepts %s with a salary', (role) => {
    expect(
      managerCreateUserSchema.safeParse({ ...MANAGER_BASE, role, monthlySalary: 900 }).success,
    ).toBe(true)
  })

  it('does not require a salary for a SENIOR', () => {
    const r = managerCreateUserSchema.safeParse({ ...MANAGER_BASE, role: 'SENIOR' })
    expect(salaryIssues(r)).toHaveLength(0)
  })
})
