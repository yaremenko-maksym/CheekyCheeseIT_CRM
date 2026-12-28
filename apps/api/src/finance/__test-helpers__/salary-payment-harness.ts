/**
 * Shared harness of the `salary-payment.service.spec.ts` family: SalaryPaymentService over doubles
 * for db, salary collaborator, lifecycle and the on-chain claim.
 *
 * The module mocks stay in each spec (`vi.mock` / `vi.hoisted` are hoisted per spec file) and are
 * handed to `installSalaryPaymentHooks`, which resets them before every test.
 */
import { Logger } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { notifications, transactionAuditLog } from '../../database/schema'
import { SalaryPaymentService } from '../salary-payment.service'

export const dialect = new PgDialect()
/** Renders a drizzle `where` to its bound parameters (independent of the code under test). */
export function paramsOf(where: unknown): unknown[] {
  return dialect.sqlToQuery(where as never).params
}

export const ADMIN = {
  id: 'admin-caller',
  role: 'ADMIN',
  displayName: 'Admin Caller',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
} as SessionUser // cast: the fixture carries no `locale`
export const IMPERSONATED: SessionUser = { ...ADMIN, id: 'target', impersonatorId: 'real-admin' }
export const SENIOR: SessionUser = { ...ADMIN, id: 'sen', role: 'SENIOR' }

export const TX_DATE = new Date('2026-10-01T10:00:00.000Z')
export const SALARY_ID = 'salary-1'
export const HASH = '0x' + 'ab'.repeat(32)
export const EXPLORER_URL = `https://etherscan.io/tx/${HASH}`
const NOT_ARCHIVED = { archivedFilter: true }

export function pendingSalary(over: Record<string, unknown> = {}) {
  return {
    id: SALARY_ID,
    type: 'SALARY',
    status: 'PENDING',
    amount: '100.000000',
    currency: 'USD',
    receiverId: 'emp-1',
    notes: 'row-notes',
    txDate: new Date('2026-09-30T00:00:00.000Z'),
    createdAt: new Date('2026-09-30T00:00:00.000Z'),
    deletedAt: null,
    ...over,
  }
}

export interface Harness {
  svc: SalaryPaymentService
  setCalls: Array<Record<string, unknown>>
  updateWheres: unknown[]
  auditRows: Array<Record<string, unknown>>
  deletes: Array<{ table: unknown; where: unknown }>
  inserts: Array<{ table: unknown; row: Record<string, unknown> }>
  txFindFirst: ReturnType<typeof vi.fn>
  usersFindFirst: ReturnType<typeof vi.fn>
  transaction: ReturnType<typeof vi.fn>
  /** The locks a pay by an ADMIN takes on the payer, and how many writes went before each. */
  payerLocks: Array<{ strength: string; params: unknown[]; writesBefore: number }>
  freshSelectWheres: unknown[]
  selectArgs: unknown[]
  returningArgs: unknown[]
  salary: {
    assertSalaryReceiverNotArchived: ReturnType<typeof vi.fn>
    salaryReceiverNotArchivedFilter: ReturnType<typeof vi.fn>
    resolveHrSalaryReceivers: ReturnType<typeof vi.fn>
    resolveJuniorSalaryPopulation: ReturnType<typeof vi.fn>
    resolveSalaryMonthGap: ReturnType<typeof vi.fn>
    movedSalaryReceiverIds: ReturnType<typeof vi.fn>
  }
  lifecycle: {
    safeAutoCreateInvoice: ReturnType<typeof vi.fn>
    afterTransactionCreated: ReturnType<typeof vi.fn>
    notifyTransactionAdded: ReturnType<typeof vi.fn>
  }
  /** The condition of the search for salaries whose receiver was not notified. */
  sweepWheres: unknown[]
  dbtx: unknown
  /** What the month claim passes to onConflictDoNothing and to returning. */
  claimArgs: Array<{ conflict: unknown; returning: unknown }>
  automaticFindFirst: ReturnType<typeof vi.fn>
  onChainClaim: Record<
    'consumedRefusal' | 'recordReclaimAfterRelease' | 'logReclaimAfterRelease',
    ReturnType<typeof vi.fn>
  >
}

/** What the shared refusal helper answers; which code it picks is its own spec's subject. */
export const REFUSAL = new Error('consumed refusal')

export function make(
  opts: {
    tx?: Record<string, unknown> | undefined | null
    payer?: Record<string, unknown> | undefined
    admin?: Record<string, unknown> | undefined
    /** The payer as the transaction reads him under lock. Default: an active ADMIN. */
    lockedPayer?: { role: string; archivedAt: Date | null }
    /** rows returned by the flip UPDATE ... RETURNING */
    flipRows?: Array<{ id: string }>
    /** status seen by the in-lock re-read (company path) */
    freshStatus?: string | null
    /**
     * Row seen by the post-claim re-read that names WHY the flip matched zero
     * rows (CR-M-1). `null` = the row is gone. Default: still PENDING, i.e. a
     * snapshot predicate is what rejected the write.
     */
    postClaimRow?: { status: string; deletedAt: Date | null } | null
    /** The receipt document was deleted before the write transaction. */
    receiptDeleted?: boolean
    auditError?: Error
    /** claim INSERT results, one per createAutomaticSalary call */
    claims?: Array<Array<{ id: string }>>
    existingAutomatic?: Array<Record<string, unknown> | undefined>
    insertedSalaryIds?: Array<string | undefined>
    hr?: Array<Record<string, unknown>>
    junior?: Array<Record<string, unknown>>
    /** receivers whose automatic salary an ADMIN moved to another month */
    moved?: string[]
    /** cron salaries of the month whose receiver has no notification */
    unnotified?: Array<{ id: string }>
  } = {},
): Harness {
  const setCalls: Array<Record<string, unknown>> = []
  const updateWheres: unknown[] = []
  const auditRows: Array<Record<string, unknown>> = []
  const inserts: Array<{ table: unknown; row: Record<string, unknown> }> = []
  const deletes: Array<{ table: unknown; where: unknown }> = []
  const payerLocks: Harness['payerLocks'] = []
  const freshSelectWheres: unknown[] = []
  const sweepWheres: unknown[] = []
  const selectArgs: unknown[] = []
  const returningArgs: unknown[] = []
  const claimArgs: Harness['claimArgs'] = []
  const claimQueue = [...(opts.claims ?? [])]
  const existingQueue = [...(opts.existingAutomatic ?? [])]
  const insertedQueue = [...(opts.insertedSalaryIds ?? [])]
  const flipRows = opts.flipRows ?? [{ id: SALARY_ID }]

  const updateChain = () => ({
    set: (v: Record<string, unknown>) => {
      setCalls.push(v)
      return {
        where: (w: unknown) => {
          updateWheres.push(w)
          return {
            returning: async (arg: unknown) => {
              returningArgs.push(arg)
              return flipRows
            },
          }
        },
      }
    },
  })

  // The post-claim re-read (CR-M-1) is the only one that projects `deletedAt`,
  // which is what tells the two reads apart here.
  const isPostClaimRead = (arg: unknown) =>
    typeof arg === 'object' && arg !== null && 'deletedAt' in arg
  const postClaimRows = () =>
    opts.postClaimRow === null ? [] : [opts.postClaimRow ?? { status: 'PENDING', deletedAt: null }]

  const automaticFindFirst = vi.fn(async (_arg?: unknown) => existingQueue.shift())
  const dbtx = {
    select: (arg: unknown) => {
      // The payer's own row, locked before anything else of the pay.
      if (typeof arg === 'object' && arg !== null && 'role' in arg) {
        return {
          from: () => ({
            where: (w: unknown) => ({
              for: async (strength: string) => {
                payerLocks.push({ strength, params: paramsOf(w), writesBefore: setCalls.length })
                return [opts.lockedPayer ?? { role: 'ADMIN', archivedAt: null }]
              },
            }),
          }),
        }
      }
      selectArgs.push(arg)
      return {
        from: () => ({
          where: (w: unknown) => {
            freshSelectWheres.push(w)
            const rows = isPostClaimRead(arg)
              ? postClaimRows()
              : opts.freshStatus === null
                ? []
                : [{ status: opts.freshStatus ?? 'PENDING' }]
            return Object.assign(Promise.resolve(rows), {
              for: async () => (opts.receiptDeleted ? [] : [{ id: 'doc' }]),
            })
          },
        }),
      }
    },
    update: updateChain,
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        if (table === transactionAuditLog) {
          if (opts.auditError) throw opts.auditError
          auditRows.push(row)
        }
        inserts.push({ table, row })
        const isClaim = 'initializedBy' in row
        return {
          onConflictDoNothing: (conflict: unknown) => ({
            returning: async (returning: unknown) => {
              if (!isClaim) return []
              claimArgs.push({ conflict, returning })
              return claimQueue.shift() ?? [{ id: 'claim' }]
            },
          }),
          returning: async (arg: unknown) => {
            returningArgs.push(arg)
            const id = insertedQueue.length ? insertedQueue.shift() : 'new-salary'
            return id === undefined ? [] : [{ id }]
          },
        }
      },
    }),
    query: { transactions: { findFirst: automaticFindFirst } },
    delete: (table: unknown) => ({
      where: async (where: unknown) => {
        deletes.push({ table, where })
      },
    }),
  }

  // A failed transaction rolls its journal rows back.
  const transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
    const before = auditRows.length
    try {
      return await cb(dbtx)
    } catch (err) {
      auditRows.length = before
      throw err
    }
  })
  const txFindFirst = vi.fn(async (_arg?: unknown) =>
    opts.tx === null ? undefined : (opts.tx ?? pendingSalary()),
  )
  const usersFindFirst = vi.fn(async (arg: { where: unknown }) => {
    const params = paramsOf(arg.where)
    if (params.includes('ADMIN') && !params.some((p) => typeof p === 'string' && p !== 'ADMIN')) {
      return opts.admin
    }
    return 'payer' in opts
      ? opts.payer
      : { id: ADMIN.id, role: 'ADMIN', displayName: 'Admin Caller' }
  })
  const dbInner = {
    transaction,
    update: updateChain,
    select: (arg: unknown) => {
      selectArgs.push(arg)
      return {
        from: (table: unknown) => ({
          where: (w: unknown) => {
            // The subquery of the sweep: its condition is rendered inside the outer one.
            if (table === notifications) return w
            if (Object.keys(arg as object).join() === 'id') {
              sweepWheres.push(w)
              return Promise.resolve(opts.unnotified ?? [])
            }
            freshSelectWheres.push(w)
            return Promise.resolve(postClaimRows())
          },
        }),
      }
    },
    insert: () => ({
      values: async (row: Record<string, unknown>) => {
        if (opts.auditError) throw opts.auditError
        auditRows.push(row)
      },
    }),
    query: {
      transactions: { findFirst: txFindFirst },
      users: { findFirst: usersFindFirst },
    },
  }
  const db = { db: dbInner }

  const salary = {
    assertSalaryReceiverNotArchived: vi.fn(async () => undefined),
    salaryReceiverNotArchivedFilter: vi.fn(() => NOT_ARCHIVED),
    resolveHrSalaryReceivers: vi.fn(async () => opts.hr ?? []),
    resolveJuniorSalaryPopulation: vi.fn(async () => ({
      receivers: opts.junior ?? [],
      withoutSalary: [],
    })),
    resolveSalaryMonthGap: vi.fn(async (month: string) => ({ month, gap: true })),
    movedSalaryReceiverIds: vi.fn(async () => new Set(opts.moved ?? [])),
  }
  const lifecycle = {
    safeAutoCreateInvoice: vi.fn(async () => undefined),
    afterTransactionCreated: vi.fn(async () => undefined),
    notifyTransactionAdded: vi.fn(async () => undefined),
  }
  const onChainClaim = {
    consumedRefusal: vi.fn(async () => REFUSAL),
    recordReclaimAfterRelease: vi.fn(async (_tx: unknown, record: unknown) => record),
    logReclaimAfterRelease: vi.fn(),
  }
  const svc = new SalaryPaymentService(
    db as never,
    salary as never,
    lifecycle as never,
    onChainClaim as never,
  )
  return {
    svc,
    onChainClaim,
    setCalls,
    updateWheres,
    auditRows,
    deletes,
    inserts,
    txFindFirst,
    usersFindFirst,
    transaction,
    payerLocks,
    freshSelectWheres,
    sweepWheres,
    selectArgs,
    returningArgs,
    salary,
    lifecycle,
    dbtx,
    claimArgs,
    automaticFindFirst,
  }
}

export let errorSpy: ReturnType<typeof vi.spyOn>

type MockFn = ReturnType<typeof vi.fn>

export function installSalaryPaymentHooks({
  assertBindableMock,
  txDateMock,
  attributionMock,
  consumeTxHashMock,
}: {
  assertBindableMock: MockFn
  txDateMock: MockFn
  attributionMock: MockFn
  consumeTxHashMock: MockFn
}): void {
  // The date policy measures the backdating window from "now", so the clock is pinned near TX_DATE.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-22T10:00:00.000Z'))
    consumeTxHashMock.mockReset()
    consumeTxHashMock.mockResolvedValue({ claimed: true, reclaimedAfterRelease: false })
    assertBindableMock.mockReset()
    txDateMock.mockReset()
    txDateMock.mockReturnValue(TX_DATE)
    attributionMock.mockReset()
    attributionMock.mockImplementation(async (_conn: unknown, receiverId: string) =>
      receiverId.startsWith('jr')
        ? { managerId: 'mgr-1', managerSharePercent: 15, managerSharePercentSource: 'USER_DEFAULT' }
        : { managerId: null, managerSharePercent: null, managerSharePercentSource: null },
    )
    errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })
}

export const personal = {
  fundingSource: 'ADMIN_PERSONAL' as const,
  currency: 'EUR' as const,
  receiptExternalUrl: 'https://x.io/r',
}
