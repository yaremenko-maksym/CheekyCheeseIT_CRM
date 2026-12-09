/**
 * Manager-role plan PR 7b: the confirm-handover route hands the id and the caller to the facade,
 * which confirms through the entry service and then reads the row back for that caller. The
 * confirmation itself is `transaction-entry.handover.unit.spec.ts`; the route's RBAC and the
 * real-DB flow are `manager-cash-transfer.rbac.integration.spec.ts`.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { TransactionsController } from './transactions.controller'
import type { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const ID = 'handover-1'

describe('confirm-handover delegation (PR 7b)', () => {
  it('the controller passes the id and the caller to the service and returns its result', async () => {
    const confirmHandover = vi.fn().mockResolvedValue({ id: ID, status: 'PAID' })
    const ctrl = new TransactionsController({ confirmHandover } as unknown as TransactionsService)
    await expect(ctrl.confirmHandover(ID, ADMIN)).resolves.toEqual({ id: ID, status: 'PAID' })
    expect(confirmHandover).toHaveBeenCalledWith(ID, ADMIN)
  })

  it('the facade confirms through the entry service, then reads the row back', async () => {
    const svc = makeTransactionsService({ db: {} as never })
    const confirm = vi.fn().mockResolvedValue(undefined)
    ;(svc as unknown as { entry: { confirmHandover: typeof confirm } }).entry.confirmHandover =
      confirm
    const findOne = vi.spyOn(svc, 'findOne').mockResolvedValue({ id: ID } as never)
    await expect(svc.confirmHandover(ID, ADMIN)).resolves.toEqual({ id: ID })
    expect(confirm).toHaveBeenCalledWith(ID, ADMIN)
    expect(findOne).toHaveBeenCalledWith(ID, ADMIN)
    expect(confirm.mock.invocationCallOrder[0]).toBeLessThan(findOne.mock.invocationCallOrder[0]!)
  })
})
