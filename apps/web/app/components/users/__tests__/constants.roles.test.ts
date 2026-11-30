import { describe, expect, it } from 'vitest'
import { roleSchema } from '@crm/shared'
import { CREATE_ALLOWED_ROLES, ROLES } from '../constants'

// manager-role plan PR 2: the web role lists carry MANAGER, and only the create list drops ADMIN
describe('users/constants role lists', () => {
  it('ROLES is the shared role enum, in order', () => {
    expect([...ROLES]).toEqual(roleSchema.options)
  })

  it('CREATE_ALLOWED_ROLES is every role but ADMIN; MANAGER can be created', () => {
    expect([...CREATE_ALLOWED_ROLES]).toEqual(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'])
  })
})
