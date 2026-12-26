/**
 * PR #1640 fix round 3 (SR3 LOW-1 / LOW-2): `createExpense` lower-cases `managerId` and
 * `payerAdminId` once on entry. Zod `.uuid()` admits upper case, while the session id and every
 * stored id are the lower-case uuid. Unlike `transaction-entry.manager-cash.unit.spec.ts`, the
 * attribution here is the REAL `resolveExpenseAttribution`, so its returned `managerId` reaches
 * the cash policy (`canWriteBatchCash`) unmocked.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { TransactionEntryService } from './transaction-entry.service'

const ADMIN: SessionUser = {
  id: '6f1c2a3b-4d5e-4f60-8a71-b2c3d4e5f601',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
  locale: 'uk',
}
const MANAGER: SessionUser = {
  ...ADMIN,
  id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
  role: 'MANAGER',
}
const expense = {
  idempotencyKey: 'k-1',
  amount: 50,
  currency: 'USD',
  category: 'Hosting',
  receiptExternalUrl: 'https://drive.google.com/file/x',
}

function make(stored?: unknown) {
  const inserted: Record<string, unknown>[] = []
  const usersFindFirst = vi.fn(async () => ({
    role: 'MANAGER',
    archivedAt: null,
    managerSharePercent: 40,
  }))
  const dbtx = {
    insert: () => ({
      values: (row: Record<string, unknown>) => {
        inserted.push(row)
        return { returning: async () => [{ id: 'tx-1', ...row }] }
      },
    }),
    query: { users: { findFirst: usersFindFirst } },
  }
  const db = {
    db: {
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx)),
      query: { transactions: { findFirst: vi.fn(async () => stored) } },
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new TransactionEntryService(db as never, lifecycle as never)
  return { svc, inserted, usersFindFirst }
}

describe('TransactionEntryService.createExpense — upper-case uuid inputs (fix round 3)', () => {
  it('SR3 LOW-1: a MANAGER naming himself in upper case books his settlement through the real attribution', async () => {
    const h = make()
    await expect(
      h.svc.createExpense(
        {
          ...expense,
          expenseScope: 'MANAGER_SETTLEMENT',
          managerId: MANAGER.id.toUpperCase(),
        },
        MANAGER,
      ),
    ).resolves.toEqual({ id: 'tx-1' })
    expect(h.usersFindFirst).toHaveBeenCalledTimes(1)
    expect(h.inserted).toHaveLength(1)
    expect(h.inserted[0]).toMatchObject({
      expenseScope: 'MANAGER_SETTLEMENT',
      managerId: MANAGER.id,
      senderId: MANAGER.id,
      managerSharePercent: 40,
    })
  })

  it('SR3 LOW-2: an ADMIN retry with his own id in upper case as payer replays, not 409', async () => {
    const h = make({
      id: 'tx-old',
      createdBy: ADMIN.id,
      deletedAt: null,
      amount: '50.000000',
      currency: 'USD',
      senderId: ADMIN.id,
      receiverLabel: 'Hosting',
      fundingSource: null,
      expenseCategory: 'OTHER',
      expenseScope: 'GENERAL',
      projectId: null,
      managerId: null,
      notes: null,
      receiptDocumentId: null,
      receiptExternalUrl: expense.receiptExternalUrl,
    })
    await expect(
      h.svc.createExpense({ ...expense, payerAdminId: ADMIN.id.toUpperCase() }, ADMIN),
    ).resolves.toEqual({ id: 'tx-old' })
    expect(h.inserted).toHaveLength(0)
  })
})
