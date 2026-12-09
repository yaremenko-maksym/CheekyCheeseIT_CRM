import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'

import { PartnerAccountsController } from './partner-accounts.controller'
import type { PartnerAccountsService } from './partner-accounts.service'

/** Manager-role plan PR 9a: the controller hands the session user and the id to the service. */
describe('PartnerAccountsController', () => {
  const user = { id: 'u-admin', role: 'ADMIN' } as SessionUser
  const build = () => {
    const svc = {
      list: vi.fn().mockResolvedValue({ managers: ['m'] }),
      getOne: vi.fn().mockResolvedValue({ userId: 'u-1' }),
    }
    return { svc, ctl: new PartnerAccountsController(svc as unknown as PartnerAccountsService) }
  }

  it('list returns the service list for the session user', async () => {
    const { svc, ctl } = build()
    await expect(ctl.list(user)).resolves.toEqual({ managers: ['m'] })
    expect(svc.list).toHaveBeenCalledWith(user)
  })

  it('getOne passes the session user first and the target id second', async () => {
    const { svc, ctl } = build()
    await expect(ctl.getOne('u-1', user)).resolves.toEqual({ userId: 'u-1' })
    expect(svc.getOne).toHaveBeenCalledWith(user, 'u-1')
  })
})
