import { describe, expect, it } from 'vitest'
import { createUserSchema, userProfileSchema } from './users'

// Owner 2026-12-09: a MANAGER has no salary; he has a share of net profit, set at creation.
const managerBase = {
  email: 'manager@example.com',
  displayName: 'Тестовий Менеджер',
  role: 'MANAGER' as const,
  legalFullName: 'Менеджер Тестовий Іванович',
  paymentMethod: 'BANK_UAH_FOP' as const,
  bankUahRecipient: 'Менеджер Тестовий',
  bankUahIban: 'UA123456789012345678901234567',
  bankUahRnokpp: '1234567890',
}

const codesAt = (input: unknown, path: string): string[] => {
  const result = createUserSchema.safeParse(input)
  return result.success
    ? []
    : result.error.issues.filter((i) => i.path.join('.') === path).map((i) => i.code)
}

const issuesAt = (input: unknown, path: string): string[] => {
  const result = createUserSchema.safeParse(input)
  return result.success
    ? []
    : result.error.issues.filter((i) => i.path.join('.') === path).map((i) => i.message)
}

describe('createUserSchema — managerSharePercent', () => {
  it('accepts a MANAGER with a share from 1 to 100', () => {
    for (const managerSharePercent of [1, 40, 100]) {
      const result = createUserSchema.safeParse({ ...managerBase, managerSharePercent })
      expect(result.success).toBe(true)
      expect(result.data?.managerSharePercent).toBe(managerSharePercent)
    }
  })

  it('refuses a MANAGER without a share', () => {
    expect(issuesAt(managerBase, 'managerSharePercent')).toEqual(['zod.MANAGER_SHARE_REQUIRED'])
  })

  it.each([0, 101, 40.5])('refuses a MANAGER share of %s', (managerSharePercent) => {
    expect(issuesAt({ ...managerBase, managerSharePercent }, 'managerSharePercent')).toEqual([
      'zod.SHARE_PERCENT_RANGE_1_100',
    ])
  })

  it('refuses the share for any role other than MANAGER', () => {
    const junior = {
      ...managerBase,
      role: 'JUNIOR' as const,
      monthlySalary: 1000,
      managerSharePercent: 40,
    }
    expect(issuesAt(junior, 'managerSharePercent')).toEqual(['zod.MANAGER_SHARE_MANAGER_ONLY'])
  })

  it('refuses a monthly salary on a MANAGER, and accepts a null one', () => {
    expect(
      issuesAt({ ...managerBase, managerSharePercent: 40, monthlySalary: 1000 }, 'monthlySalary'),
    ).toEqual(['zod.MANAGER_NO_SALARY'])
    expect(
      createUserSchema.safeParse({ ...managerBase, managerSharePercent: 40, monthlySalary: null })
        .success,
    ).toBe(true)
  })

  it('raises every share and salary refusal as a custom issue', () => {
    const junior = { ...managerBase, role: 'JUNIOR' as const, monthlySalary: 1000 }
    expect(codesAt({ ...junior, managerSharePercent: 40 }, 'managerSharePercent')).toEqual([
      'custom',
    ])
    expect(codesAt(managerBase, 'managerSharePercent')).toEqual(['custom'])
    expect(
      codesAt({ ...managerBase, managerSharePercent: 40, monthlySalary: 1000 }, 'monthlySalary'),
    ).toEqual(['custom'])
  })
})

describe('createUserSchema — legal name for a non-MANAGER contract role', () => {
  it('refuses a legal name made only of spaces (long enough before trim)', () => {
    const senior = {
      ...managerBase,
      role: 'SENIOR' as const,
      monthlySalary: 1000,
      legalFullName: '       ',
    }
    expect(issuesAt(senior, 'legalFullName')).toEqual(['zod.LEGAL_FULL_NAME_REQUIRED_FOR_CONTRACT'])
  })

  it('accepts a MANAGER without a legal name', () => {
    const { legalFullName: _omit, ...noLegal } = managerBase
    expect(createUserSchema.safeParse({ ...noLegal, managerSharePercent: 40 }).success).toBe(true)
  })
})

describe('userProfileSchema — managerSharePercent bounds', () => {
  const shareOk = (managerSharePercent: number): boolean =>
    userProfileSchema.shape.managerSharePercent.safeParse(managerSharePercent).success

  it('accepts 0 and 100, refuses -1 and 101', () => {
    expect(shareOk(0)).toBe(true)
    expect(shareOk(100)).toBe(true)
    expect(shareOk(-1)).toBe(false)
    expect(shareOk(101)).toBe(false)
  })
})
