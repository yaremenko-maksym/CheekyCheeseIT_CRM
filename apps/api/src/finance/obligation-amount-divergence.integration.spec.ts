import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { MAKSYM_ID } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { PendingSettlementService } from './pending-settlement.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { computeCompanyAccountBalanceFromLedger } from './company-account-balance'
import type { EtherscanService } from './etherscan.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import {
  companyAccount,
  pendingObligations,
  projects,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'

/**
 * task-fix-obligation-amount-divergence (backlog 181, L3 in
 * docs/architecture/2026-08-22-paid-transaction-edit-cascade.md).
 *
 * L3, the live defect this closes: `pending_obligations.amount` is a SEPARATE
 * stored copy of the exact same number as the source IOU's `transactions.amount`
 * — bookAdminObligations inserts both with the identical share at booking
 * time. Nothing kept them in sync afterwards. The settle-time money gate reads
 * FROM `obligation.amount` (PendingSettlementService.settleByAdmin) while the
 * company-account ledger debits BY `transactions.amount` once the row flips to
 * PAID (computeCompanyAccountBalanceFromLedger, SENIOR_INCOME/PAYOUT_DROP
 * terms) — so a `adminUpdateTransaction` that touched only the transactions
 * copy let the gate check solvency against a stale sum while the ledger would
 * debit a DIFFERENT one.
 *
 * This is exactly the "checked one side, proved half, looked like the whole"
 * class the project has been burned by before (backlog 170) — so the test
 * below asserts BOTH directions of the symmetric invariant:
 *   1. after the edit, `transactions.amount === pending_obligations.amount`
 *      (the two stored copies agree), and
 *   2. the money gate and the ledger act on that SAME number — proven by an
 *      INSUFFICIENT-funds rejection that only fires if the gate reads the
 *      EDITED amount (not the stale pre-edit one), and by a successful settle
 *      whose ledger debit exactly matches the edited amount.
 *
 * Scope: only the still-`PENDING` obligation (AC3) — a CLOSED obligation's
 * amount is a historical record of a settlement that already happened (L4 in
 * the same doc) and is out of scope here.
 *
 * Proven against the REAL services + REAL DB (crm_qa), NOT mocked
 * (feedback_mocked_e2e_guards — a mocked gate would trivially "pass" without
 * ever exercising the two independent SQL reads this bug lives between).
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api test -- obligation-amount-divergence.integration
 */

const SENIOR: SessionUser = {
  id: 'ce460000-0000-4000-bb00-000000000001',
  email: 'obligation-divergence-senior@test.spec',
  displayName: 'Divergence Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
// MED-4 (security-review round on PR #598): the original spec only exercised
// the SENIOR branch. The DROP branch is strictly more dangerous (MED-1's
// consequence lands on a CLOSED obligation there — L4, unrecoverable) and
// was not covered by any test at all.
const DROP: SessionUser = {
  ...SENIOR,
  id: 'ce460000-0000-4000-bb00-000000000002',
  email: 'obligation-divergence-drop@test.spec',
  displayName: 'Divergence Drop',
  role: 'DROP',
}
const ADMIN_MAKSYM: SessionUser = {
  ...SENIOR,
  id: MAKSYM_ID,
  email: 'obligation-divergence-maksym@test.spec',
  displayName: 'Divergence Maksym',
  role: 'ADMIN',
  seniorSharePercent: 0,
}

const TEST_OWN_USER_IDS = [SENIOR.id, DROP.id]

const ACCOUNT_ID = 'ce460000-0000-4000-cc00-000000000001'
// `projects.senior_id` is NOT NULL (schema) — every project needs a senior.
// PROJECT_ID carries BOTH senior and drop bound (mirrors USDT_DROP_PROJECT in
// usdt-income-obligations.integration.spec.ts) so a SINGLE declare() books
// both a senior IOU and a drop IOU in one call — MED-4's drop-branch tests
// use the drop half of that same declaration, the senior tests the other.
const PROJECT_ID = 'ce460000-0000-4000-dd00-000000000001'
const DEPOSIT_LABEL = 'obligation-divergence-spec-deposit'
const SENIOR_SHARE = 26
const DROP_SHARE = 5
const WALLET = '0xC0FFEE0000000000000000000000000000000def'

const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20260822' }),
}
const fakeEtherscan = {
  verifyDeposit: () =>
    Promise.resolve({
      found: false,
      toMatches: false,
      confirmed: false,
      confirmations: 0,
      amountUsdt: null,
    }),
} as unknown as EtherscanService

const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
  voidAndReissueInvoiceForAmountEdit: () => Promise.resolve('NOT_NEEDED'),
  reissueSalaryInvoiceIfVoided: () => Promise.resolve('NOT_NEEDED'),
  canRepairSalaryInvoice: () => Promise.resolve(false),
} as never
const stubDocuments = {} as never

let _pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        _pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        const db = drizzle(_pool, { schema })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool: _pool, db })
        Object.defineProperty(instance, 'onModuleInit', {
          value: () => Promise.resolve(),
          writable: false,
          enumerable: false,
          configurable: true,
        })
        Object.defineProperty(instance, 'onModuleDestroy', {
          value: () => _pool?.end() ?? Promise.resolve(),
          writable: false,
          enumerable: false,
          configurable: true,
        })
        return instance
      },
    },
  ],
  exports: [DatabaseService],
})
class TestDatabaseModule {}

@Module({
  imports: [TestDatabaseModule],
  providers: [
    {
      provide: TransactionsService,
      useFactory: (db: DatabaseService) =>
        makeTransactionsService({
          db,
          invoicesService: stubInvoices,
          documentsService: stubDocuments,
          nbuCurrencyService: fakeNbu as NbuCurrencyService,
          etherscanService: fakeEtherscan,
        }),
      inject: [DatabaseService],
    },
    {
      provide: PendingSettlementService,
      useFactory: (db: DatabaseService) =>
        new PendingSettlementService(db, stubInvoices as never, fakeNbu as NbuCurrencyService),
      inject: [DatabaseService],
    },
  ],
})
class DivergenceTestModule {}

describe.skipIf(!hasDatabaseUrl())(
  'L3 fix — admin edit of an OPEN obligation keeps both amount copies in sync (real DB)',
  () => {
    let svc: TransactionsService
    let settleSvc: PendingSettlementService
    let dbSvc: DatabaseService

    function declare(amount: number) {
      return svc.declareUsdtProjectIncome(
        {
          projectId: PROJECT_ID,
          amount,
          receiverId: MAKSYM_ID,
          idempotencyKey: randomUUID(),
          receiptExternalUrl: 'https://etherscan.io/address/0xobligationdivergencespec',
        },
        ADMIN_MAKSYM,
      )
    }

    async function gateBalance(): Promise<number> {
      return computeCompanyAccountBalanceFromLedger(dbSvc.db)
    }

    // The senior obligation + its source IOU row (SENIOR_PENDING_PAYOUT),
    // freshly booked by the declare() above — there is exactly one at a time
    // because clearLedger() runs in beforeEach.
    async function seniorObligationAndSource() {
      const obligation = await dbSvc.db.query.pendingObligations.findFirst({
        where: eq(pendingObligations.creditorUserId, SENIOR.id),
      })
      if (!obligation) throw new Error('no senior obligation booked')
      const source = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, obligation.sourceTransactionId),
      })
      if (!source) throw new Error('no source IOU row for the obligation')
      return { obligation, source }
    }

    // MED-4: same shape as seniorObligationAndSource, for the drop creditor.
    async function dropObligationAndSource() {
      const obligation = await dbSvc.db.query.pendingObligations.findFirst({
        where: eq(pendingObligations.creditorUserId, DROP.id),
      })
      if (!obligation) throw new Error('no drop obligation booked')
      const source = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, obligation.sourceTransactionId),
      })
      if (!source) throw new Error('no source IOU row for the obligation')
      return { obligation, source }
    }

    async function clearLedger() {
      await dbSvc.db
        .delete(pendingObligations)
        .where(inArray(pendingObligations.creditorUserId, TEST_OWN_USER_IDS))
      await dbSvc.db.delete(transactions).where(eq(transactions.projectId, PROJECT_ID))
      await dbSvc.db.delete(transactions).where(eq(transactions.senderLabel, DEPOSIT_LABEL))
      await sweepOrphanConsumedTxHashes(dbSvc)
    }

    beforeAll(async () => {
      try {
        const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probe.query('SELECT 1')
        const check = await probe.query(
          `SELECT 1 FROM pg_type WHERE typname='project_payment_type' LIMIT 1`,
        )
        await probe.end()
        if (check.rowCount === 0) {
          throw new Error('[obligation-amount-divergence] FAILED — schema not migrated')
        }
      } catch {
        throw new Error('[obligation-amount-divergence] FAILED — no DB reachable at DATABASE_URL')
      }

      const moduleRef = await Test.createTestingModule({
        imports: [DivergenceTestModule],
      }).compile()
      await moduleRef.init()
      svc = moduleRef.get(TransactionsService)
      settleSvc = moduleRef.get(PendingSettlementService)
      dbSvc = moduleRef.get(DatabaseService)

      const db = dbSvc.db
      await db.delete(projects).where(eq(projects.id, PROJECT_ID))
      await clearLedger()
      await db.delete(users).where(inArray(users.id, TEST_OWN_USER_IDS))
      // ADMIN_MAKSYM uses the canonical MAKSYM_ID — present as seed data on a
      // shared crm_qa, but NOT on a throwaway scratch DB (this spec's own
      // Postgres instance, spun up specifically to dodge the native-Homebrew
      // vs docker-compose port-5432 collision — see live-db-access.md).
      // Insert it ourselves so `createdBy: MAKSYM_ID` FKs resolve either way.
      await db
        .insert(users)
        .values([
          {
            id: SENIOR.id,
            email: SENIOR.email,
            displayName: SENIOR.displayName,
            role: SENIOR.role,
            seniorSharePercent: SENIOR.seniorSharePercent,
            googleId: `test-google-${SENIOR.id}`,
          },
          {
            id: DROP.id,
            email: DROP.email,
            displayName: DROP.displayName,
            role: DROP.role,
            dropSharePercent: DROP_SHARE,
            googleId: `test-google-${DROP.id}`,
          },
          {
            id: ADMIN_MAKSYM.id,
            email: ADMIN_MAKSYM.email,
            displayName: ADMIN_MAKSYM.displayName,
            role: ADMIN_MAKSYM.role,
            seniorSharePercent: ADMIN_MAKSYM.seniorSharePercent,
            googleId: `test-google-${ADMIN_MAKSYM.id}`,
          },
        ])
        .onConflictDoNothing()
      await db
        .insert(projects)
        .values({
          id: PROJECT_ID,
          name: 'Obligation Divergence Project',
          companyName: 'Divergence Co',
          domain: 'fintech',
          startDate: new Date('2025-01-01'),
          seniorId: SENIOR.id,
          // MED-4: bound alongside the senior (schema requires seniorId
          // NOT NULL — there is no "drop-only" project shape) so a single
          // declare() books BOTH a senior IOU and a drop IOU, letting the
          // drop-branch tests below exercise the drop half in isolation.
          dropId: DROP.id,
          currency: 'USDT',
          rate: 1000,
          paymentType: 'USDT',
        })
        .onConflictDoNothing()

      const existing = await db.query.companyAccount.findFirst()
      if (!existing) {
        await db.insert(companyAccount).values({ id: ACCOUNT_ID, walletAddress: WALLET })
      } else {
        await db.update(companyAccount).set({ walletAddress: WALLET })
      }
    })

    beforeEach(async () => {
      await clearLedger()
      // Fund the pool generously so the POSITIVE-path settle always clears —
      // the negative-path test deliberately edits the amount to exceed the
      // CURRENT balance instead of relying on this seed being "small".
      await dbSvc.db.insert(transactions).values(
        withPeriodMonth({
          type: 'COMPANY_DEPOSIT',
          status: 'PAID',
          amount: '100000',
          currency: 'USDT',
          senderLabel: DEPOSIT_LABEL,
          createdBy: MAKSYM_ID,
          txDate: resolveTransactionDate(null),
        }),
      )
    })

    // S2 (L-B, design note D11): booking and a default-payer settle resolve the sole active ADMIN.
    let restoreSoleAdmin: (() => Promise<void>) | undefined
    beforeEach(async () => {
      restoreSoleAdmin = await isolateSoleAdmin(dbSvc.db, MAKSYM_ID)
    })
    afterEach(async () => {
      await restoreSoleAdmin?.()
      restoreSoleAdmin = undefined
    })

    afterAll(async () => {
      if (dbSvc) {
        await clearLedger()
        await dbSvc.db.delete(projects).where(eq(projects.id, PROJECT_ID))
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_OWN_USER_IDS))
      }
      if (_pool) await _pool.end()
    })

    // ── AC1 sanity — the booked pair starts out equal (both copies, same value) ──
    it('booking writes the SAME share into both copies (transactions.amount === pending_obligations.amount)', async () => {
      await declare(1000)
      const { obligation, source } = await seniorObligationAndSource()
      expect(source.type).toBe('SENIOR_PENDING_PAYOUT')
      expect(source.status).toBe('PENDING_PAYMENT')
      expect(source.payoutRequestId).toBeNull()
      expect(parseFloat(source.amount)).toBeCloseTo((1000 * SENIOR_SHARE) / 100, 6)
      expect(source.amount).toBe(obligation.amount)
    })

    // ── AC2 — the fix: an admin edit of the OPEN IOU keeps both copies equal ────
    it('adminUpdateTransaction on the open IOU updates BOTH copies atomically — direction 1: equality', async () => {
      await declare(1000)
      const { source: before } = await seniorObligationAndSource()
      // None of the three edit guards hold this row today (AC1 of the task):
      // not a PAYOUT-family type, no payoutRequestId, and status is
      // PENDING_PAYMENT (not PAID) so BIZ-18 never fires.
      await svc.adminUpdateTransaction(before.id, { amount: 777 }, ADMIN_MAKSYM)

      const { obligation: obligationAfter, source: sourceAfter } = await seniorObligationAndSource()
      expect(sourceAfter.amount).toBe('777.000000')
      // Direction 1 of the symmetric invariant: BOTH stored copies agree —
      // not just "the one this reviewer happened to check".
      expect(obligationAfter.amount).toBe(sourceAfter.amount)
      expect(obligationAfter.status).toBe('PENDING')
    })

    // ── AC5, direction 2 (S2) — the settle pays the EXACT edited amount, not
    // the original pre-edit share, from the sole ADMIN's own pocket. The
    // company-account money gate is gone, so the pool is never debited.
    it('direction 2 (consistency, S2): the settle pays the EDITED amount ADMIN_PERSONAL as the sole ADMIN; the company ledger is untouched', async () => {
      const base = await gateBalance()
      const income = await declare(1000) // IOU/obligation booked at 260.
      // S2 (D8): the gross lands on the sole ADMIN personally, outside the pool.
      expect(
        await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, income.id) }),
      ).toMatchObject({ type: 'ADMIN_INCOME', receiverId: MAKSYM_ID, fundingSource: null })
      const { source: before } = await seniorObligationAndSource()
      expect(parseFloat(before.amount)).toBeCloseTo(260, 6)

      // Edit up to 555 — still well inside the 100000 deposit seeded above.
      await svc.adminUpdateTransaction(before.id, { amount: 555 }, ADMIN_MAKSYM)
      const { obligation } = await seniorObligationAndSource()
      expect(obligation.amount).toBe('555.000000')

      const beforeSettle = await gateBalance()
      const res = await settleSvc.settleByAdmin(obligation.id, ADMIN_MAKSYM, {
        fundingSource: 'COMPANY_ACCOUNT',
        receiptExternalUrl: 'https://etherscan.io/address/0xobligationdivergencespec',
      })
      expect(res.created).toHaveLength(1)
      expect(res.created[0]!.type).toBe('SENIOR_INCOME')

      // The flipped row keeps whatever adminUpdateTransaction last wrote (555),
      // never the original 260; the company ledger does not move.
      const afterSettle = await gateBalance()
      expect(afterSettle).toBeCloseTo(beforeSettle, 6)
      // S2 (D8): the declare credits the sole ADMIN personally, so the pool never moved.
      expect(afterSettle).toBeCloseTo(base, 6)

      const flipped = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, obligation.sourceTransactionId),
      })
      expect(flipped).toMatchObject({
        amount: '555.000000',
        fundingSource: 'ADMIN_PERSONAL',
        senderId: MAKSYM_ID,
      })
    })

    // ── AC3 — a CLOSED obligation is untouched by this fix (out of scope). ──────
    it('AC3: a settled (PAID) obligation is left alone — amountChanged sync is scoped to status=PENDING', async () => {
      await declare(1000)
      const { obligation } = await seniorObligationAndSource()
      await settleSvc.settleByAdmin(obligation.id, ADMIN_MAKSYM, {
        fundingSource: 'COMPANY_ACCOUNT',
        receiptExternalUrl: 'https://etherscan.io/address/0xobligationdivergencespec',
      })
      const closed = await dbSvc.db.query.pendingObligations.findFirst({
        where: eq(pendingObligations.id, obligation.id),
      })
      expect(closed!.status).toBe('PAID')
      const closedAmountBefore = closed!.amount

      // The flipped row is now SENIOR_INCOME / PAID — BIZ-18 blocks money-field
      // edits on it outright (this task does not touch that guard).
      await expect(
        svc.adminUpdateTransaction(closed!.sourceTransactionId, { amount: 42 }, ADMIN_MAKSYM),
      ).rejects.toThrow()

      const stillClosed = await dbSvc.db.query.pendingObligations.findFirst({
        where: eq(pendingObligations.id, obligation.id),
      })
      expect(stillClosed!.amount).toBe(closedAmountBefore)
      expect(stillClosed!.status).toBe('PAID')
    })

    // ── MED-4 (security-review round on PR #598): the DROP branch, real DB ────
    // Everything above exercised only the SENIOR path. The DROP branch is
    // strictly more dangerous (see MED-1 below): `settleByAdmin` OVERWRITES
    // the flipped row's `amount` with a value derived from the pre-transaction
    // snapshot, instead of leaving it untouched the way the senior flip does.
    it('MED-4 (S2): edit-then-settle on a DROP obligation — both copies sync, the settle pays the EDITED amount ADMIN_PERSONAL; company ledger untouched', async () => {
      const base = await gateBalance()
      const income = await declare(1000) // drop IOU/obligation booked at 5% = 50.
      // S2 (D8): the gross lands on the sole ADMIN personally, outside the pool.
      expect(
        await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, income.id) }),
      ).toMatchObject({ type: 'ADMIN_INCOME', receiverId: MAKSYM_ID, fundingSource: null })
      const { source: before } = await dropObligationAndSource()
      expect(before.type).toBe('DROP_PENDING_PAYOUT')
      expect(parseFloat(before.amount)).toBeCloseTo(50, 6)

      await svc.adminUpdateTransaction(before.id, { amount: 321 }, ADMIN_MAKSYM)
      const { obligation, source: afterEdit } = await dropObligationAndSource()
      // Direction 1 (AC5): both copies agree after the edit, on the drop side too.
      expect(obligation.amount).toBe('321.000000')
      expect(afterEdit.amount).toBe('321.000000')

      const beforeSettle = await gateBalance()
      const res = await settleSvc.settleByAdmin(obligation.id, ADMIN_MAKSYM, {
        fundingSource: 'COMPANY_ACCOUNT',
        receiptExternalUrl: 'https://etherscan.io/address/0xobligationdivergencedropspec',
      })
      expect(res.created[0]!.type).toBe('PAYOUT_DROP')
      // Direction 2 (AC5, S2): the flipped row carries EXACTLY the edited amount —
      // not the original 50 — paid by the sole ADMIN; the company ledger does not move.
      const afterSettle = await gateBalance()
      expect(afterSettle).toBeCloseTo(beforeSettle, 6)
      // S2 (D8): the declare credits the sole ADMIN personally, so the pool never moved.
      expect(afterSettle).toBeCloseTo(base, 6)

      const flipped = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, obligation.sourceTransactionId),
      })
      expect(flipped).toMatchObject({
        type: 'PAYOUT_DROP',
        amount: '321.000000',
        fundingSource: 'ADMIN_PERSONAL',
        senderId: MAKSYM_ID,
      })
    })

    // ── MED-1 (security-review round on PR #598, TOCTOU race — real DB) ───────
    //
    // `settleByAdmin` reads the obligation via `loadObligation` OUTSIDE its
    // own DB transaction, then re-checks only `status` (not `amount`) in the
    // conditional claim inside it. Before this task, `pending_obligations
    // .amount` had no write path once booked, so that snapshot could never go
    // stale — this task's own fix (adminUpdateTransaction syncing it) opened
    // exactly that window. The DROP branch is the worse half: the currency-
    // conversion block computes `paidAmount` from the STALE snapshot and
    // writes it verbatim onto the row as it flips PAID — a CLOSED obligation
    // (L4), unrecoverable after the fact.
    //
    // Reproducing genuine cross-connection interleaving in a deterministic
    // test is not practical (Node's event loop offers no real concurrency
    // primitive to pin the exact window) — so, mirroring the EXISTING pattern
    // in this codebase for the sibling TOCTOU race (pending-settlement.spec.ts
    // `'conditional UPDATE matching zero rows aborts the settle with no money
    // write'`, which overrides `query.pendingObligations.findFirst` for one
    // call), this override targets `loadObligation` itself for one call — the
    // single call site the race lives at. Everything downstream (the
    // transaction, the conditional claim, the flip, the ledger, the ROLLBACK
    // semantics) is genuine Postgres, not mocked.
    it('MED-1 (real DB, DROP branch): amount changed between the read and the claim → refused, real ROLLBACK, no stale write survives', async () => {
      await declare(1000)
      const { obligation, source } = await dropObligationAndSource()
      expect(parseFloat(obligation.amount)).toBeCloseTo(50, 6)

      // The edit ACTUALLY commits — this is what the in-transaction claim
      // will see (and what the ledger would debit, absent the fix).
      await svc.adminUpdateTransaction(source.id, { amount: 999 }, ADMIN_MAKSYM)

      const svcAsPrivate = settleSvc as unknown as {
        loadObligation: (id: string) => Promise<typeof obligation>
      }
      const originalLoadObligation = svcAsPrivate.loadObligation
      // settleByAdmin's OWN pre-transaction read returns a STALE snapshot —
      // as if it had run BEFORE the edit above, even though (for the test's
      // determinism) it is invoked after. This isolates exactly the one read
      // the fix guards, without needing real concurrency.
      svcAsPrivate.loadObligation = async () => ({ ...obligation, amount: '1' })

      const baseBalance = await gateBalance()
      try {
        await expect(
          settleSvc.settleByAdmin(obligation.id, ADMIN_MAKSYM, {
            fundingSource: 'COMPANY_ACCOUNT',
            receiptExternalUrl: 'https://etherscan.io/address/0xobligationdivergencedropspec',
          }),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'FINANCE_OBLIGATION_AMOUNT_CHANGED',
            statusCode: 400,
          }),
        })
      } finally {
        svcAsPrivate.loadObligation = originalLoadObligation
      }

      // Real Postgres ROLLBACK: the conditional claim that ran INSIDE the
      // transaction before the throw is undone together with it — the
      // obligation is STILL PENDING (not left half-closed), the source IOU is
      // STILL PENDING_PAYMENT (never flipped, never overwritten with the
      // stale-derived paidAmount), and the ledger balance is unchanged.
      const stillOpen = await dbSvc.db.query.pendingObligations.findFirst({
        where: eq(pendingObligations.id, obligation.id),
      })
      expect(stillOpen!.status).toBe('PENDING')
      expect(stillOpen!.amount).toBe('999.000000') // the REAL edit, untouched.
      const untouchedSource = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, source.id),
      })
      expect(untouchedSource!.status).toBe('PENDING_PAYMENT')
      expect(untouchedSource!.type).toBe('DROP_PENDING_PAYOUT')
      expect(untouchedSource!.amount).toBe('999.000000')
      expect(await gateBalance()).toBeCloseTo(baseBalance, 6)
    })

    // The settle checks its date against the source's date before its transaction, then overwrites
    // that date. Here a real admin edit commits in between, right before the transaction opens.
    describe('the source date moves while the settle runs', () => {
      const daysAgo = (n: number) =>
        new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)
      const settle = (obligationId: string, txDate?: string) =>
        settleSvc.settleByAdmin(obligationId, ADMIN_MAKSYM, {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: MAKSYM_ID,
          receiptExternalUrl: 'https://etherscan.io/address/0xsourcedatemovedspec',
          ...(txDate ? { txDate } : {}),
        })
      const moveTo = (id: string, day: string) =>
        svc.adminUpdateTransaction(id, { txDate: day }, ADMIN_MAKSYM)
      const dayOf = async (id: string) => {
        const row = await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, id) })
        return { status: row!.status, day: row!.txDate!.toISOString().slice(0, 10) }
      }
      const withEditBeforeTheTransaction = (id: string, day: string) => {
        const open = dbSvc.db.transaction.bind(dbSvc.db)
        return vi.spyOn(dbSvc.db, 'transaction').mockImplementationOnce(async (body) => {
          await moveTo(id, day)
          return open(body)
        })
      }

      it('a chosen date is refused, the edit and the open obligation stay', async () => {
        await declare(1000)
        const { obligation, source } = await seniorObligationAndSource()
        await moveTo(source.id, daysAgo(5))
        const spy = withEditBeforeTheTransaction(source.id, daysAgo(1))
        try {
          await expect(settle(obligation.id, daysAgo(3))).rejects.toMatchObject({
            response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', statusCode: 400 },
          })
          expect(spy).toHaveBeenCalled()
        } finally {
          spy.mockRestore()
        }
        expect(await dayOf(source.id)).toEqual({ status: 'PENDING_PAYMENT', day: daysAgo(1) })
        expect((await seniorObligationAndSource()).obligation.status).toBe('PENDING')
      })

      it('without a chosen date the settle goes through and keeps the edited date', async () => {
        await declare(1000)
        const { obligation, source } = await seniorObligationAndSource()
        const spy = withEditBeforeTheTransaction(source.id, daysAgo(1))
        try {
          await settle(obligation.id)
        } finally {
          spy.mockRestore()
        }
        expect(await dayOf(source.id)).toEqual({ status: 'PAID', day: daysAgo(1) })
      })

      it('no edit in between: a chosen date is written', async () => {
        await declare(1000)
        const { obligation, source } = await seniorObligationAndSource()
        await moveTo(source.id, daysAgo(5))
        await settle(obligation.id, daysAgo(3))
        expect(await dayOf(source.id)).toEqual({ status: 'PAID', day: daysAgo(3) })
      })
    })
  },
)
