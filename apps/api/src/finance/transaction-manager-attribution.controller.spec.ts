// Manager-role plan PR 5c: the route hands the caller, the id and the raw body to the service and
// returns its answer. RBAC over HTTP is pinned by the PR 5c rbac integration spec; this unit
// double is what lets the mutation gate see the delegation.
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { TransactionManagerAttributionController } from './transaction-manager-attribution.controller'
import type { TransactionManagerAttributionService } from './transaction-manager-attribution.service'

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const ID = 'c0000000-0000-4000-8000-000000000001'

describe('TransactionManagerAttributionController', () => {
  it('setTransactionAttribution delegates to the attribution service and returns its answer', async () => {
    const answer = {
      id: ID,
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    }
    const attribution = { setAttribution: vi.fn(async () => answer) }
    const controller = new TransactionManagerAttributionController(
      attribution as unknown as TransactionManagerAttributionService,
    )
    const body = { managerId: null, managerSharePercent: null }
    await expect(controller.setTransactionAttribution(ADMIN, ID, body)).resolves.toBe(answer)
    expect(attribution.setAttribution).toHaveBeenCalledWith(ADMIN, ID, body)
  })
})
