/**
 * Drop role - phase 3 (manual payout confirmation, spec §8.4).
 *
 * Unit tests for `TransactionsService.confirmPayout` — the ADMIN
 * endpoint that closes the loop on an off-platform PAYOUT by attributing the
 * money to a specific admin partner and inserting a PAYOUT_CONFIRMED row.
 *
 * Phase 2 auto-50/50 PAYOUT_ADMIN distribution is NOT exercised here — the
 * manual flow lives in parallel and these tests confirm the new path:
 *   - Happy path: PENDING_PAYMENT → PAYOUT becomes PAID + PAYOUT_CONFIRMED
 *     row crediting the chosen admin (amount/currency/projectId from PAYOUT).
 *   - RBAC: SENIOR / DROP / JUNIOR / HR all get 403.
 *   - Status guard: PAYOUT already PAID → 400 (idempotency).
 *   - Type guard: trying to confirm a SENIOR_INCOME → 400.
 *   - Recipient guard: missing user / non-ADMIN role / archived ADMIN → 400.
 *
 * The service is instantiated with stubs for the injected `DatabaseService`
 * and `InvoicesService`; we mock only the `db` call shape exercised by
 * `confirmPayout`.
 */
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { payoutRequests, transactionAuditLog, transactions } from '../database/schema'
import {
  confirmPayoutDbtx,
  type InsertCall,
  type UpdateCall,
} from '../test/payout-confirmation-harness'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'

// OD-HASH: the CRYPTO claim and its pre-check are unit-tested in
// payout-confirmation.service.spec.ts; here they are stubbed to "free".
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: vi.fn(async () => ({ claimed: true, reclaimedAfterRelease: false })),
  findConsumedTxHash: vi.fn(async () => null),
}))

const VALID_HASH = `0x${'abcdef12'.repeat(8)}`

const MAKSYM_USER = {
  id: '00000000-0000-0000-0000-000000000001',
  email: 'maksym@x.com',
  displayName: 'Maksym',
  role: 'ADMIN' as const,
  archivedAt: null,
}
const KOSTYA_USER = {
  id: '00000000-0000-0000-0000-000000000002',
  email: 'kostya@x.com',
  displayName: 'Kostya',
  role: 'ADMIN' as const,
  archivedAt: null,
}

const adminUser: SessionUser = {
  id: 'admin-actor',
  role: 'ADMIN',
  displayName: 'Admin Actor',
  email: 'admin@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const settlerAdmin: SessionUser = {
  id: 'settler-1',
  role: 'ADMIN',
  displayName: 'Settler',
  email: 'settler@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const seniorUser: SessionUser = {
  id: 'senior-1',
  role: 'SENIOR',
  displayName: 'Senior',
  email: 's@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const dropUser: SessionUser = {
  id: 'drop-1',
  role: 'DROP',
  displayName: 'Drop',
  email: 'd@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const juniorUser: SessionUser = {
  id: 'junior-1',
  role: 'JUNIOR',
  displayName: 'Junior',
  email: 'j@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const hrUser: SessionUser = {
  id: 'hr-1',
  role: 'HR',
  displayName: 'HR',
  email: 'h@x.com',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

// Minimal PAYOUT row shape — only fields confirmPayout reads.
function makePayoutRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'payout-tx-1',
    type: 'PAYOUT' as const,
    status: 'PENDING_PAYMENT' as const,
    amount: '740',
    currency: 'USDT' as const,
    senderId: 'senior-1',
    senderLabel: null,
    receiverId: null,
    receiverLabel: 'CheekyCheeseIT',
    recipientId: null,
    projectId: 'project-1',
    payoutRequestId: 'payout-req-1',
    seniorSharePercent: null,
    txHash: null,
    validatedBy: null,
    validatedAt: null,
    rejectionReason: null,
    notes: null,
    salaryMonth: null,
    // Stamped at request time (AC 2): the confirmation copies it with no batch query.
    periodMonth: '2026-05',
    txDate: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    invoiceDocumentId: null,
    createdBy: 'senior-1',
    createdAt: new Date('2026-05-01'),
    updatedAt: new Date('2026-05-01'),
    ...overrides,
  }
}

interface MockState {
  payoutRow: ReturnType<typeof makePayoutRow> | null
  recipient: { id: string; role: string; archivedAt: Date | null } | null
  /** Ledger rows and audit rows are kept apart, so a count of one cannot hide the other. */
  inserts: Array<Record<string, unknown>>
  auditInserts: Array<Record<string, unknown>>
  updates: UpdateCall[]
}

function makeService(initial: Partial<MockState> = {}) {
  const state: MockState = {
    payoutRow: makePayoutRow(),
    recipient: MAKSYM_USER,
    inserts: [],
    auditInserts: [],
    updates: [],
    ...initial,
  }

  // The drizzle query API surface confirmPayout touches:
  //   - db.query.transactions.findFirst({ where }) — to load the PAYOUT.
  //   - db.query.users.findFirst({ where }) — to load the recipient ADMIN.
  //   - db.transaction(cb) — runs on `confirmPayoutDbtx`, the recording double shared with
  //     payout-confirmation.service.spec.ts.
  //
  // For findOne (called at the end to return the response) we install a stub
  // that returns the post-state with the PAID flag flipped so callers see a
  // realistic shape.
  //
  // Notes:
  // * The mocks ignore `where` predicates — confirmPayout invokes the two
  //   query.findFirst paths in a fixed order, so a stateful counter would add
  //   noise without value. Tests that need to vary "who is loaded" instead
  //   swap the `state.payoutRow` / `state.recipient` directly.
  let usersFindCount = 0
  // The service accesses `this.db.db.query...` and `this.db.db.transaction(...)`
  // because `DatabaseService` exposes a `db` field (the drizzle client). Mock
  // that nesting exactly: outer `db` is the DatabaseService stub, inner `db`
  // is the drizzle client.
  const drizzleClient = {
    transaction: async (cb: (tx: unknown) => Promise<unknown>) => {
      const inserts: InsertCall[] = []
      const out = await cb(confirmPayoutDbtx(state.payoutRow, state.updates, inserts))
      for (const { table, values } of inserts) {
        ;(table === transactionAuditLog ? state.auditInserts : state.inserts).push(values)
      }
      return out
    },
    query: {
      transactions: {
        findFirst: vi.fn(async () => state.payoutRow ?? undefined),
      },
      users: {
        findFirst: vi.fn(async () => {
          usersFindCount += 1
          return state.recipient ?? undefined
        }),
      },
      // OD-HASH pre-check: no PAID request carries the transfer.
      payoutRequests: { findFirst: vi.fn(async () => undefined) },
    },
  }
  const db = { db: drizzleClient } as unknown

  const svc = makeTransactionsService({ db: db as never })

  // Stub findOne — confirmPayout tail-calls it twice (PAYOUT + PAYOUT_CONFIRMED).
  // We don't care about the precise DTO here, just that it returns SOMETHING
  // so the wrapper doesn't blow up. The tests assert on `state.updates` /
  // `state.inserts` for the load-bearing behavior.
  vi.spyOn(svc, 'findOne').mockImplementation(
    async (id: string) =>
      ({
        id,
        type: 'PAYOUT',
        status: 'PAID',
      }) as never,
  )

  return { svc, state, getUsersFindCount: () => usersFindCount }
}

describe('TransactionsService.confirmPayout (Drop role - phase 3, spec §8.4)', () => {
  // ── RBAC ──────────────────────────────────────────────────────────────────
  describe('RBAC', () => {
    it('SENIOR → ForbiddenException', async () => {
      const { svc } = makeService()
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, seniorUser, { method: 'CASH' }),
      ).rejects.toThrow(ForbiddenException)
    })

    it('DROP → ForbiddenException', async () => {
      const { svc } = makeService()
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, dropUser, { method: 'CASH' }),
      ).rejects.toThrow(ForbiddenException)
    })

    it('JUNIOR → ForbiddenException', async () => {
      const { svc } = makeService()
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, juniorUser, { method: 'CASH' }),
      ).rejects.toThrow(ForbiddenException)
    })

    it('HR → ForbiddenException', async () => {
      const { svc } = makeService()
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, hrUser, { method: 'CASH' }),
      ).rejects.toThrow(ForbiddenException)
    })

    it('ADMIN may call (happy path doesn’t throw 403)', async () => {
      const { svc } = makeService()
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, adminUser, { method: 'CASH' }),
      ).resolves.toBeDefined()
    })
  })

  // ── PAYOUT row validation ────────────────────────────────────────────────
  describe('PAYOUT row validation', () => {
    it('PAYOUT not found → NotFoundException', async () => {
      const { svc } = makeService({ payoutRow: null })
      await expect(
        svc.confirmPayout('missing-id', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_TRANSACTION_NOT_FOUND', statusCode: 404 },
      })
    })

    it('Wrong type (SENIOR_INCOME) → BadRequestException', async () => {
      const { svc } = makeService({
        payoutRow: makePayoutRow({ type: 'SENIOR_INCOME' }),
      })
      await expect(
        svc.confirmPayout('senior-income-id', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_CONFIRM_PAYOUT_ONLY', statusCode: 400 },
      })
    })

    it('Status already PAID → BadRequestException (idempotency)', async () => {
      const { svc } = makeService({
        payoutRow: makePayoutRow({ status: 'PAID' }),
      })
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT', statusCode: 400 },
      })
    })

    it('Status REJECTED → BadRequestException', async () => {
      const { svc } = makeService({
        payoutRow: makePayoutRow({ status: 'REJECTED' }),
      })
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT', statusCode: 400 },
      })
    })

    it('Status PENDING (not PENDING_PAYMENT) → BadRequestException', async () => {
      const { svc } = makeService({
        payoutRow: makePayoutRow({ status: 'PENDING' }),
      })
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT', statusCode: 400 },
      })
    })
  })

  // ── Recipient validation ─────────────────────────────────────────────────
  describe('Recipient validation', () => {
    it('Recipient user not found → BadRequestException', async () => {
      const { svc } = makeService({ recipient: null })
      await expect(
        svc.confirmPayout('payout-tx-1', 'ghost-id', settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_RECIPIENT_ADMIN_NOT_FOUND', statusCode: 400 },
      })
    })

    it('Recipient is not ADMIN (SENIOR) → BadRequestException', async () => {
      const { svc } = makeService({
        recipient: { id: 'senior-2', role: 'SENIOR', archivedAt: null },
      })
      await expect(
        svc.confirmPayout('payout-tx-1', 'senior-2', settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_RECIPIENT_MUST_BE_ADMIN', statusCode: 400 },
      })
    })

    it('Recipient is HR (not ADMIN) → BadRequestException', async () => {
      const { svc } = makeService({
        recipient: { id: 'hr-2', role: 'HR', archivedAt: null },
      })
      await expect(
        svc.confirmPayout('payout-tx-1', 'hr-2', settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_RECIPIENT_MUST_BE_ADMIN', statusCode: 400 },
      })
    })

    it('Recipient archived → BadRequestException', async () => {
      const { svc } = makeService({
        recipient: { id: MAKSYM_USER.id, role: 'ADMIN', archivedAt: new Date('2026-01-01') },
      })
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_RECIPIENT_ADMIN_ARCHIVED', statusCode: 400 },
      })
    })

    // security-review round 2 (MED-1, mutation gate): the `selfPayError`
    // defense-in-depth guard (payoutTx.senderId === recipient.id) is not
    // reachable through legitimate role data today (a PAYOUT's senderId is
    // always the requesting SENIOR/DROP, recipient is always verified ADMIN
    // — two roles that can never share an id). Engineer the collision
    // directly through the mock (same technique the other guard tests above
    // use for their own otherwise-hard-to-reach states) so the guard's OWN
    // logic is exercised and provably fires — this is what kills the
    // ConditionalExpression mutant on the `if (confirmSelfPayErr) throw ...`
    // line, not a claim that the scenario is reachable in production.
    it('payoutTx.senderId === recipient.id (engineered) → BadRequestException, no INSERT/UPDATE attempted', async () => {
      const { svc, state } = makeService({
        payoutRow: makePayoutRow({ senderId: 'collided-id' }),
        recipient: { id: 'collided-id', role: 'ADMIN', archivedAt: null },
      })
      await expect(
        svc.confirmPayout('payout-tx-1', 'collided-id', settlerAdmin, { method: 'CASH' }),
      ).rejects.toThrow(BadRequestException)
      expect(state.updates).toHaveLength(0)
      expect(state.inserts).toHaveLength(0)
    })
  })

  // ── Happy path ───────────────────────────────────────────────────────────
  describe('Happy path', () => {
    it('flips PAYOUT to PAID + inserts PAYOUT_CONFIRMED with correct fields', async () => {
      const { svc, state } = makeService()

      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })

      // BIZ-02 cross-path: default makePayoutRow has payoutRequestId='payout-req-1', so the PAYOUT
      // row and the payout request are claimed first; then the shared settlement steps (#1696)
      // flip the bundled rows and stamp the PAYOUT row (targeted update, then its fallback).
      expect(state.updates.map((u) => u.table)).toEqual([
        transactions,
        payoutRequests,
        transactions,
        transactions,
        transactions,
      ])
      // First update = PAYOUT flip (has validatedBy field)
      const payoutPatch = state.updates[0]!.set
      expect(payoutPatch['status']).toBe('PAID')
      expect(payoutPatch['validatedBy']).toBe(settlerAdmin.id)
      expect(payoutPatch['validatedAt']).toBeInstanceOf(Date)

      // PAYOUT_CONFIRMED row inserted with correct amount/currency/projectId.
      expect(state.inserts).toHaveLength(1)
      const confirmed = state.inserts[0]!
      expect(confirmed['type']).toBe('PAYOUT_CONFIRMED')
      expect(confirmed['status']).toBe('PAID')
      expect(confirmed['amount']).toBe('740')
      expect(confirmed['currency']).toBe('USDT')
      expect(confirmed['receiverId']).toBe(MAKSYM_USER.id)
      expect(confirmed['recipientId']).toBe(MAKSYM_USER.id)
      expect(confirmed['projectId']).toBe('project-1')
      expect(confirmed['payoutRequestId']).toBe('payout-req-1')
      expect(confirmed['senderId']).toBeNull()
      expect(confirmed['createdBy']).toBe(settlerAdmin.id)
    })

    // SR-809-H-1 at THIS call site: pins that `confirmPayout` passes the actor's
    // role and the EXECUTED flow to the policy, and records the justification.
    // Without these the mutation gate leaves `flow: 'EXECUTED'`, the whole
    // options object, and the `if (dateDecision.backdateReason)` guard alive,
    // because nothing observed the difference between an EXECUTED flow and no
    // flow at all, or between writing the audit row and not writing it.
    it('refuses a future confirmation date — a confirmation records a payment that happened', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-05T12:00:00.000Z'))
      try {
        const { svc, state } = makeService({
          payoutRow: makePayoutRow({ txDate: new Date('2026-05-01T00:00:00.000Z') }),
        })

        await expect(
          svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
            method: 'CASH',
            txDate: '2026-05-06',
          }),
        ).rejects.toMatchObject({
          response: { code: 'FINANCE_TX_DATE_IN_FUTURE', statusCode: 400 },
        })
        expect(state.updates).toHaveLength(0)
        expect(state.inserts).toHaveLength(0)
      } finally {
        vi.useRealTimers()
      }
    })

    it('refuses a far backdate with no reason, and records the reason when one is given', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-05T12:00:00.000Z'))
      try {
        const refused = makeService({
          payoutRow: makePayoutRow({ txDate: new Date('2026-01-01T00:00:00.000Z') }),
        })
        await expect(
          refused.svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
            method: 'CASH',
            txDate: '2026-01-02',
          }),
        ).rejects.toMatchObject({
          response: { code: 'FINANCE_TX_DATE_BACKDATE_REASON_REQUIRED', statusCode: 400 },
        })
        expect(refused.state.auditInserts).toHaveLength(0)

        const allowed = makeService({
          payoutRow: makePayoutRow({ txDate: new Date('2026-01-01T00:00:00.000Z') }),
        })
        // A variable, as in the controller: the facade's options type does not name `backdateReason`.
        const options = {
          method: 'CASH' as const,
          txDate: '2026-01-02',
          backdateReason: '  cash handed over in January  ',
        }
        await allowed.svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, options)
        // The settlement row first, then the searchable backdate row (AC 2).
        expect(allowed.state.auditInserts.map((row) => row['action'])).toEqual([
          'PAYOUT_SETTLED',
          'TX_DATE_BACKDATED',
        ])
        expect(allowed.state.auditInserts.slice(1)).toEqual([
          {
            actorId: settlerAdmin.id,
            targetId: 'payout-tx-1',
            action: 'TX_DATE_BACKDATED',
            // Trimmed by the policy, so the trail never stores padding as content.
            metadata: { txDate: '2026-01-02', backdateReason: 'cash handed over in January' },
          },
        ])
      } finally {
        vi.useRealTimers()
      }
    })

    it('writes no backdate row for an in-window confirmation date', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-05T12:00:00.000Z'))
      try {
        const { svc, state } = makeService({
          payoutRow: makePayoutRow({ txDate: new Date('2026-05-01T00:00:00.000Z') }),
        })
        await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
          method: 'CASH',
          txDate: '2026-05-04',
        })
        expect(state.auditInserts.map((row) => row['action'])).toEqual(['PAYOUT_SETTLED'])
      } finally {
        vi.useRealTimers()
      }
    })

    // SR-809-H-1: the clock is pinned beside the fixture dates. These three
    // tests are about the LOWER bound (a confirmation cannot predate its PAYOUT
    // row), and they used to run against real time with May-2026 literals — so
    // once the 31-day backdating window existed they started failing for an
    // unrelated reason (the window), and would have drifted in and out of
    // passing as the calendar moved. Pinning keeps each one testing the bound it
    // was written for, permanently.
    it('stores the selected business date on both PAYOUT and PAYOUT_CONFIRMED', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-05T12:00:00.000Z'))
      try {
        const { svc, state } = makeService({
          payoutRow: makePayoutRow({ txDate: new Date('2026-05-01T00:00:00.000Z') }),
        })

        await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
          method: 'CASH',
          txDate: '2026-05-04',
        })

        expect((state.updates[0]!.set['txDate'] as Date).toISOString().slice(0, 10)).toBe(
          '2026-05-04',
        )
        expect((state.inserts[0]!['txDate'] as Date).toISOString().slice(0, 10)).toBe('2026-05-04')
        expect(state.updates[0]!.set['txDate']).toBe(state.inserts[0]!['txDate'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('rejects an omitted confirmation date when today is before the PAYOUT business date', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-02T12:00:00.000Z'))
      try {
        const { svc, state } = makeService({
          payoutRow: makePayoutRow({ txDate: new Date('2026-05-03T00:00:00.000Z') }),
        })

        await expect(
          svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' }),
        ).rejects.toMatchObject({
          response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION', statusCode: 400 },
        })
        expect(state.updates).toHaveLength(0)
        expect(state.inserts).toHaveLength(0)
      } finally {
        vi.useRealTimers()
      }
    })

    it('rejects a selected date before the PAYOUT business date', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-05T12:00:00.000Z'))
      try {
        const { svc, state } = makeService({
          payoutRow: makePayoutRow({ txDate: new Date('2026-05-03T00:00:00.000Z') }),
        })

        await expect(
          svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
            method: 'CASH',
            txDate: '2026-05-02',
          }),
        ).rejects.toMatchObject({
          response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION', statusCode: 400 },
        })
        expect(state.updates).toHaveLength(0)
        expect(state.inserts).toHaveLength(0)
      } finally {
        vi.useRealTimers()
      }
    })

    it('accepts a selected date equal to the PAYOUT business date', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-05-05T12:00:00.000Z'))
      try {
        const { svc, state } = makeService({
          payoutRow: makePayoutRow({
            txDate: new Date('2026-05-03T00:00:00.000Z'),
            createdAt: new Date('2026-05-05T10:00:00.000Z'),
          }),
        })

        await expect(
          svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
            method: 'CASH',
            txDate: '2026-05-03',
          }),
        ).resolves.toBeDefined()
        expect(state.updates).not.toHaveLength(0)
      } finally {
        vi.useRealTimers()
      }
    })

    it('selecting Kostya credits Kostya, not Maksym', async () => {
      const { svc, state } = makeService({ recipient: KOSTYA_USER })

      await svc.confirmPayout('payout-tx-1', KOSTYA_USER.id, settlerAdmin, { method: 'CASH' })

      const confirmed = state.inserts[0]!
      expect(confirmed['receiverId']).toBe(KOSTYA_USER.id)
      expect(confirmed['recipientId']).toBe(KOSTYA_USER.id)
    })

    it('confirmed row currency mirrors PAYOUT currency (USD case)', async () => {
      const { svc, state } = makeService({
        payoutRow: makePayoutRow({ currency: 'USD' }),
      })

      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })

      expect(state.inserts[0]!['currency']).toBe('USD')
    })

    it('amount preserves the PAYOUT row’s amount string (no rounding bias)', async () => {
      const { svc, state } = makeService({
        payoutRow: makePayoutRow({ amount: '123.456789' }),
      })

      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })

      expect(state.inserts[0]!['amount']).toBe('123.456789')
    })

    it('payoutRequestId is null when PAYOUT row has no payout_request link', async () => {
      const { svc, state } = makeService({
        payoutRow: makePayoutRow({ payoutRequestId: null }),
      })

      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })

      expect(state.inserts[0]!['payoutRequestId']).toBeNull()
    })

    it('notes field carries a confirmation audit string (actor id + ISO timestamp)', async () => {
      const { svc, state } = makeService()

      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })

      const note = state.inserts[0]!['notes'] as string
      expect(note).toContain('Manual payout confirmation')
      expect(note).toContain(settlerAdmin.id)
      // ISO 8601 timestamp suffix.
      expect(note).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/)
    })
  })

  // ── BIZ-02 cross-path: confirmPayout flips payout_request status ─────────
  describe('BIZ-02 cross-path: payout_request status flip', () => {
    it('when PAYOUT has payoutRequestId, the payout request is flipped to PAID once', async () => {
      const { svc, state } = makeService()
      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })
      const requestUpdates = state.updates.filter((u) => u.table === payoutRequests)
      expect(requestUpdates.map((u) => u.set['status'])).toEqual(['PAID'])
    })

    it('when PAYOUT has no payoutRequestId, only ONE update call is made', async () => {
      const { svc, state } = makeService({ payoutRow: makePayoutRow({ payoutRequestId: null }) })
      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })
      expect(state.updates.map((u) => u.table)).toEqual([transactions])
    })
  })

  // ── Payment method (Phase 4 refactor — AC4 / AC11) ────────────────────────
  // The PAYOUT_CONFIRMED row now carries an explicit method marker. CRYPTO
  // requires a txHash (≥ 10 chars), CASH does not. See
  // task-drop-phase4-refactor-remove-tov.md.
  describe('Payment method (AC4)', () => {
    it('method=CRYPTO without txHash → BadRequestException', async () => {
      const { svc } = makeService()
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CRYPTO' }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_CRYPTO_TX_HASH_TOO_SHORT', statusCode: 400 },
      })
    })

    it('method=CRYPTO with txHash < 10 chars → BadRequestException', async () => {
      const { svc } = makeService()
      await expect(
        svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
          method: 'CRYPTO',
          txHash: '0xshort',
        }),
      ).rejects.toMatchObject({
        response: { code: 'FINANCE_CRYPTO_TX_HASH_TOO_SHORT', statusCode: 400 },
      })
    })

    it('method=CRYPTO with valid txHash → records txHash on PAYOUT_CONFIRMED', async () => {
      const { svc, state } = makeService()
      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
        method: 'CRYPTO',
        txHash: VALID_HASH,
      })
      const confirmed = state.inserts[0]!
      expect(confirmed['txHash']).toBe(VALID_HASH)
      expect(confirmed['senderLabel']).toBe('PAYOUT_METHOD:CRYPTO')
    })

    it('method=CRYPTO also stamps txHash on the PAYOUT update', async () => {
      const { svc, state } = makeService()
      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
        method: 'CRYPTO',
        txHash: VALID_HASH,
      })
      expect(state.updates[0]!.set['txHash']).toBe(VALID_HASH)
    })

    it('method=CASH without txHash → succeeds, txHash null on PAYOUT_CONFIRMED', async () => {
      const { svc, state } = makeService()
      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })
      const confirmed = state.inserts[0]!
      expect(confirmed['txHash']).toBeNull()
      expect(confirmed['senderLabel']).toBe('PAYOUT_METHOD:CASH')
    })

    it('method=CASH does NOT touch txHash on PAYOUT update', async () => {
      const { svc, state } = makeService()
      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, { method: 'CASH' })
      expect(state.updates[0]!.set['txHash']).toBeUndefined()
    })

    it('method=CASH ignores txHash field even if provided', async () => {
      const { svc, state } = makeService()
      await svc.confirmPayout('payout-tx-1', MAKSYM_USER.id, settlerAdmin, {
        method: 'CASH',
        txHash: '0xshouldbeignored',
      })
      const confirmed = state.inserts[0]!
      expect(confirmed['txHash']).toBeNull()
    })
  })
})
