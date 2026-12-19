/**
 * The recording Drizzle double of `payout-confirmation.service.spec.ts`, shared with the PR 7b
 * MANAGER spec (`payout-confirmation.manager.unit.spec.ts`). Every `update().set().where()
 * .returning()` and `insert().values()` is captured, so a test asserts the written payloads and the
 * compiled WHERE (via `PgDialect`), not just that "something resolved".
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { vi, type Mock } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { PayoutConfirmationService } from '../finance/payout-confirmation.service'
import type { TransactionLifecycleService } from '../finance/transaction-lifecycle.service'

export function user(role: SessionUser['role'], id: string, extra: Partial<SessionUser> = {}) {
  return {
    id,
    role,
    displayName: id,
    email: `${id}@x.com`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
    ...extra,
  } as SessionUser
}

export function compiled(where: unknown) {
  return new PgDialect().sqlToQuery(where as SQL)
}

export interface UpdateCall {
  table: unknown
  set: Record<string, unknown>
  where: unknown
  returning: unknown
}
export interface InsertCall {
  table: unknown
  values: Record<string, unknown>
}

export interface Harness {
  svc: PayoutConfirmationService
  updates: UpdateCall[]
  inserts: InsertCall[]
  txFindFirst: Mock
  usersFindFirst: Mock
  /** The OD-HASH "a PAID request already carries this transfer" pre-check; default none. */
  payoutRequestsFindFirst: Mock
  transaction: Mock
  notify: Mock
  /** The `select` double behind the MANAGER archived-batch read (SR-H-1). */
  select: Mock
}

export function makeHarness(opts: {
  /** Rows returned by successive `transactions.findFirst` calls. */
  txRows?: unknown[]
  user?: unknown
  /** Rows returned by successive `update().returning()` calls; default one row. */
  updateReturns?: unknown[][]
  /** Archived projects the batch read finds (MANAGER only); default none. */
  archivedBatchProjects?: unknown[]
}): Harness {
  const updates: UpdateCall[] = []
  const inserts: InsertCall[] = []
  const txQueue = [...(opts.txRows ?? [])]
  const updateQueue = [...(opts.updateReturns ?? [])]
  const txFindFirst = vi.fn(async () => txQueue.shift())
  const usersFindFirst = vi.fn(async () => opts.user)
  const payoutRequestsFindFirst = vi.fn(async (): Promise<unknown> => undefined)
  const dbtx = {
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => ({
          returning: async (returning: unknown) => {
            updates.push({ table, set, where, returning })
            return updateQueue.length > 0 ? updateQueue.shift() : [{ id: 'updated' }]
          },
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: Record<string, unknown>) => {
        inserts.push({ table, values })
      },
    }),
  }
  const transaction = vi.fn(async (cb: (tx: typeof dbtx) => Promise<unknown>) => cb(dbtx))
  const selectChain = {
    from: () => selectChain,
    innerJoin: () => selectChain,
    where: () => ({ limit: async () => opts.archivedBatchProjects ?? [] }),
  }
  const select = vi.fn(() => selectChain)
  const db = {
    db: {
      query: {
        transactions: { findFirst: txFindFirst },
        users: { findFirst: usersFindFirst },
        payoutRequests: { findFirst: payoutRequestsFindFirst },
      },
      transaction,
      select,
    },
  } as unknown as DatabaseService
  const notify = vi.fn().mockResolvedValue(undefined)
  const lifecycle = {
    notifyTransactionStatusChanged: notify,
  } as unknown as TransactionLifecycleService
  const svc = new PayoutConfirmationService(db, lifecycle)
  return {
    svc,
    updates,
    inserts,
    txFindFirst,
    usersFindFirst,
    payoutRequestsFindFirst,
    transaction,
    notify,
    select,
  }
}

/** A PENDING_PAYMENT payout of a senior, with its batch snapshot (PR 7a). */
export function payoutRow(over: Record<string, unknown> = {}) {
  return {
    id: 'payout-1',
    type: 'PAYOUT',
    status: 'PENDING_PAYMENT',
    amount: '740',
    currency: 'USDT',
    senderId: 'senior-1',
    projectId: 'project-1',
    payoutRequestId: 'req-1',
    txDate: new Date('2026-10-10T00:00:00.000Z'),
    // The batch's latest income period, stamped on the PAYOUT at request time (AC 2).
    periodMonth: '2026-09',
    // PR 7a: the batch's manager snapshot, which PAYOUT_CONFIRMED copies.
    managerId: 'mgr-1',
    managerSharePercent: 20,
    managerSharePercentSource: 'PROJECT',
    createdAt: new Date('2026-10-09T12:00:00.000Z'),
    ...over,
  }
}
