/**
 * task-cascade-apply (task 3 of the paid-transaction-edit-cascade
 * decomposition) — UNIT double for `adminUpdateTransaction`'s cascade branch
 * and its private `applyEditCascade`.
 *
 * WHY THIS FILE EXISTS ALONGSIDE `cascade-apply.integration.spec.ts`: the
 * mutation gate drives Stryker against the UNIT suite only —
 * `apps/api/vitest.config.mts` structurally excludes every
 * `*.integration.spec.ts` from a non-integration run, so Stryker never sees
 * that file at all (`.claude/rules/common/mutation-gate-integration-specs.md`).
 * Without this double, every money-writing branch below reports
 * `NoCoverage`/`Survived` no matter how good the real-DB coverage is. The
 * integration spec keeps verifying the real thing against real Postgres; this
 * file is what makes the gate able to see the lines. Neither replaces the
 * other.
 *
 * The double captures the ORDER and the CONTENT of every write, which is what
 * three of the ADR's risks are actually about:
 *   - risk 13 (ABBA deadlock): `pending_obligations` → `lockCompanyAccount` →
 *     `transactions`, in that order and no other (addendum §1.9);
 *   - risk 14: the advisory lock is taken, exactly once, BEFORE any
 *     `transactions` write;
 *   - risks 1b / 16 / 17: WHICH rows get written and with WHAT number.
 *
 * The captured amounts are checked against a plan produced by the REAL
 * `resolveEditCascade` (never a re-implementation here) — a test that computed
 * the expected share the same way the code does would pass under any mutation
 * of that arithmetic.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { ForbiddenException, Logger } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { resolveEditCascade, computeCascadeVersion, type CascadeSnapshot } from '@crm/shared'

import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { pendingObligations, transactionAuditLog, transactions } from '../database/schema'
import type { TransactionsService } from './transactions.service'
import type { InvoicesService } from '../invoices/invoices.service'

const ADMIN: SessionUser = {
  id: '11111111-0000-4000-aa00-000000000001',
  email: 'cascade-apply-unit-admin@test.spec',
  displayName: 'Admin A',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}
const SENIOR_USER: SessionUser = { ...ADMIN, role: 'SENIOR' }

const SOURCE_ID = '22222222-0000-4000-bb00-000000000001'
const SENIOR_DERIV_ID = '33333333-0000-4000-8c00-000000000001'
const DROP_DERIV_ID = '33333333-0000-4000-8c00-000000000002'
const SENIOR_OBL_ID = '44444444-0000-4000-8d00-000000000001'
const DROP_OBL_ID = '44444444-0000-4000-8d00-000000000002'

const T_SOURCE = new Date('2026-08-01T00:00:00.000Z')
const T_DERIV = new Date('2026-08-02T00:00:00.000Z')
const T_OBL = new Date('2026-08-02T00:00:00.000Z')

const COMPANY_ACCOUNT = 'COMPANY_ACCOUNT'

// ---------------------------------------------------------------------------
// Row builders — DB-shaped rows (strings for numerics, Date for timestamps),
// exactly what `loadCascadeSnapshot` reads.
// ---------------------------------------------------------------------------

function sourceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SOURCE_ID,
    type: 'ADMIN_INCOME',
    status: 'PAID',
    amount: '1000.000000',
    currency: 'USDT',
    payoutRequestId: null,
    deletedAt: null,
    updatedAt: T_SOURCE,
    originalAmount: null,
    originalCurrency: null,
    exchangeRate: null,
    receiverLabel: 'Acme',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    receiverId: null,
    salaryMonth: null,
    notes: null,
    settledAmount: null,
    settledCurrency: null,
    ...overrides,
  }
}

/** A senior IOU that has NOT been settled — obligation still PENDING. */
function pendingDerivativeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SENIOR_DERIV_ID,
    type: 'SENIOR_PENDING_PAYOUT',
    status: 'PENDING_PAYMENT',
    amount: '260.000000',
    currency: 'USDT',
    updatedAt: T_DERIV,
    seniorSharePercent: 26,
    dropSharePercent: null,
    settledAmount: null,
    settledCurrency: null,
    settledSharePercent: null,
    fundingSource: null,
    // task-drop-topup (3b): the payment-fact triplet plus the receipt refs.
    // All NULL on a row that has never been paid — `loadCascadeSnapshot` reads
    // them off the same `d.*` row, so the double has to carry them too.
    originalAmount: null,
    originalCurrency: null,
    exchangeRate: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    txDate: new Date('2026-08-01T00:00:00.000Z'),
    deletedAt: null,
    sourceIncomeTransactionId: SOURCE_ID,
    ...overrides,
  }
}

/** A senior IOU that WAS settled from the company account — the revert case. */
function settledDerivativeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SENIOR_DERIV_ID,
    type: 'SENIOR_INCOME',
    status: 'PAID',
    amount: '260.000000',
    currency: 'USDT',
    updatedAt: T_DERIV,
    seniorSharePercent: null,
    dropSharePercent: null,
    settledAmount: '260.000000',
    settledCurrency: 'USDT',
    settledSharePercent: 26,
    fundingSource: COMPANY_ACCOUNT,
    // A SENIOR settle never stamps the triplet — `settleByAdmin` builds that
    // object only under `isDropObligation` (addendum 3b, 1.5). NULL here is the
    // real shape, not a convenience.
    originalAmount: null,
    originalCurrency: null,
    exchangeRate: null,
    receiptDocumentId: null,
    receiptExternalUrl: 'https://drive.google.com/file/senior-settle-receipt',
    txDate: T_DERIV,
    deletedAt: null,
    sourceIncomeTransactionId: SOURCE_ID,
    ...overrides,
  }
}

/**
 * A DROP IOU closed by a real company-funded settle — the shape task 3b makes
 * revertible for the first time.
 *
 * Unlike `settledDerivativeRow` this one CARRIES the payment-fact triplet:
 * `settleByAdmin` stamps it on EVERY drop settle (not only currency-changing
 * ones), which is exactly why a revert has to decide what to do with it.
 */
function settledDropDerivativeRow(overrides: Record<string, unknown> = {}) {
  return settledDerivativeRow({
    id: DROP_DERIV_ID,
    type: 'PAYOUT_DROP',
    amount: '100.000000',
    settledAmount: '100.000000',
    settledSharePercent: 10,
    settledCurrency: 'USDT',
    fundingSource: COMPANY_ACCOUNT,
    originalAmount: '100.000000',
    originalCurrency: 'USDT',
    exchangeRate: '1.00000000',
    receiptDocumentId: null,
    receiptExternalUrl: 'https://etherscan.io/tx/0xfirstdroppayment',
    ...overrides,
  })
}

function obligationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SENIOR_OBL_ID,
    sourceTransactionId: SENIOR_DERIV_ID,
    closingTransactionId: null,
    status: 'PENDING',
    amount: '260.000000',
    currency: 'USDT',
    updatedAt: T_OBL,
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// The DB double.
// ---------------------------------------------------------------------------

type Op =
  | { kind: 'select'; table: string; projection: unknown }
  | { kind: 'returning'; table: string; projection: unknown }
  | { kind: 'lock'; table: string; projection: unknown; where: unknown[] }
  | { kind: 'advisory' }
  | { kind: 'update'; table: string; set: Record<string, unknown>; where: unknown[] }
  | { kind: 'insert'; table: string; values: Record<string, unknown> }

/**
 * The bound parameters of an UPDATE's WHERE clause, compiled by the REAL
 * Postgres dialect drizzle itself uses. Needed because two different
 * `pending_obligations` UPDATEs run in one edit — the source row's own #598
 * sync and the cascade's writes on the derivatives — and they are
 * distinguishable only by WHICH rows they target.
 *
 * `sqlToQuery` rather than an `inspect()` substring search: drizzle pgEnum
 * columns carry every enum value as static AST metadata, so a substring search
 * "finds" 'PENDING' regardless of what is actually bound (the trap documented
 * in company-account-balance-currency.spec.ts).
 */
function whereParams(clause: unknown): unknown[] {
  try {
    return new PgDialect().sqlToQuery(clause as SQL).params
  } catch {
    return []
  }
}

function tableName(t: unknown): string {
  if (t === transactions) return 'transactions'
  if (t === pendingObligations) return 'pending_obligations'
  if (t === transactionAuditLog) return 'transaction_audit_log'
  return 'unknown'
}

/** An object that is BOTH awaitable and further chainable (drizzle builders are). */
function thenable<T>(value: T, extra: Record<string, unknown> = {}) {
  return {
    ...extra,
    then: (res: (v: T) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(value).then(res, rej),
  }
}

interface DbleConfig {
  source?: Record<string, unknown> | undefined
  derivatives?: Array<Record<string, unknown>> | undefined
  obligations?: Array<Record<string, unknown>> | undefined
  signatures?: Array<{ transactionId: string }>
  /** Rows returned by the conditional revert UPDATE on pending_obligations. */
  revertClaimRows?: Array<{ id: string }>
  /** What the source row's own open obligation UPDATE returns. */
  openObligationRows?: Array<{ id: string; currency: string }>
  /** Rows returned by the main transactions UPDATE (empty ⇒ "row was deleted"). */
  mainUpdateRows?: Array<{ id: string }>
  /**
   * Rows returned by the AC5 branch's `transactions` UPDATE — the one scoped to
   * `status = 'PENDING_PAYMENT'` (SR-M-1). Empty ⇒ the row left that status
   * under us, which must abort the whole edit rather than leave the obligation
   * updated and the transaction not.
   */
  derivativeUpdateRows?: Array<{ id: string }>
  /**
   * Per-call answers for `transactions.findFirst`. Call 1 is the
   * pre-transaction read in `adminUpdateTransaction`; call 2 is
   * `loadCascadeSnapshot`'s own read INSIDE the transaction. Lets a test make
   * the row vanish between the two.
   */
  sourceReads?: Array<Record<string, unknown> | undefined>
}

function makeDouble(cfg: DbleConfig = {}) {
  const ops: Op[] = []
  const source = cfg.source ?? sourceRow()
  const derivatives = cfg.derivatives ?? []
  const obligations = cfg.obligations ?? []
  const signatures = cfg.signatures ?? []
  let sourceReadCall = 0

  const relationalQueries = {
    transactions: {
      findFirst: vi.fn(async () => (cfg.sourceReads ? cfg.sourceReads[sourceReadCall++] : source)),
      findMany: vi.fn(async () => derivatives),
    },
    pendingObligations: { findMany: vi.fn(async (_args?: unknown) => obligations) },
    invoiceSignatures: { findMany: vi.fn(async () => signatures) },
  }

  const dbtx = {
    query: relationalQueries,
    execute: vi.fn(async () => {
      ops.push({ kind: 'advisory' })
      return undefined
    }),
    select: vi.fn((projection: unknown) => ({
      from: (t: unknown) => ({
        where: (clause: unknown) => {
          ops.push({ kind: 'select', table: tableName(t), projection })
          // Awaited directly ⇒ the id-discovery read. Chained through
          // `.orderBy().for()` ⇒ a lock acquisition.
          return thenable(
            t === transactions ? derivatives.map((d) => ({ id: d.id as string })) : [],
            {
              orderBy: () => ({
                for: (strength: string) => {
                  ops.push({
                    kind: 'lock',
                    table: `${tableName(t)}:${strength}`,
                    projection,
                    where: whereParams(clause),
                  })
                  return Promise.resolve([])
                },
              }),
            },
          )
        },
      }),
    })),
    update: vi.fn((t: unknown) => ({
      set: (patch: Record<string, unknown>) => ({
        where: (clause: unknown) => {
          ops.push({ kind: 'update', table: tableName(t), set: patch, where: whereParams(clause) })
          // Routed by CONTENT, never by call position: the revert claim is the
          // one pending_obligations UPDATE that flips status back to PENDING.
          const whereBinds = whereParams(clause)
          const rows =
            tableName(t) === 'pending_obligations' && patch.status === 'PENDING'
              ? (cfg.revertClaimRows ?? [{ id: SENIOR_OBL_ID }])
              : tableName(t) === 'transactions' && patch.type === undefined
                ? // The AC5 derivative write and the SOURCE row's own edit are
                  // both "no type change"; they are told apart by WHICH row the
                  // WHERE binds.
                  whereBinds.includes(SOURCE_ID)
                  ? (cfg.mainUpdateRows ?? [{ id: SOURCE_ID }])
                  : (cfg.derivativeUpdateRows ?? [{ id: 'affected' }])
                : tableName(t) === 'pending_obligations' && whereBinds.includes(SOURCE_ID)
                  ? (cfg.openObligationRows ?? [{ id: 'affected', currency: 'USDT' }])
                  : [{ id: 'affected' }]
          return thenable(rows, {
            returning: (proj: unknown) => {
              ops.push({ kind: 'returning', table: tableName(t), projection: proj })
              return Promise.resolve(rows)
            },
          })
        },
      }),
    })),
    insert: vi.fn((t: unknown) => ({
      values: (values: Record<string, unknown>) => {
        ops.push({ kind: 'insert', table: tableName(t), values })
        return thenable([{ id: 'inserted' }], {
          returning: () => Promise.resolve([{ id: 'inserted' }]),
        })
      },
    })),
  }

  const db = {
    db: {
      ...dbtx,
      transaction: vi.fn(async (cb: (tx: typeof dbtx) => Promise<unknown>) => cb(dbtx)),
    },
  }

  return { db: db as never, ops, dbtx, relationalQueries }
}

/**
 * Builds the SAME snapshot `loadCascadeSnapshot` would build from the given
 * rows, so a test can call the REAL resolver for its expectations instead of
 * re-deriving a share by hand.
 */
function snapshotFrom(cfg: {
  source?: Record<string, unknown> | undefined
  derivatives?: Array<Record<string, unknown>> | undefined
  obligations?: Array<Record<string, unknown>> | undefined
}): CascadeSnapshot {
  const source = cfg.source ?? sourceRow()
  const derivatives = cfg.derivatives ?? []
  const obligations = cfg.obligations ?? []
  const oblByDeriv = new Map(obligations.map((o) => [o.sourceTransactionId as string, o]))
  return {
    source: {
      id: source.id as string,
      type: source.type as string,
      status: source.status as string,
      amount: Number(source.amount),
      currency: source.currency as 'USDT',
      payoutRequestId: source.payoutRequestId as string | null,
      updatedAt: (source.updatedAt as Date).toISOString(),
      hasSignedInvoice: false,
      originalAmount: source.originalAmount === null ? null : Number(source.originalAmount),
      originalCurrency: (source.originalCurrency ?? null) as 'USD' | null,
      exchangeRate: (source.exchangeRate ?? null) as string | null,
      settledAmount:
        source.settledAmount === null || source.settledAmount === undefined
          ? null
          : Number(source.settledAmount),
      settledCurrency: (source.settledCurrency ?? null) as 'USDT' | null,
      hasClosedObligation: (cfg.obligations ?? []).some(
        (o) =>
          o.status === 'PAID' &&
          (o.sourceTransactionId === source.id || o.closingTransactionId === source.id),
      ),
    },
    derivatives: derivatives.map((d) => {
      const o = oblByDeriv.get(d.id as string)
      return {
        id: d.id as string,
        type: d.type as string,
        receiverName: null,
        status: d.status as string,
        amount: Number(d.amount),
        currency: d.currency as 'USDT',
        updatedAt: (d.updatedAt as Date).toISOString(),
        sharePercent: (d.seniorSharePercent ?? d.dropSharePercent ?? null) as number | null,
        settledAmount: d.settledAmount === null ? null : Number(d.settledAmount),
        settledCurrency: d.settledCurrency as 'USDT' | null,
        settledSharePercent: d.settledSharePercent as number | null,
        fundingSource: d.fundingSource as string | null,
        originalAmount: d.originalAmount === null ? null : Number(d.originalAmount),
        originalCurrency: d.originalCurrency as 'USDT' | null,
        exchangeRate: d.exchangeRate as string | null,
        receiptDocumentId: d.receiptDocumentId as string | null,
        receiptExternalUrl: d.receiptExternalUrl as string | null,
        txDate: (d.txDate as Date).toISOString(),
        hasSignedInvoice: false,
        obligation: o
          ? {
              id: o.id as string,
              status: o.status as 'PENDING' | 'PAID' | 'CANCELLED',
              amount: Number(o.amount),
              currency: o.currency as 'USDT',
              updatedAt: (o.updatedAt as Date).toISOString(),
            }
          : null,
      }
    }),
  }
}

function stubFindOne(svc: TransactionsService) {
  vi.spyOn(svc, 'findOne').mockResolvedValue({ id: SOURCE_ID } as never)
}

function makeInvoicesSpy() {
  return {
    autoCreateForPayout: vi.fn().mockResolvedValue(undefined),
    autoCreateForIncome: vi.fn().mockResolvedValue(undefined),
    autoCreateForSeniorPayout: vi.fn().mockResolvedValue(undefined),
    autoCreateForSalary: vi.fn().mockResolvedValue(undefined),
    voidAndReissueInvoiceForAmountEdit: vi.fn().mockResolvedValue(undefined),
    reissueSalaryInvoiceIfVoided: vi.fn().mockResolvedValue('NOT_NEEDED'),
    canRepairSalaryInvoice: vi.fn().mockResolvedValue(true),
  } as unknown as InvoicesService
}

/** Writes to `transactions` that flip a derivative's type/status (the revert). */
function derivativeWrites(ops: Op[]) {
  return ops.filter(
    (o): o is Extract<Op, { kind: 'update' }> =>
      o.kind === 'update' && o.table === 'transactions' && o.set.type !== undefined,
  )
}

/** Every UPDATE on `table` whose WHERE binds one of the given ids. */
function updatesTargeting(ops: Op[], table: string, ...ids: string[]) {
  return ops.filter(
    (o): o is Extract<Op, { kind: 'update' }> =>
      o.kind === 'update' && o.table === table && ids.some((id) => o.where.includes(id)),
  )
}

function journalEntries(ops: Op[], action: string) {
  return ops.filter(
    (o): o is Extract<Op, { kind: 'insert' }> =>
      o.kind === 'insert' && o.table === 'transaction_audit_log' && o.values.action === action,
  )
}

beforeEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// AC1 — BIZ-18 is narrowed to currency + salaryMonth, never to amount.
// ---------------------------------------------------------------------------

describe('AC1: BIZ-18 narrowed surgically', () => {
  it('still refuses a CURRENCY change on a PAID row', async () => {
    const { db } = makeDouble()
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { currency: 'EUR' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_CURRENCY_LOCKED', statusCode: 400 },
    })
  })

  it('still refuses a SALARY MONTH change on a PAID row', async () => {
    const { db } = makeDouble({ source: sourceRow({ salaryMonth: '2026-07' }) })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { salaryMonth: '2026-08' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_SALARY_MONTH_LOCKED', statusCode: 400 },
    })
  })

  it('a metadata-only edit on a PAID row is still allowed and needs no preview token', async () => {
    const { db, ops } = makeDouble()
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'corrected' }, ADMIN)
    expect(ops.some((o) => o.kind === 'advisory')).toBe(false)
  })

  it('non-ADMIN is refused before anything is read', async () => {
    const { db } = makeDouble()
    const svc = makeTransactionsService({ db })
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000 }, SENIOR_USER),
    ).rejects.toBeInstanceOf(ForbiddenException)
  })

  // Mutation gate (i18n stage 4 Task 2): every other test in this describe
  // has `transactions.findFirst` resolve a real row, so the `!tx` NOT_FOUND
  // guard's FALSE branch was never exercised.
  it('transaction row not found → FINANCE_TRANSACTION_NOT_FOUND', async () => {
    const { db } = makeDouble({ sourceReads: [undefined] })
    const svc = makeTransactionsService({ db })
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000 }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_FOUND', statusCode: 404 },
    })
  })
})

// ---------------------------------------------------------------------------
// AC2 — the preview token is mandatory and is checked under lock.
// ---------------------------------------------------------------------------

describe('AC2: mandatory preview + optimistic lock', () => {
  it('a PAID amount edit WITHOUT cascadeVersion is refused, and nothing is written', async () => {
    const { db, ops } = makeDouble()
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000 }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW', statusCode: 400 },
    })
    expect(ops).toEqual([])
  })

  it('the refusal text names the reason AND the action that now exists — open the preview', async () => {
    const { db } = makeDouble()
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000 }, ADMIN)).rejects.toThrow(
      "Changing a paid transaction's amount recalculates shares and obligations — open the preview first",
    )
  })

  it('a STALE cascadeVersion is a 409 and writes nothing', async () => {
    const { db, ops } = makeDouble({
      derivatives: [pendingDerivativeRow()],
      obligations: [obligationRow()],
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(
        SOURCE_ID,
        { amount: 2000, cascadeVersion: 'src:stale:2020-01-01T00:00:00.000Z' },
        ADMIN,
      ),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_CASCADE_PREVIEW_STALE', statusCode: 409 },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('a MATCHING cascadeVersion is accepted and the edit goes through', async () => {
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    expect(derivativeWrites(ops)).toHaveLength(0) // still-PENDING branch keeps the type
    expect(ops.some((o) => o.kind === 'update' && o.table === 'pending_obligations')).toBe(true)
  })

  it('a non-PAID amount edit needs no token at all (the guard is about settled rows)', async () => {
    const { db, ops } = makeDouble({ source: sourceRow({ status: 'VALIDATED' }) })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000 }, ADMIN)
    expect(ops.some((o) => o.kind === 'advisory')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// AC3 / risks 13-14 — lock order and the advisory lock.
// ---------------------------------------------------------------------------

describe('AC3: lock order pending_obligations → lockCompanyAccount → transactions', () => {
  function orderedLockOps(ops: Op[]) {
    return ops
      .filter((o) => o.kind === 'lock' || o.kind === 'advisory')
      .map((o) => (o.kind === 'advisory' ? 'advisory' : o.table))
  }

  it('takes the three locks in exactly the mandated order (addendum §1.9)', async () => {
    const derivatives = [settledDerivativeRow()]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    expect(orderedLockOps(ops)).toEqual([
      'pending_obligations:update',
      'advisory',
      'transactions:update',
    ])
  })

  it('takes the company-account advisory lock exactly once, BEFORE any transactions write', async () => {
    const derivatives = [settledDerivativeRow()]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const advisoryAt = ops.findIndex((o) => o.kind === 'advisory')
    const firstTxWriteAt = ops.findIndex((o) => o.kind === 'update' && o.table === 'transactions')
    expect(ops.filter((o) => o.kind === 'advisory')).toHaveLength(1)
    expect(advisoryAt).toBeGreaterThanOrEqual(0)
    expect(advisoryAt).toBeLessThan(firstTxWriteAt)
  })
})

// ---------------------------------------------------------------------------
// AC4 — blocking conditions refuse the WHOLE cascade before any write.
// ---------------------------------------------------------------------------

describe('AC4: blocking conditions', () => {
  it('NO_SHARE_SNAPSHOT (no percent to recompute from) refuses the whole edit', async () => {
    const derivatives = [
      settledDerivativeRow({ settledSharePercent: null, seniorSharePercent: null }),
    ]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    // The message must name THIS reason — otherwise the test would also pass
    // on the pre-change behaviour, where BIZ-18 refused every PAID amount edit
    // wholesale and the specific refusal did not exist yet.
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
      // COPY-H-2 (PR #704 fix-round 1): the row id used to travel in
      // `params.rowId` — it is now server-log-only (see `this.logger.warn`
      // at the throw site), so the envelope carries no params for this code.
    ).rejects.toMatchObject({
      response: {
        code: 'FINANCE_DERIVATIVE_ROW_NO_SHARE_SNAPSHOT',
        statusCode: 400,
        params: undefined,
      },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
    // Mutation gate (COPY-H-2, fix-round 1): pins the log message content —
    // this is the ONLY remaining place the row id is diagnosable from.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(`Derivative row ${SENIOR_DERIV_ID}: no share-percent snapshot`),
    )
  })

  it('OBLIGATION_CURRENCY_MISMATCH refuses the whole edit (backlog 95)', async () => {
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow({ currency: 'EUR' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).rejects.toMatchObject({
      response: {
        code: 'FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH',
        statusCode: 400,
        params: undefined,
      },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
    // Mutation gate (COPY-H-2, fix-round 1): pins the log message content.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `Derivative row ${SENIOR_DERIV_ID}: obligation currency mismatch with source`,
      ),
    )
  })

  it('ONE bad derivative blocks the OTHER, healthy one too — the cascade is all-or-nothing', async () => {
    const derivatives = [
      pendingDerivativeRow(),
      pendingDerivativeRow({
        id: DROP_DERIV_ID,
        type: 'DROP_PENDING_PAYOUT',
        seniorSharePercent: null,
        dropSharePercent: null,
      }),
    ]
    const obligations = [
      obligationRow(),
      obligationRow({ id: DROP_OBL_ID, sourceTransactionId: DROP_DERIV_ID }),
    ]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).rejects.toThrow(/no saved percentage/i)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  /**
   * AC15 / addendum §1.14 (SR-M-3). REVERSES a first-round assumption of this
   * task, which called `NON_USDT_CURRENCY` non-blocking. That reasoning rested
   * on "the top-up works"; for drop it does not, so the premise went and the
   * conclusion with it. Reverting a row whose remainder is not computable
   * leaves an obligation nobody can close — and a reopened obligation is a
   * claim of a debt to a person, not a bookkeeping detail.
   */
  it('AC15: a settled obligation whose accumulator is in another currency BLOCKS — its remainder is not computable', async () => {
    // A SENIOR obligation closed in USD against a USDT income — BIZ-03 allows
    // both currencies for a senior settle, so this is an ordinary reachable
    // state, and it isolates the currency case from the drop case below.
    // `fundingSource: null` because a non-USDT settle is by construction
    // ADMIN_PERSONAL (addendum §1.5).
    const derivatives = [settledDerivativeRow({ settledCurrency: 'USD', fundingSource: null })]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).rejects.toThrow(/a manual reconciliation is needed/)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
    // Mutation gate (COPY-H-2, fix-round 1): pins the log message content —
    // both currencies, not just the code path.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `Derivative row ${SENIOR_DERIV_ID}: currency pair unresolvable (settled=USD, new=USDT)`,
      ),
    )
  })

  /**
   * REMOVED by task-drop-topup (task 3b): three tests here used to pin AC15(a)
   * — "a settled DROP obligation blocks even in matching currency". That
   * refusal IS what 3b lifts, so keeping tests of it would pin the defect. Its
   * law ("never revert what cannot be closed again") is now carried by four
   * narrower refusals, each with its own tests:
   *   - AC15(b) / OBLIGATION_CURRENCY_MISMATCH — the cases around this note,
   *     plus "AC15(b) did not leave with (a)" in the task 3b block at the end
   *     of this file;
   *   - AC9 (unknown accumulator) — its own describe at the end of this file;
   *   - the funding-source / payer guard — `settleByAdmin`'s own specs;
   *   - the `max(newAmount, settledAmount)` floor — the SR-M-6 describe above.
   */

  it('AC15: the currency refusal spells out both units and what it means', async () => {
    const derivatives = [settledDerivativeRow({ settledCurrency: 'USD', fundingSource: null })]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    let caught: unknown
    try {
      await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    } catch (e) {
      caught = e
    }
    const message = (caught as Error).message
    expect(message).toContain('USD')
    expect(message).toContain('USDT')
  })

  it('AC15: an accumulator with NO currency label at all is described as unknown, not as null', async () => {
    // "There is no label" is not "the label matches" — the resolver already
    // treats it as a mismatch, and the refusal has to read like a sentence.
    const derivatives = [settledDerivativeRow({ settledCurrency: null, fundingSource: null })]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).rejects.toThrow(/UNKNOWN/)
    // Mutation gate (COPY-H-2, fix-round 1): the log line has its OWN
    // `?? 'UNKNOWN'` fallback (independent of the one in `apiError`'s
    // `params`) — pin it too, or a mutant there survives unnoticed.
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('settled=UNKNOWN'))
  })

  it('AC15: the dead-end checks apply ONLY to a revert — an OPEN obligation with a foreign accumulator still updates', async () => {
    // A row settled in USD and reverted earlier: its obligation is open again,
    // so nothing is being reverted now and there is no dead end to walk into.
    // Gating the checks on `needsReconfirm` is what keeps this case working.
    const derivatives = [
      pendingDerivativeRow({
        settledAmount: '260.000000',
        settledCurrency: 'USD',
        settledSharePercent: 26,
      }),
    ]
    const obligations = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    expect(updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)).toHaveLength(1)
  })

  it('AC15: the currency check looks at THAT warning, not at "any warning at all"', async () => {
    // A reverting derivative carrying a DIFFERENT warning (a counterparty-
    // signed invoice) must still go through: the cascade voids and re-issues
    // the invoice, it does not refuse over it.
    const derivatives = [settledDerivativeRow()]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({
      derivatives,
      obligations,
      signatures: [{ transactionId: SENIOR_DERIV_ID }],
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    expect(derivativeWrites(ops)).toHaveLength(1)
  })

  it('AC15: a SENIOR revert in matching currency is unaffected by either dead-end check', async () => {
    const derivatives = [settledDerivativeRow()]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    expect(derivativeWrites(ops)).toHaveLength(1)
  })

  it('refuses an amount edit on a row that already records a FACT of payment (ADR AC5 §5)', async () => {
    // `originalAmount` non-null ⇒ `exchangeRate = amount / originalAmount` is
    // stored on the row. BIZ-18 used to block this; narrowing it must not
    // open it.
    const { db, ops } = makeDouble({ source: sourceRow({ originalAmount: '41500.000000' }) })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ source: sourceRow({ originalAmount: '41500.000000' }) }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).rejects.toThrow(/recorded together with the transfer rate/)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// AC13 / test-AC 18b — the edited row may itself stand in a ledger term.
//
// SR-H-1: a settled senior row is editable through every existing guard — the
// flip clears `payoutRequestId` (guard 2 lets it through) and leaves
// `originalAmount` NULL on the senior branch (the C2 guard lets it through) —
// while term 7 debits the company account by that row's `amount`. Editing it
// down raises the balance by the difference. AC6's reconciliation cannot see
// it: that walks `plan.derivatives`, and here the edited row IS the source.
//
// The rule: an amount edit is allowed when `amount` is OUR OWN record of a
// figure, and refused when the number has a SECOND CARRIER the edit does not
// move.
// ---------------------------------------------------------------------------

describe('AC13: the edited row must not itself be a ledger fact', () => {
  async function attemptEdit(sourceOverrides: Record<string, unknown>, cfg: DbleConfig = {}) {
    const source = sourceRow(sourceOverrides)
    const { db, ops } = makeDouble({ ...cfg, source })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ source, derivatives: cfg.derivatives, obligations: cfg.obligations }),
    )
    const result = svc.adminUpdateTransaction(
      SOURCE_ID,
      { amount: 26, cascadeVersion: version },
      ADMIN,
    )
    return { result, ops }
  }

  // ── the four predicates, one test each ────────────────────────────────────

  it('refuses a row carrying a fact-of-payment triplet (original_amount)', async () => {
    const { result, ops } = await attemptEdit({ originalAmount: '41500.000000' })
    await expect(result).rejects.toThrow(/recorded together with the transfer rate/)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('refuses a row carrying an accumulator of actual payouts (settled_amount)', async () => {
    // The SR-H-1 shape exactly: a flipped SENIOR_INCOME. No originalAmount, no
    // payoutRequestId — every pre-existing guard waves it through.
    const { result, ops } = await attemptEdit({
      type: 'SENIOR_INCOME',
      settledAmount: '260.000000',
      originalAmount: null,
      payoutRequestId: null,
    })
    await expect(result).rejects.toMatchObject({
      response: { code: 'FINANCE_SETTLED_AMOUNT_LOCKED', statusCode: 400 },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('refuses a legacy row closed BEFORE the accumulator column existed', async () => {
    // `settled_amount` is null (pre-#599) but the row still closes an
    // obligation. The obligation is keyed on `source_transaction_id = the row
    // itself`, which is correct because a settle flips the row in place.
    const { result, ops } = await attemptEdit(
      { type: 'SENIOR_INCOME', settledAmount: null },
      {
        obligations: [obligationRow({ sourceTransactionId: SOURCE_ID, status: 'PAID' })],
      },
    )
    await expect(result).rejects.toMatchObject({
      response: { code: 'FINANCE_CLOSING_ROW_AMOUNT_LOCKED', statusCode: 400 },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('refuses a company deposit — its figure was observed on-chain', async () => {
    const { result, ops } = await attemptEdit({ type: 'COMPANY_DEPOSIT' })
    await expect(result).rejects.toMatchObject({
      response: { code: 'FINANCE_ONCHAIN_DEPOSIT_AMOUNT_LOCKED', statusCode: 400 },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  // ── the negatives, which matter just as much ──────────────────────────────
  //
  // Without these AC13 could quietly kill the whole feature and no test would
  // notice: these three types have NO second carrier, so an edit there means
  // "we wrote down the wrong number" and the ledger is obliged to follow.

  for (const editableType of ['ADMIN_INCOME', 'EXPENSE', 'DIVIDEND_TO_ADMIN'] as const) {
    it(`still allows editing a PAID ${editableType} — it has no second carrier of the amount`, async () => {
      const { result, ops } = await attemptEdit({ type: editableType })
      await expect(result).resolves.toBeDefined()
      expect(ops.some((o) => o.kind === 'update' && o.table === 'transactions')).toBe(true)
    })
  }

  it('an OPEN obligation on the edited row does not block it — that is the ordinary IOU case', async () => {
    // Only `status = 'PAID'` counts. An open obligation on the row is exactly
    // what #598 keeps in step with it, and blocking here would break L3's fix.
    const { result } = await attemptEdit(
      { type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' },
      { obligations: [obligationRow({ sourceTransactionId: SOURCE_ID, status: 'PENDING' })] },
    )
    await expect(result).resolves.toBeDefined()
  })

  /**
   * The trap AC13 names explicitly. The cascade writes `amount` on derivatives
   * whose `settledAmount` is non-null constantly — that is AC5/AC6, its
   * ordinary work. If this predicate were hoisted into a shared helper and
   * called from `applyEditCascade`, the cascade would start refusing itself.
   * Both directions, one test each.
   */
  it('the predicate applies ONLY to the edited row: a derivative with an accumulator is still reverted', async () => {
    const derivatives = [settledDerivativeRow()] // settledAmount = 260
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    expect(derivativeWrites(ops)).toHaveLength(1)
  })

  it('…while editing that SAME derivative row directly is refused', async () => {
    const { result } = await attemptEdit({
      id: SOURCE_ID,
      type: 'SENIOR_INCOME',
      settledAmount: '260.000000',
    })
    await expect(result).rejects.toMatchObject({
      response: { code: 'FINANCE_SETTLED_AMOUNT_LOCKED', statusCode: 400 },
    })
  })

  it('only a CLOSED obligation on the edited row counts — an open one is the ordinary IOU case', async () => {
    // The predicate is `status === 'PAID'`, not "an obligation exists". An OPEN
    // obligation on the edited row is exactly what #598 keeps in step with it,
    // so treating mere existence as disqualifying would undo L3's fix.
    const source = sourceRow({ type: 'ADMIN_INCOME', status: 'PAID' })
    const { db } = makeDouble({
      source,
      obligations: [obligationRow({ sourceTransactionId: SOURCE_ID, status: 'PENDING' })],
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({
        source,
        obligations: [obligationRow({ sourceTransactionId: SOURCE_ID, status: 'PENDING' })],
      }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 26, cascadeVersion: version }, ADMIN),
    ).resolves.toBeDefined()
  })

  /**
   * SR-H-3 (security-review round 3) — the SAME predicate, for the epoch
   * BEFORE the settle-in-place ADR of 2026-07-14.
   *
   * Back then closing an obligation INSERTED a second transaction instead of
   * flipping the IOU on the spot, so on such a row
   * `source_transaction_id !== closing_transaction_id`: the former points at
   * the still-hanging IOU, the latter at the row that paid it. Keying only on
   * `source_transaction_id` therefore never finds the obligation the EDITED
   * row closed — and the other three predicates are empty for that same
   * population by construction (`original_amount` landed 2026-08-05 and
   * `settled_amount` 2026-08-22, both explicitly "no backfill by design").
   * A legacy row would pass all four and stay editable, with exactly the
   * vanishing debit AC13 exists to prevent.
   *
   * A one-time data-fix DID re-point some of these rows on production
   * (`2026-07-15_settle_phantom_cleanup_auto.sql`, applied in PR #382 and then
   * de-wired). It does not cover this case: its repoint is scoped to
   * obligations whose OLD source row is still a `*_PENDING_PAYOUT` in
   * `PENDING_PAYMENT` — a phantom IOU it was about to delete. Anything else
   * keeps `closing <> source` to this day. The predicate is made independent
   * of what that script reached, rather than depending on it.
   */
  it('refuses a row that closed an obligation in the PRE-flip epoch (source ≠ closing id)', async () => {
    const legacyIou = '55555555-0000-4000-8e00-000000000001'
    const { result, ops } = await attemptEdit(
      // Every pre-existing guard is blind to this row on purpose: no
      // fact-of-payment triplet, no accumulator, no payout request.
      { type: 'SENIOR_INCOME', settledAmount: null, originalAmount: null, payoutRequestId: null },
      {
        obligations: [
          obligationRow({
            id: '44444444-0000-4000-8d00-000000000009',
            sourceTransactionId: legacyIou,
            closingTransactionId: SOURCE_ID,
            status: 'PAID',
          }),
        ],
      },
    )
    await expect(result).rejects.toMatchObject({
      response: { code: 'FINANCE_CLOSING_ROW_AMOUNT_LOCKED', statusCode: 400 },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('a legacy obligation the row closed but did NOT settle (CANCELLED) does not block it', async () => {
    // `status === 'PAID'` is the whole predicate on both keys. A cancelled
    // obligation was written off, not paid — no money stands behind it, so
    // nothing pins the row's amount.
    const legacyIou = '55555555-0000-4000-8e00-000000000002'
    const { result } = await attemptEdit(
      { type: 'ADMIN_INCOME' },
      {
        obligations: [
          obligationRow({
            id: '44444444-0000-4000-8d00-00000000000a',
            sourceTransactionId: legacyIou,
            closingTransactionId: SOURCE_ID,
            status: 'CANCELLED',
          }),
        ],
      },
    )
    await expect(result).resolves.toBeDefined()
  })

  it('the obligations read reaches rows keyed by closing_transaction_id, not only by source', async () => {
    // The JS predicate above can only refuse a row the QUERY brought back.
    // Without the `closing_transaction_id` disjunct in the WHERE, real
    // Postgres returns nothing for a legacy obligation and the guard is blind
    // no matter how the predicate is written. The unit double answers every
    // `findMany` with the same canned list, so what is asserted here is that
    // the clause BINDS the source id on that second key; the round-trip that
    // proves the rows actually come back is the integration spec's
    // (`mutation-gate-integration-specs.md`).
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db, relationalQueries } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const call = relationalQueries.pendingObligations.findMany.mock.calls[0]![0] as {
      where: unknown
    }
    const bound = whereParams(call.where)
    // Twice: once in the `source_transaction_id` list, once as the
    // `closing_transaction_id` equality. Plus the 'PAID' literal that scopes
    // the second key.
    expect(bound.filter((v) => v === SOURCE_ID)).toHaveLength(2)
    expect(bound).toContain('PAID')
  })

  it('the obligations read covers the SOURCE id as well as every derivative id', async () => {
    // AC13's data comes from the query that already runs — no second
    // round-trip. If the id list were emptied, the source could never be found
    // to be a closed obligation and the guard would be blind.
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db, relationalQueries } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const call = relationalQueries.pendingObligations.findMany.mock.calls[0]![0] as {
      where: unknown
    }
    const bound = whereParams(call.where)
    expect(bound).toContain(SOURCE_ID)
    expect(bound).toContain(SENIOR_DERIV_ID)
  })
})

// ---------------------------------------------------------------------------
// SR-M-1 / SR-M-2 — one rule, one condition, one number.
// ---------------------------------------------------------------------------

/**
 * SR-M-1 and SR-M-2 (review round 4) are the same defect seen from two sides:
 * the accumulator floor was applied on "an amount was SENT", while the second
 * stored copy and the journal keyed on "the amount CHANGED".
 *
 * The reachable shape is a row whose stored `amount` is BELOW its accumulator
 * — legacy, and exactly what the AC6 invariant check exists to notice. The
 * edit form then sent its full state (see the BIZ-18 comment), so editing a
 * NOTE re-sent the unchanged amount. (It now sends only the changed fields; the
 * API still accepts an unchanged amount.) The floor then rewrote
 * `transactions.amount` from 100 to 260 while `pending_obligations.amount`
 * stayed at 100 and the journal recorded nothing: the L3 divergence that task
 * 0 exists to close, re-opened by the fix for a different finding, silently.
 *
 * SR-M-2 is the same number seen through the preview: it showed 100 while the
 * write stored 260. CR-M-1 unified the REFUSALS across the two entrances but
 * not the FIGURE, so risk 1 of the ADR's AC6 came back on the source amount.
 *
 * The resolution is one description: the floor lives in `@crm/shared`, the
 * resolver reports the floored figure as `newSourceAmount`, and the service
 * decides "did it change" against that same floored figure — so the second
 * copy and the journal move with it, and the preview shows the number that
 * will actually be stored.
 */
describe('SR-M-1: the floor, the second copy and the journal share one condition', () => {
  /** Legacy shape: stored amount BELOW the accumulator. */
  function belowAccumulatorRow(overrides: Record<string, unknown> = {}) {
    return sourceRow({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      amount: '100.000000',
      settledAmount: '260.000000',
      settledCurrency: 'USDT',
      ...overrides,
    })
  }

  function writes(ops: Op[], table: string) {
    return ops.filter(
      (o): o is Extract<Op, { kind: 'update' }> => o.kind === 'update' && o.table === table,
    )
  }

  it('a note-only edit that re-sends the unchanged amount moves BOTH copies, or neither', async () => {
    const { db, ops } = makeDouble({ source: belowAccumulatorRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'just a note', amount: 100 }, ADMIN)

    const txWrote = writes(ops, 'transactions')[0]!.set['amount']
    const oblWrote = writes(ops, 'pending_obligations')[0]?.set['amount']
    // The point is not WHICH branch is taken — it is that one figure cannot
    // land on one copy alone.
    expect(oblWrote).toBe(txWrote)
  })

  it('journals the write it performs — a silent money write is the thing being fixed', async () => {
    const { db, ops } = makeDouble({ source: belowAccumulatorRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'just a note', amount: 100 }, ADMIN)

    const wroteAmount = writes(ops, 'transactions')[0]!.set['amount'] !== undefined
    const journalled = journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE').length > 0
    expect(journalled).toBe(wroteAmount)
  })

  it('records what the operator actually typed when the floor moved it', async () => {
    const { db, ops } = makeDouble({ source: belowAccumulatorRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'n', amount: 100 }, ADMIN)

    const meta = journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')[0]!.values['metadata'] as {
      amount: Record<string, unknown>
    }
    expect(meta.amount['after']).toBe('260')
    expect(meta.amount['flooredFrom']).toBe(100)
  })

  it('a genuine metadata-only edit with NO amount still writes no money and no journal', async () => {
    // The regression guard for the obvious over-correction.
    const { db, ops } = makeDouble({ source: belowAccumulatorRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'only a note' }, ADMIN)

    expect(writes(ops, 'transactions')[0]!.set['amount']).toBeUndefined()
    expect(writes(ops, 'pending_obligations')).toHaveLength(0)
    expect(journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')).toHaveLength(0)
  })
})

describe('SR-M-2: the preview shows the number the write will store', () => {
  function belowAccumulatorRow(overrides: Record<string, unknown> = {}) {
    return sourceRow({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      amount: '100.000000',
      settledAmount: '260.000000',
      settledCurrency: 'USDT',
      ...overrides,
    })
  }

  it('reports the FLOORED source amount, not the raw request', async () => {
    const source = belowAccumulatorRow()
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, 50, ADMIN)
    expect(preview.plan!.newSourceAmount).toBe(260)
  })

  it('the shown figure equals the stored figure', async () => {
    const source = belowAccumulatorRow()
    const previewDouble = makeDouble({ source })
    const previewSvc = makeTransactionsService({ db: previewDouble.db })
    const preview = await previewSvc.getEditCascadePreview(SOURCE_ID, 50, ADMIN)

    const writeDouble = makeDouble({ source })
    const writeSvc = makeTransactionsService({ db: writeDouble.db })
    stubFindOne(writeSvc)
    await writeSvc.adminUpdateTransaction(SOURCE_ID, { amount: 50 }, ADMIN)
    const stored = writeDouble.ops.find(
      (o): o is Extract<Op, { kind: 'update' }> =>
        o.kind === 'update' && o.table === 'transactions',
    )!.set['amount']

    expect(stored).toBe('260')
    expect(String(preview.plan!.newSourceAmount)).toBe(stored)
  })

  it.each([
    {
      why: 'paid in another currency',
      row: { settledCurrency: 'UAH' },
      debt: 'USDT',
      code: 'FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE',
      params: { settledCurrency: 'UAH', currency: 'USDT' },
    },
    {
      why: 'paid in a currency nobody recorded',
      row: { settledCurrency: null },
      debt: 'USDT',
      code: 'FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE',
      params: { settledCurrency: 'UNKNOWN', currency: 'USDT' },
    },
    {
      why: 'owed in another currency',
      row: {},
      debt: 'UAH',
      code: 'FINANCE_DERIVATIVE_ROW_OBLIGATION_CURRENCY_MISMATCH',
      params: undefined,
    },
  ])('the preview refuses what the save refuses: $why', async ({ row, debt, code, params }) => {
    const { db } = makeDouble({
      source: belowAccumulatorRow(row),
      obligations: [{ sourceTransactionId: SOURCE_ID, status: 'PENDING', currency: debt }],
      openObligationRows: [{ id: 'affected', currency: debt }],
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const refusal = { status: 400, response: { code, ...(params && { params }) } }

    await expect(svc.getEditCascadePreview(SOURCE_ID, 300, ADMIN)).rejects.toMatchObject(refusal)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 300 }, ADMIN),
    ).rejects.toMatchObject(refusal)
  })

  it('a changed amount with the open debt in the currency of the row: the preview shows the plan', async () => {
    const { db } = makeDouble({
      source: belowAccumulatorRow({ currency: 'USDT' }),
      obligations: [{ sourceTransactionId: SOURCE_ID, status: 'PENDING', currency: 'USDT' }],
    })
    const preview = await makeTransactionsService({ db }).getEditCascadePreview(
      SOURCE_ID,
      300,
      ADMIN,
    )
    expect(preview).toMatchObject({
      editable: true,
      blockedReason: null,
      plan: { sourceAmountChanged: true, newSourceAmount: 300 },
      version: expect.any(String),
    })
  })

  it('neither refuses the stored amount sent back, paid in another currency', async () => {
    const { db } = makeDouble({ source: belowAccumulatorRow({ settledCurrency: 'UAH' }) })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const preview = await svc.getEditCascadePreview(SOURCE_ID, 100, ADMIN)
    expect(preview.plan).toMatchObject({ sourceAmountChanged: false, newSourceAmount: 100 })
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 100, notes: 'n' }, ADMIN),
    ).resolves.toBeDefined()
  })

  it('a debt of another row and a cancelled one are not this debt: the preview shows the plan', async () => {
    const { db } = makeDouble({
      source: belowAccumulatorRow(),
      obligations: [
        { sourceTransactionId: SENIOR_DERIV_ID, status: 'PENDING', currency: 'EUR' },
        { sourceTransactionId: SOURCE_ID, status: 'CANCELLED', currency: 'EUR' },
      ],
    })
    const preview = await makeTransactionsService({ db }).getEditCascadePreview(
      SOURCE_ID,
      300,
      ADMIN,
    )
    expect(preview.plan!.newSourceAmount).toBe(300)
  })

  it('is the identity when nothing is floored — the ordinary case is untouched', async () => {
    const source = sourceRow({ type: 'ADMIN_INCOME', status: 'PAID' })
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, 2500, ADMIN)
    expect(preview.plan!.newSourceAmount).toBe(2500)
  })
})

describe('CR-M-2: "is this a cascade amount edit" is asked in one place', () => {
  it('the preview and the write agree on the boundary, case by case', async () => {
    // The predicate was written out twice — once as `isCascadeEdit`, once
    // inline in the preview with a comment saying it "mirrors" the first.
    // Copies that agree today are still two descriptions; this table is what
    // the shared predicate has to keep true.
    const cases: Array<{ label: string; source: Record<string, unknown>; amount: number }> = [
      {
        label: 'PAID, amount moves',
        source: { type: 'ADMIN_INCOME', status: 'PAID', amount: '1000.000000' },
        amount: 2000,
      },
      {
        label: 'PAID, amount identical',
        source: { type: 'ADMIN_INCOME', status: 'PAID', amount: '1000.000000' },
        amount: 1000,
      },
      {
        label: 'not PAID, amount moves',
        source: {
          type: 'SENIOR_PENDING_PAYOUT',
          status: 'PENDING_PAYMENT',
          amount: '1000.000000',
        },
        amount: 2000,
      },
    ]

    for (const c of cases) {
      const source = sourceRow(c.source)
      const previewSvc = makeTransactionsService({ db: makeDouble({ source }).db })
      const preview = await previewSvc.getEditCascadePreview(SOURCE_ID, c.amount, ADMIN)

      const writeDouble = makeDouble({ source })
      const writeSvc = makeTransactionsService({ db: writeDouble.db })
      stubFindOne(writeSvc)
      // No token supplied: the write refuses IFF it considers this a cascade
      // edit, which is the boundary being compared.
      let needsToken = false
      try {
        await writeSvc.adminUpdateTransaction(SOURCE_ID, { amount: c.amount }, ADMIN)
      } catch (e) {
        needsToken = /open the preview first/.test((e as Error).message)
      }
      // The preview offers a version token for exactly the edits that need one.
      // Oracle computed from the FIXTURE, not read back out of the plan —
      // otherwise the two sides would come from the same code and agree by
      // construction.
      const expected = c.source['status'] === 'PAID' && Number(c.source['amount']) !== c.amount
      expect({ label: c.label, needsToken }).toEqual({ label: c.label, needsToken: expected })
      expect(preview.version === null).toBe(false)
    }
  })
})

// ---------------------------------------------------------------------------
// SR-H-1 — every decision comes from a read taken BEFORE the transaction, so
// the write has to re-assert what it decided on.
// ---------------------------------------------------------------------------

/**
 * SR-H-1 (security-review round 4, HIGH). `isCascadeEdit`, `amountChanged` and
 * `requestedFloored` are all derived from the row read OUTSIDE the DB transaction,
 * and on the NON-cascade path no lock is taken at all (unlike
 * `settleByAdmin`, which takes every one). The final write only asserted
 * `deleted_at IS NULL`, so a settle landing in that window was overwritten
 * blind:
 *
 *   - term 7 debits the freshly-written `amount` while a DIFFERENT figure
 *     actually left the account — and when the edit lowers it, that is an
 *     error in the "+" direction, straight into `if (amount > balance) throw`;
 *   - the row is `PAID` with an accumulator by the time the write lands, so
 *     the edit went through with NO `cascadeVersion`, NO AC13 and NO cascade —
 *     the very "edit the row that closed the obligation" AC13 exists to stop.
 *
 * The SR-M-6 floor does not help: `requestedFloored` is computed from
 * `tx.settledAmount` off that same stale read.
 *
 * The `.where` predicate is unchanged from `origin/main`, so the race predates
 * this branch — but on `main` BIZ-18 forbade editing a PAID row's amount
 * outright, so it had no money consequence. This PR is what wakes it.
 *
 * Fix shape is the one already accepted in this file for SR-M-1 of round 2:
 * bind the status the decision was made on, ask for the affected rows back,
 * refuse loudly at zero. It closes the stale accumulator structurally too —
 * `settled_amount` only moves in the flip, and the flip moves the status.
 */
describe('SR-H-1: the write re-asserts the state its decisions were made on', () => {
  function mainWrite(ops: Op[]) {
    return ops.filter(
      (o): o is Extract<Op, { kind: 'update' }> =>
        o.kind === 'update' && o.table === 'transactions' && o.where.includes(SOURCE_ID),
    )
  }

  it('binds the status read before the transaction into the WHERE', async () => {
    const source = sourceRow({ type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })
    const { db, ops } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 300 }, ADMIN)

    // Without the predicate the WHERE binds only the id — a settle that
    // flipped the row to PAID in the meantime would still be overwritten.
    expect(mainWrite(ops)[0]!.where).toContain('PENDING_PAYMENT')
  })

  it('binds PAID when that is the status the decisions were made on', async () => {
    // Not a hard-coded literal: whatever was read is what gets re-asserted.
    const source = sourceRow({ type: 'ADMIN_INCOME', status: 'PAID' })
    const { db, ops } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ source }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    expect(mainWrite(ops)[0]!.where).toContain('PAID')
  })

  it('binds the ACCUMULATOR it read as well — the A→B→A case (SR-L-1)', async () => {
    // The status predicate covers "someone settled it". It does NOT cover
    // "someone settled it and put the status back", which reads identical at
    // write time while the accumulator says money went out. Binding the
    // accumulator is what covers that one.
    const source = sourceRow({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      settledAmount: '260.000000',
      settledCurrency: 'USDT',
    })
    const { db, ops } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 900 }, ADMIN)

    expect(mainWrite(ops)[0]!.where).toContain('260.000000')
  })

  it('binds a NULL accumulator too — the ordinary row must not be excluded', async () => {
    // `IS NOT DISTINCT FROM` rather than `=`: with `=` a never-settled row
    // (NULL) would match nothing and every ordinary edit in the system would
    // start failing. The binding has to happen for NULL as well, which is what
    // this pins.
    const source = sourceRow({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      settledAmount: null,
    })
    const { db, ops } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 900 }, ADMIN)

    expect(mainWrite(ops)[0]!.where).toContain(null)
  })

  it('refuses loudly when the row moved under it — zero rows affected', async () => {
    const source = sourceRow({ type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })
    const { db } = makeDouble({ source, mainUpdateRows: [] })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)

    // QA-MED-2: the message no longer names WHICH change happened. It cannot: this
    // code now also answers a competing month edit (SR-795-M-4's snapshot
    // predicates) and, on the pay path, an amount/currency edit of a row that is
    // still PENDING — neither of which is "paid or deleted".
    await expect(svc.adminUpdateTransaction(SOURCE_ID, { amount: 300 }, ADMIN)).rejects.toThrow(
      /changed while you were working with it/,
    )
  })

  it('the refusal names no specific cause, because the causes outgrew the message', async () => {
    // HISTORY, so this is not "fixed" back a third time. Three rounds:
    //   1. Zero rows could only mean "deleted", and the message said that.
    //   2. The status predicate added "someone settled it while you were typing",
    //      so naming only deletion sent the operator hunting a deletion that never
    //      happened. COPY-M-1 (task-i18n-stage4-task2, fix-round 2) therefore
    //      replaced the generic "changed" wording with the two CONCRETE causes,
    //      and this test pinned those two words.
    //   3. QA-MED-2 (PR #868): the set of causes outgrew two. This same code now
    //      also answers a competing salary-month edit (SR-795-M-4's snapshot
    //      predicates) and, on the PAY path, an amount/currency edit of a row that
    //      is still PENDING and still un-deleted. There, "paid or deleted" is not
    //      vague — it is FALSE, asserted by the very fix that exists to stop a
    //      false answer.
    // So the message is generic again, deliberately: enumerating causes is only
    // better than a generic phrase while the enumeration stays complete, and this
    // one cannot without the message knowing which call site it came from. The
    // concrete cause is available to support in the audit log and in `reason`,
    // not in a string shown to an accountant.
    const source = sourceRow({ type: 'SENIOR_PENDING_PAYOUT', status: 'PENDING_PAYMENT' })
    const { db } = makeDouble({ source, mainUpdateRows: [] })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    let caught: unknown
    try {
      await svc.adminUpdateTransaction(SOURCE_ID, { amount: 300 }, ADMIN)
    } catch (e) {
      caught = e
    }
    const message = (caught as Error).message
    // States the fact (something changed) and the remedy (reload, retry) …
    expect(message).toMatch(/changed while you were working with it/)
    expect(message).toMatch(/reload the page and try again/)
    // … and asserts no cause it cannot know.
    expect(message).not.toMatch(/paid/)
    expect(message).not.toMatch(/deleted/)
  })
})

// ---------------------------------------------------------------------------
// CR-M-1 — the preview and the write must agree about WHAT IS EDITABLE.
// ---------------------------------------------------------------------------

/**
 * CR-M-1 (code-review round 3). `GET :id/edit-preview` kept answering
 * `editable: true` for rows the `PATCH` now refuses under AC13, because the
 * blocked-reason enum only knew about guards 1 and 2.
 *
 * This is risk 1 of the main ADR's AC6 — "предпросмотр и факт разъезжаются" —
 * which is the reason the whole thing was built as ONE resolver behind TWO
 * wrappers. The write path is protected, so it is not a money defect; it is a
 * defect in the promise the design makes, and it surfaces the moment task 5
 * renders an edit form on a row whose save cannot succeed.
 *
 * The table below is compared AS A WHOLE, both directions. "Both said no N
 * times" is precisely the assertion that would have let this through.
 */
describe('CR-M-1: edit-preview refuses exactly where the write refuses', () => {
  /** One fixture per AC13 predicate, plus the three types that must stay editable. */
  const CASES: Array<{
    label: string
    source: Record<string, unknown>
    obligations?: Array<Record<string, unknown>>
    expected: string | null
  }> = [
    {
      label: 'fact-of-payment triplet',
      source: { originalAmount: '41500.000000' },
      expected: 'PAYMENT_FACT_RECORDED',
    },
    {
      label: 'accumulator of actual payouts',
      source: { type: 'SENIOR_INCOME', settledAmount: '260.000000' },
      expected: 'SETTLED_AMOUNT_RECORDED',
    },
    {
      label: 'closed obligation (pre-accumulator epoch)',
      source: { type: 'SENIOR_INCOME' },
      obligations: [obligationRow({ sourceTransactionId: SOURCE_ID, status: 'PAID' })],
      expected: 'CLOSES_OBLIGATION',
    },
    {
      label: 'on-chain deposit',
      source: { type: 'COMPANY_DEPOSIT' },
      expected: 'ONCHAIN_DEPOSIT',
    },
    { label: 'ordinary admin income', source: { type: 'ADMIN_INCOME' }, expected: null },
    { label: 'expense', source: { type: 'EXPENSE' }, expected: null },
    { label: 'dividend', source: { type: 'DIVIDEND_TO_ADMIN' }, expected: null },
  ]

  const NEW_AMOUNT = 26

  async function previewVerdict(c: (typeof CASES)[number]) {
    const source = sourceRow(c.source)
    const { db } = makeDouble({ source, obligations: c.obligations })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, NEW_AMOUNT, ADMIN)
    return preview
  }

  async function writeVerdict(c: (typeof CASES)[number]) {
    const source = sourceRow(c.source)
    const { db } = makeDouble({ source, obligations: c.obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ source, obligations: c.obligations }))
    try {
      await svc.adminUpdateTransaction(
        SOURCE_ID,
        { amount: NEW_AMOUNT, cascadeVersion: version },
        ADMIN,
      )
      return null
    } catch (e) {
      return (e as Error).message
    }
  }

  it('reports the SAME set of blocked rows the write refuses — compared whole, both ways', async () => {
    const previewSaysNo: Record<string, string | null> = {}
    const writeSaysNo: Record<string, boolean> = {}
    const expectedWriteSaysNo: Record<string, boolean> = {}

    for (const c of CASES) {
      const preview = await previewVerdict(c)
      previewSaysNo[c.label] = preview.blockedReason
      writeSaysNo[c.label] = (await writeVerdict(c)) !== null
      expectedWriteSaysNo[c.label] = c.expected !== null
    }

    // Direction 1: the preview names the right reason for every row.
    expect(previewSaysNo).toEqual(
      Object.fromEntries(CASES.map((c) => [c.label, c.expected] as const)),
    )
    // Direction 2: the write agrees, row for row. Not "N and N".
    expect(writeSaysNo).toEqual(expectedWriteSaysNo)
  })

  it('carries no plan and no version on a blocked row — there is nothing to confirm', async () => {
    const preview = await previewVerdict(CASES[1]!)
    expect(preview.editable).toBe(false)
    expect(preview.plan).toBeNull()
    expect(preview.version).toBeNull()
  })

  it('still previews an UNCHANGED amount on a pinned row — the write would not refuse either', async () => {
    // AC13 only fires on `PAID && amountChanged`. Asking the preview about the
    // figure the row already holds is not an edit, and answering "blocked"
    // there would be the same divergence in the other direction.
    const source = sourceRow({ type: 'SENIOR_INCOME', settledAmount: '260.000000' })
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, Number(source.amount), ADMIN)
    expect(preview.blockedReason).toBeNull()
    expect(preview.editable).toBe(true)
  })

  it('still previews a NON-PAID row carrying an accumulator — that one is floored, not refused', async () => {
    // The reverted-derivative shape (SR-M-6). The write stores it with the
    // floor applied rather than refusing, so the preview must not refuse.
    const source = sourceRow({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      settledAmount: '260.000000',
      settledCurrency: 'USDT',
    })
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, 100, ADMIN)
    expect(preview.blockedReason).toBeNull()
  })

  it('keeps guards 1 and 2 ahead of the ledger-fact reasons — the outer refusal wins', async () => {
    // A PAYOUT-family row also carries an accumulator sometimes; the operator
    // should hear the more fundamental "this family is never editable".
    const source = sourceRow({ type: 'PAYOUT', settledAmount: '260.000000' })
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, 26, ADMIN)
    expect(preview.blockedReason).toBe('PAYOUT_FAMILY')
  })
})

// ---------------------------------------------------------------------------
// SR-M-6 — the accumulator floor is a LAW, so it holds on BOTH write paths.
// ---------------------------------------------------------------------------

/**
 * SR-M-6 (security-review round 3). AC5 states the rule as a law:
 *
 * > a derivative's `amount` is never written below its `settled_amount`.
 *
 * Until now only the CASCADE enforced it. A reverted row sits at
 * `PENDING_PAYMENT`, so `isCascadeEdit` is false, AC13 is never consulted, and
 * the #598 obligation sync plus the main `transactions` UPDATE write whatever
 * figure was typed. A rule that holds on one of two write paths is not a law,
 * it is a coincidence — so the floor is applied in both places, from ONE
 * description.
 *
 * Not a dead end (hence MED, not HIGH): the settle refuses a negative
 * remainder rather than paying it. But the refusal leaves an obligation
 * asserting a debt smaller than what was already paid, and only a data fix
 * gets out of that.
 */
describe('SR-M-6: the accumulator floor holds on the direct edit path too', () => {
  /** The shape a cascade revert leaves behind: open again, accumulator intact. */
  function revertedRow(overrides: Record<string, unknown> = {}) {
    return sourceRow({
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
      amount: '520.000000',
      settledAmount: '260.000000',
      settledCurrency: 'USDT',
      ...overrides,
    })
  }

  function writes(ops: Op[], table: string) {
    return ops.filter(
      (o): o is Extract<Op, { kind: 'update' }> => o.kind === 'update' && o.table === table,
    )
  }

  it('writes the accumulator, not the smaller typed figure, into the transactions row', async () => {
    const { db, ops } = makeDouble({ source: revertedRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 100 }, ADMIN)

    expect(writes(ops, 'transactions')[0]!.set['amount']).toBe('260')
  })

  it('floors the obligation copy by the SAME figure — the two must not drift apart', async () => {
    const { db, ops } = makeDouble({ source: revertedRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 100 }, ADMIN)

    expect(writes(ops, 'pending_obligations')[0]!.set['amount']).toBe('260')
  })

  it('journals what was actually stored AND what was typed — neither is allowed to vanish', async () => {
    const { db, ops } = makeDouble({ source: revertedRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 100 }, ADMIN)

    const entry = journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')[0]!
    const meta = entry.values['metadata'] as { amount: Record<string, unknown> }
    expect(meta.amount['before']).toBe('520.000000')
    expect(meta.amount['after']).toBe('260')
    expect(meta.amount['flooredFrom']).toBe(100)
  })

  it('is the identity above the accumulator — an ordinary edit is untouched', async () => {
    const { db, ops } = makeDouble({ source: revertedRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 900 }, ADMIN)

    expect(writes(ops, 'transactions')[0]!.set['amount']).toBe('900')
    const meta = journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')[0]!.values['metadata'] as {
      amount: Record<string, unknown>
    }
    expect(meta.amount['flooredFrom']).toBeUndefined()
  })

  it('is the identity for a row that never settled — first-round behaviour, byte for byte', async () => {
    // `settled_amount` NULL is the overwhelmingly common case, and it must not
    // acquire a floor of its own.
    const { db, ops } = makeDouble({ source: revertedRow({ settledAmount: null }) })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 1 }, ADMIN)

    expect(writes(ops, 'transactions')[0]!.set['amount']).toBe('1')
  })

  it('treats a MISSING accumulator column as zero, never as NaN', async () => {
    // `Number(undefined)` is NaN and `Math.max` propagates it, so a row object
    // that simply does not carry the column would store the string 'NaN' as a
    // money figure. Pinned deliberately rather than left to an unrelated
    // spec's fixture to notice.
    const { db, ops } = makeDouble({
      source: revertedRow({ settledAmount: undefined as unknown as null }),
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 100 }, ADMIN)

    expect(writes(ops, 'transactions')[0]!.set['amount']).toBe('100')
  })

  it('leaves a metadata-only edit alone — no amount was sent, so none is written', async () => {
    const { db, ops } = makeDouble({ source: revertedRow() })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'just a note' }, ADMIN)

    expect(writes(ops, 'transactions')[0]!.set['amount']).toBeUndefined()
    expect(writes(ops, 'pending_obligations')).toHaveLength(0)
  })
})

// ---------------------------------------------------------------------------
// AC5 — derivative whose obligation is still open.
// ---------------------------------------------------------------------------

describe('AC5: still-open obligation — both copies of the amount move together', () => {
  it('writes plan.newAmount to BOTH pending_obligations.amount and transactions.amount', async () => {
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const snapshot = snapshotFrom({ derivatives, obligations })
    const version = computeCascadeVersion(snapshot)
    // Expectation comes from the REAL resolver, not from arithmetic repeated here.
    const plan = resolveEditCascade(snapshot, { amount: 2000 })
    const expected = String(plan.derivatives[0]!.newAmount)

    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const poWrites = updatesTargeting(ops, 'pending_obligations', SENIOR_DERIV_ID)
    const txWrites = updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)
    expect(poWrites).toHaveLength(1)
    expect(poWrites[0]!.set.amount).toBe(expected)
    // Scoped to an OPEN obligation: a closed one's amount is the historical
    // record of a settlement that already happened and must be unreachable.
    expect(poWrites[0]!.where).toContain('PENDING')
    expect(txWrites).toHaveLength(1)
    expect(txWrites[0]!.set.amount).toBe(expected)
  })

  it('does NOT change status, type or the percent snapshot on a still-open derivative', async () => {
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const updates = ops.filter((o): o is Extract<Op, { kind: 'update' }> => o.kind === 'update')
    expect(updates.map((o) => o.set.type)).toEqual(updates.map(() => undefined))
    expect(updates.map((o) => o.set.settledSharePercent)).toEqual(updates.map(() => undefined))
    const txUpdates = updates.filter((o) => o.table === 'transactions')
    expect(txUpdates.map((o) => o.set.status)).toEqual(txUpdates.map(() => undefined))
  })

  it('journals CASCADE_AMOUNT_UPDATE against the DERIVATIVE, with every documented field', async () => {
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const snapshot = snapshotFrom({ derivatives, obligations })
    const plan = resolveEditCascade(snapshot, { amount: 2000 })
    await svc.adminUpdateTransaction(
      SOURCE_ID,
      { amount: 2000, cascadeVersion: computeCascadeVersion(snapshot) },
      ADMIN,
    )

    const entries = journalEntries(ops, 'CASCADE_AMOUNT_UPDATE')
    expect(entries).toHaveLength(1)
    const entry = entries[0]!.values
    expect(entry.targetId).toBe(SENIOR_DERIV_ID)
    expect(entry.actorId).toBe(ADMIN.id)
    const meta = entry.metadata as Record<string, unknown>
    expect(meta.obligationId).toBe(SENIOR_OBL_ID)
    expect(meta.causedBy).toBe(SOURCE_ID)
    expect(meta.settledAmount).toBe(0)
    expect(meta.sharePercent).toBe(26)
    expect(meta.amount).toEqual({ before: 260, after: plan.derivatives[0]!.newAmount })
  })

  /**
   * AC5 / addendum §1.7 (SR-M-4) — the accumulator floor.
   *
   * AC5 and AC7 are one law in two states: a derivative's `amount` is never
   * written below its `settled_amount`. On a closed obligation that reads "do
   * not write at all"; on an open one — a row reverted earlier that still
   * carries an accumulator — it reads `max`. Writing less makes the remainder
   * negative and leaves an obligation nobody can close.
   */
  describe('AC5: the amount is floored at the accumulator', () => {
    /** A previously-reverted row: obligation open again, 260 already paid. */
    const revertedRows = () => [
      pendingDerivativeRow({
        settledAmount: '260.000000',
        settledCurrency: 'USDT',
        amount: '520.000000',
      }),
    ]

    async function editTo(amount: number, cfg: DbleConfig = {}) {
      const derivatives = cfg.derivatives ?? revertedRows()
      const obligations = cfg.obligations ?? [obligationRow({ amount: '520.000000' })]
      const { db, ops } = makeDouble({ ...cfg, derivatives, obligations })
      const svc = makeTransactionsService({ db })
      stubFindOne(svc)
      const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
      await svc.adminUpdateTransaction(SOURCE_ID, { amount, cascadeVersion: version }, ADMIN)
      return ops
    }

    it('writes the accumulator, not the smaller new share, into BOTH copies', async () => {
      // 26% of 100 is 26 — below the 260 already paid.
      const ops = await editTo(100)
      // Audit H (F3): nothing is left to pay, so the same save closes it again
      // (the close addresses the obligation by its own id).
      const obligationUpdate = updatesTargeting(ops, 'pending_obligations', SENIOR_OBL_ID)[0]!
      expect(obligationUpdate.set).toMatchObject({ amount: '260', status: 'PAID' })
      expect(updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)[0]!.set).toMatchObject({
        amount: '260',
        status: 'PAID',
      })
    })

    it('SR-M-3: on an OPEN obligation with a FOREIGN accumulator, what the plan shows is what gets written', async () => {
      // The same family as the QA finding, one corner over, and found by
      // security-review with a measurement rather than a trace.
      //
      // The resolver skips the floor when the accumulator is not comparable to
      // the share being written — `max()` over 260 USD and a 26 USDT share is
      // not a bigger number, it is a meaningless one. The WRITE floored
      // unconditionally, so the plan said 26 and the row would have taken 260,
      // in a unit nobody compared: «shown ≠ stored» again.
      //
      // Note what is NOT done about it: this population is deliberately allowed
      // through Phase 1 (AC15 refuses a REVERT that could not be closed again;
      // an open obligation is not being reverted, and an ordinary INCREASE here
      // works and must keep working — see the test that states that carve-out).
      // The fix is that both sides now ask `settledCurrencyMismatch`, the same
      // exported function, so they cannot disagree.
      const derivatives = [
        pendingDerivativeRow({
          settledAmount: '260.000000',
          settledCurrency: 'USD',
          settledSharePercent: 26,
          amount: '520.000000',
        }),
      ]
      const obligations = [obligationRow({ amount: '520.000000' })]
      const { db, ops } = makeDouble({ derivatives, obligations })
      const svc = makeTransactionsService({ db })
      stubFindOne(svc)
      const snapshot = snapshotFrom({ derivatives, obligations })
      const plan = resolveEditCascade(snapshot, { amount: 100 })
      const shown = plan.derivatives.find((d) => d.id === SENIOR_DERIV_ID)!

      await svc.adminUpdateTransaction(
        SOURCE_ID,
        { amount: 100, cascadeVersion: computeCascadeVersion(snapshot) },
        ADMIN,
      )

      const written = updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)[0]!.set.amount
      expect(String(shown.newAmount)).toBe(written)
      // …and it is the honest share, not a cross-unit maximum.
      expect(written).toBe('26')
    })

    it('journals the overpayment as well — the floor keeps the row closable, it does not hide the fact', async () => {
      const ops = await editTo(100)
      const entries = journalEntries(ops, 'CASCADE_OVERPAYMENT')
      expect(entries).toHaveLength(1)
      const meta = entries[0]!.values.metadata as Record<string, unknown>
      expect(entries[0]!.values.targetId).toBe(SENIOR_DERIV_ID)
      expect(meta.obligationId).toBe(SENIOR_OBL_ID)
      expect(meta.causedBy).toBe(SOURCE_ID)
      expect(meta.settledAmount).toBe(260)
      expect(meta.newShare).toBe(26)
      expect(meta.overpaidBy).toBe(234)
    })

    it('does NOT journal an overpayment when the new share is above the accumulator', async () => {
      // 26% of 4000 = 1040 — the floor is inert and this is an ordinary update.
      const ops = await editTo(4000)
      expect(journalEntries(ops, 'CASCADE_OVERPAYMENT')).toEqual([])
      expect(updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)[0]!.set.amount).toBe('1040')
    })

    it('journals a null obligationId for a derivative with no obligation row, rather than blowing up', async () => {
      // Same defensive shape the ordinary AC5 journal already has: a
      // derivative can legitimately carry no paired obligation, and the floor's
      // own journal entry must survive that just as well.
      const ops = await editTo(100, {
        derivatives: [
          pendingDerivativeRow({
            settledAmount: '260.000000',
            settledCurrency: 'USDT',
            amount: '520.000000',
          }),
        ],
        obligations: [],
      })
      const entries = journalEntries(ops, 'CASCADE_OVERPAYMENT')
      expect(entries).toHaveLength(1)
      expect((entries[0]!.values.metadata as Record<string, unknown>).obligationId).toBeNull()
    })

    it('is the identity for a row that never settled — first-round behaviour, byte for byte', async () => {
      const ops = await editTo(2000, {
        derivatives: [pendingDerivativeRow()],
        obligations: [obligationRow()],
      })
      expect(updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)[0]!.set.amount).toBe('520')
      expect(journalEntries(ops, 'CASCADE_OVERPAYMENT')).toEqual([])
    })
  })

  /**
   * SR-M-1 (security-review) — the derivative write carries the same structural
   * scoping its sibling obligation UPDATE has always had.
   */
  describe('AC5: the derivative write is scoped by status, like its sibling', () => {
    it('binds PENDING_PAYMENT in the WHERE and asks for the affected rows back', async () => {
      const derivatives = [pendingDerivativeRow()]
      const obligations = [obligationRow()]
      const { db, ops } = makeDouble({ derivatives, obligations })
      const svc = makeTransactionsService({ db })
      stubFindOne(svc)
      const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
      await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

      const write = updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)[0]!
      expect(write.where).toContain('PENDING_PAYMENT')
      const returned = ops.filter(
        (o): o is Extract<Op, { kind: 'returning' }> =>
          o.kind === 'returning' && o.table === 'transactions',
      )
      expect(returned.length).toBeGreaterThan(0)
      for (const r of returned) {
        expect(Object.keys(r.projection as object)).toContain('id')
      }
    })

    it('aborts loudly when that scoped write matches nothing', async () => {
      // Leaving the obligation updated and the transaction not is precisely the
      // L3 divergence this decomposition exists to close — so zero rows must
      // roll the whole edit back, not pass silently.
      const derivatives = [pendingDerivativeRow()]
      const obligations = [obligationRow()]
      const { db } = makeDouble({ derivatives, obligations, derivativeUpdateRows: [] })
      const svc = makeTransactionsService({ db })
      stubFindOne(svc)
      const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
      await expect(
        svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
      ).rejects.toThrow(/nothing was saved/)
    })
  })

  it('the source row keeps its OWN journal entry as well (AMOUNT_OR_RECEIVER_CHANGE)', async () => {
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const entries = journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')
    expect(entries).toHaveLength(1)
    expect(entries[0]!.values.targetId).toBe(SOURCE_ID)
  })
})

// ---------------------------------------------------------------------------
// AC6 — reverting a settled derivative.
// ---------------------------------------------------------------------------

describe('AC6: revert of a settled derivative', () => {
  const derivatives = () => [settledDerivativeRow()]
  const obligations = () => [obligationRow({ status: 'PAID' })]

  async function runRevert(cfg: DbleConfig = {}) {
    const derivativeRows = cfg.derivatives ?? derivatives()
    const obligationRows = cfg.obligations ?? obligations()
    const invoicesService = makeInvoicesSpy()
    const { db, ops } = makeDouble({
      ...cfg,
      derivatives: derivativeRows,
      obligations: obligationRows,
    })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const snapshot = snapshotFrom({
      source: cfg.source,
      derivatives: derivativeRows,
      obligations: obligationRows,
    })
    await svc.adminUpdateTransaction(
      SOURCE_ID,
      { amount: 2000, cascadeVersion: computeCascadeVersion(snapshot) },
      ADMIN,
    )
    return { ops, snapshot, invoicesService }
  }

  it('flips the obligation back to PENDING with a CONDITIONAL update and clears the closing link', async () => {
    const { ops } = await runRevert()
    const claims = updatesTargeting(ops, 'pending_obligations', SENIOR_OBL_ID)
    expect(claims).toHaveLength(1)
    const claim = claims[0]!
    expect(claim.set.status).toBe('PENDING')
    expect(claim.set.closingTransactionId).toBeNull()
    // Conditional on the row still being closed — a double revert must affect
    // zero rows rather than create a second open obligation (23505 territory).
    expect(claim.where).toContain('PAID')
    // …and it must ASK for the affected rows back: the whole idempotency
    // decision below is "how many rows did that conditional UPDATE touch",
    // which an UPDATE with no RETURNING clause cannot answer.
    const returned = ops.filter(
      (o): o is Extract<Op, { kind: 'returning' }> =>
        o.kind === 'returning' && o.table === 'pending_obligations',
    )
    // The claim's own, then the edited row's obligation sync (it reports the open obligation it
    // locked, for the direct edit's close).
    expect(returned).toHaveLength(2)
    expect(Object.keys(returned[0]!.projection as object)).toEqual(['id'])
  })

  it('flips the transaction back to SENIOR_PENDING_PAYOUT / PENDING_PAYMENT with the new share', async () => {
    const { ops, snapshot } = await runRevert()
    const plan = resolveEditCascade(snapshot, { amount: 2000 })
    const write = derivativeWrites(ops)[0]!
    expect(write.set.type).toBe('SENIOR_PENDING_PAYOUT')
    expect(write.set.status).toBe('PENDING_PAYMENT')
    expect(write.set.amount).toBe(String(plan.derivatives[0]!.newAmount))
  })

  it('restores the percent into the LIVE column so the next preview can recompute', async () => {
    const { ops } = await runRevert()
    const write = derivativeWrites(ops)[0]!
    expect(write.set.seniorSharePercent).toBe(26)
    // The snapshot column is a record of the last CLOSURE — a revert is not one.
    expect(write.set.settledSharePercent).toBeUndefined()
    // The origin of that percent was never snapshotted; inventing one is worse
    // than leaving the gap visible (backlog 70).
    expect(write.set.seniorSharePercentSource).toBeUndefined()
  })

  /**
   * The drop half of the type mapping AC6 requires.
   *
   * REACHABILITY, stated plainly rather than implied: with AC15 in force this
   * branch is NOT reachable in production. AC15(a) refuses every drop revert
   * whose accumulator is non-zero, and a drop revert whose accumulator IS zero
   * cannot exist — a zero accumulator means the settle closed a zero
   * obligation, which means a 0% share, which makes the recomputed share zero
   * too, which makes `needsReconfirm` false. The branch is retained because
   * AC6 requires it and because task 3b (drop top-up) lifts AC15(a) and lights
   * it up again; the snapshot below is therefore deliberately synthetic, and
   * says so, so that nobody later reads it as a live scenario.
   */
  it('a DROP derivative restores into dropSharePercent instead (branch kept for task 3b)', async () => {
    const { ops } = await runRevert({
      derivatives: [
        settledDerivativeRow({
          id: DROP_DERIV_ID,
          type: 'PAYOUT_DROP',
          settledSharePercent: 10,
          // Zero accumulator: the only shape AC15(a) lets through, and the
          // reason this test can exercise the branch at all.
          settledAmount: '0.000000',
          amount: '0.000000',
          // ADMIN_PERSONAL settle — keeps the AC6 company-account invariant
          // check (amount vs accumulator) out of the way.
          fundingSource: null,
        }),
      ],
      obligations: [
        obligationRow({
          id: DROP_OBL_ID,
          sourceTransactionId: DROP_DERIV_ID,
          status: 'PAID',
          amount: '0.000000',
        }),
      ],
    })
    const write = derivativeWrites(ops)[0]!
    expect(write.set.type).toBe('DROP_PENDING_PAYOUT')
    expect(write.set.dropSharePercent).toBe(10)
    expect(write.set.seniorSharePercent).toBeUndefined()
  })

  it('NEVER touches the monotonic accumulator or its currency label', async () => {
    const { ops } = await runRevert()
    for (const op of ops) {
      if (op.kind !== 'update') continue
      expect(op.set.settledAmount).toBeUndefined()
      expect(op.set.settledCurrency).toBeUndefined()
    }
  })

  it('does NOT erase the proof that the payment happened (funding, receipt, sender, validation, currency)', async () => {
    const { ops } = await runRevert()
    const write = derivativeWrites(ops)[0]!
    for (const preserved of [
      'fundingSource',
      'receiptDocumentId',
      'receiptExternalUrl',
      'senderId',
      'senderLabel',
      'validatedBy',
      'validatedAt',
      'currency',
      'dropCascadeOrigin',
    ]) {
      expect(write.set[preserved], `${preserved} must not be rewritten by a revert`).toBeUndefined()
    }
  })

  it('journals CASCADE_REOPEN with before/after and the settled figure', async () => {
    const { ops, snapshot } = await runRevert()
    const plan = resolveEditCascade(snapshot, { amount: 2000 })
    const entries = journalEntries(ops, 'CASCADE_REOPEN')
    expect(entries).toHaveLength(1)
    const values = entries[0]!.values
    expect(values.targetId).toBe(SENIOR_DERIV_ID)
    const meta = values.metadata as Record<string, unknown>
    expect(meta.obligationId).toBe(SENIOR_OBL_ID)
    expect(meta.causedBy).toBe(SOURCE_ID)
    expect(meta.settledAmount).toBe(260)
    expect(meta.sharePercent).toBe(26)
    // task-drop-topup (task 3b, AC11) widened `before` to everything the revert
    // retracts. On a SENIOR row the triplet is NULL by construction (only a
    // drop settle stamps it), and the receipt is whatever the settle attached —
    // both are recorded rather than assumed.
    expect(meta.before).toEqual({
      amount: 260,
      type: 'SENIOR_INCOME',
      status: 'PAID',
      originalAmount: null,
      originalCurrency: null,
      exchangeRate: null,
      receiptDocumentId: null,
      receiptExternalUrl: 'https://drive.google.com/file/senior-settle-receipt',
      txDate: '2026-08-02T00:00:00.000Z',
    })
    expect(meta.after).toEqual({
      amount: plan.derivatives[0]!.newAmount,
      type: 'SENIOR_PENDING_PAYOUT',
      status: 'PENDING_PAYMENT',
    })
  })

  /**
   * Risk 17 — the invariant term 9 stands on. `settleByAdmin` on the SENIOR
   * branch takes the accumulator from `pending_obligations.amount` while term
   * 7 debits `transactions.amount`, and NOTHING inside settle compares the
   * two: the equality is held by `bookAdminObligations` and by task 0
   * (#598). A row edited BEFORE #598 can violate it — and reverting such a
   * row silently returns a different figure to the balance than the one that
   * left it. Error in the "+" direction, caught by no gate.
   */
  it('REFUSES to revert a company-funded row whose amount and settled_amount disagree', async () => {
    const derivativeRows = [settledDerivativeRow({ amount: '2000.000000' })] // settled = 260
    const obligationRows = [obligationRow({ status: 'PAID', amount: '2000.000000' })]
    const { db, ops } = makeDouble({
      derivatives: derivativeRows,
      obligations: obligationRows,
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 5000, cascadeVersion: version }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_ROW_AMOUNT_MISMATCH', statusCode: 400 },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('the refusal names the invariant so the operator knows what to reconcile (in the server log, task-i18n-stage4-task2 Step 1)', async () => {
    const derivativeRows = [settledDerivativeRow({ amount: '2000.000000' })]
    const obligationRows = [obligationRow({ status: 'PAID', amount: '2000.000000' })]
    const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 5000, cascadeVersion: version }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_ROW_AMOUNT_MISMATCH', statusCode: 400 },
    })
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('needsReconfirm'))
  })

  it('EQUAL amount and settled_amount pass the invariant check (the mirror case)', async () => {
    const { ops } = await runRevert()
    expect(derivativeWrites(ops)).toHaveLength(1)
  })

  it('a row NOT funded by the company account skips the invariant check entirely', async () => {
    // ADMIN_PERSONAL settle: `fundingSource` is null, so the row is in no
    // ledger term and term 9 has nothing to stand on for it.
    const { ops } = await runRevert({
      derivatives: [settledDerivativeRow({ amount: '2000.000000', fundingSource: null })],
      obligations: [obligationRow({ status: 'PAID', amount: '2000.000000' })],
    })
    expect(derivativeWrites(ops)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// AC7 — overpayment: write NOTHING.
// ---------------------------------------------------------------------------

describe('AC7: overpayment branch writes nothing at all', () => {
  const derivatives = () => [settledDerivativeRow({ settledAmount: '260.000000' })]
  const obligations = () => [obligationRow({ status: 'PAID' })]

  async function runOverpayment() {
    const derivativeRows = derivatives()
    const obligationRows = obligations()
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const snapshot = snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows })
    // Cutting the income to 100 makes the recomputed share 26 — far below the
    // 260 already paid out.
    await svc.adminUpdateTransaction(
      SOURCE_ID,
      { amount: 100, cascadeVersion: computeCascadeVersion(snapshot) },
      ADMIN,
    )
    return { ops }
  }

  it('leaves the derivative transactions row alone — rewriting it would inflate the company balance', async () => {
    const { ops } = await runOverpayment()
    expect(derivativeWrites(ops)).toHaveLength(0)
    expect(updatesTargeting(ops, 'transactions', SENIOR_DERIV_ID)).toEqual([])
    // The only `transactions` write is the SOURCE row's own edit.
    const sourceWrites = updatesTargeting(ops, 'transactions', SOURCE_ID)
    expect(sourceWrites).toHaveLength(1)
    expect(sourceWrites[0]!.set.amount).toBe('100')
  })

  it('leaves the derivative obligation alone as well', async () => {
    const { ops } = await runOverpayment()
    // The SOURCE row's own #598 obligation sync still runs (it targets
    // `sourceTransactionId = SOURCE_ID`, a different row, and is unrelated to
    // the cascade) — the derivative's obligation is the one that must not move.
    expect(updatesTargeting(ops, 'pending_obligations', SENIOR_DERIV_ID, SENIOR_OBL_ID)).toEqual([])
  })

  it('journals CASCADE_OVERPAYMENT with both figures and the difference', async () => {
    const { ops } = await runOverpayment()
    const entries = journalEntries(ops, 'CASCADE_OVERPAYMENT')
    expect(entries).toHaveLength(1)
    const meta = entries[0]!.values.metadata as Record<string, unknown>
    expect(entries[0]!.values.targetId).toBe(SENIOR_DERIV_ID)
    expect(meta.obligationId).toBe(SENIOR_OBL_ID)
    expect(meta.causedBy).toBe(SOURCE_ID)
    expect(meta.settledAmount).toBe(260)
    expect(meta.newShare).toBe(26)
    expect(meta.overpaidBy).toBe(234)
  })

  it('does not journal a REOPEN or an AMOUNT_UPDATE for the same row', async () => {
    const { ops } = await runOverpayment()
    expect(journalEntries(ops, 'CASCADE_REOPEN')).toEqual([])
    expect(journalEntries(ops, 'CASCADE_AMOUNT_UPDATE')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// AC11 / risk 8b — the invoice is voided and re-issued for every row that moved.
// ---------------------------------------------------------------------------

describe('AC11: invoice void+reissue wiring', () => {
  it('fires for the SOURCE and for EACH derivative whose amount changed, once each', async () => {
    const derivativeRows = [
      pendingDerivativeRow(),
      pendingDerivativeRow({
        id: DROP_DERIV_ID,
        type: 'DROP_PENDING_PAYOUT',
        seniorSharePercent: null,
        dropSharePercent: 10,
        amount: '100.000000',
      }),
    ]
    const obligationRows = [
      obligationRow(),
      obligationRow({
        id: DROP_OBL_ID,
        sourceTransactionId: DROP_DERIV_ID,
        amount: '100.000000',
      }),
    ]
    const invoicesService = makeInvoicesSpy()
    const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const spy = invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<
      typeof vi.fn
    >
    const calledIds = spy.mock.calls.map((c) => c[0])
    expect(calledIds).toContain(SOURCE_ID)
    expect(calledIds).toContain(SENIOR_DERIV_ID)
    expect(calledIds).toContain(DROP_DERIV_ID)
    expect(calledIds).toHaveLength(3)
    expect(new Set(calledIds).size).toBe(3)
  })

  it('does NOT fire for a derivative on the overpayment branch — its amount did not move', async () => {
    const derivativeRows = [settledDerivativeRow()]
    const obligationRows = [obligationRow({ status: 'PAID' })]
    const invoicesService = makeInvoicesSpy()
    const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 100, cascadeVersion: version }, ADMIN)

    const spy = invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<
      typeof vi.fn
    >
    expect(spy.mock.calls.map((c) => c[0])).toEqual([SOURCE_ID])
  })

  it('an invoice failure does NOT roll back the already-committed cascade', async () => {
    const derivativeRows = [pendingDerivativeRow()]
    const obligationRows = [obligationRow()]
    const invoicesService = makeInvoicesSpy()
    ;(
      invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<typeof vi.fn>
    ).mockRejectedValue(new Error('S3 is having a day'))
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).resolves.toBeDefined()
    expect(ops.some((o) => o.kind === 'update' && o.table === 'pending_obligations')).toBe(true)
  })

  it('is called AFTER the DB transaction closes — the method opens its own FOR UPDATE', async () => {
    const derivativeRows = [pendingDerivativeRow()]
    const obligationRows = [obligationRow()]
    const invoicesService = makeInvoicesSpy()
    let insideTransaction = true
    const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    type RunTransaction = (cb: (tx: unknown) => Promise<unknown>) => Promise<unknown>
    const inner = (db as { db: { transaction: RunTransaction } }).db
    const realTransaction = inner.transaction
    inner.transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      const result = await realTransaction(cb)
      insideTransaction = false
      return result
    })
    ;(
      invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<typeof vi.fn>
    ).mockImplementation(async () => {
      expect(insideTransaction).toBe(false)
    })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    expect(
      (invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<typeof vi.fn>)
        .mock.calls.length,
    ).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// AC12 — idempotency.
// ---------------------------------------------------------------------------

describe('AC12: idempotency', () => {
  it('re-editing to the SAME amount runs no cascade, writes nothing, journals nothing', async () => {
    const derivativeRows = [pendingDerivativeRow()]
    const obligationRows = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 1000 }, ADMIN)

    expect(ops.some((o) => o.kind === 'advisory')).toBe(false)
    expect(journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')).toEqual([])
    expect(journalEntries(ops, 'CASCADE_AMOUNT_UPDATE')).toEqual([])
  })

  it('a revert that affects ZERO obligation rows stops there — no second journal entry', async () => {
    // The obligation was already flipped back by a concurrent winner: the
    // conditional UPDATE `WHERE status = 'PAID'` matches nothing.
    const derivativeRows = [settledDerivativeRow()]
    const obligationRows = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({
      derivatives: derivativeRows,
      obligations: obligationRows,
      revertClaimRows: [],
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    expect(journalEntries(ops, 'CASCADE_REOPEN')).toEqual([])
    expect(derivativeWrites(ops)).toHaveLength(0)
  })

  it('the cascade only ever UPDATEs derivatives — it never inserts a new transaction row', async () => {
    const derivativeRows = [settledDerivativeRow()]
    const obligationRows = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    expect(ops.filter((o) => o.kind === 'insert' && o.table === 'transactions')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// Refusal wording. A money refusal an operator cannot act on is only half a
// refusal — these pin the sentences that say WHAT is wrong and WHAT to do.
// ---------------------------------------------------------------------------

describe('refusal messages', () => {
  it('the PAID guard names the FIELD the operator actually touched, by catalogued code', async () => {
    // QA-H-2: this used to be one English sentence naming both frozen fields
    // at once — `Cannot change currency or salary month of a settled (PAID)
    // transaction`. Naming both fields tells an operator who touched a currency
    // about salary months, and naming no remedy leaves them stuck. The two
    // fields are frozen for two unrelated reasons, so they get two codes.
    //
    // The codes are spelled out as literals (the same entries the dialog shows
    // proactively): reading them back from the table the service reads would
    // pass by construction, and a swapped pair is exactly the defect to catch.
    const { db } = makeDouble()
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { currency: 'EUR' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_CURRENCY_LOCKED', statusCode: 400 },
    })

    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { salaryMonth: '2026-01' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_SALARY_MONTH_LOCKED', statusCode: 400 },
    })

    // The original point of this test, kept, stated as BEHAVIOUR: task 3
    // removed `amount` from this guard, and it must not quietly come back. The
    // refusal an amount edit actually receives (whatever it is) is not the
    // currency lock.
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000 }, ADMIN),
    ).rejects.not.toMatchObject({ response: { code: 'FINANCE_PAID_ROW_CURRENCY_LOCKED' } })
  })

  it('the stale-version refusal instructs the only reader who can act on it — request the preview again', async () => {
    const { db } = makeDouble({
      derivatives: [pendingDerivativeRow()],
      obligations: [obligationRow()],
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(
        SOURCE_ID,
        { amount: 2000, cascadeVersion: 'src:stale:2020-01-01T00:00:00.000Z' },
        ADMIN,
      ),
    ).rejects.toThrow('The data changed after the preview — refresh it and save again')
  })

  it('the invariant refusal names the reason, and the log carries both figures (task-i18n-stage4-task2 Step 1)', async () => {
    const derivativeRows = [settledDerivativeRow({ amount: '2000.000000' })]
    const obligationRows = [obligationRow({ status: 'PAID', amount: '2000.000000' })]
    const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    let caught: unknown
    try {
      await svc.adminUpdateTransaction(SOURCE_ID, { amount: 5000, cascadeVersion: version }, ADMIN)
    } catch (e) {
      caught = e
    }
    const message = (caught as Error).message
    expect(message).toBe(
      "One of the shares doesn't match what was already paid — the edit is blocked until a manual reconciliation",
    )
    // task-i18n-stage4-task2 Step 1 (COPY-H-api-4): the divergence detail
    // (row id, both figures, the #598 pointer) lives in the log now, not the
    // user-facing text — see `FINANCE_ROW_AMOUNT_MISMATCH`'s throw site.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(`Row ${SENIOR_DERIV_ID} needsReconfirm: amount=2000`),
    )
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('settled=260'))
  })

  it('reports a MISSING accumulator the same way as a mismatched one (task-i18n-stage4-task2 Step 1: detail moved to the log, "0" included)', async () => {
    // A company-funded row whose accumulator was never written is the same
    // class of disagreement (row says 260, payments say nothing) and must be
    // refused the same way — a human-readable code, with the figures in the log.
    const derivativeRows = [settledDerivativeRow({ settledAmount: null, settledCurrency: null })]
    const obligationRows = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_ROW_AMOUNT_MISMATCH', statusCode: 400 },
    })
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('settled=0'))
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('refuses a settled derivative whose type matches no closure form, instead of guessing one', async () => {
    // Only `SENIOR_INCOME` and `PAYOUT_DROP` are shapes a settle produces.
    // Anything else closing an obligation is corrupt state: pick a type for it
    // and the row silently re-enters the ledger under the wrong term.
    const derivativeRows = [settledDerivativeRow({ type: 'SALARY' })]
    const obligationRows = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
      // COPY-H-2 (PR #704 fix-round 1): the row id used to travel in
      // `params.rowId` — it is now server-log-only, so the envelope carries
      // no params for this code.
    ).rejects.toMatchObject({
      response: {
        code: 'FINANCE_DERIVATIVE_ROW_TYPE_MISMATCH_FOR_REOPEN',
        statusCode: 400,
        params: undefined,
      },
    })
    expect(derivativeWrites(ops)).toHaveLength(0)
    // Mutation gate (COPY-H-2, fix-round 1): pins the log message content.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `Derivative row ${SENIOR_DERIV_ID}: closed by unusual type SALARY, can't reopen`,
      ),
    )
  })

  it('refuses when the row disappears between the pre-read and the locked re-read', async () => {
    // The two reads are NOT in one transaction, so a concurrent hard delete
    // can land between them. Defence-in-depth, but a real race.
    const { db, ops } = makeDouble({ sourceReads: [sourceRow(), undefined] })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: 'anything' }, ADMIN),
    ).rejects.toThrow(/is deleted|not found/)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The lock statements themselves — WHICH rows they cover.
// ---------------------------------------------------------------------------

describe('AC3: the lock statements cover the source AND every derivative', () => {
  async function runAndCollectLocks() {
    const derivativeRows = [
      pendingDerivativeRow(),
      pendingDerivativeRow({
        id: DROP_DERIV_ID,
        type: 'DROP_PENDING_PAYOUT',
        seniorSharePercent: null,
        dropSharePercent: 10,
        amount: '100.000000',
      }),
    ]
    const obligationRows = [
      obligationRow(),
      obligationRow({ id: DROP_OBL_ID, sourceTransactionId: DROP_DERIV_ID, amount: '100.000000' }),
    ]
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    return ops.filter((o): o is Extract<Op, { kind: 'lock' }> => o.kind === 'lock')
  }

  it('locks the obligations of the SOURCE and of every derivative', async () => {
    const locks = await runAndCollectLocks()
    const obligationLock = locks.find((l) => l.table.startsWith('pending_obligations'))!
    // The source id belongs in the set because the #598 sync writes ITS
    // obligation later in the same transaction — taking that row lock after
    // the advisory lock would be the inversion this order removes.
    expect(obligationLock.where).toContain(SOURCE_ID)
    expect(obligationLock.where).toContain(SENIOR_DERIV_ID)
    expect(obligationLock.where).toContain(DROP_DERIV_ID)
  })

  it('locks the SOURCE transaction row and every derivative transaction row', async () => {
    const locks = await runAndCollectLocks()
    const txLock = locks.find((l) => l.table.startsWith('transactions'))!
    expect(txLock.where).toContain(SOURCE_ID)
    expect(txLock.where).toContain(SENIOR_DERIV_ID)
    expect(txLock.where).toContain(DROP_DERIV_ID)
  })

  it('each lock statement selects a real column — an empty projection is not a query', async () => {
    const locks = await runAndCollectLocks()
    expect(locks).toHaveLength(2)
    for (const lock of locks) {
      expect(Object.keys(lock.projection as object), `${lock.table} projection`).toContain('id')
    }
  })

  it('the id-discovery read selects a real column too', async () => {
    // It is the read the whole lock set is derived FROM: an empty projection
    // there means the lock statements below cover nothing.
    const derivativeRows = [pendingDerivativeRow()]
    const obligationRows = [obligationRow()]
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const selects = ops.filter((o): o is Extract<Op, { kind: 'select' }> => o.kind === 'select')
    expect(selects.length).toBeGreaterThan(0)
    for (const select of selects) {
      expect(Object.keys(select.projection as object), `${select.table} projection`).toContain('id')
    }
  })
})

// ---------------------------------------------------------------------------
// A derivative with NO paired obligation row.
// ---------------------------------------------------------------------------

describe('a derivative carrying no obligation row', () => {
  async function runOrphan() {
    const derivativeRows = [pendingDerivativeRow()]
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: [] })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives: derivativeRows }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    return ops
  }

  it('is treated as still-open (never reverted) — there is no closure to undo', async () => {
    const ops = await runOrphan()
    expect(derivativeWrites(ops)).toHaveLength(0)
    expect(journalEntries(ops, 'CASCADE_AMOUNT_UPDATE')).toHaveLength(1)
  })

  it('journals a null obligationId rather than inventing one', async () => {
    const ops = await runOrphan()
    const meta = journalEntries(ops, 'CASCADE_AMOUNT_UPDATE')[0]!.values.metadata as Record<
      string,
      unknown
    >
    expect(meta.obligationId).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// A derivative whose recomputed share happens to equal what is already stored.
// ---------------------------------------------------------------------------

describe('a derivative whose amount does not actually move', () => {
  it('skips the invoice re-issue on the still-open branch — nothing changed to re-issue', async () => {
    // A 0% share: the new share is 0 and the stored amount is already 0.
    const derivativeRows = [pendingDerivativeRow({ seniorSharePercent: 0, amount: '0.000000' })]
    const obligationRows = [obligationRow({ amount: '0.000000' })]
    const invoicesService = makeInvoicesSpy()
    const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    const spy = invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<
      typeof vi.fn
    >
    expect(spy.mock.calls.map((c) => c[0])).toEqual([SOURCE_ID])
  })

  it('DOES re-issue on the revert branch when the amount really moves (the mirror case)', async () => {
    // Stored 260, already paid 260, new share 520 — a genuine revert with a
    // genuinely new figure, so the derivative's invoice is stale and must be
    // voided and re-issued alongside the source's.
    const derivativeRows = [settledDerivativeRow({ fundingSource: null })]
    const obligationRows = [obligationRow({ status: 'PAID' })]
    const invoicesService = makeInvoicesSpy()
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    expect(derivativeWrites(ops)).toHaveLength(1)
    const spy = invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<
      typeof vi.fn
    >
    expect(spy.mock.calls.map((c) => c[0])).toEqual([SOURCE_ID, SENIOR_DERIV_ID])
  })

  it('skips the invoice re-issue on the revert branch too', async () => {
    // Stored amount 520 already equals 26% of the new income 2000, while only
    // 260 was actually paid — so the row IS reverted, but its figure is
    // unchanged. `fundingSource` null keeps the AC6 invariant check out of it
    // (an ADMIN_PERSONAL settle is in no ledger term).
    const derivativeRows = [
      settledDerivativeRow({
        amount: '520.000000',
        settledAmount: '260.000000',
        fundingSource: null,
      }),
    ]
    const obligationRows = [obligationRow({ status: 'PAID', amount: '520.000000' })]
    const invoicesService = makeInvoicesSpy()
    const { db, ops } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

    expect(derivativeWrites(ops)).toHaveLength(1) // the revert DID happen
    const spy = invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<
      typeof vi.fn
    >
    expect(spy.mock.calls.map((c) => c[0])).toEqual([SOURCE_ID])
  })
})

// ---------------------------------------------------------------------------
// Invoice wiring: when it must NOT fire, and who it attributes the void to.
// ---------------------------------------------------------------------------

describe('AC11: invoice wiring boundaries', () => {
  it('does NOT fire at all on a metadata-only edit — no amount moved, no document is stale', async () => {
    const invoicesService = makeInvoicesSpy()
    const { db } = makeDouble()
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'typo fixed' }, ADMIN)
    expect(invoicesService.voidAndReissueInvoiceForAmountEdit).not.toHaveBeenCalled()
  })

  it('attributes the void to the REAL operator under impersonation, not to the impersonated user', async () => {
    const derivativeRows = [pendingDerivativeRow()]
    const obligationRows = [obligationRow()]
    const invoicesService = makeInvoicesSpy()
    const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const impersonator = '99999999-0000-4000-9e00-000000000009'
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
    )
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, {
      ...ADMIN,
      impersonatorId: impersonator,
    } as SessionUser)

    const spy = invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<
      typeof vi.fn
    >
    expect(spy.mock.calls.map((c) => c[1])).toEqual([impersonator, impersonator])
  })

  it('logs the failure it swallows — silence here would hide a stale signed document', async () => {
    const derivativeRows = [pendingDerivativeRow()]
    const obligationRows = [obligationRow()]
    const invoicesService = makeInvoicesSpy()
    ;(
      invoicesService.voidAndReissueInvoiceForAmountEdit as unknown as ReturnType<typeof vi.fn>
    ).mockRejectedValue(new Error('S3 is having a day'))
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      const { db } = makeDouble({ derivatives: derivativeRows, obligations: obligationRows })
      const svc = makeTransactionsService({ db, invoicesService })
      stubFindOne(svc)
      const version = computeCascadeVersion(
        snapshotFrom({ derivatives: derivativeRows, obligations: obligationRows }),
      )
      await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)

      expect(errorSpy).toHaveBeenCalledTimes(2) // source + derivative
      const [message] = errorSpy.mock.calls[0]!
      expect(message).toContain(
        'adminUpdateTransaction: invoice void+reissue failed for transaction=',
      )
      expect(message).toContain(SOURCE_ID)
      expect(message).toContain('S3 is having a day')
    } finally {
      errorSpy.mockRestore()
    }
  })
})

// ---------------------------------------------------------------------------
// task-drop-topup (task 3b) — the drop revert, now that AC15(a) is gone.
//
// Every case below was UNREACHABLE before this task: AC15(a) refused any drop
// derivative carrying a non-zero accumulator, which is every drop derivative a
// revert can reach (see the reachability note on the AC6 drop test above).
// ---------------------------------------------------------------------------

describe('task 3b: a paid DROP derivative is revertible', () => {
  const dropDerivatives = () => [settledDropDerivativeRow()]
  const dropObligations = () => [
    obligationRow({
      id: DROP_OBL_ID,
      sourceTransactionId: DROP_DERIV_ID,
      status: 'PAID',
      amount: '100.000000',
    }),
  ]

  async function runDropRevert(cfg: DbleConfig = {}) {
    const derivativeRows = cfg.derivatives ?? dropDerivatives()
    const obligationRows = cfg.obligations ?? dropObligations()
    const { db, ops } = makeDouble({
      ...cfg,
      derivatives: derivativeRows,
      obligations: obligationRows,
      revertClaimRows: cfg.revertClaimRows ?? [{ id: DROP_OBL_ID }],
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const snapshot = snapshotFrom({
      source: cfg.source,
      derivatives: derivativeRows,
      obligations: obligationRows,
    })
    await svc.adminUpdateTransaction(
      SOURCE_ID,
      { amount: 2000, cascadeVersion: computeCascadeVersion(snapshot) },
      ADMIN,
    )
    return { ops, snapshot }
  }

  it('AC1: a drop row that has already been paid REVERTS instead of refusing', async () => {
    const { ops, snapshot } = await runDropRevert()
    const plan = resolveEditCascade(snapshot, { amount: 2000 })
    const write = derivativeWrites(ops)[0]!
    expect(write.set.type).toBe('DROP_PENDING_PAYOUT')
    expect(write.set.status).toBe('PENDING_PAYMENT')
    expect(write.set.amount).toBe(String(plan.derivatives[0]!.newAmount))
    expect(write.set.dropSharePercent).toBe(10)
    // …and the obligation goes back to being owed, at the new figure.
    const claim = updatesTargeting(ops, 'pending_obligations', DROP_OBL_ID)[0]!
    expect(claim.set.status).toBe('PENDING')
    expect(claim.set.amount).toBe(String(plan.derivatives[0]!.newAmount))
  })

  it('AC2: the revert NULLS the payment-fact triplet — the row stops claiming it was paid', async () => {
    // `amount` is being rewritten to the DEBT, so every column whose truth is
    // stated RELATIVE to `amount` stops being true: `amount = original_amount ×
    // exchange_rate` (addendum 3b, 1.5). Leaving them would make a
    // PENDING_PAYMENT row assert it was paid, for the whole window in which the
    // owner is looking at "how much is left to top up".
    const { ops } = await runDropRevert()
    const write = derivativeWrites(ops)[0]!
    expect(write.set.originalAmount).toBeNull()
    expect(write.set.originalCurrency).toBeNull()
    expect(write.set.exchangeRate).toBeNull()
  })

  it('AC2: and nulls NOTHING else — the accumulator, the receipt and the payer survive', async () => {
    // The other half of the same criterion: a column that is a self-standing
    // record of a payment that really happened is still true after the revert.
    const { ops } = await runDropRevert()
    const write = derivativeWrites(ops)[0]!
    for (const preserved of [
      'settledAmount',
      'settledCurrency',
      'settledSharePercent',
      'fundingSource',
      'senderId',
      'senderLabel',
      'receiptDocumentId',
      'receiptExternalUrl',
      'txDate',
      'currency',
    ]) {
      expect(write.set[preserved], `${preserved} must survive a revert`).toBeUndefined()
    }
  })

  it('SR-L-2: the reverted row stops describing itself as a payment', async () => {
    // `settleByAdmin` stamps `notes` with «Выплата drop IOU …». After a
    // revert the row is an IOU awaiting the remainder again, so that sentence
    // is simply false — and `notes` is what an operator reads in the list.
    // Display-only (nothing branches on it — checked), so the fix is the text.
    const { ops } = await runDropRevert()
    const write = derivativeWrites(ops)[0]!
    const notes = write.set.notes as string
    expect(notes).not.toMatch(/^Выплата/)
    expect(notes).toMatch(/очікування виплати/)
    // The obligation stays nameable from the row itself, as it was before.
    expect(notes).toContain(DROP_OBL_ID)
  })

  it('AC11: CASCADE_REOPEN carries the retracted payment fact, receipt links included', async () => {
    // The journal is the only place the FIRST payment's receipt survives: the
    // next settle overwrites `receipt_*` on the row with its own proof. This
    // insert runs inside the money transaction (unlike the best-effort `PAY`),
    // so it is a reliable carrier for provenance — money is still never
    // computed from it.
    const { ops } = await runDropRevert()
    const meta = journalEntries(ops, 'CASCADE_REOPEN')[0]!.values.metadata as Record<
      string,
      unknown
    >
    expect(meta.before).toEqual({
      amount: 100,
      type: 'PAYOUT_DROP',
      status: 'PAID',
      originalAmount: 100,
      originalCurrency: 'USDT',
      exchangeRate: '1.00000000',
      receiptDocumentId: null,
      receiptExternalUrl: 'https://etherscan.io/tx/0xfirstdroppayment',
      // SR-M-1: the day the retracted payment was recorded as of. Same family
      // as `receipt_*` — the revert leaves the column alone, but the NEXT
      // settle overwrites it, so the journal is the only surviving record of
      // WHEN the first payment happened.
      txDate: '2026-08-02T00:00:00.000Z',
    })
  })

  it('AC1: a drop row closed in ANOTHER currency is still refused — AC15(b) did not leave with (a)', async () => {
    const derivativeRows = [
      settledDropDerivativeRow({
        settledCurrency: 'UAH',
        currency: 'UAH',
        fundingSource: null,
        exchangeRate: '41.50000000',
        amount: '4150.000000',
        settledAmount: '4150.000000',
      }),
    ]
    const { db, ops } = makeDouble({
      derivatives: derivativeRows,
      obligations: dropObligations(),
    })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(
      snapshotFrom({ derivatives: derivativeRows, obligations: dropObligations() }),
    )
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
    ).rejects.toThrow(/a manual reconciliation is needed/)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })
})

describe('AC9: a derivative whose accumulator is unknown is never reverted', () => {
  /**
   * `settled_amount IS NULL` on a CLOSED obligation means the settle predates
   * the accumulator column (#599). The resolver reads that as `?? 0` — "nothing
   * has been paid" — and a revert on that belief would reopen the obligation at
   * its FULL figure and pay the whole thing a second time.
   *
   * The population is empty today BY THEOREM (see the refusal's own comment),
   * which is exactly why the check is worth its line: it turns a four-link proof
   * spread over three files into something that can be falsified.
   */
  function unknownAccumulatorRows() {
    return {
      derivatives: [
        settledDerivativeRow({
          settledAmount: null,
          settledCurrency: null,
          settledSharePercent: 42,
          // ADMIN_PERSONAL — keeps the §1.2 company-account check (which runs
          // just before this one) out of the way, so the case that reaches the
          // refusal is unambiguously THIS one.
          fundingSource: null,
        }),
      ],
      obligations: [obligationRow({ status: 'PAID' })],
    }
  }

  it('refuses, and writes nothing at all', async () => {
    const { derivatives, obligations } = unknownAccumulatorRows()
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN),
      // COPY-H-2 (PR #704 fix-round 1): the row id used to travel in
      // `params.rowId` — it is now server-log-only, so the envelope carries
      // no params for this code.
    ).rejects.toMatchObject({
      response: {
        code: 'FINANCE_DERIVATIVE_ROW_SETTLED_AMOUNT_UNKNOWN',
        statusCode: 400,
        params: undefined,
      },
    })
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
    // Mutation gate (COPY-H-2, fix-round 1): pins the log message content.
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(`Derivative row ${SENIOR_DERIV_ID}: settled amount unknown`),
    )
  })

  it('says WHY — "not recorded", and that a human has to reconcile it', async () => {
    const { derivatives, obligations } = unknownAccumulatorRows()
    const { db } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    let caught: unknown
    try {
      await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    } catch (e) {
      caught = e
    }
    const message = (caught as Error).message
    // COPY-H-2 (PR #704 fix-round 1): `message` is the English fallback of
    // `FINANCE_DERIVATIVE_ROW_SETTLED_AMOUNT_UNKNOWN` — one sentence, no
    // cascade jargon ("returned to pending payout" dropped as internal
    // language; the user-facing fact is "not recorded, needs a human").
    expect(message).toContain("isn't recorded")
    expect(message).toContain('a manual reconciliation is needed')
    // A gap in the record, not a fault — the wording must not accuse.
    expect(message).not.toMatch(/error/i)
    expect(message).not.toMatch(/corrupt/i)
  })

  it('the mirror case — a RECORDED accumulator of the same shape reverts normally', async () => {
    // Same row, one field different. Without this the refusal above would be
    // satisfied just as well by a check that refuses everything.
    const derivatives = [
      settledDerivativeRow({
        settledAmount: '260.000000',
        settledSharePercent: 42,
        fundingSource: null,
      }),
    ]
    const obligations = [obligationRow({ status: 'PAID' })]
    const { db, ops } = makeDouble({ derivatives, obligations })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    await svc.adminUpdateTransaction(SOURCE_ID, { amount: 2000, cascadeVersion: version }, ADMIN)
    expect(derivativeWrites(ops)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// task-paid-salary-amount-edit — a PAID salary's paid-out figure is
// correctable (owner decision 2026-09-25, «обе суммы по тому же курсу»): the
// obligation follows at the RECORDED rate, the rate never moves, the journal
// carries all three before/after, and the invoice is voided and re-issued.
// Expected figures are worked out by hand: 48 867 / 41.25 = 1184.654545…
// ---------------------------------------------------------------------------

describe('paid salary: amount edit recomputes the obligation at the recorded rate', () => {
  const PAID_SALARY = {
    type: 'SALARY',
    amount: '48675.000000',
    currency: 'UAH',
    originalAmount: '1180.000000',
    originalCurrency: 'USD',
    exchangeRate: '41.25000000',
    salaryMonth: '2026-08',
    receiverId: '55555555-0000-4000-8e00-000000000001',
  }

  async function editSalary(overrides: Record<string, unknown>, amount: number) {
    const source = sourceRow({ ...PAID_SALARY, ...overrides })
    // A PAID salary's obligation is PAID too: no open one matches.
    const { db, ops } = makeDouble({ source, openObligationRows: [] })
    const invoicesService = makeInvoicesSpy()
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ source }))
    const result = svc.adminUpdateTransaction(SOURCE_ID, { amount, cascadeVersion: version }, ADMIN)
    return { result, ops, invoicesService }
  }

  function sourceWrite(ops: Op[]) {
    const writes = updatesTargeting(ops, 'transactions', SOURCE_ID)
    expect(writes).toHaveLength(1)
    return writes[0]!.set
  }

  it('writes the new amount and the obligation at the recorded rate, never the rate itself', async () => {
    const { result, ops } = await editSalary({}, 48867)
    await result
    const set = sourceWrite(ops)
    expect(set.amount).toBe('48867')
    expect(set.originalAmount).toBe('1184.654545')
    expect(set).not.toHaveProperty('exchangeRate')
    expect(set).not.toHaveProperty('originalCurrency')
  })

  it('journals all three fields, old and new', async () => {
    const { result, ops } = await editSalary({}, 48867)
    await result
    const [entry] = journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')
    expect(entry?.values.metadata).toEqual({
      amount: { before: '48675.000000', after: '48867' },
      paymentFact: {
        originalAmount: { before: '1180', after: '1184.654545' },
        exchangeRate: { before: '41.25000000', after: '41.25000000' },
        recomputed: true,
      },
    })
  })

  it('voids and re-issues the salary invoice for the corrected figure', async () => {
    const { result, invoicesService } = await editSalary({}, 48867)
    await result
    expect(invoicesService.voidAndReissueInvoiceForAmountEdit).toHaveBeenCalledWith(
      SOURCE_ID,
      ADMIN.id,
    )
  })

  it('with no recorded rate: moves only the amount and says so in the journal (owner decision 2)', async () => {
    const { result, ops, invoicesService } = await editSalary({ exchangeRate: null }, 48867)
    await result
    const set = sourceWrite(ops)
    expect(set.amount).toBe('48867')
    expect(set).not.toHaveProperty('originalAmount')
    const [entry] = journalEntries(ops, 'AMOUNT_OR_RECEIVER_CHANGE')
    expect(entry?.values.metadata).toEqual({
      amount: { before: '48675.000000', after: '48867' },
      paymentFact: {
        originalAmount: { before: '1180', after: '1180' },
        exchangeRate: { before: null, after: null },
        recomputed: false,
        note: 'exchange rate not recorded — obligation not recomputed',
      },
    })
    expect(invoicesService.voidAndReissueInvoiceForAmountEdit).toHaveBeenCalledWith(
      SOURCE_ID,
      ADMIN.id,
    )
  })

  it('refuses when the obligation at the recorded rate could not be stored — nothing written', async () => {
    const { result, ops, invoicesService } = await editSalary(
      { amount: '400000.000000', exchangeRate: '0.50000000' },
      500000,
    )
    await expect(result).rejects.toThrow(/outside the allowed range — check the amount/)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
    expect(invoicesService.voidAndReissueInvoiceForAmountEdit).not.toHaveBeenCalled()
  })

  it('still refuses a drop payout carrying the same triplet — nothing written', async () => {
    const { result, ops } = await editSalary({ type: 'PAYOUT_DROP' }, 48867)
    await expect(result).rejects.toThrow(/recorded together with the transfer rate/)
    expect(ops.filter((o) => o.kind === 'update' || o.kind === 'insert')).toEqual([])
  })

  it('keeps currency and salary month locked on a paid salary', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    stubFindOne(svc)
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 48867, currency: 'USD' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAID_ROW_CURRENCY_LOCKED' } })
    await expect(
      svc.adminUpdateTransaction(SOURCE_ID, { amount: 48867, salaryMonth: '2026-07' }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAID_ROW_SALARY_MONTH_LOCKED' } })
  })

  it('the preview describes the same obligation the write stores', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, 48867, ADMIN)
    expect(preview.editable).toBe(true)
    expect(preview.plan?.sourcePaymentFact).toEqual({
      originalCurrency: 'USD',
      exchangeRate: '41.25000000',
      oldOriginalAmount: 1180,
      newOriginalAmount: 1184.654545,
      recomputed: true,
    })
  })

  it('the preview refuses exactly where the write refuses (unstorable obligation)', async () => {
    const source = sourceRow({
      ...PAID_SALARY,
      amount: '400000.000000',
      exchangeRate: '0.50000000',
    })
    const { db } = makeDouble({ source })
    const svc = makeTransactionsService({ db })
    const preview = await svc.getEditCascadePreview(SOURCE_ID, 500000, ADMIN)
    expect(preview).toMatchObject({
      editable: false,
      blockedReason: 'SALARY_OBLIGATION_OUT_OF_RANGE',
    })
  })
})

// ---------------------------------------------------------------------------
// SR-M-1 (security-review, PR #721) — an invoice void/re-issue that fails after
// the edit committed is journalled (`INVOICE_REISSUE_FAILED`) and reported in
// the response, instead of a log line; and a later save of a PAID salary whose
// invoice was voided and never replaced re-issues it.
// ---------------------------------------------------------------------------

describe('SR-M-1: invoice void/re-issue failure is journalled and reported', () => {
  const PAID_SALARY = {
    type: 'SALARY',
    amount: '48675.000000',
    currency: 'UAH',
    originalAmount: '1180.000000',
    originalCurrency: 'USD',
    exchangeRate: '41.25000000',
    salaryMonth: '2026-08',
    receiverId: '55555555-0000-4000-8e00-000000000001',
  }

  async function editSalaryAmount(invoicesOverride: Record<string, unknown>) {
    const source = sourceRow(PAID_SALARY)
    const { db, ops } = makeDouble({ source, openObligationRows: [] })
    const invoicesService = Object.assign(makeInvoicesSpy(), invoicesOverride) as InvoicesService
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ source }))
    const result = await svc.adminUpdateTransaction(
      SOURCE_ID,
      { amount: 48867, cascadeVersion: version },
      ADMIN,
    )
    return { result, ops, invoicesService }
  }

  it('void throws → INVOICE_REISSUE_FAILED (stage VOID) + the response says so', async () => {
    const { result, ops } = await editSalaryAmount({
      voidAndReissueInvoiceForAmountEdit: vi.fn().mockRejectedValue(new Error('s3 down')),
    })
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'SELF_REPAIRABLE' })
    const [entry] = journalEntries(ops, 'INVOICE_REISSUE_FAILED')
    expect(entry?.values).toMatchObject({
      targetId: SOURCE_ID,
      actorId: ADMIN.id,
      metadata: { stage: 'VOID' },
    })
  })

  it('void reported as failed → the same journal line and flag', async () => {
    const { result, ops } = await editSalaryAmount({
      voidAndReissueInvoiceForAmountEdit: vi.fn().mockResolvedValue('VOID_FAILED'),
    })
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'SELF_REPAIRABLE' })
    expect(journalEntries(ops, 'INVOICE_REISSUE_FAILED')[0]?.values.metadata).toEqual({
      stage: 'VOID',
    })
  })

  it('voided but not re-issued → INVOICE_REISSUE_FAILED (stage REISSUE) + flag', async () => {
    const { result, ops } = await editSalaryAmount({
      voidAndReissueInvoiceForAmountEdit: vi.fn().mockResolvedValue('REISSUE_FAILED'),
    })
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'SELF_REPAIRABLE' })
    expect(journalEntries(ops, 'INVOICE_REISSUE_FAILED')[0]?.values.metadata).toEqual({
      stage: 'REISSUE',
    })
  })

  it('a clean re-issue writes no failure line and raises no flag', async () => {
    const { result, ops } = await editSalaryAmount({
      voidAndReissueInvoiceForAmountEdit: vi.fn().mockResolvedValue('REISSUED'),
    })
    expect(result).not.toHaveProperty('invoiceReissueIncomplete')
    expect(journalEntries(ops, 'INVOICE_REISSUE_FAILED')).toEqual([])
  })

  it('a save that does not move the amount repairs a voided salary invoice', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db, ops } = makeDouble({ source })
    const invoicesService = makeInvoicesSpy()
    const reissue = vi.fn().mockResolvedValue('REISSUED')
    Object.assign(invoicesService, { reissueSalaryInvoiceIfVoided: reissue })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const result = await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'пересохранение' }, ADMIN)
    expect(reissue).toHaveBeenCalledWith(SOURCE_ID, ADMIN.id)
    expect(invoicesService.voidAndReissueInvoiceForAmountEdit).not.toHaveBeenCalled()
    expect(result).not.toHaveProperty('invoiceReissueIncomplete')
    expect(journalEntries(ops, 'INVOICE_REISSUE_FAILED')).toEqual([])
  })

  it('…and says so when that repair fails too', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db, ops } = makeDouble({ source })
    const invoicesService = makeInvoicesSpy()
    Object.assign(invoicesService, {
      reissueSalaryInvoiceIfVoided: vi.fn().mockResolvedValue('REISSUE_FAILED'),
    })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const result = await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'ещё раз' }, ADMIN)
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'SELF_REPAIRABLE' })
    expect(journalEntries(ops, 'INVOICE_REISSUE_FAILED')[0]?.values.metadata).toEqual({
      stage: 'REISSUE',
    })
  })

  it('…and a repair that throws is the same failure, not a 500', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db, ops } = makeDouble({ source })
    const invoicesService = makeInvoicesSpy()
    Object.assign(invoicesService, {
      reissueSalaryInvoiceIfVoided: vi.fn().mockRejectedValue(new Error('s3 down')),
    })
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const result = await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'ещё раз' }, ADMIN)
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'SELF_REPAIRABLE' })
    expect(journalEntries(ops, 'INVOICE_REISSUE_FAILED')[0]?.values.metadata).toEqual({
      stage: 'REISSUE',
    })
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(`salary invoice repair failed for transaction=${SOURCE_ID}: s3 down`),
    )
  })

  it('a salary that is not PAID is never «repaired» — it has no invoice due yet', async () => {
    const source = sourceRow({ ...PAID_SALARY, status: 'PENDING' })
    const { db } = makeDouble({ source })
    const invoicesService = makeInvoicesSpy()
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'x' }, ADMIN)
    expect(invoicesService.reissueSalaryInvoiceIfVoided).not.toHaveBeenCalled()
  })

  it('SR-L-5: a journal write that fails leaves the edit saved and the flag intact', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db, ops } = makeDouble({ source })
    const invoicesService = makeInvoicesSpy()
    Object.assign(invoicesService, {
      reissueSalaryInvoiceIfVoided: vi.fn().mockResolvedValue('REISSUE_FAILED'),
    })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    // The audit insert is the LAST write of this path and the edit is already
    // committed — a throw here used to become a 500 that also swallowed the
    // flag telling the operator to save again.
    const inner = (db as { db: { insert: (table: unknown) => unknown } }).db
    const realInsert = inner.insert
    inner.insert = vi.fn((table: unknown) => {
      if (tableName(table) === 'transaction_audit_log') throw new Error('journal down')
      return realInsert(table)
    })
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)

    const result = await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'ещё раз' }, ADMIN)

    expect(result).toMatchObject({ invoiceReissueIncomplete: 'SELF_REPAIRABLE' })
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining(
        `could not journal INVOICE_REISSUE_FAILED for transaction=${SOURCE_ID}`,
      ),
    )
    expect(journalEntries(ops, 'INVOICE_REISSUE_FAILED')).toEqual([])
  })

  it('COPY-M-6: a failure the re-save cannot fix is reported as MANUAL_CHECK', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db } = makeDouble({ source })
    const invoicesService = makeInvoicesSpy()
    Object.assign(invoicesService, {
      reissueSalaryInvoiceIfVoided: vi.fn().mockResolvedValue('REISSUE_FAILED'),
      // The invoice service says a re-save would answer NOT_NEEDED — so the
      // dialog must not tell the operator to save again.
      canRepairSalaryInvoice: vi.fn().mockResolvedValue(false),
    })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const result = await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'ещё раз' }, ADMIN)
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'MANUAL_CHECK' })
  })

  it('COPY-M-6: a failure whose repairability cannot be determined is MANUAL_CHECK, not a 500', async () => {
    const source = sourceRow(PAID_SALARY)
    const { db } = makeDouble({ source })
    const invoicesService = makeInvoicesSpy()
    Object.assign(invoicesService, {
      reissueSalaryInvoiceIfVoided: vi.fn().mockResolvedValue('REISSUE_FAILED'),
      canRepairSalaryInvoice: vi.fn().mockRejectedValue(new Error('db gone')),
    })
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const result = await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'ещё раз' }, ADMIN)
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'MANUAL_CHECK' })
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('could not determine invoice repairability'),
    )
  })

  it('COPY-M-6: a cascade where a DERIVED row also failed is MANUAL_CHECK, even if this row could be repaired', async () => {
    // «Save it again» only ever re-issues the EDITED row's invoice. With a
    // derived row broken too, following that advice would answer «Зміни
    // збережено» while the derived invoice stays out of step — the false
    // confirmation COPY-M-6 is about. One failure outside this row is enough.
    const derivatives = [pendingDerivativeRow()]
    const obligations = [obligationRow()]
    const { db } = makeDouble({ derivatives, obligations })
    const invoicesService = makeInvoicesSpy()
    Object.assign(invoicesService, {
      // Both the source and the derivative fail to re-issue.
      voidAndReissueInvoiceForAmountEdit: vi.fn().mockResolvedValue('REISSUE_FAILED'),
      // …and this row on its own WOULD be repairable, so the verdict cannot
      // come from that answer alone.
      canRepairSalaryInvoice: vi.fn().mockResolvedValue(true),
    })
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    const version = computeCascadeVersion(snapshotFrom({ derivatives, obligations }))
    const result = await svc.adminUpdateTransaction(
      SOURCE_ID,
      { amount: 2000, cascadeVersion: version },
      ADMIN,
    )
    expect(result).toMatchObject({ invoiceReissueIncomplete: 'MANUAL_CHECK' })
  })

  it('a non-salary save never asks for a salary invoice repair', async () => {
    const { db } = makeDouble()
    const invoicesService = makeInvoicesSpy()
    const svc = makeTransactionsService({ db, invoicesService })
    stubFindOne(svc)
    await svc.adminUpdateTransaction(SOURCE_ID, { notes: 'x' }, ADMIN)
    expect(invoicesService.reissueSalaryInvoiceIfVoided).not.toHaveBeenCalled()
  })
})
