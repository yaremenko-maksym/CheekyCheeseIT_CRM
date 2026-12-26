import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { inArray, eq } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import type { EtherscanService } from './etherscan.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import {
  companyAccount,
  payoutRequests,
  pendingObligations,
  projects,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'

/**
 * Audit 2026-06-28 (#5) — REAL-DB integration: a DROP payout must bundle incomes
 * from a SINGLE project.
 *
 * The pay cascade (applyPayoutPaidCascade) reads the FIRST linked income's
 * project as the "primary" and applies THAT project's drop/senior share split to
 * the WHOLE batch. A batch spanning two drop-projects would therefore settle the
 * second project's slice at the first project's percent. createPayoutRequest now
 * rejects (BadRequest, → 400) a DROP batch whose VALIDATED incomes span more than
 * one distinct projectId.
 *
 * Asserts against REAL PostgreSQL (crm_qa scratch — NEVER crm_db):
 *   1. DROP bundling two DROP_INCOME rows from TWO different projects → 400.
 *   2. DROP bundling two DROP_INCOME rows from the SAME project → OK (payout made).
 *
 * Run against the scratch DB:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api test -- payout-single-project.integration
 */

const WALLET = '0xABCD000000000000000000000000000000005501'

const SENIOR: SessionUser = {
  id: 'a5500000-0000-4000-bb00-000000000001',
  email: 'psp-senior@test.spec',
  displayName: 'PSP Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const DROP: SessionUser = {
  ...SENIOR,
  id: 'a5500000-0000-4000-bb00-000000000002',
  email: 'psp-drop@test.spec',
  displayName: 'PSP Drop',
  role: 'DROP',
}
// backlog 144 — recipient ADMIN for the confirmPayout real-DB assertion below.
const ADMIN: SessionUser = {
  ...SENIOR,
  id: 'a5500000-0000-4000-bb00-000000000003',
  email: 'psp-admin@test.spec',
  displayName: 'PSP Admin',
  role: 'ADMIN',
}

const TEST_USERS = [SENIOR, DROP, ADMIN]
const TEST_USER_IDS = TEST_USERS.map((u) => u.id)
const ACCOUNT_ID = 'a5500000-0000-4000-cc00-000000000001'
const PROJECT_A = 'a5500000-0000-4000-dd00-000000000001'
const PROJECT_B = 'a5500000-0000-4000-dd00-000000000002'
const PROJECT_IDS = [PROJECT_A, PROJECT_B]

const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20260628' }),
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
} as never
const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
  autoCreateForIncome: () => Promise.resolve(),
} as never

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
          nbuCurrencyService: fakeNbu as NbuCurrencyService,
          etherscanService: fakeEtherscan as EtherscanService,
        }),
      inject: [DatabaseService],
    },
  ],
})
class PspTestModule {}

describe.skipIf(!hasDatabaseUrl())(
  'createPayoutRequest — #5: DROP payout must be single-project (real DB)',
  () => {
    let svc: TransactionsService
    let dbSvc: DatabaseService
    // S2 (company-account removal, D11): a payout needs exactly one active ADMIN with a USDT
    // wallet; the request now names that wallet.
    let restoreSoleAdmin: (() => Promise<void>) | null = null
    beforeEach(async () => {
      await dbSvc.db.update(users).set({ walletUsdtErc20: WALLET }).where(eq(users.id, ADMIN.id))
      restoreSoleAdmin = await isolateSoleAdmin(dbSvc.db, ADMIN.id)
    })
    afterEach(async () => {
      await restoreSoleAdmin?.()
      restoreSoleAdmin = null
    })

    async function clearLedger() {
      // Since #1696 a confirmed drop payout creates obligations; they block the delete below.
      await dbSvc.db
        .delete(pendingObligations)
        .where(inArray(pendingObligations.creditorUserId, TEST_USER_IDS))
      await dbSvc.db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
      await dbSvc.db.delete(transactions).where(inArray(transactions.receiverId, TEST_USER_IDS))
      await dbSvc.db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, TEST_USER_IDS))
    }

    // Seed a VALIDATED DROP_INCOME for DROP on the given project.
    async function seedValidatedDropIncome(projectId: string, amount: string): Promise<string> {
      await dbSvc.db
        .insert(projects)
        .values({
          id: projectId,
          name: `PSP ${projectId.slice(-4)}`,
          companyName: 'PSP Corp',
          domain: 'fintech',
          startDate: new Date('2025-01-01'),
          seniorId: SENIOR.id,
          dropId: DROP.id,
          currency: 'USDT',
          rate: 1000,
        })
        .onConflictDoNothing()

      const [income] = await dbSvc.db
        .insert(transactions)
        .values(
          withPeriodMonth({
            type: 'DROP_INCOME',
            status: 'VALIDATED',
            amount,
            currency: 'USDT',
            senderId: null,
            senderLabel: 'PSP Corp',
            receiverId: DROP.id,
            recipientId: DROP.id,
            projectId,
            createdBy: DROP.id,
            txDate: resolveTransactionDate(null),
          }),
        )
        .returning()
      return income!.id
    }

    beforeAll(async () => {
      try {
        const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probe.query('SELECT 1')
        const check = await probe.query(
          `SELECT table_name FROM information_schema.tables WHERE table_name='payout_requests' LIMIT 1`,
        )
        await probe.end()
        if (check.rowCount === 0) {
          throw new Error('[payout-single-project] FAILED — payout_requests not found')
        }
      } catch {
        throw new Error('[payout-single-project] FAILED — no DB reachable at DATABASE_URL')
      }

      const moduleRef = await Test.createTestingModule({ imports: [PspTestModule] }).compile()
      await moduleRef.init()
      svc = moduleRef.get(TransactionsService)
      dbSvc = moduleRef.get(DatabaseService)

      const db = dbSvc.db
      await db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
      await clearLedger()
      await db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      await db
        .insert(users)
        .values(
          TEST_USERS.map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            role: u.role,
            seniorSharePercent: u.seniorSharePercent,
            ...(u.role === 'DROP' ? { dropSharePercent: 5 } : {}),
            googleId: `test-google-${u.id}`,
          })),
        )
        .onConflictDoNothing()

      const existing = await db.query.companyAccount.findFirst()
      if (!existing) {
        await db.insert(companyAccount).values({
          id: ACCOUNT_ID,
          walletAddress: WALLET,
          confirmationThreshold: 12,
          updatedBy: SENIOR.id,
        })
      }
    }, 30_000)

    beforeEach(async () => {
      await clearLedger()
    })

    afterAll(async () => {
      try {
        await clearLedger()
        await dbSvc.db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } finally {
        await _pool?.end()
      }
    }, 15_000)

    it('DROP bundling DROP_INCOME from TWO projects → BadRequest (400)', async () => {
      const a = await seedValidatedDropIncome(PROJECT_A, '500')
      const b = await seedValidatedDropIncome(PROJECT_B, '300')
      await expect(svc.createPayoutRequest([a, b], DROP)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FINANCE_PAYOUT_SINGLE_PROJECT_ONLY' }),
      })
      // No payout_request must have been created.
      const pr = await dbSvc.db.query.payoutRequests.findFirst({
        where: (tbl, { eq }) => eq(tbl.seniorId, DROP.id),
      })
      expect(pr).toBeUndefined()
    }, 30_000)

    it('DROP bundling DROP_INCOME from the SAME project → OK (payout created)', async () => {
      const a = await seedValidatedDropIncome(PROJECT_A, '500')
      const b = await seedValidatedDropIncome(PROJECT_A, '300')
      const pr = await svc.createPayoutRequest([a, b], DROP)
      expect(pr).toBeDefined()
      expect(pr.status).toBe('PENDING')
    }, 30_000)

    // ── backlog 144 (real DB) ────────────────────────────────────────────────
    // The placeholder PAYOUT row `createPayoutRequest` inserts must carry
    // `projectId` — checked against REAL Postgres (not a mocked dbtx), and
    // `confirmPayout`'s snapshot of it onto PAYOUT_CONFIRMED is checked in the
    // same round trip. Revert `transactions.service.ts`'s `projectId:
    // primaryProjectId` line and BOTH assertions below go red (the PAYOUT row
    // read back from Postgres has `project_id IS NULL`).
    describe('backlog 144 — PAYOUT/PAYOUT_CONFIRMED rows carry projectId (real DB)', () => {
      it('createPayoutRequest: the placeholder PAYOUT row read back from Postgres has projectId = the income’s project', async () => {
        const a = await seedValidatedDropIncome(PROJECT_A, '500')
        const pr = await svc.createPayoutRequest([a], DROP)

        const payoutRow = await dbSvc.db.query.transactions.findFirst({
          where: (tbl, { eq, and: andOp }) =>
            andOp(eq(tbl.payoutRequestId, pr.id), eq(tbl.type, 'PAYOUT')),
        })
        expect(payoutRow).toBeDefined()
        expect(payoutRow?.projectId).toBe(PROJECT_A)
      }, 30_000)

      it('confirmPayout: PAYOUT_CONFIRMED inherits projectId from the now-fixed PAYOUT row', async () => {
        const a = await seedValidatedDropIncome(PROJECT_A, '500')
        const pr = await svc.createPayoutRequest([a], DROP)
        const payoutRow = await dbSvc.db.query.transactions.findFirst({
          where: (tbl, { eq, and: andOp }) =>
            andOp(eq(tbl.payoutRequestId, pr.id), eq(tbl.type, 'PAYOUT')),
        })
        expect(payoutRow).toBeDefined()

        await svc.confirmPayout(payoutRow!.id, ADMIN.id, ADMIN, { method: 'CASH' })

        const confirmedRow = await dbSvc.db.query.transactions.findFirst({
          where: (tbl, { eq, and: andOp }) =>
            andOp(eq(tbl.payoutRequestId, pr.id), eq(tbl.type, 'PAYOUT_CONFIRMED')),
        })
        expect(confirmedRow).toBeDefined()
        expect(confirmedRow?.projectId).toBe(PROJECT_A)
      }, 30_000)
    })
  },
)
