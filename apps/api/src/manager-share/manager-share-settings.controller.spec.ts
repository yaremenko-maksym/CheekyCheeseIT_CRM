// Manager-role plan PR 5a: each route hands the caller, the id and the raw body to its service
// method and returns the service's answer. RBAC over HTTP is pinned by the rbac integration spec
// and the MANAGER roles sweep; this unit double is what lets the mutation gate see the delegation.
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { ManagerShareSettingsController } from './manager-share-settings.controller'
import type { ManagerShareSettingsService } from './manager-share-settings.service'
import type { TransactionManagerAttributionService } from './transaction-manager-attribution.service'

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const ID = 'c0000000-0000-4000-8000-000000000001'
const BODY = { managerSharePercent: 25 }

describe('ManagerShareSettingsController', () => {
  it.each(['setUserDefault', 'setTeamOverride', 'setProjectOverride'] as const)(
    '%s delegates to the service and returns its answer',
    async (method) => {
      const answer = { id: ID, managerSharePercent: 25 }
      const service = { [method]: vi.fn(async () => answer) }
      const controller = new ManagerShareSettingsController(
        service as unknown as ManagerShareSettingsService,
        {} as TransactionManagerAttributionService,
      )
      await expect(controller[method](ADMIN, ID, BODY)).resolves.toBe(answer)
      expect(service[method]).toHaveBeenCalledWith(ADMIN, ID, BODY)
    },
  )

  // Manager-role plan PR 5c.
  it('setTransactionAttribution delegates to the attribution service and returns its answer', async () => {
    const answer = {
      id: ID,
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    }
    const attribution = { setAttribution: vi.fn(async () => answer) }
    const controller = new ManagerShareSettingsController(
      {} as ManagerShareSettingsService,
      attribution as unknown as TransactionManagerAttributionService,
    )
    const body = { managerId: null, managerSharePercent: null }
    await expect(controller.setTransactionAttribution(ADMIN, ID, body)).resolves.toBe(answer)
    expect(attribution.setAttribution).toHaveBeenCalledWith(ADMIN, ID, body)
  })
})
