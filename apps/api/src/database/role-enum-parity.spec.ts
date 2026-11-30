/**
 * The Postgres `role` enum and the Zod `roleSchema` list the same values in the same order
 * (manager-role plan PR 1d): ACCOUNTANT is gone from both, and a new role must land in both.
 * PR 2 adds MANAGER last, matching `ALTER TYPE role ADD VALUE 'MANAGER'` (appended after DROP).
 */
import { describe, expect, it } from 'vitest'
import { roleSchema } from '@crm/shared'
import { roleEnum } from './schema/enums'

describe('roleEnum <-> roleSchema parity', () => {
  it('the DB enum equals the Zod role list', () => {
    expect(roleEnum.enumValues).toEqual(roleSchema.options)
  })

  it('ACCOUNTANT is retired and MANAGER is the last label of the DB enum', () => {
    expect(roleEnum.enumValues).toEqual(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'])
  })
})
