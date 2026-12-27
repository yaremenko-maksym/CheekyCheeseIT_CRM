/**
 * task-drop-company-debt-and-invoices / task-settle-in-place (ADR 2026-07-14).
 * Unit tests for `PendingSettlementService`.
 *
 * Coverage:
 *   - listSeniorObligations / listAdminObligations RBAC (DROP cannot list
 *     company obligations).
 *   - settleByAdmin: closes COMPANY-debt obligation by FLIPPING the source IOU
 *     row IN PLACE (SENIOR_PENDING_PAYOUT → SENIOR_INCOME, status → PAID) +
 *     triggers invoice auto-create. NO second transaction is inserted (the
 *     phantom bug fixed by ADR 2026-07-14).
 *   - settleByAdmin RBAC: ADMIN only; DROP → 403, SENIOR → 403.
 *   - settleByDrop / listDropObligations removed — no tests for them.
 *   - Edge: already-settled obligation → 400; non-existent obligation → 404.
 *   - Company-account removal S2: every settle pays from ADMIN_PERSONAL (sole ADMIN
 *     by default), never the company account; debtor ADMIN and legacy COMPANY both
 *     settle and both list.
 */
import { BadRequestException, Logger } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { kyivToday } from '@crm/shared'
import { pendingObligations, transactions } from '../database/schema'
import { liveReceiptSelect } from './__test-helpers__/live-receipt-select'
import { PendingSettlementService } from './pending-settlement.service'
import { apiError } from '../common/api-error'
import type { InvoicesService } from '../invoices/invoices.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import { resolveSoleAdmin } from './sole-admin'

// S2 (company-account removal, D7): settle-by-admin resolves the sole active ADMIN
// as the default payer (and re-checks it inside the settle tx). Stubbed here.
vi.mock('./sole-admin', () => ({ resolveSoleAdmin: vi.fn() }))
const resolveSoleAdminMock = vi.mocked(resolveSoleAdmin)
beforeEach(() => {
  resolveSoleAdminMock.mockReset()
  resolveSoleAdminMock.mockResolvedValue({ id: 'adm-1', walletUsdtErc20: null })
})

// ── Fixtures ────────────────────────────────────────────────────────────────

const SENIOR_ID = '11111111-1111-4111-8111-111111111111'
const DROP_ID = '22222222-2222-4222-8222-222222222222'
const OBLIGATION_COMPANY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SOURCE_TX_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const PROJECT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

const dropUser: SessionUser = {
  id: DROP_ID,
  role: 'DROP',
  displayName: 'Drop',
  email: 'd@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const seniorUser: SessionUser = {
  id: SENIOR_ID,
  role: 'SENIOR',
  displayName: 'Senior',
  email: 's@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const settlerAdmin: SessionUser = {
  id: 'settler-1',
  role: 'ADMIN',
  displayName: 'Settler',
  email: 'a@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const adminUser: SessionUser = {
  id: 'adm-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'ad@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const juniorUser: SessionUser = {
  id: 'jun-1',
  role: 'JUNIOR',
  displayName: 'Junior',
  email: 'j@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

function makeObligation(overrides: Record<string, unknown> = {}) {
  return {
    id: OBLIGATION_COMPANY,
    creditorUserId: SENIOR_ID,
    debtorType: 'COMPANY' as const,
    debtorUserId: null as string | null,
    sourceTransactionId: SOURCE_TX_ID,
    closingTransactionId: null as string | null,
    amount: '560',
    currency: 'USDT' as const,
    status: 'PENDING' as const,
    createdAt: new Date('2026-05-30T12:00:00Z'),
    updatedAt: new Date('2026-05-30T12:00:00Z'),
    ...overrides,
  }
}

function makeSourceTx(overrides: Record<string, unknown> = {}) {
  return {
    id: SOURCE_TX_ID,
    type: 'SENIOR_PENDING_PAYOUT' as const,
    projectId: PROJECT_ID,
    amount: '560',
    currency: 'USDT' as const,
    senderId: null as string | null,
    receiverId: SENIOR_ID,
    recipientId: SENIOR_ID,
    senderLabel: 'COMPANY',
    receiverLabel: null,
    status: 'PENDING_PAYMENT' as const,
    // A cascade-sourced IOU carries a payoutRequestId; the flip MUST reset it.
    payoutRequestId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    // Booking stamps the share snapshot on the IOU (amount is ALREADY the net
    // share). The flip MUST null these so getSeniorBalance does not re-apply the
    // percentage to an already-net SENIOR_INCOME (money-critical).
    seniorSharePercent: 26,
    seniorSharePercentSource: 'PROJECT',
    dropSharePercent: null,
    dropSharePercentSource: null,
    // task-settled-amount-snapshot: NULL by default — a row that has never
    // been settled carries no snapshot yet. Fixtures for the accumulator
    // chain override this to simulate a row already settled once.
    settledAmount: null as string | null,
    settledCurrency: null as string | null,
    settledSharePercent: null as number | null,
    fundingSource: null as string | null,
    txHash: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: 'Admin owes — senior IOU (debtor=ADMIN)',
    salaryMonth: null,
    txDate: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    invoiceDocumentId: null,
    createdBy: 'system',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  }
}

function makeProject() {
  return { id: PROJECT_ID, name: 'Drop Project' }
}

function makeSeniorRow() {
  return { id: SENIOR_ID, displayName: 'Senior', role: 'SENIOR' }
}

function makeDropRow() {
  return { id: DROP_ID, displayName: 'Drop', role: 'DROP' }
}

// task-senior-settle-owner: admin partners resolvable by id, so an
// ADMIN_PERSONAL settlement can validate the payer is an ADMIN and stamp
// senderId/senderLabel from the row.
const ADMIN_PAYER_ID = 'adm-1'
const ADMIN_PAYER_2_ID = '99999999-9999-4999-8999-999999999999'
function makeAdminRows(): Array<{ id: string; displayName: string; role: string }> {
  return [
    { id: ADMIN_PAYER_ID, displayName: 'Admin', role: 'ADMIN' },
    { id: ADMIN_PAYER_2_ID, displayName: 'Kostya', role: 'ADMIN' },
  ]
}

interface MockState {
  obligations: Map<string, ReturnType<typeof makeObligation>>
  sourceTxs: Map<string, ReturnType<typeof makeSourceTx>>
  project: ReturnType<typeof makeProject> | null
  senior: ReturnType<typeof makeSeniorRow> | null
  drop: ReturnType<typeof makeDropRow> | null
  /** Admin partners resolvable by id (ADMIN_PERSONAL payer validation). */
  admins: Array<{ id: string; displayName: string; role: string }>
  /** task-settle-in-place: settle no longer INSERTs; kept to prove length 0. */
  inserts: Array<{ table: unknown; row: Record<string, unknown> }>
  updates: Array<{ table: unknown; set: Record<string, unknown>; obligationId: string }>
  /**
   * task-settle-in-place: each in-place FLIP of a source IOU transaction
   * (UPDATE transactions … WHERE id=sourceTx AND status='PENDING_PAYMENT'). The
   * money write is now a flip, not an insert — assertions read these.
   */
  flips: Array<{ txId: string; set: Record<string, unknown>; where: unknown }>
  invoiceCalls: string[]
  /** Company-account ledger balance the settleByAdmin gate re-reads. */
  /**
   * task-fix-obligation-amount-divergence follow-up (MED-1, TOCTOU race).
   * When set, the OUTSIDE-of-transaction `loadObligation` read (the first
   * `pendingObligations.findFirst` call `settleByAdmin` makes) returns
   * THIS amount instead of the real one in `state.obligations` — simulating
   * an `adminUpdateTransaction` edit that committed AFTER settleByAdmin's
   * initial read but BEFORE its conditional claim (which reads
   * `state.obligations` directly — i.e. the value actually committed at
   * claim time). Every other read/write in this mock stays on the REAL
   * value, so this isolates exactly the one stale snapshot the fix guards.
   */
  staleLoadAmount?: string
  /**
   * task-cascade-apply (AC10, TOCTOU on the accumulator). When set, the
   * pre-transaction `transactions.findFirst` read (`resolveSource`) reports
   * THIS `settled_amount` instead of the committed one — simulating another
   * settle of the same row committing between that read and the flip. Every
   * other read/write stays on the real value, so this isolates exactly the
   * window the flip's `IS NOT DISTINCT FROM` guard closes.
   */
  staleSettledAmount?: string | null
  /**
   * MED-1 (mutation-gate): the column-selection object last passed to the
   * pending_obligations conditional claim's `.returning(...)`. See the
   * comment at the write site (mkDbtx → applyObligationUpdate's caller).
   */
  lastObligationReturningArg?: unknown
  /**
   * Retained-share IOU (owner decision 2026-12-05): the payer (`payout_requests.senior_id`) of the
   * IOU's payout request. Unset = the payout request is not found, so the IOU is not retained.
   */
  payoutPayer?: string | null
}

function makeService(initial: Partial<MockState> = {}) {
  const state: MockState = {
    obligations: new Map([[OBLIGATION_COMPANY, makeObligation()]]),
    sourceTxs: new Map([[SOURCE_TX_ID, makeSourceTx()]]),
    project: makeProject(),
    senior: makeSeniorRow(),
    drop: makeDropRow(),
    admins: makeAdminRows(),
    inserts: [],
    updates: [],
    flips: [],
    invoiceCalls: [],
    ...initial,
  }

  // Depth 12 (was 6): drizzle's `and(eq(id), eq(status,'PENDING'))` nests the
  // inner column literals deeper than a bare `eq(id)` — the conditional UPDATE
  // added by the MED TOCTOU fix (PR #262) needs both the obligation id AND the
  // literal 'PENDING' to surface so the mock can model the status-guarded flip.
  // `usedTables` is skipped (drizzle leaks raw table names that would pollute the
  // `state.obligations.has(...)` / list-filter `includes(...)` lookups).
  const collectStringValues = (obj: unknown, acc: string[] = [], depth = 0): string[] => {
    if (acc.length > 120 || depth > 12 || obj === null || obj === undefined) return acc
    if (typeof obj === 'string') {
      acc.push(obj)
      return acc
    }
    if (typeof obj !== 'object') return acc
    if (Array.isArray(obj)) {
      for (const item of obj) collectStringValues(item, acc, depth + 1)
      return acc
    }
    for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
      if (key === 'table' || key === 'schema' || key === 'enumValues' || key === 'usedTables')
        continue
      collectStringValues(val, acc, depth + 1)
    }
    return acc
  }

  let lastUpdateObligationId = ''

  /**
   * Compile a drizzle WHERE predicate with the REAL Postgres dialect, so the
   * mock can reason about SQL it does not model (`IS NOT DISTINCT FROM`) using
   * the actual generated text and bound parameters rather than a guess at the
   * AST shape. Returns an empty query on anything uncompilable, so predicates
   * this mock has always handled structurally keep working unchanged.
   */
  const compilePredicate = (predicate: unknown): { sql: string; params: unknown[] } => {
    try {
      return new PgDialect().sqlToQuery(predicate as SQL)
    } catch {
      return { sql: '', params: [] }
    }
  }

  // task-settled-amount-snapshot (MED-3, security-review PR #599 round 1):
  // settleByAdmin writes `settledAmount` as a DB-native SQL fragment —
  // `coalesce(transactions.settledAmount, 0) + delta` — via drizzle's `sql`
  // tagged template, NOT a JS-computed literal. That template's runtime
  // shape is `{ queryChunks: [...] }`, where raw SQL text appears as
  // `{ value: [...] }` chunks and each interpolated JS value appears
  // in-place — the interpolated `delta` number sits directly in the array.
  // The mock must evaluate this the same way a real `UPDATE` would: against
  // the row's CURRENT (pre-this-flip) settled_amount, not a value read
  // before the transaction started — that is the whole point of the
  // DB-native increment (see the comment on the `.set()` call in
  // pending-settlement.service.ts).
  const resolveSettledAmountPatch = (value: unknown, priorValue: unknown): unknown => {
    if (
      value &&
      typeof value === 'object' &&
      Array.isArray((value as { queryChunks?: unknown }).queryChunks)
    ) {
      const chunks = (value as { queryChunks: unknown[] }).queryChunks
      const delta = chunks.find((c) => typeof c === 'number') as number | undefined
      const prior = typeof priorValue === 'string' ? parseFloat(priorValue) : 0
      return (prior + (delta ?? 0)).toFixed(6)
    }
    return value
  }

  const mkDbtx = () => ({
    // S2: the settle tx no longer locks or reads the company-account ledger, so the
    // tx stub has no `execute` (any such call would throw); `select` answers the row lock only.
    select: liveReceiptSelect,
    update: (table: unknown) => ({
      set: (patch: Record<string, unknown>) => {
        // task-settle-in-place (ADR 2026-07-14): the settle money-write is now an
        // in-place FLIP of the source IOU transaction — `UPDATE transactions SET
        // type=…, status='PAID', … WHERE id=sourceTx AND status='PENDING_PAYMENT'`
        // `.returning()`. We model it against `state.sourceTxs`: apply + return the
        // flipped row ONLY when the source is still PENDING_PAYMENT; else return []
        // (the defense-in-depth guard matched zero rows).
        const applyTransactionFlip = (predicate: unknown): Array<Record<string, unknown>> => {
          const values = collectStringValues(predicate)
          const txId = values.find((v) => state.sourceTxs.has(v))
          const existing = txId ? state.sourceTxs.get(txId) : undefined
          const isStatusGuarded = values.includes('PENDING_PAYMENT')
          if (!existing) return []
          if (isStatusGuarded && existing.status !== 'PENDING_PAYMENT') return []
          // task-cascade-apply (AC10, TOCTOU): the flip is additionally guarded
          // on the accumulator still holding the value that was read BEFORE the
          // transaction opened — `settled_amount IS NOT DISTINCT FROM $n`. The
          // mock evaluates it the way Postgres would (NULL-safe equality),
          // compiling the real predicate rather than pattern-matching strings,
          // so a concurrent top-up between the read and the write yields zero
          // rows here exactly as it would in the database.
          const compiled = compilePredicate(predicate)
          const settledBind = /"settled_amount" is not distinct from \$(\d+)/i.exec(compiled.sql)
          if (settledBind) {
            const expected = compiled.params[Number(settledBind[1]) - 1] ?? null
            const actual = (existing as Record<string, unknown>)['settledAmount'] ?? null
            const same =
              expected === null || actual === null
                ? expected === actual
                : Number(expected) === Number(actual)
            if (!same) return []
          }
          // task-drop-topup (task 3b): on the DROP branch `amount` is now written
          // by the SAME DB-native expression as the accumulator, so both columns
          // go through the same resolution here.
          const priorSettled = (existing as Record<string, unknown>)['settledAmount']
          const resolvedPatch: Record<string, unknown> = { ...patch }
          for (const column of ['settledAmount', 'amount'] as const) {
            if (column in patch)
              resolvedPatch[column] = resolveSettledAmountPatch(patch[column], priorSettled)
          }
          const flipped = { ...existing, ...resolvedPatch } as ReturnType<typeof makeSourceTx>
          state.sourceTxs.set(txId!, flipped)
          state.flips.push({ txId: txId!, set: resolvedPatch, where: predicate })
          return [flipped]
        }

        // task-drop-payout-company-account (MED TOCTOU fix, PR #262): the
        // pending_obligations PENDING→PAID flip is a CONDITIONAL UPDATE —
        // `.where(and(eq(id), eq(status,'PENDING'))).returning(…)`. We model both
        // obligation shapes:
        //   1) Status-guarded flip — predicate contains the literal 'PENDING'.
        //      Apply + return [{id}] ONLY when the row is still PENDING; else [].
        //   2) Plain backfill (closingTransactionId) — predicate has only the id.
        const applyObligationUpdate = (
          predicate: unknown,
        ): Array<{ id: string; amount: string }> => {
          const values = collectStringValues(predicate)
          const oblId = values.find((v) => state.obligations.has(v)) ?? lastUpdateObligationId
          lastUpdateObligationId = oblId
          const isStatusGuarded = values.includes('PENDING') && !values.includes('PENDING_PAYMENT')
          const existing = state.obligations.get(oblId)
          if (isStatusGuarded && existing && existing.status !== 'PENDING') {
            // Conditional UPDATE matched zero rows — already settled/cancelled.
            return []
          }
          state.updates.push({ table, set: patch, obligationId: oblId })
          if (existing) {
            // MED-1 (TOCTOU): `amount` is the value AS COMMITTED at claim
            // time — `existing.amount`, read from `state.obligations`
            // BEFORE this patch is applied (the conditional claim's own
            // `.set()` never touches `amount`, only `status`/`updatedAt`).
            // This is what settleByAdmin's `.returning({..., amount})`
            // observes in real Drizzle — the authoritative value, which may
            // differ from `obligation.amount` (the pre-transaction snapshot)
            // when `staleLoadAmount` simulates a race.
            const committedAmount = existing.amount
            state.obligations.set(oblId, {
              ...existing,
              ...patch,
            } as ReturnType<typeof makeObligation>)
            return [{ id: oblId, amount: committedAmount }]
          }
          return []
        }

        const where = (predicate: unknown) => {
          // Route by target table: the source-IOU flip vs the obligation writes.
          if (table === transactions) {
            const rows = applyTransactionFlip(predicate)
            return Object.assign(Promise.resolve(rows), { returning: async () => rows })
          }
          const rows = applyObligationUpdate(predicate)
          // Awaitable (plain `.where(...)` backfill) AND chainable with
          // `.returning(...)` (conditional status flip).
          // MED-1 (mutation-gate): capture the COLUMN-SELECTION argument the
          // real code passes to `.returning({ id, amount })` — a mock that
          // only returns a canned row regardless of what `.returning(...)`
          // was actually CALLED WITH cannot distinguish that from
          // `.returning({})` (Stryker's ObjectLiteral mutant), because
          // nothing ever reads the argument. `getLastObligationReturningArg`
          // below lets a test assert on it directly.
          return Object.assign(Promise.resolve(rows), {
            returning: async (arg: unknown) => {
              state.lastObligationReturningArg = arg
              return rows
            },
          })
        }
        return { where }
      },
    }),
    // task-settle-in-place: settle no longer inserts a transaction. The insert
    // hook is retained (harmless) so `getInsertsFor(transactions)` can assert 0.
    insert: (table: unknown) => ({
      values: (row: Record<string, unknown>) => {
        const id = `inserted-${state.inserts.length + 1}`
        state.inserts.push({ table, row: { ...row, id } })
        const returning = async () => [{ id, ...row, type: row['type'] }]
        return { returning } as unknown as Promise<unknown[]> & { returning: typeof returning }
      },
    }),
  })

  const drizzleClient = {
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => {
      const dbtx = mkDbtx()
      return cb(dbtx)
    },
    query: {
      pendingObligations: {
        findFirst: vi.fn(async (args: unknown) => {
          const values = collectStringValues(args)
          // 2) task-senior-settle-in-tx-row: source-transaction lookup, checked
          //    FIRST when the predicate is the source-tx form. The
          //    by-source-transaction settle resolves the PENDING obligation via
          //    `and(eq(sourceTransactionId, txId), eq(status, 'PENDING'))` — the
          //    predicate carries the source tx id + the literal 'PENDING' but NOT
          //    the obligation id, so we must NOT fall through to the obligation-id
          //    branch (whose `lastUpdateObligationId` fallback would wrongly
          //    resolve an already-settled row). Match on sourceTransactionId,
          //    scoped to PENDING; if nothing matches return undefined → the
          //    service raises 404 (no open debt for this tx).
          const hasSourceTxPredicate = Array.from(state.obligations.values()).some((r) =>
            values.includes(r.sourceTransactionId),
          )
          if (hasSourceTxPredicate && values.includes('PENDING')) {
            return (
              Array.from(state.obligations.values()).find(
                (r) => r.status === 'PENDING' && values.includes(r.sourceTransactionId),
              ) ?? undefined
            )
          }
          // 1) Direct obligation-id lookup — this IS `loadObligation`, the
          //    OUTSIDE-of-transaction read `settleByAdmin` uses to compute
          //    the derived DROP amounts and (pre-fix) the balance gate.
          //    `staleLoadAmount` (MED-1 TOCTOU test) overrides ONLY the
          //    `amount` this specific read returns — `state.obligations`
          //    itself (and therefore the in-transaction conditional claim,
          //    a few lines up in mkDbtx) keeps the REAL committed value, so
          //    the two now genuinely disagree the way a race would produce.
          const obl = values.find((v) => state.obligations.has(v)) ?? lastUpdateObligationId
          if (obl && state.obligations.has(obl)) {
            const row = state.obligations.get(obl)!
            if (state.staleLoadAmount !== undefined) {
              return { ...row, amount: state.staleLoadAmount }
            }
            return row
          }
          return undefined
        }),
        findMany: vi.fn(async (args: unknown) => {
          const values = collectStringValues(args)
          let rows = Array.from(state.obligations.values())
          rows = rows.filter((r) => r.status === 'PENDING')
          if (values.includes(SENIOR_ID)) {
            rows = rows.filter((r) => r.creditorUserId === SENIOR_ID)
          }
          // Models `inArray(debtorType, [...])`: keep only the debtor types the
          // query named (S2: admin list = ADMIN|COMPANY, senior list = +DROP).
          const named = ['ADMIN', 'COMPANY', 'DROP', 'TOV'].filter((t) => values.includes(t))
          if (named.length > 0) rows = rows.filter((r) => named.includes(r.debtorType))
          return rows
        }),
      },
      transactions: {
        findFirst: vi.fn(async (args: unknown) => {
          // The retained-share sibling read (`columns: { id }`): no split payer IOU here.
          const columns = (args as { columns?: Record<string, boolean> }).columns
          if (columns && Object.keys(columns).join() === 'id') return undefined
          const values = collectStringValues(args)
          for (const v of values) {
            if (state.sourceTxs.has(v)) {
              const row = state.sourceTxs.get(v)!
              // task-cascade-apply (AC10, TOCTOU): this is `resolveSource`'s
              // read, taken BEFORE the transaction opens. `staleSettledAmount`
              // makes it return an older accumulator than the one committed,
              // simulating a concurrent settle landing in between — the same
              // technique `staleLoadAmount` already uses for the obligation.
              return state.staleSettledAmount === undefined
                ? row
                : { ...row, settledAmount: state.staleSettledAmount }
            }
          }
          return undefined
        }),
        findMany: vi.fn(async () => [] as unknown[]),
      },
      projects: {
        findFirst: vi.fn(async () => state.project ?? undefined),
      },
      payoutRequests: {
        findFirst: vi.fn(async () =>
          state.payoutPayer === undefined ? undefined : { seniorId: state.payoutPayer },
        ),
      },
      users: {
        findFirst: vi.fn(async (args: unknown) => {
          const values = collectStringValues(args)
          if (values.includes(SENIOR_ID)) return state.senior ?? undefined
          if (values.includes(DROP_ID)) return state.drop ?? undefined
          // task-senior-settle-owner: ADMIN_PERSONAL payer lookup by id.
          const admin = state.admins.find((a) => values.includes(a.id))
          if (admin) return admin
          return undefined
        }),
        // `denormalise`'s batched name lookup.
        findMany: vi.fn(async (args: unknown) => {
          const values = collectStringValues(args)
          return [state.senior, state.drop, ...state.admins].filter(
            (u) => u !== null && values.includes(u.id),
          )
        }),
      },
    },
  }
  const dbStub = { db: drizzleClient } as unknown

  // Mock InvoicesService — only `autoCreateForSeniorPayout` is called.
  const invoicesMock = {
    autoCreateForSeniorPayout: vi.fn(async (transactionId: string) => {
      state.invoiceCalls.push(transactionId)
    }),
  } as unknown as InvoicesService

  // task-drop-payout-currency: PendingSettlementService now takes an
  // NbuCurrencyService. Every obligation in this file settles via a
  // SENIOR_PENDING_PAYOUT source row (isDropObligation stays false — see
  // makeSourceTx's default `type`), so `getRates` is never reached — DROP's
  // currency-conversion coverage lives in pending-settlement.drop-currency.spec.ts.
  const nbuMock = { getRates: vi.fn() } as unknown as NbuCurrencyService

  const svc = new PendingSettlementService(dbStub as never, invoicesMock, nbuMock)
  return {
    svc,
    state,
    invoicesMock,
    getInsertsFor: (table: unknown) =>
      state.inserts.filter((i) => i.table === table).map((i) => i.row),
    getUpdatesFor: (table: unknown) =>
      state.updates.filter((u) => u.table === table).map((u) => u.set),
    // task-settle-in-place: the settled row is the FLIPPED source IOU (merged
    // original IOU fields + the flip patch). Assertions read the final row so
    // fields carried over from booking (receiverId/amount) are visible too.
    settledTx: (txId: string = SOURCE_TX_ID) => state.sourceTxs.get(txId),
    getFlips: () => state.flips.map((f) => f.set),
    /** The full flip records, including the WHERE predicate (AC10's TOCTOU guard). */
    getFlipRecords: () => state.flips,
    getObligationReturningArg: () => state.lastObligationReturningArg,
  }
}

// ── settleByAdmin ─────────────────────────────────────────────────────────

describe('PendingSettlementService.settleByAdmin', () => {
  // The mock client has no `insert`, so the post-commit audit write always throws here: the
  // settle must still succeed, and the failure must be logged with the settled row's id.
  it('swallows an audit-write failure: logs it and still settles', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      const { svc, getFlips } = makeService()
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
      expect(getFlips()).toHaveLength(1)
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          `settleByAdmin: failed to persist audit record for transaction=${SOURCE_TX_ID}: `,
        ),
        expect.anything(),
      )
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('closes COMPANY obligation by flipping the source IOU to SENIOR_INCOME in place (no second tx)', async () => {
    const { svc, getInsertsFor, getUpdatesFor, getFlips, settledTx, state } = makeService()
    const result = await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)

    // task-settle-in-place: NO second transaction is inserted — the money write
    // is an in-place flip of the source IOU row.
    expect(getInsertsFor(transactions)).toHaveLength(0)

    // Exactly ONE flip of the source IOU: SENIOR_PENDING_PAYOUT → SENIOR_INCOME,
    // status → PAID. S2: paid from the sole ADMIN's personal money, never the
    // company account.
    const flips = getFlips()
    expect(flips).toHaveLength(1)
    expect(flips[0]?.['type']).toBe('SENIOR_INCOME')
    expect(flips[0]?.['status']).toBe('PAID')
    expect(flips[0]?.['fundingSource']).toBe('ADMIN_PERSONAL')
    // payoutRequestId is reset on the flip (ADR — avoid payout-aggregation bleed).
    expect(flips[0]?.['payoutRequestId']).toBeNull()
    // task-drop-payout-currency: a SENIOR settle NEVER enters the DROP-only
    // amount-conversion block — the flip patch must carry none of its keys at
    // all (not even as `undefined`-valued — the block's whole
    // `...(isDropObligation ? {...} : {})` spread must contribute nothing).
    expect('originalAmount' in flips[0]!).toBe(false)
    expect('originalCurrency' in flips[0]!).toBe(false)
    expect('exchangeRate' in flips[0]!).toBe(false)
    // The pre-existing `amount` column is left completely untouched too —
    // same invariant, the mirror of the DROP-side assertion elsewhere.
    expect('amount' in flips[0]!).toBe(false)
    // manager-role plan PR 4 (AC 3): settling in place keeps the IOU's period.
    expect('periodMonth' in flips[0]!).toBe(false)
    // Mutation gate (i18n stage 4 Task 2): pins the ledger note text — a
    // deliberate direct-uk literal, NOT routed through the api-errors
    // catalog (Task 2 plan Step 7: internal bookkeeping text, not a
    // user-facing HTTP response).
    expect(flips[0]?.['notes']).toBe(`Закриття зобов’язання сеньйора (${OBLIGATION_COMPANY})`)
    // MONEY-CRITICAL: the share snapshot is nulled so getSeniorBalance treats the
    // flipped SENIOR_INCOME amount as NET (already the share), not GROSS. Keeping
    // seniorSharePercent=26 would under-count the senior by ~26× (NET × 26%).
    expect(flips[0]?.['seniorSharePercent']).toBeNull()
    expect(flips[0]?.['seniorSharePercentSource']).toBeNull()
    expect(flips[0]?.['dropSharePercent']).toBeNull()
    expect(flips[0]?.['dropSharePercentSource']).toBeNull()
    // The final flipped row reflects the null share snapshot too.
    expect(settledTx()!['seniorSharePercent']).toBeNull()

    // The FINAL flipped row: type+status changed in place; receiver/amount kept.
    const settled = settledTx()!
    expect(settled['type']).toBe('SENIOR_INCOME')
    expect(settled['status']).toBe('PAID')
    // S2: the sender is the sole active ADMIN (the default payer), not 'COMPANY'.
    expect(settled['senderId']).toBe(ADMIN_PAYER_ID)
    expect(settled['senderLabel']).toBe('Admin')
    expect(settled['receiverId']).toBe(SENIOR_ID)
    expect(settled['amount']).toBe('560')

    // Two obligation writes — (1) the atomic conditional flip to status=PAID (the
    // money gate), then (2) the closingTransactionId backfill pointing at the
    // SAME (self) source tx now that it is the settled row.
    const oblUpdates = getUpdatesFor(pendingObligations)
    expect(oblUpdates).toHaveLength(2)
    expect(oblUpdates[0]?.['status']).toBe('PAID')
    expect(oblUpdates[1]?.['closingTransactionId']).toBe(SOURCE_TX_ID)

    expect(result.obligation.status).toBe('PAID')
    expect(result.created).toHaveLength(1)
    expect(result.created[0]?.type).toBe('SENIOR_INCOME')
    expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PAID')
  })

  // task-settle-payout-link-lost (backlog 74/B-1, mutation gate). settle
  // never WRITES pending_obligations.payoutRequestId (it is stamped once at
  // booking time by bookAdminObligations, transactions.service.ts) — but
  // toObligationDto MUST pass whatever it already holds through unchanged.
  // Uses `??`, not `&&`: a TRUTHY payoutRequestId must survive the mapping,
  // not collapse to null (kills the `??`→`&&` LogicalOperator mutant on
  // pending-settlement.service.ts's toObligationDto).
  it('returned obligation DTO carries a non-null pending_obligations.payoutRequestId through unchanged', async () => {
    const REQUEST_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
    const { svc } = makeService({
      obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ payoutRequestId: REQUEST_ID })]]),
    })
    const result = await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
    expect(result.obligation.payoutRequestId).toBe(REQUEST_ID)
  })

  // The post-commit read-back can come back empty (row removed between commit
  // and read). The result must then be built from the pre-transaction snapshot
  // with status forced to PAID, not from the (still PENDING) snapshot status.
  it('falls back to the snapshot with status PAID when the post-commit read-back finds no row', async () => {
    const { svc } = makeService()
    type FindFirst = (a: unknown) => Promise<unknown>
    const query = (
      svc as unknown as {
        db: { db: { query: { pendingObligations: { findFirst: FindFirst } } } }
      }
    ).db.db.query.pendingObligations
    const baseFindFirst = query.findFirst
    let reads = 0
    query.findFirst = async (args: unknown) => {
      reads += 1
      // 1st read = loadObligation, 2nd = the retained-share check (both real);
      // 3rd = post-commit read-back (gone). S2 removed the HIGH-1 payer read.
      return reads <= 2 ? baseFindFirst(args) : undefined
    }
    const result = await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
    expect(reads).toBe(3)
    expect(result.obligation.id).toBe(OBLIGATION_COMPANY)
    expect(result.obligation.status).toBe('PAID')
  })

  it('triggers invoice auto-create on the flipped SENIOR_INCOME row (self id)', async () => {
    const { svc, state } = makeService()
    await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
    expect(state.invoiceCalls).toHaveLength(1)
    // The invoice fires on the flipped row — which reuses the source IOU id.
    expect(state.invoiceCalls[0]).toBe(SOURCE_TX_ID)
  })

  it('ADMIN may settle', async () => {
    const { svc, getFlips, getInsertsFor } = makeService()
    await svc.settleByAdmin(OBLIGATION_COMPANY, adminUser)
    expect(getFlips()).toHaveLength(1)
    expect(getInsertsFor(transactions)).toHaveLength(0)
  })

  // ── MONEY-PATH idempotency: end-to-end double-settle (MED, PR #262) ────────
  // The user-facing guarantee: a double-clicked / repeated settle of ONE
  // obligation pays the senior EXACTLY ONCE. The SEQUENTIAL second call is caught
  // by the out-of-transaction status read (a partial mitigation that already
  // existed), so this test alone is NOT the TOCTOU proof — see the next test for
  // the concurrent-window negative control that the OLD unconditional UPDATE
  // failed. This test pins the observable invariant: one flip, one PAID
  // obligation flip, second call → BadRequest. It must never regress.
  it('repeated settle of one obligation pays the senior exactly once (idempotent)', async () => {
    const { svc, getInsertsFor, getUpdatesFor, getFlips, state } = makeService()

    // First settle succeeds: one flip, one PAID obligation flip.
    await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)

    // Second settle of the SAME obligation must be rejected (already closed) and
    // must NOT flip a second time or pay again.
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_ALREADY_CLOSED', statusCode: 400 },
    })

    // EXACTLY ONE source-IOU flip total, and NO inserted second row.
    expect(getInsertsFor(transactions)).toHaveLength(0)
    const seniorIncomeFlips = getFlips().filter((f) => f['type'] === 'SENIOR_INCOME')
    expect(seniorIncomeFlips).toHaveLength(1)
    expect(seniorIncomeFlips[0]?.['fundingSource']).toBe('ADMIN_PERSONAL')

    // EXACTLY ONE status→PAID flip was recorded (the winning conditional UPDATE).
    const paidFlips = getUpdatesFor(pendingObligations).filter((u) => u['status'] === 'PAID')
    expect(paidFlips).toHaveLength(1)
    expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PAID')
  })

  // ── TOCTOU negative control (THE bug from PR #262 security-review) ─────────
  // Proves the IN-TRANSACTION conditional UPDATE — not just the out-of-txn read —
  // is the money authority. We simulate the concurrent TOCTOU window: the
  // obligation is read as PENDING by loadObligation (out-of-txn gate passes), but
  // a concurrent winner flips it to PAID before the conditional UPDATE runs. The
  // conditional `UPDATE ... WHERE status='PENDING'` then matches zero rows →
  // BadRequest, and the whole transaction aborts: NO source-IOU flip, NO
  // company-account debit.
  it('conditional UPDATE matching zero rows aborts the settle with no money write', async () => {
    const { svc, getFlips, getInsertsFor, state } = makeService()

    // loadObligation reads via query.pendingObligations.findFirst (mocked off
    // `state`). Wrap it so the FIRST read (the out-of-txn gate) returns a PENDING
    // snapshot, then flip the stored row to PAID — modelling a concurrent settle
    // landing in the TOCTOU window just before our conditional UPDATE executes.
    type ObligationRow = ReturnType<typeof makeObligation>
    const query = (
      svc as unknown as {
        db: {
          db: { query: { pendingObligations: { findFirst: (a: unknown) => Promise<unknown> } } }
        }
      }
    ).db.db.query.pendingObligations
    const baseFindFirst = query.findFirst
    const pendingSnapshot: ObligationRow = makeObligation({ status: 'PENDING' })
    let gateRead = true
    query.findFirst = async (args: unknown) => {
      if (gateRead) {
        gateRead = false
        // A concurrent winner closes the obligation right after our gate read.
        state.obligations.set(OBLIGATION_COMPANY, makeObligation({ status: 'PAID' }))
        return pendingSnapshot
      }
      return baseFindFirst(args)
    }

    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_ALREADY_CLOSED', statusCode: 400 },
    })
    // Transaction aborted: no flip and no insert → no double payout.
    expect(getFlips()).toHaveLength(0)
    expect(getInsertsFor(transactions)).toHaveLength(0)
  })

  // ── Defense-in-depth negative control (review round 1, code-review MED) ────
  // Distinct from the TOCTOU test above: THERE the obligation-level claim itself
  // loses (pending_obligations UPDATE matches zero rows). HERE the obligation
  // claim WINS (obligation.status is genuinely 'PENDING') but the SOURCE IOU row
  // is somehow not 'PENDING_PAYMENT' anymore — a corrupted invariant (e.g. the
  // source tx was mutated out of band). The flip's own
  // `WHERE id=sourceTx AND status='PENDING_PAYMENT'` guard (pending-settlement
  // .service.ts, the `if (!paidRow)` branch right after the UPDATE) must catch
  // this independently and abort — a backstop beyond the obligation-level claim,
  // proven here directly (not just inferred from the obligation-claim test).
  it('defense-in-depth: source IOU not in PENDING_PAYMENT at flip time aborts the settle (corrupted invariant)', async () => {
    const { svc, getFlips, getInsertsFor, getUpdatesFor } = makeService({
      // The obligation is genuinely PENDING (the claim WILL win) …
      sourceTxs: new Map([
        // … but its source IOU row is already 'PAID' — as if some out-of-band
        // process flipped it without going through settleByAdmin.
        [SOURCE_TX_ID, makeSourceTx({ status: 'PAID', type: 'SENIOR_INCOME' })],
      ]),
    })

    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING', statusCode: 400 },
    })
    // The flip's own status-guarded UPDATE matched zero rows → no flip recorded,
    // no second transaction inserted.
    expect(getFlips()).toHaveLength(0)
    expect(getInsertsFor(transactions)).toHaveLength(0)
    // The obligation-level claim DID win (this test's whole point — it is a
    // DIFFERENT guard catching it), but the mock has no real transactional
    // ROLLBACK semantics; the real-DB proof that the obligation claim is undone
    // together with the failed flip lives in the companion integration test
    // (usdt-income-obligations.integration.spec.ts).
    const paidClaims = getUpdatesFor(pendingObligations).filter((u) => u['status'] === 'PAID')
    expect(paidClaims).toHaveLength(1)
  })

  // task-settled-amount-snapshot (mutation-gate): `resolveSource`'s early
  // `if (!source) return {...}` branch — untouched behaviourally by this
  // task, but its return object was widened (three new snapshot fields) so
  // the whole statement counts as "changed" for the gate. The source
  // transaction is FK-NOT-NULL with ON DELETE RESTRICT, so this branch
  // should be unreachable in practice — but the code still defends against
  // a corrupted/missing row, and that defence must actually abort the settle
  // rather than silently proceeding with all-null resolveSource fields.
  it('defense-in-depth: source transaction row missing entirely aborts the settle safely (resolveSource "not found" branch)', async () => {
    const { svc, getFlips, getInsertsFor } = makeService({
      // The obligation references a source transaction id that simply is not
      // in the transactions table — resolveSource's `if (!source)` branch.
      sourceTxs: new Map(),
    })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { statusCode: 400 },
    })
    // The flip can never find a row to match — no flip, no insert.
    expect(getFlips()).toHaveLength(0)
    expect(getInsertsFor(transactions)).toHaveLength(0)
  })

  it('S2: settles with no company-account gate — no lock, no ledger read, no balance refusal', async () => {
    // The settle tx stub has no `execute`, and its `select` answers the row lock only: the removed
    // advisory lock or ledger-balance read would throw here instead of settling.
    const { svc, getFlips } = makeService()
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).resolves.toBeDefined()
    expect(getFlips()).toHaveLength(1)
  })

  // ── task-fix-obligation-amount-divergence follow-up (MED-1, TOCTOU race) ──
  //
  // `obligation` is read OUTSIDE the transaction (`loadObligation`); the
  // conditional claim inside it re-evaluates only `status`, not `amount`.
  // Before task-fix-obligation-amount-divergence, `pending_obligations.amount`
  // had no write path at all once booked, so that snapshot could never go
  // stale. `adminUpdateTransaction` gave it one — an edit committing in the
  // window between the read and the claim now needs its own guard: the claim
  // itself observes the CURRENT committed row, and `settleByAdmin` refuses
  // outright if it disagrees with the pre-transaction snapshot (rather than
  // gate/write against the stale one).
  describe('MED-1: TOCTOU — obligation.amount edited between the read and the claim', () => {
    it('refuses when the amount was RAISED in the race window (stale snapshot smaller)', async () => {
      // Obligation is REALLY 560 (state.obligations, what the claim commits
      // to); `loadObligation` is made to see a stale 100 instead — as if an
      // edit raised it from 100 → 560 in the race window.
      const { svc, getFlips } = makeService({ staleLoadAmount: '100' })
      await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toThrow(
        /changed after loading/,
      )
      // Nothing money-mutating ran: no flip.
      expect(getFlips()).toHaveLength(0)
    })

    it('refuses when the amount was LOWERED in the race window (stale snapshot larger)', async () => {
      const { svc, getFlips } = makeService({ staleLoadAmount: '999' })
      await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toThrow(
        /changed after loading/,
      )
      expect(getFlips()).toHaveLength(0)
    })

    it('an UNCHANGED amount (staleLoadAmount identical to the real one) settles normally — no false positive', async () => {
      const { svc, getFlips } = makeService({ staleLoadAmount: '560' })
      await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).resolves.toBeDefined()
      expect(getFlips()).toHaveLength(1)
    })

    // mutation-gate: kills the ObjectLiteral mutant on the claim's OWN
    // `.returning({ id, amount })` (`.returning({})` — every OTHER test in
    // this file resolves `.returning(...)` from a canned row regardless of
    // what column-selection object it was called WITH, so that mutant is
    // invisible to them by construction; this asserts the ARGUMENT itself).
    it('the conditional claim selects BOTH id and amount in its own .returning(...) — not just id', async () => {
      const { svc, getObligationReturningArg } = makeService()
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
      const arg = getObligationReturningArg() as Record<string, unknown>
      expect(Object.keys(arg).sort()).toEqual(['amount', 'id'])
    })

    it('explicit ADMIN_PERSONAL funding still catches the SAME race — the check runs on every settle route', async () => {
      const { svc, getFlips } = makeService({ staleLoadAmount: '1' })
      await expect(
        svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: ADMIN_PAYER_ID,
          receiptExternalUrl:
            'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
        }),
      ).rejects.toThrow(/changed after loading/)
      expect(getFlips()).toHaveLength(0)
    })
  })

  it('DROP forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, dropUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
  })

  it('SENIOR forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, seniorUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
  })

  it('JUNIOR forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, juniorUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
  })

  it('legacy DROP-debt can also be closed by company (admin clean-up)', async () => {
    const { svc, getFlips, getInsertsFor } = makeService({
      obligations: new Map([
        [OBLIGATION_COMPANY, makeObligation({ debtorType: 'DROP', debtorUserId: DROP_ID })],
      ]),
    })
    await svc.settleByAdmin(OBLIGATION_COMPANY, adminUser)
    // Legacy DROP-debt source is a SENIOR_PENDING_PAYOUT → flips to SENIOR_INCOME
    // in place, still no second row.
    expect(getFlips()).toHaveLength(1)
    expect(getInsertsFor(transactions)).toHaveLength(0)
  })

  it('TOV obligation rejected → 400', async () => {
    const { svc } = makeService({
      obligations: new Map([
        [OBLIGATION_COMPANY, makeObligation({ debtorType: 'TOV', debtorUserId: null })],
      ]),
    })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_NOT_COMPANY_TYPE', statusCode: 400 },
    })
  })

  it('already-PAID obligation → 400', async () => {
    const { svc } = makeService({
      obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ status: 'PAID' })]]),
    })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_ALREADY_CLOSED', statusCode: 400 },
    })
  })

  it('obligation not found → 404', async () => {
    const { svc } = makeService({ obligations: new Map() })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_NOT_FOUND', statusCode: 404 },
    })
  })

  // ── task-settled-amount-snapshot (AC2/AC4/AC5/AC7) ──────────────────────
  // Infrastructure-only: settleByAdmin writes settled_amount (monotonic
  // accumulator) / settled_currency / settled_share_percent at the SAME flip
  // that already nulls seniorSharePercent/dropSharePercent. No reader exists
  // yet — these tests pin the WRITE contract directly against the flipped row.
  describe('settled-amount snapshot (task-settled-amount-snapshot)', () => {
    it('AC4/AC5: first-time settle stamps settled_amount = obligation amount, settled_currency = the settle currency, settled_share_percent = the snapshot that was just nulled', async () => {
      const { svc, getFlips } = makeService()
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
      const flip = getFlips()[0]!
      // Obligation amount is '560', settled from a NULL prior (first-ever
      // settle of this row) — the accumulator starts at 0 + 560.
      expect(flip['settledAmount']).toBe('560.000000')
      expect(flip['settledCurrency']).toBe('USDT')
      // seniorSharePercent on the source row was 26 (see makeSourceTx) — the
      // value about to be nulled is copied into its own column, not lost.
      expect(flip['settledSharePercent']).toBe(26)
      // AC5's other half: the ORIGINAL columns stay null (already asserted
      // elsewhere), never re-populated from the new snapshot.
      expect(flip['seniorSharePercent']).toBeNull()
    })

    it('AC7: monotonic chain — settle → cascade revert → top-up: the accumulator grows by BOTH settles, never resets', async () => {
      const { svc, state } = makeService()

      // Step 1: settle the full 560 obligation.
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
      const afterFirst = state.sourceTxs.get(SOURCE_TX_ID)!
      expect(afterFirst['settledAmount']).toBe('560.000000')

      // Step 2 — the cascade revert, AS TASK 3 ACTUALLY PERFORMS IT.
      //
      // When PR #599 wrote this test, task 3 did not exist and the revert was
      // guessed at as "a NEW obligation for the delta". The real mechanic
      // (task-cascade-apply, AC6) is different and this fixture now matches
      // it: the SAME obligation is reopened carrying the NEW FULL share (680),
      // both copies of the amount are rewritten, and the percent is restored
      // from `settled_share_percent` so the row stays recomputable. The
      // accumulator is deliberately left alone — it is monotonic.
      expect(afterFirst['settledSharePercent']).toBe(26)
      state.sourceTxs.set(SOURCE_TX_ID, {
        ...afterFirst,
        status: 'PENDING_PAYMENT',
        type: 'SENIOR_PENDING_PAYOUT',
        amount: '680',
        seniorSharePercent: afterFirst['settledSharePercent'],
      } as ReturnType<typeof makeSourceTx>)
      state.obligations.set(
        OBLIGATION_COMPANY,
        makeObligation({ amount: '680', status: 'PENDING', closingTransactionId: null }),
      )
      // Step 3: the top-up. Only the DIFFERENCE is owed — 680 − 560 = 120.
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
      const afterSecond = state.sourceTxs.get(SOURCE_TX_ID)!

      // The accumulator must be the SUM of both settles (560 + 120 = 680),
      // never just the second settle's own figure and never the FULL new
      // obligation again (which would double-pay the senior and drive the
      // accumulator to 1240).
      expect(afterSecond['settledAmount']).toBe('680.000000')
      expect(afterSecond['settledCurrency']).toBe('USDT')

      // AC10 / addendum §1.2 — the invariant ledger term 9 stands on, checked
      // rather than assumed: after a top-up the row's amount and the sum of
      // what was actually paid for it are the same number.
      expect(afterSecond['settledAmount']).toBe(Number(afterSecond['amount']).toFixed(6))
    })

    // security-review round 1 (MED-1, PR #599): a second settle of the SAME
    // row in a DIFFERENT currency than what is already accumulated must be
    // refused — summing FACT amounts across currencies under one column
    // would silently misrepresent the total.
    it('MED-1: a second settle in a currency that does not match the already-accumulated settled_currency is refused', async () => {
      const { svc, state } = makeService()

      // Step 1: settle in USDT (COMPANY_ACCOUNT default).
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
      const afterFirst = state.sourceTxs.get(SOURCE_TX_ID)!
      expect(afterFirst['settledCurrency']).toBe('USDT')

      // Step 2: the cascade revert, in task 3's real shape — the SAME
      // obligation reopened carrying the new full share (see the AC7 test
      // above for the same technique and why it changed).
      state.sourceTxs.set(SOURCE_TX_ID, {
        ...afterFirst,
        status: 'PENDING_PAYMENT',
        type: 'SENIOR_PENDING_PAYOUT',
        amount: '680',
        seniorSharePercent: afterFirst['settledSharePercent'],
      } as ReturnType<typeof makeSourceTx>)
      state.obligations.set(
        OBLIGATION_COMPANY,
        makeObligation({ amount: '680', status: 'PENDING', closingTransactionId: null }),
      )

      // Step 3: top up in USD — allowed by BIZ-03 (SETTLE_ALLOWED_CURRENCIES
      // has both USDT and USD), but the row already accumulated USDT — the
      // MED-1 guard must refuse it. Pin the actual message content (not just
      // the exception class) — kills the StringLiteral→'' mutant.
      await expect(
        svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: ADMIN_PAYER_ID,
          currency: 'USD',
          receiptExternalUrl: 'https://drive.google.com/file/receipt',
        }),
      ).rejects.toThrow(/can only be paid in USDT/)

      // Nothing was written by the refused second settle — the accumulator
      // stays exactly where the first settle left it.
      expect(state.sourceTxs.get(SOURCE_TX_ID)!['settledAmount']).toBe('560.000000')
      expect(state.sourceTxs.get(SOURCE_TX_ID)!['settledCurrency']).toBe('USDT')
      // The obligation-level claim never fired either — a fully-refused
      // settle, not a partial one.
      expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PENDING')
    })

    // security-review round 1 (MED-2, PR #599): `pending_obligations` carries
    // ZERO CHECK constraints (verified against a scratch DB by the
    // reviewer) — `'NaN'::numeric >= 0` is `true` in Postgres, so a
    // corrupted/legacy row's amount could otherwise reach this accumulator
    // completely unchecked on the SENIOR path (the DROP path already runs
    // `paidAmount` through the same validator a few lines up).
    /**
     * task-cascade-apply (task 3), AC10 / addendum §1.11 — the TOP-UP.
     *
     * After a cascade revert the obligation is open again for the NEW FULL
     * share while part of it has already been paid. Settling it must move only
     * the DIFFERENCE. Paying the full figure a second time would drive the
     * accumulator to roughly twice the row's amount, breaking the invariant
     * ledger term 9 depends on and paying the senior twice.
     */
    describe('AC10: top-up after a cascade revert (SENIOR)', () => {
      /** Puts the fixture in the state a cascade revert leaves behind. */
      function reopen(
        state: {
          sourceTxs: Map<string, ReturnType<typeof makeSourceTx>>
          obligations: Map<string, ReturnType<typeof makeObligation>>
        },
        newAmount: string,
        priorSettled: string,
      ) {
        const current = state.sourceTxs.get(SOURCE_TX_ID)!
        state.sourceTxs.set(SOURCE_TX_ID, {
          ...current,
          status: 'PENDING_PAYMENT',
          type: 'SENIOR_PENDING_PAYOUT',
          amount: newAmount,
          seniorSharePercent: 26,
          settledAmount: priorSettled,
          settledCurrency: 'USDT',
          settledSharePercent: 26,
          // AC6 requires the revert to PRESERVE the funding marker, and AC14
          // requires the top-up to come from the same source — so a fixture
          // that dropped it would be modelling a state the cascade never
          // produces, and would fail for the wrong reason. S2: the earlier
          // partial was paid personally by the sole ADMIN (the default payer).
          fundingSource: 'ADMIN_PERSONAL',
          senderId: ADMIN_PAYER_ID,
          senderLabel: 'Admin',
        })
        state.obligations.set(
          OBLIGATION_COMPANY,
          makeObligation({ amount: newAmount, status: 'PENDING', closingTransactionId: null }),
        )
      }

      it('adds only the DIFFERENCE to the accumulator, not the whole obligation again', async () => {
        const { svc, state, getFlips } = makeService()
        reopen(state, '680', '560.000000')

        await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)

        // 680 − 560 = 120 was owed; 560 + 120 = 680 is the total ever paid.
        // Stated as the DELTA actually applied, so a settle that pays the full
        // obligation again (landing on 1240) fails on the number that matters.
        const after = Number(state.sourceTxs.get(SOURCE_TX_ID)!['settledAmount'])
        expect(after - 560).toBe(120)
        expect(getFlips().at(-1)!['settledCurrency']).toBe('USDT')
      })

      it('leaves `amount` untouched — the cascade already wrote the new full share there', async () => {
        const { svc, state, getFlips } = makeService()
        reopen(state, '680', '560.000000')
        await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
        expect(getFlips().at(-1)!['amount']).toBeUndefined()
        expect(state.sourceTxs.get(SOURCE_TX_ID)!['amount']).toBe('680')
      })

      /**
       * AC15 / addendum §1.14 (SR-M-4) — REVERSES the first-round rule, which
       * refused a zero remainder. Zero means "exactly as much has been paid as
       * this obligation is worth", and closing on it is ledger-neutral: the row
       * leaves term 9 carrying `settled_amount` and enters term 7 carrying
       * `amount`, and those two are equal. Refusing built the dead end SR-M-4
       * describes — "edit the income up, then edit it back down" left an
       * obligation reopened forever, claiming a debt nobody could discharge.
       */
      it('CLOSES an obligation whose remainder is exactly zero — idempotent, not an error', async () => {
        const { svc, state, getFlips } = makeService()
        reopen(state, '560', '560.000000')

        await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).resolves.toBeDefined()

        expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PAID')
        expect(state.sourceTxs.get(SOURCE_TX_ID)!['status']).toBe('PAID')
        // Nothing added to the accumulator, and it still equals the amount —
        // the invariant term 9 stands on survives an idempotent close.
        expect(state.sourceTxs.get(SOURCE_TX_ID)!['settledAmount']).toBe('560.000000')
        // The flip really ran (this is a close, not a silent no-op) and it
        // added nothing to the accumulator.
        expect(getFlips()).toHaveLength(1)
        expect(getFlips()[0]!['type']).toBe('SENIOR_INCOME')
      })

      it('still refuses a NEGATIVE remainder — paying a negative amount is not a thing', async () => {
        const { svc, state } = makeService()
        // Only reachable if the cascade's `max(newAmount, settledAmount)` floor
        // (AC5) were bypassed; kept as a fail-loud tripwire, not as a path.
        reopen(state, '400', '560.000000')
        await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toThrow(
          /More has been paid on this obligation than was owed/,
        )
      })

      it('a FIRST settle of a zero-amount obligation still works — the refusal is about topping up', async () => {
        // A 0% share books a 0 obligation. That was settleable before this
        // change and must remain so: the new refusal fires only when something
        // has ALREADY been paid.
        const { svc, state } = makeService()
        state.obligations.set(OBLIGATION_COMPANY, makeObligation({ amount: '0' }))
        state.sourceTxs.set(SOURCE_TX_ID, makeSourceTx({ amount: '0' }))
        await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).resolves.toBeDefined()
      })

      it('guards the flip on the accumulator not having moved since it was read', async () => {
        const { svc, state, getFlipRecords } = makeService()
        reopen(state, '680', '560.000000')
        await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)

        const compiled = new PgDialect().sqlToQuery(getFlipRecords().at(-1)!.where as SQL)
        expect(compiled.sql).toMatch(/settled_amount"?\s+is\s+not\s+distinct\s+from/i)
        expect(compiled.params).toContain('560.000000')
      })

      it('a concurrent top-up between the read and the write yields zero rows, and the settle aborts', async () => {
        // Exactly the race the guard exists for: the pre-transaction read saw
        // 560, someone else's settle committed 600, and the flip must NOT
        // apply a delta computed from a figure that is no longer true.
        const { svc, state, getFlips } = makeService()
        reopen(state, '680', '600.000000')
        state.staleSettledAmount = '560.000000'

        await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
          response: { code: 'FINANCE_OBLIGATION_CLOSE_SOURCE_NOT_PENDING', statusCode: 400 },
        })
        // Rolled back whole: the accumulator is untouched by the loser.
        expect(getFlips()).toHaveLength(0)
        expect(state.sourceTxs.get(SOURCE_TX_ID)!['settledAmount']).toBe('600.000000')
      })

      it('a first-ever settle binds a NULL accumulator in the guard, not a zero', async () => {
        // "Never settled" and "settled zero" are different states; NULL-safe
        // equality is what makes the guard work for both.
        const { svc, getFlipRecords } = makeService()
        await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
        const compiled = new PgDialect().sqlToQuery(getFlipRecords().at(-1)!.where as SQL)
        expect(compiled.params).toContain(null)
      })
    })

    /**
     * task-cascade-apply (task 3), AC14 / addendum §1.13 (security-review
     * SR-H-2) — a top-up must come from the SAME pot as the payment already
     * recorded on the row.
     *
     * Ledger terms 7, 8 and 9 all key on the LIVE `funding_source` column. The
     * revert preserves it, but the next settle OVERWRITES it — so a second
     * settle from a different pot does not split the row across two terms, it
     * drops it out of both. Company-settle 260 → revert (term 9 holds the 260)
     * → top-up from an admin's personal account ⇒ 260 USDT that really left the
     * company account simply vanish from the ledger. The whole scenario is in
     * USDT, so the accumulator-currency guard next door stays silent.
     */
    describe('AC14: a top-up must come from the same funding source', () => {
      function reopenFundedBy(
        state: {
          sourceTxs: Map<string, ReturnType<typeof makeSourceTx>>
          obligations: Map<string, ReturnType<typeof makeObligation>>
        },
        fundingSource: string | null,
        paidBy: { senderId: string | null; senderLabel: string } = {
          senderId: null,
          senderLabel: 'COMPANY',
        },
      ) {
        const current = state.sourceTxs.get(SOURCE_TX_ID)!
        state.sourceTxs.set(SOURCE_TX_ID, {
          ...current,
          status: 'PENDING_PAYMENT',
          type: 'SENIOR_PENDING_PAYOUT',
          amount: '680',
          seniorSharePercent: 26,
          settledAmount: '560.000000',
          settledCurrency: 'USDT',
          settledSharePercent: 26,
          fundingSource,
          senderId: paidBy.senderId,
          senderLabel: paidBy.senderLabel,
        } as ReturnType<typeof makeSourceTx>)
        state.obligations.set(
          OBLIGATION_COMPANY,
          makeObligation({ amount: '680', status: 'PENDING', closingTransactionId: null }),
        )
      }

      it('refuses a personal-account top-up on a row the company already paid (S2: fails closed)', async () => {
        const { svc, state, getFlips } = makeService()
        reopenFundedBy(state, 'COMPANY_ACCOUNT')

        await expect(
          svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0xe0bacadf818dd11789ae5e8ecd5424b1e2266e90e57b9db84e489354b382ce2e',
          }),
        ).rejects.toThrow(/from the same source/)
        expect(getFlips()).toHaveLength(0)
        expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PENDING')
      })

      it('refuses a top-up when the earlier personal payment recorded no payer — nobody inherits it', async () => {
        // S2: the default payer (sole ADMIN) does not match a NULL sender, so the
        // pair (funding_source, sender_id) differs and the settle fails closed.
        const { svc, state, getFlips } = makeService()
        reopenFundedBy(state, null)

        await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toThrow(
          /from the same source/,
        )
        expect(getFlips()).toHaveLength(0)
      })

      it('names BOTH sources in the server log so the operator knows which way to go (task-i18n-stage4-task2: PII stays out of the user-facing message)', async () => {
        const { svc, state } = makeService()
        reopenFundedBy(state, 'COMPANY_ACCOUNT')
        const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
        await expect(
          svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0xe0bacadf818dd11789ae5e8ecd5424b1e2266e90e57b9db84e489354b382ce2e',
          }),
        ).rejects.toMatchObject({
          response: { code: 'FINANCE_SETTLEMENT_FUNDING_SOURCE_MUST_MATCH', statusCode: 400 },
        })
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('source=«COMPANY_ACCOUNT»'))
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining('settle=«особистий рахунок адміністратора»'),
        )
      })

      it('ALLOWS a top-up from the same source — the guard is about change, not about topping up', async () => {
        const { svc, state } = makeService()
        reopenFundedBy(state, 'ADMIN_PERSONAL', { senderId: ADMIN_PAYER_ID, senderLabel: 'Admin' })
        await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).resolves.toBeDefined()
        expect(state.sourceTxs.get(SOURCE_TX_ID)!['settledAmount']).toBe('680.000000')
      })

      /**
       * SR-M-5 (security-review round 3, owner's decision) — the pair is
       * `(funding_source, sender_id)`, not the pot alone.
       *
       * Inside `ADMIN_PERSONAL` the pot is the SAME value for every admin
       * (`funding_source` stays NULL), so the pot check waves through a
       * top-up by a different partner. The flip then OVERWRITES `sender_id`,
       * and `adminBalances.sent` sums the row's whole `amount` under the new
       * sender: admin A pays 260, the cascade reopens the row, admin B tops
       * it up, and the full figure ends up credited to B while A looks like
       * they never paid. Two partners on 50/50 shares, and the discrepancy is
       * silent.
       */
      it('refuses a top-up from a DIFFERENT admin than the one who paid before', async () => {
        const { svc, state, getFlips } = makeService()
        reopenFundedBy(state, null, { senderId: ADMIN_PAYER_ID, senderLabel: 'Admin' })

        await expect(
          svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_2_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0x3da42c754c6e2fc86376b10b775379819f09bd47d234161d08994b2d348cf70f',
          }),
        ).rejects.toThrow(/from the same source/)
        expect(getFlips()).toHaveLength(0)
        expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PENDING')
      })

      it('ALLOWS the SAME admin to top up their own earlier personal payment', async () => {
        // The guard is about the payer CHANGING, not about topping up. Same
        // pot, same person ⇒ nothing in the ledger or in `adminBalances` moves
        // to anyone else.
        const { svc, state } = makeService()
        reopenFundedBy(state, null, { senderId: ADMIN_PAYER_ID, senderLabel: 'Admin' })

        await expect(
          svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0x647e43ce306a71b2e4fea81602b362395d86c1ec5550dfea30fa49150592028c',
          }),
        ).resolves.toBeDefined()
        expect(state.sourceTxs.get(SOURCE_TX_ID)!['settledAmount']).toBe('680.000000')
      })

      // fix-round 1 (mutation-gate closure): the sibling test above is the only
      // one in this suite that reaches this exact `funding` branch on a clean
      // happy path — dropping the receipt from that SAME setup and expecting a
      // refusal instead of success is what actually exercises
      // `if (receiptErr) throw zodErrorBadRequest(receiptErr)`. Every other
      // `funding`-passing test in this file supplies a receipt, so that guard
      // itself had zero direct coverage.
      it('REFUSES the settle when funding is present but the receipt is missing entirely', async () => {
        const { svc, state } = makeService()
        reopenFundedBy(state, null, { senderId: ADMIN_PAYER_ID, senderLabel: 'Admin' })

        await expect(
          svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_ID,
            currency: 'USDT',
          }),
        ).rejects.toMatchObject({
          status: 400,
          response: expect.objectContaining({ code: 'RECEIPT_REQUIRED', statusCode: 400 }),
        })
      })

      it('names the admin who paid last time, so the operator knows who must finish it', async () => {
        // "Из другого источника" is useless when both sides read
        // «личный счёт администратора». The refusal has to say WHOSE.
        const { svc, state } = makeService()
        reopenFundedBy(state, null, { senderId: ADMIN_PAYER_ID, senderLabel: 'Admin' })
        let caught: unknown
        try {
          await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_2_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0x3da42c754c6e2fc86376b10b775379819f09bd47d234161d08994b2d348cf70f',
          })
        } catch (e) {
          caught = e
        }
        expect((caught as Error).message).toMatch(/from the same source/)
      })

      it('falls back to a generic word when the payer id has no label beside it', async () => {
        // `sender_label` is nullable, and a row can carry an id without one
        // (any write path that stamped the id and not the label). The refusal
        // still has to read as a sentence — «плательщик — null» would send the
        // operator looking for a user called null.
        const { svc, state } = makeService()
        reopenFundedBy(state, null, { senderId: ADMIN_PAYER_ID, senderLabel: null as never })
        let caught: unknown
        try {
          await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_2_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0xd1f24e4cef21c988126707fdce3d34ec6400544ea818a7ac18486af4e80a815f',
          })
        } catch (e) {
          caught = e
        }
        expect((caught as Error).message).toMatch(/from the same source/)
      })

      it('says nothing about a payer when there was none — a company settle has no person', async () => {
        // The mirror of the branch above: `sender_id` NULL means the pot paid,
        // not a person, so the parenthetical must be absent rather than empty.
        const { svc, state } = makeService()
        reopenFundedBy(state, 'COMPANY_ACCOUNT')
        let caught: unknown
        try {
          await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0x798b2194065e94363a85a6a783dff0603548f1f090e404404bb5b187c33da46d',
          })
        } catch (e) {
          caught = e
        }
        // Asserted POSITIVELY, on the seam itself: the source name runs
        // straight into the comma with nothing between. A bare
        // `not.toContain('(плательщик —')` would also accept any other stray
        // text landing there, which is exactly the mutation the gate injects.
        expect((caught as Error).message).toMatch(/from the same source/)
      })

      it('S2: a pre-S2 personal partial (NULL marker) matches an ADMIN_PERSONAL top-up by the same admin', async () => {
        // NULL `funding_source` is how a personal settle was stored before S2; the
        // new flip writes ADMIN_PERSONAL. Both name the same pot, so the same
        // admin may finish the row.
        const { svc, state, getFlips } = makeService()
        reopenFundedBy(state, null, { senderId: ADMIN_PAYER_ID, senderLabel: 'Admin' })
        await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).resolves.toBeDefined()
        expect(getFlips().at(-1)!['fundingSource']).toBe('ADMIN_PERSONAL')
        expect(state.sourceTxs.get(SOURCE_TX_ID)!['settledAmount']).toBe('680.000000')
      })

      it('does NOT constrain a FIRST settle — there is no earlier source to match', async () => {
        // The service's `priorSettledAmount` is 0 here — the row has never been
        // paid, so any pot is fine. (Not the `priorSettled` parameter of the
        // reopen helper above: this test does not call it.)
        const { svc, getFlips } = makeService()
        await expect(
          svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
            fundingSource: 'ADMIN_PERSONAL',
            payerAdminId: ADMIN_PAYER_ID,
            currency: 'USDT',
            receiptExternalUrl:
              'https://etherscan.io/tx/0xa7937b64b8caa58f03721bb6bacf5c78cb235febe0e70b1b84cd99541461a08e',
          }),
        ).resolves.toBeDefined()
        expect(getFlips()).toHaveLength(1)
      })
    })

    /**
     * task-cascade-apply (task 3), AC10 / addendum §1.11 — the DROP branch
     * says NO, out loud.
     *
     * On a drop row `amount` is the FACT of a payment in the payment's own
     * currency, and beside it sits `originalAmount`/`exchangeRate` describing
     * ONE conversion. A partial top-up would make `amount` cumulative and
     * `amount = originalAmount × exchangeRate` stop holding. Deciding what the
     * triplet should mean across two payments at two rates is a separate
     * task — refusing is the honest interim answer.
     */
    /**
     * task-drop-topup (task 3b). This describe used to pin the OPPOSITE
     * behaviour — "a DROP top-up is refused, in words the owner can act on" —
     * which was the honest thing to say while the branch did not exist. It
     * exists now, so the tests say what happens instead of what does not.
     *
     * The law those refusals served ("never reopen what cannot be closed") did
     * not go anywhere; it is carried by narrower checks, and the two that live
     * on THIS call path are exercised below: the same-pot/same-payer guard
     * (AC14, #607) and the obligation-currency guard (AC8).
     */
    describe('AC10 → task 3b: a DROP obligation can be topped up to close the remainder', () => {
      const DROP_OBLIGATION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      const DROP_SOURCE_TX_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff'

      function makeDropFixture(settledAmount: string | null, sourceOverrides = {}) {
        const obligations = new Map([
          [
            DROP_OBLIGATION_ID,
            makeObligation({
              id: DROP_OBLIGATION_ID,
              creditorUserId: DROP_ID,
              sourceTransactionId: DROP_SOURCE_TX_ID,
              amount: '100',
            }),
          ],
        ])
        const sourceTxs = new Map([
          [
            DROP_SOURCE_TX_ID,
            makeSourceTx({
              id: DROP_SOURCE_TX_ID,
              type: 'DROP_PENDING_PAYOUT',
              receiverId: DROP_ID,
              recipientId: DROP_ID,
              amount: settledAmount ?? '100',
              seniorSharePercent: null,
              seniorSharePercentSource: null,
              dropSharePercent: 10,
              dropSharePercentSource: 'PROJECT',
              dropCascadeOrigin: false,
              settledAmount,
              settledCurrency: settledAmount === null ? null : 'USDT',
              settledSharePercent: settledAmount === null ? null : 10,
              ...sourceOverrides,
            }),
          ],
        ])
        return { obligations, sourceTxs }
      }

      /** Paid 40 of 100 personally by the sole admin — the shape a cascade revert leaves. */
      const partlyPaidByAdmin = () =>
        makeDropFixture('40.000000', {
          fundingSource: 'ADMIN_PERSONAL',
          senderId: ADMIN_PAYER_ID,
          senderLabel: 'Admin',
        })

      it('closes the remainder: the accumulator reaches the obligation, not twice it', async () => {
        const { svc, state } = makeService(partlyPaidByAdmin())
        await expect(svc.settleByAdmin(DROP_OBLIGATION_ID, settlerAdmin)).resolves.toBeDefined()
        const row = state.sourceTxs.get(DROP_SOURCE_TX_ID)! as unknown as Record<string, unknown>
        // 40 already paid + 60 owed = 100. Paying the obligation's full figure
        // a second time would leave 140 here, and the drop 40 richer than the
        // debt (Л1 of addendum 3b).
        expect(row['settledAmount']).toBe('100.000000')
        expect(row['amount']).toBe('100.000000')
        expect(row['settledCurrency']).toBe('USDT')
        expect(row['currency']).toBe('USDT')
        // Mutation gate (i18n stage 4 Task 2): pins the DROP-branch ledger
        // note text (deliberate direct-uk literal, not api-errors-routed —
        // Task 2 plan Step 7).
        expect(row['notes']).toBe(`Закриття зобов’язання дропа (${DROP_OBLIGATION_ID})`)
      })

      it('and re-stamps the payment fact onto the closure as a whole', async () => {
        const { svc, state } = makeService(partlyPaidByAdmin())
        await svc.settleByAdmin(DROP_OBLIGATION_ID, settlerAdmin)
        const row = state.sourceTxs.get(DROP_SOURCE_TX_ID)! as unknown as Record<string, unknown>
        expect(row['originalAmount']).toBe('100')
        expect(row['originalCurrency']).toBe('USDT')
        expect(row['exchangeRate']).toBe('1.00000000')
        expect(Number(row['amount'])).toBeCloseTo(
          Number(row['originalAmount']) * Number(row['exchangeRate']),
          6,
        )
      })

      it('a top-up by a DIFFERENT payer is still refused — that guard did not move', async () => {
        // The first payment recorded no payer (`sender_id` NULL); this settle
        // would be paid by the sole admin. Letting it through credits the whole
        // row to someone who did not pay the first part.
        const { svc, state, getFlips } = makeService(makeDropFixture('40.000000'))
        await expect(svc.settleByAdmin(DROP_OBLIGATION_ID, settlerAdmin)).rejects.toMatchObject({
          response: { code: 'FINANCE_SETTLEMENT_FUNDING_SOURCE_MUST_MATCH', statusCode: 400 },
        })
        expect(getFlips()).toHaveLength(0)
        expect(state.obligations.get(DROP_OBLIGATION_ID)?.status).toBe('PENDING')
        expect(state.sourceTxs.get(DROP_SOURCE_TX_ID)!['settledAmount']).toBe('40.000000')
      })

      it('the FIRST settle of a drop obligation is unchanged by any of this', async () => {
        const { svc, getFlips } = makeService(makeDropFixture(null))
        await expect(svc.settleByAdmin(DROP_OBLIGATION_ID, settlerAdmin)).resolves.toBeDefined()
        expect(getFlips()).toHaveLength(1)
        expect(getFlips()[0]!['type']).toBe('PAYOUT_DROP')
        expect(getFlips()[0]!['originalAmount']).toBe('100')
        // S2 regression: a DROP settle is paid personally too — never the company.
        expect(getFlips()[0]!['fundingSource']).toBe('ADMIN_PERSONAL')
        expect(getFlips()[0]!['senderId']).toBe(ADMIN_PAYER_ID)
      })
    })

    it('MED-2: a corrupted (NaN) SENIOR obligation amount is refused via settledAmountError, never written to the accumulator', async () => {
      const { svc, getFlips } = makeService({
        obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ amount: 'not-a-number' })]]),
      })
      await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
        response: { code: 'FINANCE_SETTLED_AMOUNT_NOT_NUMBER', statusCode: 400 },
      })
      // Refused before the transaction — no flip, no partial write.
      expect(getFlips()).toHaveLength(0)
    })

    it('MED-2: a negative SENIOR obligation amount is refused via settledAmountError', async () => {
      const { svc, getFlips } = makeService({
        obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ amount: '-10' })]]),
      })
      // task-i18n-stage4-task2: a negative `obligation.amount` makes
      // `remainingOwed` itself negative, so `settledAmountThisSettle < 0`
      // (the OVERPAID tripwire) fires BEFORE `settledAmountError` is ever
      // called — the OLD assertion (a bare `BadRequestException` class check)
      // could not distinguish the two; this pins the ACTUAL code that fires.
      await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
        response: { code: 'FINANCE_OBLIGATION_OVERPAID', statusCode: 400 },
      })
      expect(getFlips()).toHaveLength(0)
    })
  })
})

// ── settleByAdminSourceTransaction (task-senior-settle-in-tx-row) ──────────
// The finance-page transactions list pays the senior directly from the
// SENIOR_PENDING_PAYOUT row, which knows the SOURCE transaction id (not the
// obligation id). This wrapper resolves the PENDING obligation by
// sourceTransactionId and delegates to the audited settleByAdmin. It must
// inherit settleByAdmin's money invariants verbatim (single payout, RBAC,
// idempotency) and add NO new money path.
describe('PendingSettlementService.settleByAdminSourceTransaction', () => {
  it('resolves the obligation by source tx id and flips it in place (one SENIOR_INCOME, no second tx)', async () => {
    const { svc, getInsertsFor, getUpdatesFor, getFlips, settledTx, state } = makeService()
    const result = await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin)

    expect(getInsertsFor(transactions)).toHaveLength(0)
    const flips = getFlips()
    expect(flips).toHaveLength(1)
    expect(flips[0]?.['type']).toBe('SENIOR_INCOME')
    expect(flips[0]?.['status']).toBe('PAID')
    // Same ADMIN_PERSONAL funding as the obligation-id path (S2).
    expect(flips[0]?.['fundingSource']).toBe('ADMIN_PERSONAL')
    expect(settledTx()!['receiverId']).toBe(SENIOR_ID)
    expect(settledTx()!['amount']).toBe('560')

    const paidFlips = getUpdatesFor(pendingObligations).filter((u) => u['status'] === 'PAID')
    expect(paidFlips).toHaveLength(1)
    expect(result.obligation.status).toBe('PAID')
    expect(result.created[0]?.type).toBe('SENIOR_INCOME')
    expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PAID')
  })

  it('triggers invoice auto-create on the resulting SENIOR_INCOME row (self id)', async () => {
    const { svc, state } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin)
    expect(state.invoiceCalls).toHaveLength(1)
    expect(state.invoiceCalls[0]).toBe(SOURCE_TX_ID)
  })

  it('ADMIN may settle by source tx', async () => {
    const { svc, getFlips } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, adminUser)
    expect(getFlips()).toHaveLength(1)
  })

  // MONEY-PATH: a double-clicked «Выплатить» on one SENIOR_PENDING_PAYOUT row
  // pays the senior EXACTLY ONCE. The second call finds NO PENDING obligation
  // for that source tx (the first flipped it to PAID) → 404, no second payout.
  it('repeated settle of one source tx pays the senior exactly once', async () => {
    const { svc, getInsertsFor, getFlips } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin)
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION', statusCode: 404 },
    })

    expect(getInsertsFor(transactions)).toHaveLength(0)
    const seniorIncomeFlips = getFlips().filter((f) => f['type'] === 'SENIOR_INCOME')
    expect(seniorIncomeFlips).toHaveLength(1)
  })

  it('SENIOR forbidden → 403 (and no enumeration: gate before lookup)', async () => {
    const { svc, getFlips } = makeService()
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, seniorUser),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
    expect(getFlips()).toHaveLength(0)
  })

  it('DROP forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.settleByAdminSourceTransaction(SOURCE_TX_ID, dropUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
  })

  it('JUNIOR forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, juniorUser),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
  })

  // PR #1521 (ACCOUNTANT removed): the role gate runs BEFORE the obligation
  // lookup, so a non-ADMIN caller gets 403 even for a source tx id with no
  // open obligation — a 404 here would let them enumerate ids.
  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP', 'ACCOUNTANT', 'GUEST'])(
    '%s on an unknown source tx → 403, not 404',
    async (role) => {
      const { svc } = makeService()
      const caller = { ...juniorUser, role } as unknown as SessionUser
      await expect(
        svc.settleByAdminSourceTransaction('ffffffff-ffff-4fff-8fff-ffffffffffff', caller),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
      })
    },
  )

  it('no open obligation for the source tx → 404', async () => {
    // Obligation already PAID → the PENDING-scoped lookup finds nothing.
    const { svc, getFlips } = makeService({
      obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ status: 'PAID' })]]),
    })
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION', statusCode: 404 },
    })
    expect(getFlips()).toHaveLength(0)
  })

  it('unknown source tx id → 404', async () => {
    const { svc } = makeService()
    await expect(
      svc.settleByAdminSourceTransaction('ffffffff-ffff-4fff-8fff-ffffffffffff', settlerAdmin),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION', statusCode: 404 },
    })
  })
})

// ── settle with owner / funding selection (task-senior-settle-owner) ─────────
// Company-account removal S2: every senior IOU is paid from an admin's personal
// money (ADMIN_PERSONAL), by the chosen payer or by default the sole active ADMIN.
// A legacy COMPANY_ACCOUNT body is accepted on the wire but never debits the
// company. Proven on BOTH settle entry points (obligation-id +
// source-transaction-id) so neither path drifts. task-settle-in-place: the
// funding fields are stamped onto the FLIPPED source IOU row, not a new row.
describe('settle senior IOU — funding (S2: always ADMIN_PERSONAL)', () => {
  // S2: a stale client may still send COMPANY_ACCOUNT; it must not debit the company.
  const COMPANY_FUNDING = {
    fundingSource: 'COMPANY_ACCOUNT' as const,
    currency: 'USDT' as const,
    receiptExternalUrl:
      'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
  }
  // BIZ-03 fix: ADMIN_PERSONAL currency must match obligation.currency (USDT).
  // Using USD here would trigger the new currency-guard → BadRequestException.
  const ADMIN_FUNDING = {
    fundingSource: 'ADMIN_PERSONAL' as const,
    payerAdminId: ADMIN_PAYER_2_ID,
    currency: 'USDT' as const,
    // task-receipts-backend: settle proof (USDT → explorer link).
    receiptExternalUrl:
      'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
  }

  // ── legacy COMPANY_ACCOUNT body (S2) ────────────────────────────────────────
  it('S2: a COMPANY_ACCOUNT body (source tx) settles as ADMIN_PERSONAL by the sole admin — no company marker or label', async () => {
    const { svc, getInsertsFor, settledTx } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, COMPANY_FUNDING)

    expect(getInsertsFor(transactions)).toHaveLength(0)
    const row = settledTx()!
    expect(row['type']).toBe('SENIOR_INCOME')
    expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
    expect(row['currency']).toBe('USDT')
    expect(row['senderId']).toBe(ADMIN_PAYER_ID)
    expect(row['senderLabel']).toBe('Admin')
    expect(row['receiverId']).toBe(SENIOR_ID)
  })

  // ── ADMIN_PERSONAL ──────────────────────────────────────────────────────────
  it('ADMIN_PERSONAL (source tx) → flips IOU to SENIOR_INCOME senderId=payer, no company marker, chosen currency', async () => {
    const { svc, getInsertsFor, settledTx } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, ADMIN_FUNDING)

    expect(getInsertsFor(transactions)).toHaveLength(0)
    const row = settledTx()!
    expect(row['type']).toBe('SENIOR_INCOME')
    // Personal funding marker; the company account is never touched (S2).
    expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
    // Sender = the paying admin partner; currency follows the choice.
    expect(row['senderId']).toBe(ADMIN_PAYER_2_ID)
    expect(row['senderLabel']).toBe('Kostya')
    // BIZ-03 fix: ADMIN_FUNDING.currency is now USDT (matches obligation.currency).
    expect(row['currency']).toBe('USDT')
    expect(row['receiverId']).toBe(SENIOR_ID)
  })

  it('ADMIN_PERSONAL with a non-ADMIN payerAdminId → 400 (and no money booked)', async () => {
    const { svc, getFlips } = makeService()
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: SENIOR_ID, // a SENIOR, not an ADMIN
        currency: 'USD',
      }),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN', statusCode: 400 },
    })
    expect(getFlips()).toHaveLength(0)
  })

  it('ADMIN_PERSONAL defaults payerAdminId to the sole active ADMIN when omitted (S2), not the caller', async () => {
    const { svc, settledTx } = makeService()
    resolveSoleAdminMock.mockResolvedValue({ id: ADMIN_PAYER_2_ID, walletUsdtErc20: null })
    // BIZ-03 fix: currency must match obligation.currency (USDT). EUR would throw.
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, adminUser, {
      fundingSource: 'ADMIN_PERSONAL',
      currency: 'USDT',
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
    const row = settledTx()!
    // adminUser.id === ADMIN_PAYER_ID, but the sole ADMIN is ADMIN_PAYER_2_ID.
    expect(row['senderId']).toBe(ADMIN_PAYER_2_ID)
    expect(row['senderLabel']).toBe('Kostya')
    expect(row['currency']).toBe('USDT')
    expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
  })

  // ── task-remove-settle-currency: `currency` omitted → defaults to the ────────
  // obligation's own currency (always USDT). The settle dialog no longer sends
  // this field at all — proves the DEFAULT path (as opposed to the tests above,
  // which all pass an explicit currency through the still-supported safety net).
  it('ADMIN_PERSONAL with NO currency in the payload → defaults to obligation.currency (USDT)', async () => {
    const { svc, settledTx } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, {
      fundingSource: 'ADMIN_PERSONAL',
      payerAdminId: ADMIN_PAYER_2_ID,
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
    const row = settledTx()!
    expect(row['currency']).toBe('USDT')
    expect(row['senderId']).toBe(ADMIN_PAYER_2_ID)
    expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
  })

  it('S2: COMPANY_ACCOUNT with NO currency → the obligation currency, paid personally', async () => {
    const { svc, settledTx } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, {
      fundingSource: 'COMPANY_ACCOUNT',
      receiptExternalUrl:
        'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    })
    const row = settledTx()!
    expect(row['currency']).toBe('USDT')
    expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
  })

  // ── idempotency under funding selection ─────────────────────────────────────
  it('repeated ADMIN_PERSONAL settle of one source tx pays the senior exactly once', async () => {
    const { svc, getInsertsFor, getFlips } = makeService()
    await svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, ADMIN_FUNDING)
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, ADMIN_FUNDING),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION', statusCode: 404 },
    })
    expect(getInsertsFor(transactions)).toHaveLength(0)
    const seniorIncomeFlips = getFlips().filter((f) => f['type'] === 'SENIOR_INCOME')
    expect(seniorIncomeFlips).toHaveLength(1)
  })

  // ── RBAC (gate runs before funding is consulted) ────────────────────────────
  it('SENIOR forbidden even with ADMIN_PERSONAL funding → 403', async () => {
    const { svc, getFlips } = makeService()
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, seniorUser, ADMIN_FUNDING),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
    expect(getFlips()).toHaveLength(0)
  })

  it('DROP forbidden even with COMPANY_ACCOUNT funding → 403', async () => {
    const { svc } = makeService()
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, dropUser, COMPANY_FUNDING),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
    })
  })

  // security-review round 2 (MED-1, mutation gate): the `selfPayError`
  // defense-in-depth guard (senderId === obligation.creditorUserId) is not
  // reachable through legitimate role data today — a senior/drop creditor
  // can never become an ADMIN (verified by reading, not assuming, both
  // role-mutation doors: `UsersService.changeRole` / `.adminUpdateUser` both
  // unconditionally refuse `role === 'ADMIN'`). Engineer the collision
  // directly through the mock (obligation.creditorUserId === the
  // ADMIN_PERSONAL payer's own id — the same technique the other tests in
  // this file use for otherwise-hard-to-reach states) so the guard's OWN
  // logic is exercised and provably fires — this kills the
  // ConditionalExpression mutant on `if (settleSelfPayErr) throw ...`, not a
  // claim that the scenario is reachable in production.
  it('obligation.creditorUserId === payerAdminId (engineered) → BadRequestException, no flip/insert', async () => {
    const { svc, getFlips, getInsertsFor } = makeService({
      obligations: new Map([
        [OBLIGATION_COMPANY, makeObligation({ creditorUserId: ADMIN_PAYER_2_ID })],
      ]),
    })
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin, ADMIN_FUNDING),
    ).rejects.toThrow(BadRequestException)
    expect(getFlips()).toHaveLength(0)
    expect(getInsertsFor(transactions)).toHaveLength(0)
  })

  // ── obligation-id entry point honours the same funding selection ────────────
  it('settleByAdmin (obligation id) with ADMIN_PERSONAL → senderId=payer, no company marker', async () => {
    const { svc, settledTx } = makeService()
    await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, ADMIN_FUNDING)
    const row = settledTx()!
    expect(row['senderId']).toBe(ADMIN_PAYER_2_ID)
    expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
    // An explicit payer needs no sole-admin lookup.
    expect(resolveSoleAdminMock).not.toHaveBeenCalled()
    // BIZ-03 fix: ADMIN_FUNDING.currency is now USDT (matches obligation.currency).
    expect(row['currency']).toBe('USDT')
  })

  it('settleByAdmin (obligation id) with no funding arg pays as the sole ADMIN (S2)', async () => {
    const { svc, settledTx } = makeService()
    await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
    const row = settledTx()!
    expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
    expect(row['senderId']).toBe(ADMIN_PAYER_ID)
  })
})

// ── Company-account removal S2: who pays, and which debts settle ─────────────
describe('settleByAdmin — S2 sole-admin payer and debtor types', () => {
  const ADMIN_IOU = makeObligation({ debtorType: 'ADMIN', debtorUserId: ADMIN_PAYER_ID })

  it.each([
    ['ADMIN', ADMIN_IOU],
    ['legacy COMPANY', makeObligation()],
  ])(
    'a %s IOU settled by an ADMIN with no payer → ADMIN_PERSONAL, sender = sole ADMIN',
    async (_label, obligation) => {
      const { svc, settledTx } = makeService({
        obligations: new Map([[OBLIGATION_COMPANY, obligation]]),
      })
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
      const row = settledTx()!
      expect(row['type']).toBe('SENIOR_INCOME')
      expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
      expect(row['senderId']).toBe(ADMIN_PAYER_ID)
      expect(row['senderLabel']).toBe('Admin')
      // Resolved before the tx and re-checked inside it.
      expect(resolveSoleAdminMock).toHaveBeenCalledTimes(2)
    },
  )

  it.each([
    ['ADMIN', ADMIN_IOU],
    ['legacy COMPANY', makeObligation()],
  ])(
    'a %s IOU settled by an ADMIN with an explicit payer → ADMIN_PERSONAL, sender = that payer',
    async (_label, obligation) => {
      const { svc, settledTx } = makeService({
        obligations: new Map([[OBLIGATION_COMPANY, obligation]]),
      })
      await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, {
        fundingSource: 'ADMIN_PERSONAL',
        payerAdminId: ADMIN_PAYER_2_ID,
        receiptExternalUrl:
          'https://etherscan.io/tx/0x3b283e93debf035e990dfce1f21468476dc57c69313c5574f43ad1a185840277',
      })
      const row = settledTx()!
      expect(row['fundingSource']).toBe('ADMIN_PERSONAL')
      expect(row['senderId']).toBe(ADMIN_PAYER_2_ID)
      expect(resolveSoleAdminMock).not.toHaveBeenCalled()
    },
  )

  it('no sole ADMIN (0 or ≥2 active) → 409 FINANCE_SOLE_ADMIN_REQUIRED, nothing written', async () => {
    const { svc, getFlips, getUpdatesFor } = makeService()
    resolveSoleAdminMock.mockRejectedValue(apiError('FINANCE_SOLE_ADMIN_REQUIRED', 409))
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_SOLE_ADMIN_REQUIRED', statusCode: 409 },
    })
    expect(getFlips()).toHaveLength(0)
    expect(getUpdatesFor(pendingObligations)).toHaveLength(0)
  })

  it('the sole ADMIN changed between the pre-read and the tx → 409 before the claim, nothing written', async () => {
    const { svc, getFlips, getUpdatesFor, state } = makeService()
    resolveSoleAdminMock
      .mockResolvedValueOnce({ id: ADMIN_PAYER_ID, walletUsdtErc20: null })
      .mockResolvedValueOnce({ id: ADMIN_PAYER_2_ID, walletUsdtErc20: null })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_SOLE_ADMIN_REQUIRED', statusCode: 409 },
    })
    expect(getFlips()).toHaveLength(0)
    expect(getUpdatesFor(pendingObligations)).toHaveLength(0)
    expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PENDING')
  })

  it('a debtor type outside ADMIN | COMPANY | DROP is refused', async () => {
    const { svc, getFlips } = makeService({
      obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ debtorType: 'SENIOR' })]]),
    })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: 'FINANCE_OBLIGATION_NOT_COMPANY_TYPE', statusCode: 400 },
    })
    expect(getFlips()).toHaveLength(0)
  })
})

// ── list endpoints RBAC ─────────────────────────────────────────────────────

describe('PendingSettlementService.listSeniorObligations', () => {
  it('SENIOR sees only own obligations', async () => {
    const { svc } = makeService()
    const result = await svc.listSeniorObligations(seniorUser)
    expect(result).toHaveLength(1)
    expect(result[0]?.seniorId).toBe(SENIOR_ID)
    expect(result[0]?.debtorType).toBe('COMPANY')
  })

  it('a role without a branch is forbidden → 403 (allowlist, not fall-through)', async () => {
    const { svc } = makeService()
    const unknownRole = { ...adminUser, role: 'X' as SessionUser['role'] }
    await expect(svc.listSeniorObligations(unknownRole)).rejects.toMatchObject({
      response: { code: 'FINANCE_PENDING_ACCRUALS_LIST_FORBIDDEN', statusCode: 403 },
    })
  })

  it('ADMIN sees all', async () => {
    const { svc } = makeService()
    const result = await svc.listSeniorObligations(adminUser)
    expect(result).toHaveLength(1)
  })

  it('S2: lists ADMIN, legacy COMPANY and DROP debts; never another debtor type', async () => {
    const { svc } = makeService({
      obligations: new Map([
        [
          'o-admin',
          makeObligation({ id: 'o-admin', debtorType: 'ADMIN', debtorUserId: ADMIN_PAYER_ID }),
        ],
        ['o-company', makeObligation({ id: 'o-company' })],
        ['o-drop', makeObligation({ id: 'o-drop', debtorType: 'DROP', debtorUserId: DROP_ID })],
        ['o-tov', makeObligation({ id: 'o-tov', debtorType: 'TOV' })],
      ]),
    })
    const result = await svc.listSeniorObligations(adminUser)
    expect(result.map((r) => r.debtorType).sort()).toEqual(['ADMIN', 'COMPANY', 'DROP'])
  })

  it('DROP forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.listSeniorObligations(dropUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_PENDING_ACCRUALS_LIST_FORBIDDEN', statusCode: 403 },
    })
  })

  it('JUNIOR forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.listSeniorObligations(juniorUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_PENDING_ACCRUALS_LIST_FORBIDDEN', statusCode: 403 },
    })
  })
})

describe('PendingSettlementService.listAdminObligations', () => {
  it('ADMIN sees pending COMPANY debts', async () => {
    const { svc } = makeService()
    const result = await svc.listAdminObligations(adminUser)
    expect(result).toHaveLength(1)
    expect(result[0]?.debtorType).toBe('COMPANY')
  })

  it('S2 (AC4): lists new ADMIN debts and historical COMPANY debts, not DROP debts', async () => {
    const { svc } = makeService({
      obligations: new Map([
        [
          'o-admin',
          makeObligation({ id: 'o-admin', debtorType: 'ADMIN', debtorUserId: ADMIN_PAYER_ID }),
        ],
        ['o-company', makeObligation({ id: 'o-company' })],
        ['o-drop', makeObligation({ id: 'o-drop', debtorType: 'DROP', debtorUserId: DROP_ID })],
      ]),
    })
    const result = await svc.listAdminObligations(adminUser)
    expect(result.map((r) => r.debtorType).sort()).toEqual(['ADMIN', 'COMPANY'])
  })

  it('a role without a branch is forbidden → 403', async () => {
    const { svc } = makeService()
    const unknownRole = { ...adminUser, role: 'X' as SessionUser['role'] }
    await expect(svc.listAdminObligations(unknownRole)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATIONS_LIST_FORBIDDEN', statusCode: 403 },
    })
  })

  it('DROP forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.listAdminObligations(dropUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATIONS_LIST_FORBIDDEN', statusCode: 403 },
    })
  })

  it('SENIOR forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.listAdminObligations(seniorUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATIONS_LIST_FORBIDDEN', statusCode: 403 },
    })
  })

  it('JUNIOR forbidden → 403', async () => {
    const { svc } = makeService()
    await expect(svc.listAdminObligations(juniorUser)).rejects.toMatchObject({
      response: { code: 'FINANCE_COMPANY_OBLIGATIONS_LIST_FORBIDDEN', statusCode: 403 },
    })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// SR-809-M-2 = CR-809-H-1 — the settle upper bound.
//
// PR #809 put an absolute "not after kyivToday()" bound in
// `settleSeniorPayoutSchema` while the service separately requires
// `selected >= sourceDate`. For an obligation whose SOURCE row is dated in the
// future those two are unsatisfiable together: min > max, the picker renders
// empty, and the obligation cannot be settled by anyone through the UI.
//
// The bound that is actually wanted needs the source row, so it belongs here,
// not in a Zod schema: `selected <= max(kyivToday(), sourceDate)`.
// ─────────────────────────────────────────────────────────────────────────────
describe('settleByAdmin — business-date upper bound (SR-809-M-2 / CR-809-H-1)', () => {
  const kyivDayOffset = (days: number) =>
    new Date(Date.parse(`${kyivToday()}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

  const settleFunding = (txDate: string) => ({
    fundingSource: 'ADMIN_PERSONAL' as const,
    payerAdminId: ADMIN_PAYER_ID,
    receiptExternalUrl:
      'https://etherscan.io/tx/0x6ca13d52ca70c883e0f0bb101e425a89e8624de51db2d2392593af6a84118090',
    txDate,
  })

  const withSourceDate = (txDate: Date) =>
    makeService({
      sourceTxs: new Map([[SOURCE_TX_ID, makeSourceTx({ txDate })]]),
    })

  it('a future-dated source row can still be settled at its own date — no lock-out', async () => {
    const future = kyivDayOffset(10)
    const { svc } = withSourceDate(new Date(`${future}T00:00:00Z`))
    await expect(
      svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, settleFunding(future)),
    ).resolves.toBeDefined()
  })

  it('rejects a date later than BOTH today and the source date', async () => {
    const { svc } = withSourceDate(new Date('2026-05-30T00:00:00Z'))
    await expect(
      svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, settleFunding(kyivDayOffset(1))),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_DATE_IN_FUTURE', statusCode: 400 },
    })
  })

  it('rejects a date beyond a future source date too — the bound is the max, not "anything goes"', async () => {
    const future = kyivDayOffset(10)
    const { svc } = withSourceDate(new Date(`${future}T00:00:00Z`))
    await expect(
      svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, settleFunding(kyivDayOffset(11))),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_TX_DATE_IN_FUTURE', statusCode: 400 },
    })
  })

  // Backlog 338: a NULL-txDate source floors on the KYIV day of createdAt.
  it('a NULL-txDate source floors on the Kyiv day of createdAt in the 21:00-24:00 UTC window', async () => {
    const source = () =>
      makeService({
        sourceTxs: new Map([
          [
            SOURCE_TX_ID,
            makeSourceTx({ txDate: null, createdAt: new Date('2026-10-20T21:30:00.000Z') }),
          ],
        ]),
      }).svc
    await expect(
      source().settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, settleFunding('2026-10-20')),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION', statusCode: 400 },
    })
    await expect(
      source().settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, settleFunding('2026-10-21')),
    ).resolves.toBeDefined()
  })

  it('today is still accepted when the source row is in the past', async () => {
    const { svc } = withSourceDate(new Date('2026-05-30T00:00:00Z'))
    await expect(
      svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin, settleFunding(kyivToday())),
    ).resolves.toBeDefined()
  })
})

// ── Retained-share IOU (owner decision 2026-12-05) ───────────────────────────
// A payer that kept its own share before paying the company owes nothing and is
// owed nothing for it: the IOU is a record only. Every settle path refuses it,
// for a new row (funding_source RETAINED) and for an old open row whose recipient
// is the payer of its payout request. Nothing is written.
describe('PendingSettlementService — retained-share IOU is never paid', () => {
  const CODE = 'FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE'
  const retainedRow = () =>
    new Map([[SOURCE_TX_ID, makeSourceTx({ status: 'PAID', fundingSource: 'RETAINED' })]])

  it('settleByAdmin refuses a row booked as retained, and writes nothing', async () => {
    const { svc, state } = makeService({ sourceTxs: retainedRow() })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: CODE, statusCode: 400 },
    })
    expect(state.flips).toHaveLength(0)
    expect(state.updates).toHaveLength(0)
  })

  it('settleByAdmin refuses an old open IOU whose recipient is the payout payer', async () => {
    const { svc, state } = makeService({ payoutPayer: SENIOR_ID })
    await expect(svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)).rejects.toMatchObject({
      response: { code: CODE, statusCode: 400 },
    })
    expect(state.flips).toHaveLength(0)
    expect(state.obligations.get(OBLIGATION_COMPANY)?.status).toBe('PENDING')
  })

  it('settleByAdmin still pays an IOU whose payout was paid by someone else', async () => {
    const { svc } = makeService({ payoutPayer: '99999999-9999-4999-8999-999999999999' })
    const result = await svc.settleByAdmin(OBLIGATION_COMPANY, settlerAdmin)
    expect(result.obligation.status).toBe('PAID')
  })

  it('settleByAdminSourceTransaction refuses a retained row with the code, not a 404', async () => {
    const { svc, state } = makeService({
      sourceTxs: retainedRow(),
      obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ status: 'CANCELLED' })]]),
    })
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin),
    ).rejects.toMatchObject({ response: { code: CODE, statusCode: 400 } })
    expect(state.flips).toHaveLength(0)
  })

  it('settleByAdminSourceTransaction refuses an old open IOU of the payout payer', async () => {
    const { svc, state } = makeService({ payoutPayer: SENIOR_ID })
    await expect(
      svc.settleByAdminSourceTransaction(SOURCE_TX_ID, settlerAdmin),
    ).rejects.toMatchObject({ response: { code: CODE, statusCode: 400 } })
    expect(state.flips).toHaveLength(0)
  })

  // The role check runs first: a non-ADMIN learns nothing about the IOU from the retained 400.
  it.each([
    ['DROP', dropUser],
    ['SENIOR', seniorUser],
    ['JUNIOR', juniorUser],
  ])(
    '%s calling either settle entry point on a retained IOU gets 403, not the retained 400',
    async (_role, user) => {
      const { svc, state } = makeService({
        sourceTxs: retainedRow(),
        obligations: new Map([[OBLIGATION_COMPANY, makeObligation({ status: 'CANCELLED' })]]),
      })
      const forbidden = {
        response: { code: 'FINANCE_COMPANY_OBLIGATION_CLOSE_FORBIDDEN', statusCode: 403 },
      }
      await expect(svc.settleByAdmin(OBLIGATION_COMPANY, user)).rejects.toMatchObject(forbidden)
      await expect(svc.settleByAdminSourceTransaction(SOURCE_TX_ID, user)).rejects.toMatchObject(
        forbidden,
      )
      expect(state.flips).toHaveLength(0)
    },
  )
})
