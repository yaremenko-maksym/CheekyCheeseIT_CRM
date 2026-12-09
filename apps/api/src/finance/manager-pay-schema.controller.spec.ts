/**
 * Owner decision 2026-12-08 (fix round 7, SO-1 + SO-2): the pay and settle routes parse a MANAGER's
 * body with the schema that lets him omit the receipt (his pay keeps one he did not bind; the
 * service decides and re-applies the mandatory rule otherwise). An ADMIN's body keeps the
 * mandatory-receipt schema. The controllers are built directly with a stub service.
 */
import { describe, expect, it, vi } from 'vitest'
import { ZodError } from 'zod'
import type { SessionUser } from '@crm/shared'
import { PendingSettlementController } from './pending-settlement.controller'
import type { PendingSettlementService } from './pending-settlement.service'
import { TransactionsController } from './transactions.controller'
import type { TransactionsService } from './transactions.service'

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as SessionUser
const MANAGER = { id: 'manager-1', role: 'MANAGER' } as SessionUser
const ROW = 'a0000000-0000-4000-8000-000000000001'

describe('pay / settle body schema by role (fix round 7)', () => {
  it('pay: a MANAGER body with no receipt reaches the service; an ADMIN one is a ZodError', () => {
    const paySalary = vi.fn().mockResolvedValue({ id: ROW })
    const ctrl = new TransactionsController({ paySalary } as unknown as TransactionsService)
    const body = { fundingSource: 'ADMIN_PERSONAL', currency: 'UAH' }
    void ctrl.paySalary(ROW, body, MANAGER)
    expect(paySalary).toHaveBeenCalledWith(ROW, body, MANAGER)
    expect(() => ctrl.paySalary(ROW, body, ADMIN)).toThrow(ZodError)
    expect(paySalary).toHaveBeenCalledTimes(1)
  })

  it('settle: a MANAGER body with no receipt reaches the service; an ADMIN one is a ZodError', () => {
    const settleByCompanySourceTransaction = vi.fn().mockResolvedValue({})
    const ctrl = new PendingSettlementController({
      settleByCompanySourceTransaction,
    } as unknown as PendingSettlementService)
    const body = { fundingSource: 'ADMIN_PERSONAL' }
    void ctrl.settleCompanyBySourceTransaction(ROW, body, MANAGER)
    expect(settleByCompanySourceTransaction).toHaveBeenCalledWith(ROW, MANAGER, body)
    expect(() => ctrl.settleCompanyBySourceTransaction(ROW, body, ADMIN)).toThrow(ZodError)
    expect(settleByCompanySourceTransaction).toHaveBeenCalledTimes(1)
  })
})
