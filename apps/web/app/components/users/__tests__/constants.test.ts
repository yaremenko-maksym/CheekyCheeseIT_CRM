import { describe, expect, it } from 'vitest'
import { ROLE_VARIANT } from '../constants'

describe('ROLE_VARIANT (users list badge)', () => {
  it('maps each role to its badge variant; MANAGER gets the outline placeholder (manager-role plan PR 2)', () => {
    expect(ROLE_VARIANT).toEqual({
      ADMIN: 'admin',
      SENIOR: 'senior',
      JUNIOR: 'junior',
      HR: 'hr',
      DROP: 'drop',
      MANAGER: 'outline',
    })
  })
})
