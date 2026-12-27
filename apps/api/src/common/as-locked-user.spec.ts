import { ForbiddenException } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { asLockedUser } from './as-locked-user'

const user = { id: 'u-1', role: 'ADMIN' as const, impersonatorId: 'op-1' }
const other = { id: 'op-1', role: 'ADMIN' as const, archivedAt: null }

describe('asLockedUser', () => {
  it('takes the role of the locked row of the user, and nothing else', () => {
    const row = { id: 'u-1', role: 'HR' as const, archivedAt: null }
    expect(asLockedUser(user, [other, row])).toEqual({ ...user, role: 'HR' })
    expect(user.role).toBe('ADMIN')
  })

  it.each([
    ['archived by now', [other, { id: 'u-1', role: 'ADMIN' as const, archivedAt: new Date() }]],
    ['with no row', [other]],
  ])('refuses a user %s', (_l, locked) => {
    expect(() => asLockedUser(user, locked)).toThrow(ForbiddenException)
  })
})
