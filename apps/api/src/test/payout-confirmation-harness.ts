/**
 * The recording Drizzle double of `payout-confirmation.service.spec.ts`, shared with the PR 7b
 * MANAGER spec (`payout-confirmation.manager.unit.spec.ts`). Every `update().set().where()` (with or
 * without `.returning()`) and `insert().values()` is captured, so a test asserts the written payloads
 * and the compiled WHERE (via `PgDialect`), not just that "something resolved".
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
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
  /** The column selection of `.returning(...)`; undefined when the update asked for nothing back. */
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
  /** The post-commit PAYOUT invoice trigger. */
  safeAutoCreateInvoice: Mock
  /** The `select` double behind the MANAGER archived-batch read (SR-H-1). */
  select: Mock
}

/**
 * One transaction of `confirmPayout`: records every update and insert, and keeps the PAYOUT row
 * stateful, so the row the shared settlement steps read back carries what was really stamped.
 *
 * `nextReturning` overrides what an `update().returning()` answers. By default the PAYOUT claim
 * returns its id, the request claim returns `CLAIMED_REQUEST`, and the targeted PAYOUT update
 * returns nothing, because the bulk update has already flipped the row (the normal path).
 */
export function confirmPayoutDbtx(
  payoutBefore: object | null | undefined,
  updates: UpdateCall[],
  inserts: InsertCall[],
  nextReturning: () => unknown[] | undefined = () => undefined,
  lockedRecipient: object | null = { role: 'ADMIN', archivedAt: null },
) {
  let payout: Record<string, unknown> = { ...payoutBefore }
  const defaultReturning = (table: unknown, keys: string): unknown[] => {
    const name = getTableName(table as Table)
    if (name === 'payout_requests') return [CLAIMED_REQUEST]
    // `validateTransaction` journals the row it locked, and a validate reads its link too.
    if (keys.startsWith('type,amount,currency')) {
      return [Object.fromEntries(keys.split(',').map((key) => [key, payout[key] ?? null]))]
    }
    if (name === 'transactions') return keys === 'id' ? [{ id: payout['id'] }] : []
    throw new Error(`unscripted update returning on ${name}`)
  }
  return {
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: (where: unknown) => {
          const call: UpdateCall = { table, set, where, returning: undefined }
          updates.push(call)
          if (getTableName(table as Table) === 'transactions') payout = { ...payout, ...set }
          return Object.assign(Promise.resolve(), {
            returning: async (returning: Record<string, unknown>) => {
              call.returning = returning
              return nextReturning() ?? defaultReturning(table, Object.keys(returning).join())
            },
          })
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: Record<string, unknown>) => {
        inserts.push({ table, values })
      },
    }),
    select: (fields: Record<string, unknown>) => ({
      from: () => ({
        // Awaited directly: the bundled incomes (none here; the drop-project steps have their own
        // double in `payout-settle.unit.spec.ts`). With `.limit(1)`: the stamped PAYOUT row.
        where: () =>
          Object.assign(Promise.resolve([]), {
            // `lockUserRowsFirst`: the recipient as the write transaction sees them.
            for: async () => (lockedRecipient ? [lockedRecipient] : []),
            limit: async () =>
              payoutBefore === null
                ? []
                : [Object.fromEntries(Object.keys(fields).map((key) => [key, payout[key]]))],
          }),
      }),
    }),
  }
}

export function makeHarness(opts: {
  /** Rows returned by successive `transactions.findFirst` calls. */
  txRows?: unknown[]
  user?: unknown
  /** Rows returned by successive `update().returning()` calls; then the `confirmPayoutDbtx` defaults. */
  updateReturns?: unknown[][]
  /** What another session committed on the row after the pre-read; null: it is gone. Default nothing. */
  committedMeanwhile?: object | null
  /** Batch rows of an archived project the scope read finds (MANAGER only); default none. */
  archivedBatchRows?: unknown[]
  /** The recipient under the lock of the write transaction; null: gone. Default a live ADMIN. */
  lockedRecipient?: object | null | undefined
}): Harness {
  const updates: UpdateCall[] = []
  const inserts: InsertCall[] = []
  const txQueue = [...(opts.txRows ?? [])]
  const updateQueue = [...(opts.updateReturns ?? [])]
  const txFindFirst = vi.fn(async () => txQueue.shift())
  const usersFindFirst = vi.fn(async () => opts.user)
  const payoutRequestsFindFirst = vi.fn(async (): Promise<unknown> => undefined)
  const transaction = vi.fn(
    async (cb: (tx: ReturnType<typeof confirmPayoutDbtx>) => Promise<unknown>) =>
      cb(
        confirmPayoutDbtx(
          opts.committedMeanwhile === null
            ? null
            : { ...(opts.txRows?.[0] as object), ...opts.committedMeanwhile },
          updates,
          inserts,
          () => updateQueue.shift(),
          opts.lockedRecipient,
        ),
      ),
  )
  const selectChain = {
    from: () => selectChain,
    innerJoin: () => selectChain,
    where: async () => opts.archivedBatchRows ?? [],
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
  const safeAutoCreateInvoice = vi.fn().mockResolvedValue(undefined)
  const lifecycle = {
    notifyTransactionStatusChanged: notify,
    safeAutoCreateInvoice,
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
    safeAutoCreateInvoice,
    select,
  }
}

/** What the request claim reads back (`CLAIMED_REQUEST_COLUMNS`). */
export const CLAIMED_REQUEST = {
  id: 'req-1',
  incomeAmount: '1000',
  payableAmount: '740',
  seniorId: 'senior-1',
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
