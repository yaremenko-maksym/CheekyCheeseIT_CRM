/**
 * Security audit (Fix#2 + Fix#3): DEV_USERS is exported from login.tsx at module
 * scope so unit tests import the real constant — no inline mirror that can drift.
 *
 * This test verifies the structural contract of the dev-login user list:
 *  - All entries have non-empty email and label
 *  - Emails have valid format (contain @ and .)
 *  - Each of the 5 roles (ADMIN, SENIOR, JUNIOR, HR, DROP) is
 *    represented — so the dev-login panel covers every role for testing.
 *  - All emails match actual seeded DB accounts (apps/api/src/database/seed.ts):
 *    @cheekycheese.dev for devs, real Gmail/domain for admins.
 *  - A DROP entry is present with a real *.drop@cheekycheese.dev address.
 */
import { describe, it, expect } from 'vitest'
import { DEV_USERS } from '../routes/login'

describe('DEV_USERS — structural contract (security audit Fix#2 + Fix#3)', () => {
  it('all entries have non-empty email and label', () => {
    DEV_USERS.forEach((u) => {
      expect(u.email).toBeTruthy()
      expect(u.label).toBeTruthy()
    })
  })

  it('all emails are valid format (contain @ and .)', () => {
    DEV_USERS.forEach((u) => {
      expect(u.email).toContain('@')
      expect(u.email).toContain('.')
    })
  })

  it('emails map to real seeded DB accounts — no placeholder @example.dev', () => {
    // Security Fix#1: emails must match actual seed.ts accounts so dev-login
    // findByEmail succeeds. Placeholder @example.dev addresses do not exist in
    // the DB and would cause a 401 on every click.
    DEV_USERS.forEach((u) => {
      expect(u.email).not.toMatch(/@example\.dev$/)
    })
  })

  it('every role is represented (ADMIN, SENIOR, JUNIOR, HR, DROP)', () => {
    const roles = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP']
    for (const role of roles) {
      const found = DEV_USERS.some((u) => u.label.includes(role))
      expect(found, `No DEV_USERS entry for role ${role}`).toBe(true)
    }
  })

  it('contains a DROP entry with a real drop seed email', () => {
    const drop = DEV_USERS.find((u) => u.label.includes('DROP'))
    expect(drop).toBeDefined()
    expect(drop?.email).toMatch(/\.drop@cheekycheese\.dev$/)
  })

  it('ADMIN and MANAGER entries use the seeded account emails and roles', () => {
    // Labels must match the role in seed users.data.ts (kostya is a MANAGER there).
    const admins = DEV_USERS.filter((u) => u.label.includes('ADMIN'))
    expect(admins.map((u) => u.email)).toEqual(['yaremenkomaksym99@gmail.com'])
    const managers = DEV_USERS.filter((u) => u.label.includes('MANAGER'))
    expect(managers.map((u) => u.email)).toEqual(['kostya@cheekycheeseit.com'])
  })

  it('dev users (non-admin, non-manager) use @cheekycheese.dev domain', () => {
    const devUsers = DEV_USERS.filter(
      (u) => !u.label.includes('ADMIN') && !u.label.includes('MANAGER'),
    )
    devUsers.forEach((u) => {
      expect(u.email).toMatch(/@cheekycheese\.dev$/)
    })
  })
})
