import { randomUUID } from 'node:crypto'
import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
// task-admin-income-unified: `createAdminIncome`'s old `fundingSource:
// 'COMPANY_ACCOUNT'` toggle is replaced by `receiverId` (see AC5 below).
import { COMPANY_ACCOUNT_RECEIVER, createAdminIncomeSchema } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { CompanyAccountService } from './company-account.service'
import type { InvoicesService } from '../invoices/invoices.service'
import type { DocumentsService } from '../documents/documents.service'
import type { EtherscanService } from './etherscan.service'
import { computeCompanyAccountBalanceFromLedger } from './company-account-balance'
import { withIsolatedOffCurrencyRow } from './__test-helpers__/off-currency-fixture'
import { companyAccount, projects, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'
import { computeInHand, type HoldingRates } from './holding'

/**
 * task-salary-company-account — company-account LEDGER + RECONCILIATION (real DB).
 *
 * Asserts against REAL PostgreSQL (crm_qa scratch — NEVER crm_db):
 *   AC3 — paySalary stamps txDate = pay date; company-funded salary is gated by
 *         the company balance (BadRequest when short, debits when paid).
 *   AC4 — EXPENSE COMPANY_ACCOUNT: USDT, gated, debits the company balance;
 *         legacy EXPENSE (no fundingSource) does NOT touch the balance.
 *   AC5 — ADMIN_INCOME COMPANY_ACCOUNT: USDT, CREDITS the company balance AND is
 *         excluded from the admin owner's personal balance (getSummary);
 *         legacy ADMIN_INCOME credits the admin personal balance as before.
 *   AC6 — Reconciliation: the DISPLAY balance (CompanyAccountService.getAccount)
 *         == the GATE balance (computeCompanyAccountBalanceFromLedger) for a data
 *         set exercising ALL 6 ledger terms.
 *
 * No mocks for the balance math — both display and gate read the same ledger.
 * Invoices/Documents/Etherscan collaborators are stubbed (irrelevant here).
 *
 * Run against the scratch DB:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api test -- company-account-ledger.integration
 */

const ADMIN: SessionUser = {
  id: 'ca110000-0000-4000-aa00-000000000001',
  email: 'cal-admin@test.spec',
  displayName: 'CAL Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
}
const SENIOR: SessionUser = {
  ...ADMIN,
  id: 'ca110000-0000-4000-aa00-000000000002',
  email: 'cal-senior@test.spec',
  displayName: 'CAL Senior',
  role: 'SENIOR',
}
const JUNIOR: SessionUser = {
  ...ADMIN,
  id: 'ca110000-0000-4000-aa00-000000000003',
  email: 'cal-junior@test.spec',
  displayName: 'CAL Junior',
  role: 'JUNIOR',
  seniorSharePercent: 0,
}

const ALL = [ADMIN, SENIOR, JUNIOR]
const TEST_USER_IDS = ALL.map((u) => u.id)
const ACCOUNT_ID = 'ca110000-0000-4000-cc00-000000000001'
const PROJECT_ID = 'ca110000-0000-4000-dd00-000000000001'
const WALLET = '0x2222222222222222222222222222222222222222'
const THRESHOLD = 12

const stubInvoices = {
  autoCreateForSalary: () => Promise.reject(new Error('stub')),
} as unknown as InvoicesService
const stubDocuments = {} as unknown as DocumentsService
const stubEtherscan = {} as unknown as EtherscanService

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
          etherscanService: stubEtherscan,
        }),
      inject: [DatabaseService],
    },
    {
      provide: CompanyAccountService,
      useFactory: (db: DatabaseService) => new CompanyAccountService(db, stubEtherscan),
      inject: [DatabaseService],
    },
  ],
})
class LedgerTestModule {}

// task-receipts-backend (review round 1): createExpense/createAdminIncome/
// paySalary now require a mandatory receipt (USDT/COMPANY_ACCOUNT →
// explorer-only). This spec is about the ledger reconciliation, not the
// receipt gate itself (covered by finance.receipts.spec.ts) — a fixed valid
// explorer url keeps every call site deterministic.
const RECEIPT = { receiptExternalUrl: 'https://etherscan.io/tx/0xcompanyledgerspec' }

// SEC-1 (mega-audit wave 2, round 5) — the off-currency guard's own thrown
// message is deliberately count-only (SEC-2: no sums, no ids, no names), so
// a fixture row inserted to trip it carries NO marker anywhere the error
// text reaches. If glimpsed directly (a stray `SELECT * FROM transactions`,
// a DB browser open mid-debug) by another agent or the owner, the
// reasonable read is "we have corrupted money in prod" — not "a test
// forgot to clean up". Stamped on both fixture rows below (the two that
// cannot use `withIsolatedOffCurrencyRow`'s own auto-stamped notes — see
// that helper's docstring for why) so the row explains itself.
const OFF_CURRENCY_FIXTURE_NOTES =
  'TEST FIXTURE (company-account-ledger.integration.spec.ts) — safe to delete, not real ' +
  'company money. Inserted to prove createExpense/paySalary still reject on the C-3/SEC-1 ' +
  "off-currency guard; deleted in the same test's `finally`."

describe.skipIf(!hasDatabaseUrl())(
  'company-account ledger + reconciliation (real DB, no mocks)',
  () => {
    let txSvc: TransactionsService
    let caSvc: CompanyAccountService
    let dbSvc: DatabaseService

    // Wipe every ledger row authored by our personas so the balance is fully
    // deterministic for each test.
    async function clearLedger() {
      const db = dbSvc.db
      await db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.senderId, TEST_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.receiverId, TEST_USER_IDS))
    }

    // Seed a confirmed company deposit so the balance covers `amount`.
    async function seedDeposit(amount: number) {
      await dbSvc.db.insert(transactions).values(
        withPeriodMonth({
          type: 'COMPANY_DEPOSIT',
          status: 'PAID',
          amount: String(amount),
          currency: 'USDT',
          senderId: SENIOR.id,
          createdBy: ADMIN.id,
          txDate: resolveTransactionDate(null),
        }),
      )
    }

    // The ADMIN persona's PERSONAL HOLDING. Manager-role plan PR 9: the summary's partner HOLDING
    // reads legacy months (<= 2026-11) only, so a row booked today is read where the design shows
    // the owner's HOLDING after the cutoff (`computeInHand`). Every row here is USDT/USD (peg).
    const PEG_RATES: HoldingRates = {
      nbu: { getRatesForDays: async () => new Map() },
      live: { usdUah: '41.50', usdtUah: '41.50', eurUah: '44.80', date: '2026-12-01' },
    }
    async function personalHolding(): Promise<number> {
      return (await computeInHand(dbSvc.db, ADMIN.id, PEG_RATES)).usd
    }

    // DISPLAY balance via the public endpoint service (GLOBAL aggregate).
    async function displayBalance(): Promise<number> {
      return (await caSvc.getAccount(ADMIN)).balance
    }

    // GATE balance via the shared helper directly (same fn the service gates on,
    // GLOBAL aggregate). Used for the reconciliation (display == gate) check and
    // for sizing gate-trip amounts.
    async function gateBalance(): Promise<number> {
      return computeCompanyAccountBalanceFromLedger(dbSvc.db)
    }

    // PERSONA-SCOPED company-account contribution: the same 6-term formula but
    // restricted to rows authored by THIS spec's personas. Vitest runs spec FILES
    // in parallel and the company balance is a GLOBAL aggregate, so other files
    // mutating it concurrently would make global `before + delta` deltas racy.
    // Scoping the delta to our own rows makes every balance-delta assertion
    // deterministic regardless of what other specs do to the global balance.
    async function myContribution(): Promise<number> {
      const sumByType = async (type: string, companyFundedOnly: boolean): Promise<number> => {
        const conds = [
          eq(transactions.type, type as never),
          eq(transactions.status, 'PAID' as never),
          inArray(transactions.createdBy, TEST_USER_IDS),
          ...(companyFundedOnly
            ? [eq(transactions.fundingSource, 'COMPANY_ACCOUNT' as never)]
            : []),
        ]
        const rows = await dbSvc.db
          .select({ total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)` })
          .from(transactions)
          .where(and(...conds))
        const total = parseFloat(rows[0]?.total ?? '0')
        return Number.isFinite(total) ? total : 0
      }
      const [deposits, payouts, adminIncome, dividends, salary, expense] = await Promise.all([
        sumByType('COMPANY_DEPOSIT', false),
        sumByType('PAYOUT', true),
        sumByType('ADMIN_INCOME', true),
        sumByType('DIVIDEND_TO_ADMIN', false),
        sumByType('SALARY', true),
        sumByType('EXPENSE', true),
      ])
      return deposits + payouts + adminIncome - dividends - salary - expense
    }

    beforeAll(async () => {
      try {
        const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probe.query('SELECT 1')
        const check = await probe.query(
          `SELECT table_name FROM information_schema.tables WHERE table_name='company_account' LIMIT 1`,
        )
        const col = await probe.query(
          `SELECT column_name FROM information_schema.columns WHERE table_name='transactions' AND column_name='funding_source' LIMIT 1`,
        )
        await probe.end()
        if (check.rowCount === 0 || col.rowCount === 0) {
          throw new Error(
            '[company-account-ledger] FAILED — schema not present (company_account / funding_source)',
          )
        }
      } catch {
        throw new Error('[company-account-ledger] FAILED — no DB reachable at DATABASE_URL')
      }

      const moduleRef = await Test.createTestingModule({ imports: [LedgerTestModule] }).compile()
      await moduleRef.init()
      txSvc = moduleRef.get(TransactionsService)
      caSvc = moduleRef.get(CompanyAccountService)
      dbSvc = moduleRef.get(DatabaseService)

      const db = dbSvc.db
      await clearLedger()
      await db.delete(projects).where(inArray(projects.id, [PROJECT_ID]))
      await db.delete(companyAccount).where(inArray(companyAccount.id, [ACCOUNT_ID]))
      await db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      await db
        .insert(users)
        .values(
          ALL.map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            role: u.role,
            googleId: `test-google-${u.id}`,
          })),
        )
        .onConflictDoNothing()

      // ADMIN-owned project so createAdminIncome (ADMIN caller) is authorized.
      await db
        .insert(projects)
        .values({
          id: PROJECT_ID,
          name: 'CAL Admin Project',
          companyName: 'CAL Client Ltd',
          domain: 'AI',
          rate: 50,
          startDate: new Date('2026-01-01T00:00:00Z'),
          seniorId: ADMIN.id,
        })
        .onConflictDoNothing()

      // Single company_account row at the test wallet.
      const existing = await db.query.companyAccount.findFirst()
      if (existing) {
        await db
          .update(companyAccount)
          .set({ walletAddress: WALLET, confirmationThreshold: THRESHOLD })
          .where(eq(companyAccount.id, existing.id))
      } else {
        await db.insert(companyAccount).values({
          id: ACCOUNT_ID,
          walletAddress: WALLET,
          confirmationThreshold: THRESHOLD,
          updatedBy: ADMIN.id,
        })
      }
    }, 30_000)

    beforeEach(async () => {
      await clearLedger()
    })

    afterAll(async () => {
      try {
        await clearLedger()
        await dbSvc.db.delete(projects).where(inArray(projects.id, [PROJECT_ID]))
        await dbSvc.db.delete(companyAccount).where(inArray(companyAccount.id, [ACCOUNT_ID]))
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } catch {
        // non-fatal
      }
      await _pool?.end()
    }, 15_000)

    // NOTE on balance arithmetic: the company-account balance is a GLOBAL ledger
    // aggregate (it sums ALL company-funded rows in the DB, not just this spec's).
    // The scratch `crm_qa` carries pre-existing company rows, so every assertion is
    // DELTA-based against a freshly-read baseline; insufficient-balance cases ask
    // for `baseline + margin` so the gate is guaranteed to trip regardless of the
    // residual balance. We never assume an    // S2 (company-account removal): no write books the company account any more. Zod refuses
    // COMPANY_ACCOUNT over HTTP; a stale value that reaches the service books the caller
    // personally, never takes the company gate, and leaves the company balance untouched.
    // The ledger math over historical company rows stays proven by AC6 below (direct inserts).

    // Insert a confirmed off-currency company row (C-3/SEC-1): a company gate would refuse on it.
    async function insertOffCurrencyCompanyRow(fixtureId: string) {
      await dbSvc.db.insert(transactions).values(
        withPeriodMonth({
          id: fixtureId,
          type: 'EXPENSE',
          status: 'PAID',
          amount: '250',
          currency: 'UAH',
          senderId: ADMIN.id,
          fundingSource: 'COMPANY_ACCOUNT',
          createdBy: ADMIN.id,
          notes: OFF_CURRENCY_FIXTURE_NOTES,
          txDate: resolveTransactionDate(null),
        }),
      )
    }

    // ── AC4 (S2) — EXPENSE: a stale COMPANY_ACCOUNT books the caller ─────────────
    describe('EXPENSE — stale company funding (AC4, S2)', () => {
      it('books the caller personally: currency kept, no company debit', async () => {
        await seedDeposit(1000)
        const before = await myContribution()
        const tx = await txSvc.createExpense(
          {
            idempotencyKey: randomUUID(),
            amount: 300,
            currency: 'UAH',
            category: 'Office',
            fundingSource: 'COMPANY_ACCOUNT' as never,
            ...RECEIPT,
          },
          ADMIN,
        )
        expect(tx.currency).toBe('UAH')
        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, tx.id),
        })
        expect(row).toMatchObject({ fundingSource: null, senderId: ADMIN.id })
        expect(row!.senderLabel).not.toBe('COMPANY')
        expect(await myContribution()).toBe(before)
      })

      it('an amount above the company balance is not gated', async () => {
        const overBalance = Math.max(await gateBalance(), 0) + 1_000
        const tx = await txSvc.createExpense(
          {
            idempotencyKey: randomUUID(),
            amount: overBalance,
            currency: 'USDT',
            category: 'X',
            fundingSource: 'COMPANY_ACCOUNT' as never,
            ...RECEIPT,
          },
          ADMIN,
        )
        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, tx.id),
        })
        expect(row).toMatchObject({ status: 'PAID', fundingSource: null, senderId: ADMIN.id })
      })

      it('legacy EXPENSE (no fundingSource) does NOT touch the company balance', async () => {
        const before = await myContribution()
        const tx = await txSvc.createExpense(
          {
            idempotencyKey: randomUUID(),
            amount: 500,
            currency: 'USD',
            category: 'Legacy',
            ...RECEIPT,
          },
          ADMIN,
        )
        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, tx.id),
        })
        expect((row as { fundingSource?: string | null }).fundingSource ?? null).toBeNull()
        expect(tx.currency).toBe('USD')
        expect(await myContribution()).toBe(before)
      })

      // SEC-1 (S2): the off-currency guard lived in the company gate; with no gate, an
      // unreliable company balance cannot block (or be debited by) a personal expense.
      it('SEC-1: an off-currency company row no longer blocks createExpense — booked personally', async () => {
        const fixtureId = 'ca110000-0000-4000-ee00-000000000001'
        await insertOffCurrencyCompanyRow(fixtureId)
        try {
          const before = await myContribution()
          const tx = await txSvc.createExpense(
            {
              idempotencyKey: randomUUID(),
              amount: 300,
              currency: 'USDT',
              category: 'Not blocked by the off-currency guard',
              fundingSource: 'COMPANY_ACCOUNT' as never,
              ...RECEIPT,
            },
            ADMIN,
          )
          const row = await dbSvc.db.query.transactions.findFirst({
            where: eq(transactions.id, tx.id),
          })
          expect(row).toMatchObject({ fundingSource: null, senderId: ADMIN.id })
          expect(await myContribution()).toBe(before)
        } finally {
          await dbSvc.db.delete(transactions).where(eq(transactions.id, fixtureId))
        }
      })
    })

    // ── AC5 (S2) — ADMIN_INCOME: the receiver is always a person ─────────────────
    describe('ADMIN_INCOME — no company pool receiver (AC5, S2)', () => {
      it('the company pool receiver is refused by the schema; a named admin is credited personally', async () => {
        const body = {
          idempotencyKey: randomUUID(),
          projectId: PROJECT_ID,
          amount: 700,
          currency: 'USDT',
          ...RECEIPT,
        }
        const parsed = createAdminIncomeSchema.safeParse({
          ...body,
          receiverId: COMPANY_ACCOUNT_RECEIVER,
        })
        expect(parsed.success).toBe(false)
        // The fixture project id is not RFC-4122, so Zod also names projectId; assert the receiver.
        expect(parsed.error?.issues.map((i) => i.path)).toContainEqual(['receiverId'])

        const companyBefore = await myContribution()
        const adminBalBefore = await personalHolding()
        const tx = await txSvc.createAdminIncome({ ...body, receiverId: ADMIN.id }, ADMIN)
        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, tx.id),
        })
        expect(row).toMatchObject({ fundingSource: null, receiverId: ADMIN.id })
        expect(await myContribution()).toBe(companyBefore)
        expect(await personalHolding()).toBe(adminBalBefore + 700)
      })

      it('legacy ADMIN_INCOME credits the admin personal balance (company balance untouched)', async () => {
        const companyBefore = await myContribution()
        const adminBalBefore = await personalHolding()

        await txSvc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: PROJECT_ID,
            amount: 250,
            currency: 'USDT',
            ...RECEIPT,
          },
          ADMIN,
        )

        expect(await myContribution()).toBe(companyBefore) // pool unaffected
        const adminBalAfter = await personalHolding()
        expect(adminBalAfter).toBe(adminBalBefore + 250) // personal credited
      })
    })

    // ── AC3 (S2) — paySalary: pay date, no company gate ──────────────────────────
    describe('paySalary — pay date, stale company funding paid personally (AC3, S2)', () => {
      // A historical PENDING company-funded salary, inserted directly (no writer books one now).
      async function seedPendingCompanySalary(amount: number): Promise<string> {
        const [row] = await dbSvc.db
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'SALARY',
              status: 'PENDING',
              amount: String(amount),
              currency: 'USDT',
              senderId: null,
              senderLabel: 'COMPANY',
              receiverId: JUNIOR.id,
              salaryMonth: '2026-06',
              fundingSource: 'COMPANY_ACCOUNT',
              // Created "yesterday" so we can prove txDate becomes the PAY date.
              txDate: new Date('2026-05-01T00:00:00Z'),
              createdBy: ADMIN.id,
            }),
          )
          .returning()
        return row!.id
      }

      async function expectPaidPersonally(id: string) {
        const row = await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, id) })
        expect(row).toMatchObject({
          status: 'PAID',
          fundingSource: 'ADMIN_PERSONAL',
          senderId: ADMIN.id,
        })
        expect(row!.senderLabel).not.toBe('COMPANY')
        return row!
      }

      it('an amount above the company balance is not gated: paid personally', async () => {
        const overBalance = Math.max(await gateBalance(), 0) + 1_000
        const id = await seedPendingCompanySalary(overBalance)
        await txSvc.paySalary(
          id,
          { fundingSource: 'COMPANY_ACCOUNT' as never, currency: 'USDT', ...RECEIPT },
          ADMIN,
        )
        await expectPaidPersonally(id)
      })

      it('stamps txDate = pay date and books the payer, not the company', async () => {
        await seedDeposit(1000)
        // A PENDING salary is not yet counted by the balance formula, so our scoped
        // contribution at this point reflects only the +1000 deposit.
        const before = await myContribution()
        const startedAt = Date.now() - 1000
        const id = await seedPendingCompanySalary(400)

        const paid = await txSvc.paySalary(
          id,
          { fundingSource: 'COMPANY_ACCOUNT' as never, currency: 'USDT', ...RECEIPT },
          ADMIN,
        )
        expect(paid.status).toBe('PAID')

        const row = await expectPaidPersonally(id)
        const txDate = (row as { txDate: Date | null }).txDate
        expect(txDate).not.toBeNull()
        // txDate is now (pay date), NOT the seeded 2026-05-01 creation date.
        expect(txDate!.getTime()).toBeGreaterThanOrEqual(startedAt)

        // No company debit: the salary was paid personally.
        expect(await myContribution()).toBe(before)
      })

      // SEC-1 (S2): with no company gate, an off-currency company row no longer blocks the pay.
      it('SEC-1: an off-currency company row no longer blocks paySalary — paid personally', async () => {
        const id = await seedPendingCompanySalary(400)
        const fixtureId = 'ca110000-0000-4000-ee00-000000000002'
        await insertOffCurrencyCompanyRow(fixtureId)
        try {
          await txSvc.paySalary(
            id,
            { fundingSource: 'COMPANY_ACCOUNT' as never, currency: 'USDT', ...RECEIPT },
            ADMIN,
          )
          await expectPaidPersonally(id)
        } finally {
          await dbSvc.db.delete(transactions).where(eq(transactions.id, fixtureId))
        }
      })
    })

    // ── AC6 — Reconciliation: display == gate across ALL six terms ─────────────
    describe('reconciliation — display balance == gate balance (AC6)', () => {
      it('display (getAccount) and gate (shared helper) agree with all 6 terms present', async () => {
        // Our own scoped contribution before inserting the six rows.
        const baseline = await myContribution()

        // Build a ledger that exercises EVERY term:
        //   +deposit 1000, +payout(COMPANY) 200, +adminIncome(COMPANY) 300,
        //   −dividend 150, −salary(COMPANY) 250, −expense(COMPANY) 120
        //   → net delta = 1000 + 200 + 300 − 150 − 250 − 120 = 980
        await dbSvc.db.insert(transactions).values([
          withPeriodMonth({
            type: 'COMPANY_DEPOSIT',
            status: 'PAID',
            amount: '1000',
            currency: 'USDT',
            senderId: SENIOR.id,
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          withPeriodMonth({
            type: 'PAYOUT',
            status: 'PAID',
            amount: '200',
            currency: 'USDT',
            senderId: SENIOR.id,
            fundingSource: 'COMPANY_ACCOUNT',
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          withPeriodMonth({
            type: 'ADMIN_INCOME',
            status: 'PAID',
            amount: '300',
            currency: 'USDT',
            receiverId: ADMIN.id,
            fundingSource: 'COMPANY_ACCOUNT',
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          withPeriodMonth({
            type: 'DIVIDEND_TO_ADMIN',
            status: 'PAID',
            amount: '150',
            currency: 'USDT',
            receiverId: ADMIN.id,
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          withPeriodMonth({
            type: 'SALARY',
            status: 'PAID',
            amount: '250',
            currency: 'USDT',
            receiverId: JUNIOR.id,
            salaryMonth: '2026-06',
            fundingSource: 'COMPANY_ACCOUNT',
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          withPeriodMonth({
            type: 'EXPENSE',
            status: 'PAID',
            amount: '120',
            currency: 'USDT',
            senderId: null,
            fundingSource: 'COMPANY_ACCOUNT',
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
        ])

        // RECONCILIATION (the core AC6 claim): the DISPLAY balance and the GATE
        // balance are produced by the SAME shared function, so for identical global
        // state they are byte-for-byte identical. Read gate, display, gate again;
        // display must sit exactly on a gate reading (sandwich tolerates a
        // concurrent insert from a parallel spec without false-failing).
        const g1 = await gateBalance()
        const display = await displayBalance()
        const g2 = await gateBalance()
        expect([g1, g2]).toContain(display)

        // Our scoped contribution moved by EXACTLY +980 (deterministic correctness
        // of all six terms, independent of any concurrent global activity).
        expect(await myContribution()).toBe(baseline + 980)
      })

      it('non-COMPANY_ACCOUNT salary/expense/admin-income do NOT affect the balance', async () => {
        const baseline = await myContribution()
        await dbSvc.db.insert(transactions).values([
          withPeriodMonth({
            type: 'COMPANY_DEPOSIT',
            status: 'PAID',
            amount: '500',
            currency: 'USDT',
            senderId: SENIOR.id,
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          // ADMIN_PERSONAL salary — must NOT debit the company balance.
          withPeriodMonth({
            type: 'SALARY',
            status: 'PAID',
            amount: '999',
            currency: 'USDT',
            receiverId: JUNIOR.id,
            salaryMonth: '2026-06',
            fundingSource: 'ADMIN_PERSONAL',
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          // Legacy expense (NULL funding) — must NOT debit.
          withPeriodMonth({
            type: 'EXPENSE',
            status: 'PAID',
            amount: '888',
            currency: 'USD',
            senderId: ADMIN.id,
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
          // Legacy admin income (NULL funding) — must NOT credit.
          withPeriodMonth({
            type: 'ADMIN_INCOME',
            status: 'PAID',
            amount: '777',
            currency: 'USD',
            receiverId: ADMIN.id,
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
        ])
        // Only the +500 deposit moved OUR scoped contribution; the ADMIN_PERSONAL
        // salary, legacy expense and legacy admin-income are all ignored by the
        // formula (deterministic regardless of concurrent global activity).
        expect(await myContribution()).toBe(baseline + 500)
      })
    })

    // ── SEC-1 (mega-audit wave 2, round 3) — display path survives an ────────
    //    off-currency row, THROUGH THE REAL SERVICE against REAL Postgres ────
    describe('SEC-1: getAccount() degrades instead of 500ing on a real off-currency row (round 3)', () => {
      // Round 4 (isolation): unlike the createExpense/paySalary behavioural
      // tests above, `gateBalance()` here calls
      // `computeCompanyAccountBalanceFromLedger` DIRECTLY — not through a gate
      // — so it never acquires `COMPANY_ACCOUNT_LOCK_KEY` itself. Wrapping this
      // test in `withIsolatedOffCurrencyRow` is therefore safe (no self-deadlock)
      // and protects any OTHER concurrently-running agent's REAL gate call from
      // observing this row.
      it('a genuine off-currency company row does NOT throw through caSvc.getAccount() — the screen stays alive', async () => {
        await seedDeposit(1000) // ensure a non-trivial ledger baseline

        // A company-funded EXPENSE booked in UAH — the write path is SUPPOSED to
        // hardcode USDT (createExpense); this row simulates the ONE future-bug
        // scenario C-3/SEC-1 are about (a write path that forgets to).
        await withIsolatedOffCurrencyRow(
          _pool!,
          dbSvc.db,
          {
            id: 'ca110000-0000-4000-ee00-000000000003',
            txDate: resolveTransactionDate(null),
            type: 'EXPENSE',
            status: 'PAID',
            amount: '250',
            currency: 'UAH',
            senderId: ADMIN.id,
            fundingSource: 'COMPANY_ACCOUNT',
            createdBy: ADMIN.id,
          },
          async () => {
            // The GATE (shared helper, same one createExpense/paySalary/
            // settleByAdmin/createDividend call directly) still throws —
            // unchanged by round 3.
            await expect(gateBalance()).rejects.toThrow()

            // getAccount() — the REAL service method behind GET /api/company-account
            // — does NOT throw. It resolves with a finite, plain-number balance
            // (CompanyAccountDto.balance stays z.number(); no shape change).
            const acc = await caSvc.getAccount(ADMIN)
            expect(typeof acc.balance).toBe('number')
            expect(Number.isFinite(acc.balance)).toBe(true)
            expect(acc.walletAddress).toBeDefined()
          },
        )
      })
    })
  },
)
