/**
 * SalaryPaymentService — unit-level (doubles for db, salary collaborator,
 * lifecycle and receipt helpers).
 *
 * `paySalary` returns the paid row id; the viewer-scoped read-back stays on
 * TransactionsService. This file pins what is observable at the collaborator
 * seam: the ADMIN gates, the pre-write refusals, the exact row written by the
 * PENDING to PAID flip (ADMIN_PERSONAL only — company-account removal S2),
 * the post-commit invoice / audit side effects, the monthly accrual claim and
 * its per-receiver failure isolation, and the backfill that re-runs it.
 */
import { ForbiddenException, Logger } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { notifications, salaryMonthInitializations, transactions } from '../database/schema'
import { SalaryPaymentService } from './salary-payment.service'

const assertBindableMock = vi.hoisted(() => vi.fn())
const txDateMock = vi.hoisted(() => vi.fn())
const attributionMock = vi.hoisted(() => vi.fn())
const consumeTxHashMock = vi.hoisted(() => vi.fn())

vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: assertBindableMock,
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
}))
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: attributionMock,
}))
vi.mock('./transaction-date.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./transaction-date.util')>()),
  resolveTransactionDate: txDateMock,
}))

const dialect = new PgDialect()
/** Renders a drizzle `where` to its bound parameters (independent of the code under test). */
function paramsOf(where: unknown): unknown[] {
  return dialect.sqlToQuery(where as never).params
}

const ADMIN: SessionUser = {
  id: 'admin-caller',
  role: 'ADMIN',
  displayName: 'Admin Caller',
  email: 'admin@x.com',
  avatarUrl: null,
  seniorSharePercent: 0,
}
const IMPERSONATED: SessionUser = { ...ADMIN, id: 'target', impersonatorId: 'real-admin' }
const SENIOR: SessionUser = { ...ADMIN, id: 'sen', role: 'SENIOR' }

const TX_DATE = new Date('2026-10-01T10:00:00.000Z')
const SALARY_ID = 'salary-1'
const HASH = '0x' + 'ab'.repeat(32)
const EXPLORER_URL = `https://etherscan.io/tx/${HASH}`
const NOT_ARCHIVED = { archivedFilter: true }

function pendingSalary(over: Record<string, unknown> = {}) {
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

interface Harness {
  svc: SalaryPaymentService
  setCalls: Array<Record<string, unknown>>
  updateWheres: unknown[]
  auditRows: Array<Record<string, unknown>>
  deletes: Array<{ table: unknown; where: unknown }>
  inserts: Array<{ table: unknown; row: Record<string, unknown> }>
  txFindFirst: ReturnType<typeof vi.fn>
  usersFindFirst: ReturnType<typeof vi.fn>
  transaction: ReturnType<typeof vi.fn>
  freshSelectWheres: unknown[]
  selectArgs: unknown[]
  returningArgs: unknown[]
  salary: {
    assertSalaryReceiverNotArchived: ReturnType<typeof vi.fn>
    salaryReceiverNotArchivedFilter: ReturnType<typeof vi.fn>
    resolveHrAccountantSalaryReceivers: ReturnType<typeof vi.fn>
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
const REFUSAL = new Error('consumed refusal')

function make(
  opts: {
    tx?: Record<string, unknown> | undefined | null
    payer?: Record<string, unknown> | undefined
    admin?: Record<string, unknown> | undefined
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

  const transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx))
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
    resolveHrAccountantSalaryReceivers: vi.fn(async () => opts.hr ?? []),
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

let errorSpy: ReturnType<typeof vi.spyOn>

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

const personal = {
  fundingSource: 'ADMIN_PERSONAL' as const,
  currency: 'EUR' as const,
  receiptExternalUrl: 'https://x.io/r',
}

describe('SalaryPaymentService.paySalary — gates and refusals', () => {
  it('refuses every non-ADMIN role before reading the db', async () => {
    for (const user of [SENIOR]) {
      const h = make()
      await expect(h.svc.paySalary(SALARY_ID, personal, user)).rejects.toBeInstanceOf(
        ForbiddenException,
      )
      expect(h.txFindFirst).not.toHaveBeenCalled()
    }
  })

  it('404s a missing transaction', async () => {
    const h = make({ tx: null })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' },
      status: 404,
    })
  })

  it('refuses a soft-deleted row', async () => {
    const h = make({ tx: pendingSalary({ deletedAt: new Date() }) })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toBeDefined()
    expect(h.setCalls).toHaveLength(0)
  })

  it('refuses a non-SALARY row', async () => {
    const h = make({ tx: pendingSalary({ type: 'EXPENSE' }) })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_PAY_SALARY_ONLY' },
      status: 400,
    })
  })

  it('refuses a row that is not PENDING', async () => {
    const h = make({ tx: pendingSalary({ status: 'PAID' }) })
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
  })

  // The lower bound is checked on the RESOLVED date (PR #868), so these cases
  // let the date resolve for real instead of returning the fixed TX_DATE.
  let realResolve: (typeof import('./transaction-date.util'))['resolveTransactionDate']
  beforeAll(async () => {
    realResolve = (
      await vi.importActual<typeof import('./transaction-date.util')>('./transaction-date.util')
    ).resolveTransactionDate
  })
  const resolveForReal = () =>
    txDateMock.mockImplementation((raw: string | null | undefined, now?: Date) =>
      realResolve(raw, now),
    )

  it('refuses a payment date before the obligation date (calendar-day granularity)', async () => {
    resolveForReal()
    const h = make()
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-29' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
  })

  it('accepts a payment dated on the obligation day, and falls back to createdAt when txDate is null', async () => {
    resolveForReal()
    const h = make()
    await h.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-30' }, ADMIN)
    expect(h.setCalls).toHaveLength(1)

    const h2 = make({ tx: pendingSalary({ txDate: null }) })
    await expect(
      h2.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-29' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' } })
  })

  // Backlog 338 / QA-LOW-1: a NULL-txDate row floors on the KYIV day of
  // createdAt — the same day the dialog shows and offers — not its UTC day.
  it('floors a NULL-txDate row on the Kyiv day of createdAt, incl. the 21:00-24:00 UTC window', async () => {
    resolveForReal()
    const lateUtc = () =>
      make({
        tx: pendingSalary({ txDate: null, createdAt: new Date('2026-10-20T21:30:00.000Z') }),
      })
    const before = lateUtc()
    await expect(
      before.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-20' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' } })
    expect(before.setCalls).toHaveLength(0)

    const onDay = lateUtc()
    await onDay.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-21' }, ADMIN)
    expect(onDay.setCalls).toHaveLength(1)

    const morning = make({
      tx: pendingSalary({ txDate: null, createdAt: new Date('2026-10-20T05:00:00.000Z') }),
    })
    await morning.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-20' }, ADMIN)
    expect(morning.setCalls).toHaveLength(1)
  })

  // Owner decision D-2 (backlog 329): one date rule for both roles.
  it('refuses an ADMIN payment date outside the window without a reason, and writes nothing', async () => {
    resolveForReal()
    const h = make({ tx: pendingSalary({ txDate: new Date('2026-08-31T00:00:00.000Z') }) })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-09-01' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
    expect(h.inserts).toHaveLength(0)
  })

  it('takes the same date with a reason and records it in the write transaction', async () => {
    resolveForReal()
    const h = make({ tx: pendingSalary({ txDate: new Date('2026-08-31T00:00:00.000Z') }) })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, txDate: '2026-09-01', backdateReason: ' bank statement ' },
      ADMIN,
    )
    expect(h.setCalls).toHaveLength(1)
    expect(h.inserts.map((i) => i.row)).toEqual([
      {
        actorId: ADMIN.id,
        targetId: SALARY_ID,
        action: 'TX_DATE_BACKDATED',
        metadata: { txDate: '2026-09-01', backdateReason: 'bank statement' },
      },
    ])
  })

  it('records nothing for a date inside the window, even when a reason is sent', async () => {
    resolveForReal()
    const h = make()
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, txDate: '2026-10-01', backdateReason: 'not needed' },
      ADMIN,
    )
    expect(h.setCalls).toHaveLength(1)
    expect(h.inserts).toHaveLength(0)
  })

  it('records nothing when a concurrent payment already took the row', async () => {
    resolveForReal()
    const h = make({
      tx: pendingSalary({ txDate: new Date('2026-08-31T00:00:00.000Z') }),
      flipRows: [],
      postClaimRow: { status: 'PAID', deletedAt: null },
    })
    await expect(
      h.svc.paySalary(
        SALARY_ID,
        { ...personal, txDate: '2026-09-01', backdateReason: 'bank statement' },
        ADMIN,
      ),
    ).rejects.toBeDefined()
    expect(h.inserts).toHaveLength(0)
  })

  it('lets an ADMIN pay a planned salary ahead on its own day, and on no other future day', async () => {
    resolveForReal()
    const planned = () =>
      make({ tx: pendingSalary({ txDate: new Date('2026-10-31T00:00:00.000Z') }) })
    const own = planned()
    await own.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-10-31' }, ADMIN)
    expect(own.setCalls).toHaveLength(1)

    const later = planned()
    await expect(
      later.svc.paySalary(SALARY_ID, { ...personal, txDate: '2026-11-01' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_IN_FUTURE' }, status: 400 })
    expect(later.setCalls).toHaveLength(0)
  })

  // SR-809-M-1 (PR #868): omitting the date resolves to "now", and "now" is
  // still bound by the obligation date — it cannot predate a future-dated row.
  it('refuses an omitted payment date when today is before the obligation date', async () => {
    txDateMock.mockReturnValue(new Date('2026-09-29T12:00:00.000Z'))
    const h = make()
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
      status: 400,
    })
    expect(txDateMock).toHaveBeenCalledWith(undefined, expect.any(Date))
    expect(h.setCalls).toHaveLength(0)
  })

  it('asserts the receiver is not archived against the base connection, before writing', async () => {
    const h = make()
    h.salary.assertSalaryReceiverNotArchived.mockRejectedValueOnce(new Error('archived'))
    await expect(h.svc.paySalary(SALARY_ID, personal, ADMIN)).rejects.toThrow('archived')
    expect(h.salary.assertSalaryReceiverNotArchived).toHaveBeenCalledWith(
      expect.objectContaining({ transaction: h.transaction }),
      'emp-1',
    )
    expect(h.setCalls).toHaveLength(0)
  })

  it('re-checks the mandatory receipt for the supplied currency (USDT: explorer only)', async () => {
    const h = make()
    await expect(
      h.svc.paySalary(
        SALARY_ID,
        { fundingSource: 'ADMIN_PERSONAL', currency: 'USDT', receiptExternalUrl: 'https://x.io/r' },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400 })
    expect(h.setCalls).toHaveLength(0)

    const h2 = make()
    await expect(
      h2.svc.paySalary(SALARY_ID, { fundingSource: 'ADMIN_PERSONAL', currency: 'EUR' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'RECEIPT_REQUIRED' } })
  })

  it('validates the receipt document binding only when a document is supplied', async () => {
    const h = make()
    await h.svc.paySalary(SALARY_ID, personal, ADMIN)
    expect(assertBindableMock).not.toHaveBeenCalled()

    const h2 = make()
    await h2.svc.paySalary(
      SALARY_ID,
      { fundingSource: 'ADMIN_PERSONAL', currency: 'EUR', receiptDocumentId: 'doc-1' },
      ADMIN,
    )
    expect(assertBindableMock).toHaveBeenCalledWith(expect.anything(), 'doc-1', ADMIN)
  })

  it('refuses a receipt document that was deleted before the write', async () => {
    const withDoc = {
      fundingSource: 'ADMIN_PERSONAL' as const,
      currency: 'EUR' as const,
      receiptDocumentId: 'doc-1',
    }
    await expect(
      make({ receiptDeleted: true }).svc.paySalary(SALARY_ID, withDoc, ADMIN),
    ).rejects.toMatchObject({
      status: 404,
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_NOT_FOUND' },
    })

    // The salary itself left PENDING: that is the answer, not the document.
    await expect(
      make({
        receiptDeleted: true,
        flipRows: [],
        postClaimRow: { status: 'PAID', deletedAt: null },
      }).svc.paySalary(SALARY_ID, withDoc, ADMIN),
    ).rejects.not.toMatchObject({
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_NOT_FOUND' },
    })
  })

  it('requires the explicit payer to be an ADMIN', async () => {
    for (const payer of [undefined, { id: 'p', role: 'SENIOR', displayName: 'P' }]) {
      const h = make({ payer })
      await expect(
        h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN' },
        status: 400,
      })
      expect(h.setCalls).toHaveLength(0)
    }
  })

  it('QA-LOW-2: refuses an archived ADMIN payer for an ADMIN actor, nothing written', async () => {
    const h = make({
      payer: { id: 'p', role: 'ADMIN', displayName: 'P', archivedAt: new Date('2026-12-01') },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ADMIN_ARCHIVED' },
      status: 400,
    })
    expect(h.setCalls).toHaveLength(0)
  })

  it('refuses a payer who is also the receiver (friendly 400 before the DB CHECK)', async () => {
    const h = make({
      tx: pendingSalary({ receiverId: 'p' }),
      payer: { id: 'p', role: 'ADMIN', displayName: 'P' },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'p' }, ADMIN),
    ).rejects.toBeDefined()
    expect(h.setCalls).toHaveLength(0)
  })

  it('rejects an unstorable paidAmount through the shared amount rule', async () => {
    for (const paidAmount of [0, -5, Number.NaN, 1e-7]) {
      const h = make({ payer: { id: ADMIN.id, role: 'ADMIN', displayName: 'Admin Caller' } })
      await expect(
        h.svc.paySalary(SALARY_ID, { ...personal, paidAmount }, ADMIN),
      ).rejects.toBeDefined()
      expect(h.setCalls).toHaveLength(0)
    }
  })
})

describe('SalaryPaymentService.paySalary — ADMIN_PERSONAL flip', () => {
  const payer = { id: 'payer-1', role: 'ADMIN', displayName: 'Payer One' }

  it('defaults the payer to the caller and writes the exact PAID row; legacy amount untouched', async () => {
    const h = make({ payer: { id: ADMIN.id, role: 'ADMIN', displayName: 'Admin Caller' } })
    const res = await h.svc.paySalary(
      SALARY_ID,
      { ...personal, txHash: HASH, notes: 'pay-notes', txDate: '2026-10-01' },
      ADMIN,
    )

    expect(res).toEqual({ id: SALARY_ID })
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(txDateMock).toHaveBeenCalledWith('2026-10-01', expect.any(Date))
    const set = h.setCalls[0]!
    expect(set).toMatchObject({
      status: 'PAID',
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'EUR',
      originalAmount: '100.000000',
      originalCurrency: 'USD',
      exchangeRate: '1.00000000',
      senderId: ADMIN.id,
      senderLabel: 'Admin Caller',
      txHash: HASH,
      receiptDocumentId: null,
      receiptExternalUrl: 'https://x.io/r',
      notes: 'row-notes / pay-notes',
      txDate: TX_DATE,
    })
    expect(set).not.toHaveProperty('amount')
    expect(set.updatedAt).toBeInstanceOf(Date)
    expect(h.lifecycle.safeAutoCreateInvoice).toHaveBeenCalledWith('SALARY', SALARY_ID)
  })

  it('uses the named payer, keeps the row notes and nulls absent proof fields', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({
      senderId: 'payer-1',
      senderLabel: 'Payer One',
      notes: 'row-notes',
      txHash: null,
    })
  })

  it('writes the paid FACT and snapshots the obligation with the derived rate', async () => {
    const h = make({ payer })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, payerAdminId: 'payer-1', paidAmount: 250 },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({
      amount: '250',
      originalAmount: '100.000000',
      originalCurrency: 'USD',
      exchangeRate: '2.50000000',
    })
    expect(h.auditRows[0]).toMatchObject({
      metadata: { amount: '250', exchangeRate: '2.50000000' },
    })
  })

  it('records a NULL rate when the ratio is unrepresentable, instead of refusing the payment', async () => {
    const h = make({ payer, tx: pendingSalary({ amount: '5000000.000000' }) })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, payerAdminId: 'payer-1', paidAmount: 0.000001 },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({ amount: '0.000001', exchangeRate: null })
  })

  it('records a NULL rate when the obligation is unusable as a divisor', async () => {
    const h = make({ payer, tx: pendingSalary({ amount: '0' }) })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({ exchangeRate: null })
  })

  it('loads the salary row by its id', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const arg = h.txFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(arg.where)).toEqual([SALARY_ID])
  })

  it('looks the payer up by the named id, or by the caller when none is named', async () => {
    const named = make({ payer })
    await named.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const namedArg = named.usersFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(namedArg.where)).toEqual(['payer-1'])

    const dflt = make()
    await dflt.svc.paySalary(SALARY_ID, personal, ADMIN)
    const dfltArg = dflt.usersFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(dfltArg.where)).toEqual([ADMIN.id])
  })

  it('selects only the id of the flipped row', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(Object.keys(h.returningArgs[0] as object)).toEqual(['id'])
  })

  it('records a NULL rate for a negative obligation instead of a bogus positive ratio', async () => {
    const h = make({ payer, tx: pendingSalary({ amount: '-5' }) })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({ exchangeRate: null })
  })

  it('guards the flip with id, PENDING, not-deleted and the archived-receiver filter', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const params = paramsOf(h.updateWheres[0])
    expect(params).toEqual(expect.arrayContaining([SALARY_ID, 'PENDING']))
    expect(h.salary.salaryReceiverNotArchivedFilter).toHaveBeenCalledTimes(1)
  })

  // SR-795-M-4 (PR #868): the flip binds the snapshot `paidSet` was derived
  // from, so a concurrent edit of the PENDING obligation makes it match zero.
  it('binds the read amount, currency and (copied) notes into the flip', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(paramsOf(h.updateWheres[0])).toEqual(
      expect.arrayContaining([SALARY_ID, 'PENDING', '100.000000', 'USD', 'row-notes']),
    )
  })

  // SR-H-1: the web sends an empty note as null, and null copies the old note like an omitted one.
  it('binds the copied notes when the payment sends them as null', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1', notes: null }, ADMIN)
    expect(paramsOf(h.updateWheres[0])).toContain('row-notes')
  })

  // SR-H-2: "not before the salary date" is checked on the date the payment read, so the claim
  // re-asserts it, NULL-safe and in milliseconds (the column holds microseconds, a JS Date does not).
  it.each([
    ['the read salary date', new Date('2026-09-30T10:20:30.123Z'), '2026-09-30T10:20:30.123Z'],
    ['a NULL salary date', null, null],
  ])('binds %s into the flip', async (_label, txDate, bound) => {
    const h = make({ payer, tx: pendingSalary({ txDate }) })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    const claim = dialect.sqlToQuery(h.updateWheres[0] as never)
    const param =
      /date_trunc\('milliseconds', "transactions"\."tx_date"\) IS NOT DISTINCT FROM \$(\d+)/.exec(
        claim.sql,
      )?.[1]
    expect(param).toBeDefined()
    expect(claim.params[Number(param) - 1]).toBe(bound)
  })

  it('binds the read note too when the payment brings its own: both are written', async () => {
    const h = make({ payer })
    await h.svc.paySalary(
      SALARY_ID,
      { ...personal, payerAdminId: 'payer-1', notes: 'new note' },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({ notes: 'row-notes / new note' })
    expect(paramsOf(h.updateWheres[0])).toContain('row-notes')
  })

  it.each([
    { was: null, sent: 'first note', written: 'first note' },
    { was: '', sent: 'first note', written: 'first note' },
    { was: 'row-notes', sent: '', written: 'row-notes' },
    { was: null, sent: undefined, written: null },
    {
      was: 'a'.repeat(900),
      sent: 'b'.repeat(97),
      written: `${'a'.repeat(900)} / ${'b'.repeat(97)}`,
    },
  ])('note $was, payment note $sent', async ({ was, sent, written }) => {
    const h = make({ payer, tx: { ...pendingSalary(), notes: was } })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1', notes: sent }, ADMIN)
    expect(h.setCalls[0]).toMatchObject({ notes: written })
  })

  it('refuses a note that does not fit behind the first one, before any write', async () => {
    const h = make({ payer, tx: { ...pendingSalary(), notes: 'a'.repeat(900) } })
    await expect(
      h.svc.paySalary(
        SALARY_ID,
        { ...personal, payerAdminId: 'payer-1', notes: 'b'.repeat(98) },
        ADMIN,
      ),
    ).rejects.toMatchObject({ status: 400, response: { code: 'TEXT_TOO_LONG' } })
    expect(h.setCalls).toHaveLength(0)
  })

  it('refuses when a concurrent flip won the race (zero rows), after naming an archive cause first', async () => {
    // "a concurrent flip won" means the row is no longer PENDING by the time we
    // look, which is what makes NOT_PENDING the true cause here (CR-M-1).
    const h = make({
      payer,
      flipRows: [],
      postClaimRow: { status: 'PAID', deletedAt: null },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
    expect(h.salary.assertSalaryReceiverNotArchived).toHaveBeenCalledTimes(2)
    expect(h.lifecycle.safeAutoCreateInvoice).not.toHaveBeenCalled()
    expect(h.auditRows).toHaveLength(0)
  })

  // CR-M-1: a pay racing an AMOUNT EDIT must not claim the row is not pending —
  // it is pending, its snapshot moved. Same code AdminEditService uses.
  it('names a moved snapshot, not a status change, when the row is still PENDING', async () => {
    const h = make({
      payer,
      flipRows: [],
      postClaimRow: { status: 'PENDING', deletedAt: null },
    })
    const error = (await h.svc
      .paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
      .catch((reason: unknown) => reason)) as { response: { code: string; message: string } }
    expect(error.response.code).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
    // QA-MED-2: the right code is not enough — its MESSAGE must also be true here.
    // In this race the row was neither paid nor deleted: it is still PENDING and was
    // merely edited, so a message claiming "paid or deleted" would be a false
    // statement delivered by the very fix that exists to stop one.
    expect(error.response.message).toMatch(/changed while you were working with it/)
    expect(error.response.message).not.toMatch(/paid or deleted/)
    expect(h.lifecycle.safeAutoCreateInvoice).not.toHaveBeenCalled()
  })

  it('names a deleted row as not-pending rather than a moved snapshot', async () => {
    const h = make({
      payer,
      flipRows: [],
      postClaimRow: { status: 'PENDING', deletedAt: new Date('2026-10-01T00:00:00.000Z') },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
  })

  it('names a vanished row as not-pending', async () => {
    const h = make({ payer, flipRows: [], postClaimRow: null })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
  })

  it('refuses when more than one row would be flipped', async () => {
    // More than one row flipped means the write DID land, so the row reads back
    // PAID and NOT_PENDING stays the true cause (CR-M-1).
    const h = make({
      payer,
      flipRows: [{ id: 'a' }, { id: 'b' }],
      postClaimRow: { status: 'PAID', deletedAt: null },
    })
    await expect(
      h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' } })
  })

  it('writes a PAY audit row attributed to the real operator under impersonation', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, IMPERSONATED)
    expect(h.auditRows).toEqual([
      {
        actorId: 'real-admin',
        targetId: SALARY_ID,
        action: 'PAY',
        metadata: expect.objectContaining({
          type: 'SALARY',
          amount: '100.000000',
          currency: 'EUR',
          originalAmount: '100.000000',
          originalCurrency: 'USD',
          exchangeRate: '1.00000000',
          fundingSource: 'ADMIN_PERSONAL',
        }),
      },
    ])
  })

  it('attributes the audit row to the caller when not impersonating', async () => {
    const h = make({ payer })
    await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(h.auditRows[0]).toMatchObject({ actorId: ADMIN.id })
  })

  it('swallows an audit-write failure: logs it and still returns the paid id', async () => {
    const h = make({ payer, auditError: new Error('audit down') })
    const res = await h.svc.paySalary(SALARY_ID, { ...personal, payerAdminId: 'payer-1' }, ADMIN)
    expect(res).toEqual({ id: SALARY_ID })
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `paySalary: failed to persist audit record for transaction=${SALARY_ID}`,
      ),
      expect.anything(),
    )
  })
})

describe('SalaryPaymentService.paySalary — no company funding (company-account removal S2)', () => {
  it('an absent fundingSource books ADMIN_PERSONAL with the caller as payer', async () => {
    const h = make()
    const res = await h.svc.paySalary(
      SALARY_ID,
      { currency: 'EUR', receiptExternalUrl: 'https://x.io/r' },
      ADMIN,
    )
    expect(res).toEqual({ id: SALARY_ID })
    expect(h.transaction).toHaveBeenCalledTimes(1)
    const lookup = h.usersFindFirst.mock.calls[0]![0] as { where: unknown }
    expect(paramsOf(lookup.where)).toEqual([ADMIN.id])
    expect(h.setCalls[0]).toMatchObject({
      status: 'PAID',
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'EUR',
      senderId: ADMIN.id,
      senderLabel: 'Admin Caller',
    })
    expect(h.auditRows[0]).toMatchObject({
      metadata: { currency: 'EUR', fundingSource: 'ADMIN_PERSONAL' },
    })
  })

  // AC 1: even a stale COMPANY_ACCOUNT that slipped past Zod is paid personally — the currency
  // is not forced to USDT, and neither the company sender label nor the company funding lands.
  it('AC 1: never writes fundingSource=COMPANY_ACCOUNT or the COMPANY sender label', async () => {
    const h = make()
    await h.svc.paySalary(
      SALARY_ID,
      {
        fundingSource: 'COMPANY_ACCOUNT' as never,
        currency: 'UAH',
        receiptExternalUrl: 'https://x.io/r',
        txHash: HASH,
      },
      ADMIN,
    )
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(h.setCalls).toHaveLength(1)
    const set = h.setCalls[0]!
    expect(set).toMatchObject({
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'UAH',
      senderId: ADMIN.id,
      senderLabel: 'Admin Caller',
      txHash: HASH,
    })
    expect(set.fundingSource).not.toBe('COMPANY_ACCOUNT')
    expect(set.senderLabel).not.toBe('COMPANY')
    expect(h.auditRows[0]).toMatchObject({ metadata: { fundingSource: 'ADMIN_PERSONAL' } })
  })

  it('a USDT payment with an explorer link books USDT from the personal payer', async () => {
    const h = make()
    await h.svc.paySalary(
      SALARY_ID,
      { fundingSource: 'ADMIN_PERSONAL', currency: 'USDT', receiptExternalUrl: EXPLORER_URL },
      ADMIN,
    )
    expect(h.setCalls[0]).toMatchObject({
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'USDT',
      senderId: ADMIN.id,
    })
  })
})

describe('SalaryPaymentService.paySalary — on-chain hash claim (#1697)', () => {
  const pay = (h: Harness, txHash: string | null | undefined, user = ADMIN) =>
    h.svc.paySalary(SALARY_ID, { ...personal, txHash }, user)

  it('claims the normalised hash on the transaction that flips the row', async () => {
    const h = make()
    await pay(h, `https://etherscan.io/tx/0x${'AB'.repeat(32)}`)

    expect(h.setCalls[0]).toMatchObject({ txHash: HASH })
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(h.dbtx, {
      txHash: HASH,
      purpose: 'SALARY',
      referenceId: SALARY_ID,
      consumedByUserId: ADMIN.id,
    })
    // A first-time claim journals nothing of its own and logs no reclaim.
    expect(h.onChainClaim.recordReclaimAfterRelease).not.toHaveBeenCalled()
    expect(h.onChainClaim.logReclaimAfterRelease).toHaveBeenCalledExactlyOnceWith(null)
  })

  it.each([[undefined], [null], ['']])(
    'no hash given (%s) → null is stored, no claim',
    async (v) => {
      const h = make()
      await pay(h, v)
      expect(h.setCalls[0]).toMatchObject({ txHash: null })
      expect(consumeTxHashMock).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['a short hash', `0x${'a'.repeat(63)}`],
    ['a synthetic marker', '0xMANUAL-1'],
    ['any other text', 'h'],
  ])('%s → 400 FINANCE_TX_HASH_INVALID before any write', async (_case, txHash) => {
    const h = make()
    await expect(pay(h, txHash)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TX_HASH_INVALID' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.setCalls).toHaveLength(0)
  })

  // Issue #1697: the pay dialog sends the receipt link only, so the hash it carries is the claim.
  const payWithLink = (h: Harness, receiptExternalUrl: string, txHash?: string) =>
    h.svc.paySalary(
      SALARY_ID,
      { fundingSource: 'ADMIN_PERSONAL', currency: 'USDT', receiptExternalUrl, txHash },
      ADMIN,
    )

  it('no typed hash: the hash of the receipt link is stored and claimed', async () => {
    const h = make()
    await payWithLink(h, EXPLORER_URL)
    expect(h.setCalls[0]).toMatchObject({ txHash: HASH, receiptExternalUrl: EXPLORER_URL })
    expect(consumeTxHashMock).toHaveBeenCalledExactlyOnceWith(
      h.dbtx,
      expect.objectContaining({ txHash: HASH, purpose: 'SALARY', referenceId: SALARY_ID }),
    )
  })

  it('the typed hash and the same hash in the link → one claim', async () => {
    const h = make()
    await payWithLink(h, EXPLORER_URL, HASH.toUpperCase().replace('0X', '0x'))
    expect(consumeTxHashMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a link with a malformed hash', `https://etherscan.io/tx/0x${'a'.repeat(63)}`, undefined],
    ['a typed hash that is not the one in the link', EXPLORER_URL, '0x' + 'cd'.repeat(32)],
  ])('%s → 400 FINANCE_TX_HASH_INVALID before any write', async (_case, url, txHash) => {
    const h = make()
    await expect(payWithLink(h, url, txHash)).rejects.toMatchObject({
      status: 400,
      response: { code: 'FINANCE_TX_HASH_INVALID' },
    })
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('a link hash another record holds → the shared refusal names that hash', async () => {
    consumeTxHashMock.mockRejectedValueOnce(
      Object.assign(new Error('Failed query'), {
        cause: { code: '23505', constraint: 'uq_consumed_tx_hashes_active_tx_hash' },
      }),
    )
    const h = make()
    await expect(payWithLink(h, EXPLORER_URL)).rejects.toBe(REFUSAL)
    expect(h.onChainClaim.consumedRefusal).toHaveBeenCalledExactlyOnceWith(HASH, ADMIN)
  })

  it('a retry of an already paid salary keeps its answer, whatever the hash', async () => {
    const h = make({ tx: pendingSalary({ status: 'PAID' }) })
    for (const txHash of [HASH, 'h']) {
      await expect(pay(h, txHash)).rejects.toMatchObject({
        response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
      })
    }
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a pay that lost the row to a concurrent pay never reaches the claim', async () => {
    const h = make({ flipRows: [], postClaimRow: { status: 'PAID', deletedAt: null } })
    await expect(pay(h, HASH)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
    })
    expect(consumeTxHashMock).not.toHaveBeenCalled()
  })

  it('a hash another record holds → the shared refusal, no invoice, no PAY entry', async () => {
    consumeTxHashMock.mockRejectedValueOnce(
      Object.assign(new Error('Failed query'), {
        cause: { code: '23505', constraint: 'uq_consumed_tx_hashes_active_tx_hash' },
      }),
    )
    const h = make()
    await expect(pay(h, HASH)).rejects.toBe(REFUSAL)
    expect(h.onChainClaim.consumedRefusal).toHaveBeenCalledExactlyOnceWith(HASH, ADMIN)
    expect(h.lifecycle.safeAutoCreateInvoice).not.toHaveBeenCalled()
    expect(h.auditRows).toHaveLength(0)
  })

  it('any other claim failure is rethrown unchanged', async () => {
    const other = Object.assign(new Error('dup'), { code: '23505', constraint: 'uq_something' })
    consumeTxHashMock.mockRejectedValueOnce(other)
    const h = make()
    await expect(pay(h, HASH)).rejects.toBe(other)
    expect(h.onChainClaim.consumedRefusal).not.toHaveBeenCalled()
  })

  it('a claim after an ADMIN release is journalled inside and logged once after the commit', async () => {
    consumeTxHashMock.mockResolvedValue({ claimed: true, reclaimedAfterRelease: true })
    const h = make()
    let committed = false
    h.transaction.mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => {
      const out = await cb(h.dbtx)
      // The first attempt deadlocks after its claim: its reclaim never happened.
      if (h.transaction.mock.calls.length === 1) {
        throw Object.assign(new Error('deadlock'), { code: '40P01' })
      }
      committed = true
      return out
    })
    h.onChainClaim.logReclaimAfterRelease.mockImplementation(() => expect(committed).toBe(true))
    await pay(h, HASH, IMPERSONATED)

    const record = {
      path: 'paySalary',
      txHash: HASH,
      referenceId: SALARY_ID,
      actorId: 'real-admin',
    }
    expect(h.transaction).toHaveBeenCalledTimes(2)
    expect(h.onChainClaim.recordReclaimAfterRelease).toHaveBeenLastCalledWith(h.dbtx, record)
    expect(h.onChainClaim.logReclaimAfterRelease).toHaveBeenCalledExactlyOnceWith(record)
  })
})

describe('SalaryPaymentService.backfillSalaryMonth', () => {
  it('refuses non-ADMIN callers with the backfill-specific code, running nothing', async () => {
    const h = make()
    await expect(h.svc.backfillSalaryMonth(SENIOR, '2026-10')).rejects.toMatchObject({
      response: { code: 'FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN' },
      status: 403,
    })
    expect(h.salary.resolveHrAccountantSalaryReceivers).not.toHaveBeenCalled()
    expect(h.salary.resolveSalaryMonthGap).not.toHaveBeenCalled()
  })

  it('re-runs the accrual attributed to the real actor, then returns the post-backfill gap', async () => {
    const h = make({
      hr: [{ id: 'hr-1', email: 'hr@x', monthlySalary: '300' }],
      insertedSalaryIds: ['sal-1'],
    })
    const gap = await h.svc.backfillSalaryMonth(IMPERSONATED, '2026-10')

    expect(gap).toEqual({ month: '2026-10', gap: true })
    expect(h.salary.resolveSalaryMonthGap).toHaveBeenCalledWith('2026-10')
    expect(h.inserts.find((i) => 'initializedBy' in i.row)?.row).toMatchObject({
      initializedBy: 'real-admin',
      salaryMonth: '2026-10',
    })
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledWith(
      'sal-1',
      { type: 'SALARY', amount: '300', currency: 'USD' },
      IMPERSONATED,
    )
    expect(h.usersFindFirst).not.toHaveBeenCalled()
  })
})

describe('SalaryPaymentService.createMonthlySalaries', () => {
  const hr = [{ id: 'hr-1', email: 'hr@x', monthlySalary: '300' }]
  const jr = [
    {
      id: 'jr-1',
      email: 'jr@x',
      monthlySalary: '120',
      projectId: 'proj-1',
      salaryOverrideConflict: true,
    },
  ]

  it('cron path: logs and stops when no ADMIN exists', async () => {
    const h = make({ hr, admin: undefined })
    await expect(h.svc.createMonthlySalaries('2026-10')).resolves.toBeUndefined()
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: no ADMIN user found — cannot create salary reminders (skipping)',
    )
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.salary.resolveJuniorSalaryPopulation).not.toHaveBeenCalled()
  })

  it('cron path: attributes to any admin, mints PENDING rows and passes a null actor to the hook', async () => {
    const h = make({
      admin: { id: 'some-admin' },
      hr,
      junior: jr,
      insertedSalaryIds: ['sal-hr', 'sal-jr'],
    })
    await h.svc.createMonthlySalaries('2026-10')
    // SR-H-1 (PR #1158): the cron rows used to be written with NULL tx_date. They now carry
    // `resolveTransactionDate(null)` — the Kyiv business day of the run (mocked here to
    // TX_DATE; its Kyiv semantics are covered by transaction-date.util.spec.ts).
    expect(txDateMock).toHaveBeenCalledWith(null)
    const kyivDay = TX_DATE

    const claims = h.inserts.filter((i) => 'initializedBy' in i.row).map((i) => i.row)
    expect(claims).toEqual([
      { receiverId: 'hr-1', salaryMonth: '2026-10', initializedBy: 'some-admin' },
      { receiverId: 'jr-1', salaryMonth: '2026-10', initializedBy: 'some-admin' },
    ])
    const rows = h.inserts.filter((i) => !('initializedBy' in i.row)).map((i) => i.row)
    expect(rows).toEqual([
      {
        type: 'SALARY',
        status: 'PENDING',
        amount: '300',
        currency: 'USD',
        senderId: null,
        senderLabel: 'CheekyCheeseIT',
        receiverId: 'hr-1',
        salaryMonth: '2026-10',
        salaryOrigin: 'CRON',
        fundingSource: null,
        createdBy: 'some-admin',
        txDate: kyivDay,
        // PR 5c: HR is never attributed and never carries the AC 2 flag.
        managerId: null,
        managerSharePercent: null,
        managerSharePercentSource: null,
        salaryOverrideConflict: null,
        periodMonth: '2026-10',
      },
      {
        type: 'SALARY',
        status: 'PENDING',
        amount: '120',
        currency: 'USD',
        senderId: null,
        senderLabel: 'CheekyCheeseIT',
        receiverId: 'jr-1',
        projectId: 'proj-1',
        salaryMonth: '2026-10',
        salaryOrigin: 'CRON',
        fundingSource: null,
        createdBy: 'some-admin',
        txDate: kyivDay,
        managerId: 'mgr-1',
        managerSharePercent: 15,
        managerSharePercentSource: 'USER_DEFAULT',
        salaryOverrideConflict: true,
        periodMonth: '2026-10',
      },
    ])
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenNthCalledWith(
      1,
      'sal-hr',
      { type: 'SALARY', amount: '300', currency: 'USD' },
      null,
    )
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenNthCalledWith(
      2,
      'sal-jr',
      { type: 'SALARY', amount: '120', currency: 'USD' },
      null,
    )
  })

  it('PR 5c: reads the attribution on the insert transaction, for the cron month', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, insertedSalaryIds: ['s1', 's2'] })
    await h.svc.createMonthlySalaries('2026-12')
    expect(attributionMock.mock.calls).toEqual([
      [h.dbtx, 'hr-1', '2026-12'],
      [h.dbtx, 'jr-1', '2026-12'],
    ])
  })

  it('PR 5c: no attribution read for a month already claimed', async () => {
    const h = make({ admin: { id: 'a' }, hr, claims: [[]] })
    await h.svc.createMonthlySalaries('2026-12')
    expect(attributionMock).not.toHaveBeenCalled()
  })

  it('attributes to the real operator when an actor is passed (and never looks up an admin)', async () => {
    const h = make({ hr, insertedSalaryIds: ['sal-1'] })
    await h.svc.createMonthlySalaries('2026-10', ADMIN)
    expect(h.usersFindFirst).not.toHaveBeenCalled()
    expect(h.inserts[0]!.row).toMatchObject({ initializedBy: ADMIN.id })
    expect(h.inserts[1]!.row).toMatchObject({ createdBy: ADMIN.id })

    const imp = make({ hr, insertedSalaryIds: ['sal-1'] })
    await imp.svc.createMonthlySalaries('2026-10', IMPERSONATED)
    expect(imp.inserts[1]!.row).toMatchObject({ createdBy: 'real-admin' })
  })

  it('is idempotent: an already-claimed month inserts nothing and fires no hook', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, claims: [[], []] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.inserts.filter((i) => !('initializedBy' in i.row))).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('does not resurrect a legacy / cron salary that already exists for the receiver and month', async () => {
    const h = make({ admin: { id: 'a' }, hr, existingAutomatic: [{ id: 'old' }] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.inserts.filter((i) => !('initializedBy' in i.row))).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('fires no hook when the insert returns no row', async () => {
    const h = make({ admin: { id: 'a' }, hr, insertedSalaryIds: [undefined] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    // An empty RETURNING is a normal outcome, not a failure to log.
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('claims the month on the receiver and month pair and reads back only the marker id', async () => {
    const h = make({ admin: { id: 'a' }, hr })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.claimArgs).toEqual([
      {
        conflict: {
          target: [salaryMonthInitializations.receiverId, salaryMonthInitializations.salaryMonth],
        },
        returning: { id: salaryMonthInitializations.id },
      },
    ])
  })

  it('looks for an existing automatic SALARY of that receiver and month, id only', async () => {
    const h = make({ admin: { id: 'a' }, hr })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.automaticFindFirst).toHaveBeenCalledTimes(1)
    const query = h.automaticFindFirst.mock.calls[0]![0] as { where: never; columns: unknown }
    const { sql, params } = dialect.sqlToQuery(query.where)
    expect(params.slice(0, 3)).toEqual(['SALARY', 'hr-1', '2026-10'])
    expect(sql).toContain(`"${transactions.type.name}" = $1`)
    expect(query.columns).toEqual({ id: true })
  })

  it('writes no project key for a receiver without a project', async () => {
    const h = make({ admin: { id: 'a' }, hr })
    await h.svc.createMonthlySalaries('2026-10')
    const row = h.inserts.find((i) => !('initializedBy' in i.row))!.row
    expect(row).not.toHaveProperty('projectId')
  })

  it('selects only the id of the inserted salary row', async () => {
    const h = make({ admin: { id: 'a' }, hr, insertedSalaryIds: ['s1'] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(Object.keys(h.returningArgs[0] as object)).toEqual(['id'])
  })

  it('isolates a per-receiver failure: logs it, continues, then logs the aggregate', async () => {
    const hrTwo = [
      { id: 'hr-1', email: 'hr1@x', monthlySalary: '300' },
      { id: 'hr-2', email: 'hr2@x', monthlySalary: '310' },
    ]
    const h = make({
      admin: { id: 'a' },
      hr: hrTwo,
      junior: jr,
      insertedSalaryIds: ['s1', 's2', 's3'],
    })
    h.lifecycle.afterTransactionCreated
      .mockRejectedValueOnce(new Error('hook boom'))
      .mockRejectedValueOnce(new Error('hook boom 2'))
    await h.svc.createMonthlySalaries('2026-10')

    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledTimes(3)
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: failed for employee hr-1 month=2026-10',
      expect.stringContaining('hook boom'),
    )
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: 2 HR salary(ies) failed for month=2026-10. Failed employee ids: hr-1, hr-2',
    )
  })

  it('isolates a junior failure and aggregates it with the project in the per-row message', async () => {
    const jrTwo = [...jr, { id: 'jr-2', email: 'jr2@x', monthlySalary: '130', projectId: 'proj-2' }]
    const h = make({ admin: { id: 'a' }, junior: jrTwo, insertedSalaryIds: ['s1', 's2'] })
    h.lifecycle.afterTransactionCreated
      .mockRejectedValueOnce('plain string')
      .mockRejectedValueOnce('second')
    await h.svc.createMonthlySalaries('2026-10')

    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: failed for junior jr-1 project=proj-1 month=2026-10',
      'plain string',
    )
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: 2 JUNIOR salary(ies) failed for month=2026-10. Failed employee ids: jr-1, jr-2',
    )
  })

  it('names the database error in both per-receiver logs, without the bound values', async () => {
    const dbError = () =>
      Object.assign(new Error('Failed query: insert\nparams: 300'), {
        query: 'insert into "transactions" values ($1)',
        params: ['300'],
        cause: Object.assign(new Error('permission denied for table transactions'), {
          severity: 'ERROR',
          code: '42501',
        }),
      })
    const h = make({
      admin: { id: 'a' },
      hr: [{ id: 'hr-1', email: 'hr1@x', monthlySalary: '300' }],
      junior: jr,
      insertedSalaryIds: ['s1', 's2'],
    })
    h.lifecycle.afterTransactionCreated
      .mockRejectedValueOnce(dbError())
      .mockRejectedValueOnce(dbError())
    await h.svc.createMonthlySalaries('2026-10')

    const messages = errorSpy.mock.calls.map((call: unknown[]) => String(call[0]))
    for (const receiver of ['employee hr-1', 'junior jr-1 project=proj-1']) {
      expect(messages).toContainEqual(
        expect.stringMatching(
          new RegExp(
            `^createMonthlySalaries: failed for ${receiver} month=2026-10 db_error db_state=42501 `,
          ),
        ),
      )
    }
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('params: 300')
    // The error object itself carries the values in `params`, so no argument may be an object.
    expect(errorSpy.mock.calls.flat().filter((arg: unknown) => typeof arg !== 'string')).toEqual([])
  })

  const CRON_DAY = new Date(2026, 10, 1)
  const salaryRows = (h: Harness) => h.inserts.filter(({ row }) => !('initializedBy' in row))

  it('a cron tick releases its claim and creates nothing for a salary an ADMIN moved away', async () => {
    const h = make({
      admin: { id: 'a' },
      hr,
      junior: jr,
      claims: [[{ id: 'claim-hr' }], [{ id: 'claim-jr' }]],
      moved: [hr[0]!.id],
    })
    await h.svc.createMonthlySalaries('2026-10', undefined, CRON_DAY)

    expect(salaryRows(h).map(({ row }) => row['receiverId'])).toEqual([jr[0]!.id])
    expect(h.deletes).toHaveLength(1)
    expect(h.deletes[0]!.table).toBe(salaryMonthInitializations)
    expect(paramsOf(h.deletes[0]!.where)).toEqual(['claim-hr'])
    expect(h.salary.movedSalaryReceiverIds).toHaveBeenCalledWith(h.dbtx, '2026-10', CRON_DAY)
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledTimes(1)
  })

  it('books what the receiver has when the transaction runs, not what the list said', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, insertedSalaryIds: ['s-hr', 's-jr'] })
    const list = {
      hr: [{ ...hr[0]!, monthlySalary: '1' }],
      jr: [{ ...jr[0]!, monthlySalary: '1' }],
    }
    h.salary.resolveHrAccountantSalaryReceivers.mockResolvedValueOnce(list.hr)
    h.salary.resolveJuniorSalaryPopulation.mockResolvedValueOnce({
      receivers: list.jr,
      withoutSalary: [],
    })
    await h.svc.createMonthlySalaries('2026-10')

    const { monthlySalary: hrNow } = hr[0]!
    const { monthlySalary: jrNow } = jr[0]!
    expect(salaryRows(h).map(({ row }) => row['amount'])).toEqual([hrNow, jrNow])
    expect(
      h.lifecycle.afterTransactionCreated.mock.calls.map(
        ([, tx]) => (tx as { amount: string }).amount,
      ),
    ).toEqual([hrNow, jrNow])
    expect(h.salary.resolveHrAccountantSalaryReceivers).toHaveBeenLastCalledWith('2026-10', {
      dbtx: h.dbtx,
      receiverId: 'hr-1',
    })
    expect(h.salary.resolveJuniorSalaryPopulation).toHaveBeenLastCalledWith(
      '2026-10',
      { dbtx: h.dbtx, receiverId: 'jr-1' },
      false,
    )
  })

  it('creates nothing and gives the month back for a person who left since the list was read', async () => {
    const h = make({ admin: { id: 'a' }, claims: [[{ id: 'claim-hr' }], [{ id: 'claim-jr' }]] })
    h.salary.resolveHrAccountantSalaryReceivers.mockResolvedValueOnce(hr)
    h.salary.resolveJuniorSalaryPopulation.mockResolvedValueOnce({
      receivers: jr,
      withoutSalary: [],
    })
    await h.svc.createMonthlySalaries('2026-10')

    expect(salaryRows(h)).toEqual([])
    expect(h.deletes.map(({ where }) => paramsOf(where))).toEqual([['claim-hr'], ['claim-jr']])
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('a cron tick notifies the receivers an earlier tick failed to notify', async () => {
    const h = make({ admin: { id: 'a' }, unnotified: [{ id: 'tx-1' }, { id: 'tx-2' }] })
    await h.svc.createMonthlySalaries('2026-10', undefined, CRON_DAY)

    expect(h.lifecycle.notifyTransactionAdded.mock.calls).toEqual([
      ['tx-1', null],
      ['tx-2', null],
    ])
    expect(paramsOf(h.sweepWheres[0])).toEqual([
      'SALARY',
      '2026-10',
      'CRON',
      'PENDING',
      'TRANSACTION_ADDED',
    ])
  })

  it('an ADMIN backfill does not search for missed notifications', async () => {
    const h = make({ admin: { id: 'a' }, unnotified: [{ id: 'tx-1' }] })
    await h.svc.createMonthlySalaries('2026-10', ADMIN)
    expect(h.sweepWheres).toEqual([])
    expect(h.lifecycle.notifyTransactionAdded).not.toHaveBeenCalled()
  })

  it('without the cron day (ADMIN backfill) a moved salary does not block the month', async () => {
    const h = make({ admin: { id: 'a' }, hr, moved: [hr[0]!.id] })
    await h.svc.createMonthlySalaries('2026-10', ADMIN)

    expect(h.salary.movedSalaryReceiverIds).not.toHaveBeenCalled()
    expect(h.deletes).toEqual([])
    expect(salaryRows(h)).toHaveLength(1)
  })

  it('logs no aggregate error when nothing failed', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, insertedSalaryIds: ['s1', 's2'] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(errorSpy).not.toHaveBeenCalled()
  })
})
