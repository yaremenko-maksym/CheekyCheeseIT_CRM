/**
 * Manager-role plan PR 7b, fix round 2 (item 3) at the IncomeReceiptService seam: a MANAGER attaches
 * a receipt to a row he authored only while the row is still in his read scope. The answer is the
 * `findOne` read-back, so a row that left his scope (its project archived since) must be refused
 * before the write, never committed and then answered with 403. The real-DB proof is
 * `manager-cash-income.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { HttpException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { IncomeReceiptService } from './income-receipt.service'

const MANAGER = { id: 'manager-1', role: 'MANAGER' } as unknown as SessionUser
const ADMIN = { id: 'admin-1', role: 'ADMIN' } as unknown as SessionUser
const REACHED_WRITE = new Error('reached the write')

function make(scopeRows: unknown[], createdBy = MANAGER.id) {
  const row = {
    id: 'tx-1',
    type: 'ADMIN_INCOME',
    status: 'PAID',
    createdBy,
    currency: 'USD',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    deletedAt: null,
  }
  const select = vi.fn(() => ({
    from: () => ({ where: () => ({ limit: async () => scopeRows }) }),
  }))
  const transaction = vi.fn(async () => {
    throw REACHED_WRITE
  })
  const db = {
    db: { query: { transactions: { findFirst: vi.fn(async () => row) } }, select, transaction },
  }
  const onChainClaim = {
    resolveReceiptHashTransition: vi.fn(async () => ({
      txHashPatch: {},
      claimHash: null,
      staleClaim: false,
    })),
  }
  const svc = new IncomeReceiptService(db as never, {} as never, onChainClaim as never)
  return { svc, select, transaction }
}

async function outcome(promise: Promise<unknown>) {
  try {
    await promise
    return 'resolved'
  } catch (error) {
    if (error === REACHED_WRITE) return 'write'
    if (!(error instanceof HttpException)) throw error
    return (error.getResponse() as { code?: unknown }).code
  }
}

const URL = { receiptExternalUrl: 'https://example.com/receipt' }

describe('attachOrReplaceReceipt — MANAGER (PR 7b, item 3)', () => {
  it('reaches the write on his own row inside his read scope', async () => {
    const h = make([{ id: 'tx-1' }])
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe('write')
    expect(h.select).toHaveBeenCalledTimes(1)
  })

  it('refuses his own row once it left his read scope, before any write', async () => {
    const h = make([])
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(
      'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
    )
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it("keeps the author rule first: another author's row is ATTACH_FORBIDDEN", async () => {
    const h = make([{ id: 'tx-1' }], 'someone-else')
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, MANAGER))).toBe(
      'FINANCE_RECEIPT_ATTACH_FORBIDDEN',
    )
  })

  it('leaves ADMIN unchanged: no scope read', async () => {
    const h = make([], 'someone-else')
    expect(await outcome(h.svc.attachOrReplaceReceipt('tx-1', URL, ADMIN))).toBe('write')
    expect(h.select).not.toHaveBeenCalled()
  })
})
