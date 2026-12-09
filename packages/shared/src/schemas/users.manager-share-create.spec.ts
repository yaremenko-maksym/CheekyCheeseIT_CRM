import { describe, expect, it } from 'vitest'
import { createUserSchema } from './users'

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
})
