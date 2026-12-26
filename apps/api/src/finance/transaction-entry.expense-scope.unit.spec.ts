/**
 * Manager-role plan PR 5c, AC 4: `TransactionEntryService.createExpense` hands only the scope
 * fields to `resolveExpenseAttribution` on the insert's own transaction and writes what it
 * returns; a refusal writes nothing. Split out of `transaction-entry.service.spec.ts` (PR #1598
 * round 1, CR-L-3) to keep that file under 800 lines; the legacy and company-funded expense cases
 * and the lock order stay there.
 */
import { BadRequestException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { TransactionEntryService } from './transaction-entry.service'

const expenseAttributionMock = vi.hoisted(() => vi.fn())
vi.mock('./expense-attribution.util', () => ({
  resolveExpenseAttribution: expenseAttributionMock,
}))

const ADMIN: SessionUser = {
  id: 'admin-caller',
  role: 'ADMIN',
  displayName: 'Admin Caller',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
  locale: 'uk',
}
const base = {
  idempotencyKey: 'a0000000-0000-4000-8000-000000000001',
  amount: 50,
  currency: 'EUR',
  category: 'Hosting',
  receiptExternalUrl: 'https://x.io/r',
}

const MANAGER: SessionUser = { ...ADMIN, id: 'mgr-caller', role: 'MANAGER' }

function make(project?: { archivedAt: Date | null }) {
  const txInserted: Array<Record<string, unknown>> = []
  const projectLookup = vi.fn(async () => project)
  const dbtx = {
    query: { projects: { findFirst: projectLookup } },
    insert: () => ({
      values: (row: Record<string, unknown>) => ({
        returning: async () => {
          const withId = { id: 'new-tx-id', ...row }
          txInserted.push(withId)
          return [withId]
        },
      }),
    }),
  }
  const db = {
    db: {
      // Task 1.1: the create reads for a replay first; these cases have none.
      query: { transactions: { findFirst: vi.fn(async () => undefined) } },
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx)),
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new TransactionEntryService(db as never, lifecycle as never)
  return { svc, dbtx, txInserted, lifecycle, projectLookup }
}

beforeEach(() => {
  expenseAttributionMock.mockReset()
})

describe('TransactionEntryService.createExpense — expense scope (PR 5c)', () => {
  it('passes only the scope fields to the attribution and writes what it returns', async () => {
    const h = make()
    const attribution = {
      expenseScope: 'MANAGER_SETTLEMENT',
      projectId: null,
      managerId: 'mgr-1',
      managerSharePercent: 50,
      managerSharePercentSource: 'USER_DEFAULT',
    }
    expenseAttributionMock.mockResolvedValue(attribution)
    await h.svc.createExpense(
      {
        ...base,
        expenseCategory: 'TRANSFER_FEE',
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: 'mgr-1',
      },
      ADMIN,
    )
    expect(expenseAttributionMock).toHaveBeenCalledWith(h.dbtx, {
      expenseScope: 'MANAGER_SETTLEMENT',
      managerId: 'mgr-1',
    })
    expect(h.txInserted[0]).toMatchObject({ expenseCategory: 'TRANSFER_FEE', ...attribution })
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledWith(
      'new-tx-id',
      expect.objectContaining({ expenseCategory: 'TRANSFER_FEE', ...attribution }),
      ADMIN,
    )
  })

  it('passes a PROJECT scope with its project', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue({
      expenseScope: 'PROJECT',
      projectId: 'p-1',
      managerId: null,
      managerSharePercent: null,
      managerSharePercentSource: null,
    })
    await h.svc.createExpense({ ...base, expenseScope: 'PROJECT', projectId: 'p-1' }, ADMIN)
    expect(expenseAttributionMock).toHaveBeenCalledWith(h.dbtx, {
      expenseScope: 'PROJECT',
      projectId: 'p-1',
    })
  })

  it('a refused attribution writes nothing and fires no hook', async () => {
    const h = make()
    expenseAttributionMock.mockRejectedValue(new BadRequestException('no'))
    await expect(
      h.svc.createExpense({ ...base, expenseScope: 'PROJECT', projectId: 'p-1' }, ADMIN),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(h.txInserted).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('a MANAGER is refused for an archived project before the attribution is read', async () => {
    const h = make({ archivedAt: new Date() })
    await expect(
      h.svc.createExpense({ ...base, expenseScope: 'PROJECT', projectId: 'p-1' }, MANAGER),
    ).rejects.toMatchObject({ status: 403 })
    expect(h.projectLookup).toHaveBeenCalledTimes(1)
    expect(expenseAttributionMock).not.toHaveBeenCalled()
    expect(h.txInserted).toHaveLength(0)
  })

  it('an ADMIN is not asked about the project state', async () => {
    const h = make({ archivedAt: new Date() })
    expenseAttributionMock.mockResolvedValue({ managerId: null })
    await h.svc.createExpense({ ...base, expenseScope: 'PROJECT', projectId: 'p-1' }, ADMIN)
    expect(h.projectLookup).not.toHaveBeenCalled()
    expect(h.txInserted).toHaveLength(1)
  })
})
