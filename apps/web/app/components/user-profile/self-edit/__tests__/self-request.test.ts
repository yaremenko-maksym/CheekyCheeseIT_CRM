import { expect, it } from 'vitest'
import type { UserProfileDto } from '@crm/shared'
import { buildUserDialogDefaults } from '@/components/users/user-dialog/form-defaults'
import { selfRequest } from '../self-request'

it.each([
  ['JUNIOR', 'techStack'],
  ['SENIOR', 'technicalRoles'],
])('%s without a stored %s and an empty field: nothing to send', (role, field) => {
  const user = { role, displayName: 'Ірина Лис', [field]: null } as unknown as UserProfileDto
  const value = buildUserDialogDefaults(user, { hrOnly: false })
  expect(selfRequest('work', value, user)).toEqual({ issues: {}, request: null })
})
