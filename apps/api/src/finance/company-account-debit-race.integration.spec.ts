import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { TransactionsService } from './transactions.service'
import type { InvoicesService } from '../invoices/invoices.service'
import { computeCompanyAccountBalanceFromLedger } from './company-account-balance'
import { transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'

/**
 * MED-1 (TOCTOU) — company-account debits must be SERIALIZED.
 *
 * The company USDT balance is a GLOBAL ledger aggregate (SUM over many rows),
 * not a stored column. Before this fix the three debit paths read the balance,
 * checked `balance >= amount`, then wrote — all OUTSIDE a lock. Two concurrent
 * debits could both read the same balance, both pass the gate, and both write →
 * the account goes NEGATIVE.
 *
 * The fix wraps "gate-read + debit-write" in a DB transaction guarded by a
 * `pg_advisory_xact_lock(COMPANY_ACCOUNT_LOCK_KEY)`. The second concurrent debit
 * blocks on the lock, then re-reads the already-reduced balance and correctly
 * fails. This spec proves it against REAL PostgreSQL with genuine concurrency
 * (Promise.all over two pooled connections).
 *
 * S2 (company-account removal): paySalary no longer debits the company account,
 * so the salary cases now pin that stale company pays book personally, ungated.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api test -- company-account-debit-race.integration
 */

const ADMIN: SessionUser = {
  id: 'fa330000-0000-4000-aa00-000000000001',
  email: 'race-admin@test.spec',
  displayName: 'Race Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
}
const JUNIOR_A: SessionUser = {
  ...ADMIN,
  id: 'fa330000-0000-4000-aa00-000000000002',
  email: 'race-junior-a@test.spec',
  displayName: 'Race Junior A',
  role: 'JUNIOR',
  seniorSharePercent: 0,
}
const JUNIOR_B: SessionUser = {
  ...ADMIN,
  id: 'fa330000-0000-4000-aa00-000000000003',
  email: 'race-junior-b@test.spec',
  displayName: 'Race Junior B',
  role: 'JUNIOR',
  seniorSharePercent: 0,
}

const ALL = [ADMIN, JUNIOR_A, JUNIOR_B]
const TEST_USER_IDS = ALL.map((u) => u.id)
// Namespaced deposit row so this spec's company-account contribution is
// deterministic regardless of the residual crm_qa balance from other specs.
const DEPOSIT_ID = 'fa330000-0000-4000-cc00-000000000001'

let _pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        // A small pool (>1 connection) so the two concurrent paySalary
        // transactions genuinely run on SEPARATE connections — the only way the
        // advisory lock can actually serialize them.
        _pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 5 })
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
          // safeAutoCreateInvoice swallows errors, so a noop stub is enough; we
          // only assert balance/serialization behaviour here.
          invoicesService: {
            autoCreateForSalary: () => Promise.resolve(),
          } as unknown as InvoicesService,
        }),
      inject: [DatabaseService],
    },
  ],
})
class RaceTestModule {}

describe.skipIf(!hasDatabaseUrl())(
  'salary pay races — S2 personal booking, one winner per salary (MED-1, real DB)',
  () => {
    let svc: TransactionsService
    let dbSvc: DatabaseService

    async function cleanup() {
      const db = dbSvc.db
      await db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.id, [DEPOSIT_ID]))
    }

    async function liveBalance(): Promise<number> {
      return computeCompanyAccountBalanceFromLedger(dbSvc.db)
    }

    // Scoped contribution = THIS spec's company-account ledger delta, restricted to
    // rows authored by this spec's personas: + its COMPANY_DEPOSIT, − its PAID
    // company SALARY. The absolute global balance is a shared aggregate that PARALLEL
    // spec files (e.g. salary-funding-source) mutate concurrently — paying their own
    // company salaries between our two reads — so asserting the GLOBAL `before-amount`
    // is flaky. Asserting OUR contribution delta is deterministic under concurrency.
    async function myContribution(): Promise<number> {
      const sumByType = async (type: string, companyOnly: boolean): Promise<number> => {
        const conds = [
          eq(transactions.type, type as never),
          eq(transactions.status, 'PAID' as never),
          inArray(transactions.createdBy, TEST_USER_IDS),
          ...(companyOnly ? [eq(transactions.fundingSource, 'COMPANY_ACCOUNT' as never)] : []),
        ]
        const rows = await dbSvc.db
          .select({ total: sql<string>`COALESCE(SUM(${transactions.amount}), 0)` })
          .from(transactions)
          .where(and(...conds))
        const total = parseFloat(rows[0]?.total ?? '0')
        return Number.isFinite(total) ? total : 0
      }
      const [deposits, salary] = await Promise.all([
        sumByType('COMPANY_DEPOSIT', false),
        sumByType('SALARY', true),
      ])
      return deposits - salary
    }

    // Seed a confirmed company deposit. Returned so callers can size amounts
    // relative to the GLOBAL aggregate (residual crm_qa balance may be non-zero).
    async function seedDeposit(amount: number) {
      await dbSvc.db.insert(transactions).values(
        withPeriodMonth({
          id: DEPOSIT_ID,
          type: 'COMPANY_DEPOSIT',
          status: 'PAID',
          amount: String(amount),
          currency: 'USDT',
          senderId: ADMIN.id,
          createdBy: ADMIN.id,
          txDate: resolveTransactionDate(null),
        }),
      )
    }

    // Create a PENDING company-funded salary directly (bypasses the create gate)
    // so paySalary's PENDING→PAID debit can be raced. Returns the row id.
    async function seedPendingSalary(receiverId: string, amount: number): Promise<string> {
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
            receiverId,
            salaryMonth: '2026-06',
            fundingSource: 'COMPANY_ACCOUNT',
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
        )
        .returning()
      return row!.id
    }

    beforeAll(async () => {
      try {
        const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probe.query('SELECT 1')
        const check = await probe.query(
          `SELECT column_name FROM information_schema.columns WHERE table_name='transactions' AND column_name='funding_source' LIMIT 1`,
        )
        await probe.end()
        if (check.rowCount === 0) {
          throw new Error('[company-account-debit-race] FAILED — funding_source column not found')
        }
      } catch {
        throw new Error('[company-account-debit-race] FAILED — no DB reachable at DATABASE_URL')
      }

      const moduleRef = await Test.createTestingModule({ imports: [RaceTestModule] }).compile()
      await moduleRef.init()
      svc = moduleRef.get(TransactionsService)
      dbSvc = moduleRef.get(DatabaseService)

      const db = dbSvc.db
      await cleanup()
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
    }, 30_000)

    afterAll(async () => {
      try {
        await cleanup()
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } catch {
        // non-fatal
      }
      await _pool?.end()
    }, 15_000)

    beforeEach(async () => {
      await cleanup()
    })

    // S2 (company-account removal): the company gate and debit are gone from the pay
    // path. A stale COMPANY_ACCOUNT value books the paying admin personally, so two
    // concurrent pays above the company balance BOTH clear and the company balance
    // is never debited.
    async function expectPaidPersonally(id: string) {
      const row = await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, id) })
      expect(row).toMatchObject({
        status: 'PAID',
        fundingSource: 'ADMIN_PERSONAL',
        senderId: ADMIN.id,
      })
      expect(row!.senderLabel).not.toBe('COMPANY')
    }

    const STALE_COMPANY_PAY = {
      fundingSource: 'COMPANY_ACCOUNT' as never,
      currency: 'USDT',
      // task-receipts-backend (review round 1): mandatory explorer receipt.
      receiptExternalUrl: 'https://etherscan.io/address/0xcompanydebitracespec',
    }

    it('two concurrent stale company pays above the balance both book personally, no company debit', async () => {
      await seedDeposit(1_000_000)
      const before = await liveBalance()
      expect(before).toBeGreaterThan(0)
      // Each salary is 0.6x the balance: the old gate let only one through.
      const amount = Math.round(before * 0.6)
      const myBefore = await myContribution()

      const salaryA = await seedPendingSalary(JUNIOR_A.id, amount)
      const salaryB = await seedPendingSalary(JUNIOR_B.id, amount)

      const results = await Promise.allSettled([
        svc.paySalary(salaryA, STALE_COMPANY_PAY, ADMIN),
        svc.paySalary(salaryB, STALE_COMPANY_PAY, ADMIN),
      ])

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
      await expectPaidPersonally(salaryA)
      await expectPaidPersonally(salaryB)
      // No company debit: our scoped company contribution is unchanged.
      expect(await myContribution()).toBe(myBefore)
    }, 30_000)

    it('a stale company pay above the whole balance is not gated and leaves the balance untouched', async () => {
      await seedDeposit(1_000_000)
      const before = await liveBalance()
      const myBefore = await myContribution()
      const salary = await seedPendingSalary(JUNIOR_A.id, Math.max(before, 0) + 1_000)

      await svc.paySalary(salary, STALE_COMPANY_PAY, ADMIN)

      await expectPaidPersonally(salary)
      expect(await myContribution()).toBe(myBefore)
    }, 30_000)

    // The lock must NOT block a row that is no longer PENDING — a double-pay of the
    // SAME salary is rejected by the in-lock status re-check (not a balance error).
    it('double-paying the same salary → second call rejected as not PENDING', async () => {
      await seedDeposit(1_000_000) // plenty — isolate the status guard from balance
      const salary = await seedPendingSalary(JUNIOR_A.id, 100)

      const [first, second] = await Promise.allSettled([
        svc.paySalary(
          salary,
          {
            fundingSource: 'COMPANY_ACCOUNT',
            currency: 'USDT',
            // task-receipts-backend (review round 1): mandatory explorer receipt.
            receiptExternalUrl: 'https://etherscan.io/address/0xcompanydebitracespec',
          },
          ADMIN,
        ),
        svc.paySalary(
          salary,
          {
            fundingSource: 'COMPANY_ACCOUNT',
            currency: 'USDT',
            // task-receipts-backend (review round 1): mandatory explorer receipt.
            receiptExternalUrl: 'https://etherscan.io/address/0xcompanydebitracespec',
          },
          ADMIN,
        ),
      ])

      const fulfilled = [first, second].filter((r) => r.status === 'fulfilled')
      const rejected = [first, second].filter((r) => r.status === 'rejected')
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect((rejected[0] as PromiseRejectedResult).reason.response.code).toBe(
        'FINANCE_TRANSACTION_NOT_PENDING',
      )

      const row = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, salary),
      })
      expect((row as { status?: string }).status).toBe('PAID')
    }, 30_000)

    it('COMPANY_ACCOUNT racing ADMIN_PERSONAL on the same salary → exactly one payment wins', async () => {
      await seedDeposit(1_000_000)
      const salary = await seedPendingSalary(JUNIOR_A.id, 100)

      // Hold the salary row so both service calls can observe the same PENDING
      // snapshot and queue their writes. Start the personal path first: once
      // the lock is released it flips the row, and the company-path UPDATE
      // must re-check status=PENDING rather than overwrite that completed pay.
      const blocker = await _pool!.connect()
      await blocker.query('BEGIN')
      await blocker.query('SELECT id FROM transactions WHERE id = $1 FOR UPDATE', [salary])

      const personal = svc.paySalary(
        salary,
        {
          fundingSource: 'ADMIN_PERSONAL',
          payerAdminId: ADMIN.id,
          currency: 'USDT',
          receiptExternalUrl: 'https://etherscan.io/address/0xmixedsourcepersonal',
        },
        ADMIN,
      )

      // Give the personal UPDATE a chance to enter the row-lock queue first,
      // then start the company path behind it.
      await new Promise((resolve) => setTimeout(resolve, 25))
      const company = svc.paySalary(
        salary,
        {
          fundingSource: 'COMPANY_ACCOUNT',
          currency: 'USDT',
          receiptExternalUrl: 'https://etherscan.io/address/0xmixedsourcecompany',
        },
        ADMIN,
      )
      await new Promise((resolve) => setTimeout(resolve, 25))
      await blocker.query('COMMIT')
      blocker.release()

      const results = await Promise.allSettled([personal, company])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.filter((r) => r.status === 'rejected')
      expect(rejected).toHaveLength(1)
      expect((rejected[0] as PromiseRejectedResult).reason.response.code).toBe(
        'FINANCE_TRANSACTION_NOT_PENDING',
      )

      const paid = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, salary),
      })
      expect(paid?.status).toBe('PAID')
    }, 30_000)
  },
)
