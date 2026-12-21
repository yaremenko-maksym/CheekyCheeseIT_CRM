import { describe, expect, it } from 'vitest'

import {
  MANAGER_SALARY_RECEIVER_ROLES,
  salaryRecipientSchema,
  salaryRecipientsResponseSchema,
} from './salary-recipients'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'

describe('salaryRecipientSchema', () => {
  it('the roles a MANAGER may record a salary for are JUNIOR and HR', () => {
    expect([...MANAGER_SALARY_RECEIVER_ROLES]).toEqual(['JUNIOR', 'HR'])
  })

  it('strips an extra key, so no contact and no salary amount passes through', () => {
    const parsed = salaryRecipientSchema.parse({
      id: U1,
      displayName: 'Junior One',
      role: 'JUNIOR',
      email: 'a@b.c',
      monthlySalary: '1000',
    })
    expect(parsed).toStrictEqual({ id: U1, displayName: 'Junior One', role: 'JUNIOR' })
  })

  it('refuses a non-uuid id and a missing displayName', () => {
    expect(salaryRecipientSchema.safeParse({ id: 'x', displayName: 'A', role: 'HR' }).success).toBe(
      false,
    )
    expect(salaryRecipientSchema.safeParse({ id: U1, role: 'HR' }).success).toBe(false)
  })

  it.each(['ADMIN', 'MANAGER', 'SENIOR', 'DROP', 'ACCOUNTANT'])('refuses the role %s', (role) => {
    expect(salaryRecipientSchema.safeParse({ id: U1, displayName: 'A', role }).success).toBe(false)
  })
})

describe('salaryRecipientsResponseSchema', () => {
  it('parses an array and refuses one invalid element', () => {
    const rows = [
      { id: U1, displayName: 'HR One', role: 'HR' },
      { id: U2, displayName: 'Junior Two', role: 'JUNIOR' },
    ]
    expect(salaryRecipientsResponseSchema.parse(rows)).toEqual(rows)
    expect(salaryRecipientsResponseSchema.safeParse([{ id: U1 }]).success).toBe(false)
  })
})
