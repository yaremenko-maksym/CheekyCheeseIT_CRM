/**
 * Manager share slider (task-manager-share-slider, AC 3): the `managerShare` field flag lets the
 * profile view carry a MANAGER's stored share of net profit. Only ADMIN viewing a MANAGER gets it;
 * every other viewer, target and the MANAGER himself never do.
 */
import { describe, expect, it } from 'vitest'
import { UsersAccessService } from './users-access.service'
import type { User } from '../database/schema'

const user = (id: string, role: string) => ({ id, role }) as unknown as User

const service = new UsersAccessService({ db: {} } as never)
const admin = user('admin-1', 'ADMIN')

describe('UsersAccessService.getViewPermissions — managerShare field', () => {
  it('ADMIN viewing a MANAGER sees the manager share', async () => {
    const p = await service.getViewPermissions(admin, user('target-1', 'MANAGER'))
    expect(p.fields.managerShare).toBe(true)
  })

  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'ADMIN'])(
    'ADMIN viewing a %s does not see a manager share',
    async (role) => {
      const p = await service.getViewPermissions(admin, user('target-1', role))
      expect(p.fields.managerShare).not.toBe(true)
    },
  )

  it('a MANAGER viewing himself does not see his share', async () => {
    const self = user('self-1', 'MANAGER')
    const p = await service.getViewPermissions(self, self)
    expect(p.fields.managerShare).not.toBe(true)
  })
})
