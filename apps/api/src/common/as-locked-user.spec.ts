import { describe, expect, it } from 'vitest'
import { asLockedUser } from './as-locked-user'

const user = { id: 'u-1', role: 'ADMIN' as const, impersonatorId: 'op-1' }
const other = { id: 'op-1', role: 'ADMIN' as const, archivedAt: null }
const refusal = expect.objectContaining({
  status: 403,
  response: expect.objectContaining({ code: 'FORBIDDEN_INSUFFICIENT_ROLE' }),
})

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
    expect(() => asLockedUser(user, locked)).toThrow(refusal)
  })

  it.each([
    ['archived by now', [{ ...other, archivedAt: new Date() }]],
    ['no ADMIN by now', [{ ...other, role: 'HR' as const }]],
    ['with no row', []],
  ])('refuses the user of an operator %s', (_l, operator) => {
    const row = { id: 'u-1', role: 'ADMIN' as const, archivedAt: null }
    expect(() => asLockedUser(user, [...operator, row])).toThrow(refusal)
    expect(asLockedUser({ id: 'u-1', role: 'ADMIN' }, [...operator, row]).role).toBe('ADMIN')
  })

  it('finds both rows whatever the case of the ids', () => {
    const upper = { id: 'U-1', role: 'ADMIN' as const, impersonatorId: 'OP-1' }
    const row = { id: 'u-1', role: 'HR' as const, archivedAt: null }
    expect(asLockedUser(upper, [other, row])).toEqual({ ...upper, role: 'HR' })
  })
})
