import { randomUUID } from 'node:crypto'
import { ForbiddenException, Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { readFileSync } from 'fs'
import { join } from 'path'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
// S2 (company-account removal): the app no longer writes company-funded admin
// income or deposits, so the historical rows the read / receipt-edit / release
// paths still serve are seeded directly (`seedHistoricalCompanyIncome`,
// `seedHistoricalDeposit`).
import { COMPANY_ACCOUNT_LABEL, extractOnChainTxHash } from '@crm/shared'
import { consumeTxHash } from './onchain-tx'

import { DatabaseService } from '../database/database.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { withDerivedMinorUnits, type ScriptedVerification } from './__test-helpers__/etherscan-fake'
import type { DepositVerification, EtherscanService } from './etherscan.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import { computeCompanyAccountBalanceFromLedger } from './company-account-balance'
import {
  consumedTxHashes,
  payoutRequests,
  projects,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { adminPayoutCredit } from './__test-helpers__/admin-payout-credit'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'

/**
 * task-onchain-payment-integrity (HOLE 2) — CROSS-PATH double-spend, real DB.
 *
 * THE BUG THIS PINS: one on-chain transfer could credit the company account
 * TWICE, because the money paths guarded hash re-use in DIFFERENT tables and
 * were blind to each other (`payout_requests` vs `transactions`). The fix is
 * the shared `consumed_tx_hashes` registry, claimed INSIDE the crediting
 * transaction.
 *
 * S2 (company-account removal): the deposit endpoint is gone, so the deposit
 * side is now a HISTORICAL row — a PAID `COMPANY_DEPOSIT` and its claim, seeded
 * the way the removed path wrote them (`seedHistoricalDeposit`). Those claims
 * must keep blocking every live path, and the payout path still races itself.
 *
 * Everything here is REAL except the chain: the DB, the service, the unique
 * index and the balance derivation. The race test uses genuine concurrency
 * against Postgres — it is the only way to prove the DB (not a check-then-act
 * read) is what decides the winner.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api exec vitest run onchain-tx-cross-path.integration.spec
 */

const WALLET = '0xC0FFEE0000000000000000000000000000000abc'
const THRESHOLD = 12
/** Exchange hot wallet — sender is recorded, never enforced. */
const EXCHANGE_WALLET = '0x3333333333333333333333333333333333333333'

const SENIOR: SessionUser = {
  id: 'cf110000-0000-4000-aa00-000000000001',
  email: 'xpath-senior@test.spec',
  displayName: 'XPath Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const SENIOR2: SessionUser = {
  ...SENIOR,
  id: 'cf110000-0000-4000-aa00-000000000002',
  email: 'xpath-senior2@test.spec',
  displayName: 'XPath Senior Two',
}
const ADMIN: SessionUser = {
  ...SENIOR,
  id: 'cf110000-0000-4000-aa00-000000000003',
  email: 'xpath-admin@test.spec',
  displayName: 'XPath Admin',
  role: 'ADMIN',
  seniorSharePercent: 0,
}

const ALL = [SENIOR, SENIOR2, ADMIN]
const TEST_USER_IDS = ALL.map((u) => u.id)
/** ADMIN-owned project — `createAdminIncome` requires an admin owner (HIGH-3). */
const ADMIN_PROJECT_ID = 'cf110000-0000-4000-bb00-000000000001'

const verifyScript = new Map<string, ScriptedVerification>()
const fakeEtherscan: Pick<EtherscanService, 'verifyDeposit'> = {
  verifyDeposit: (txHash: string): Promise<DepositVerification> =>
    Promise.resolve(withDerivedMinorUnits(verifyScript.get(txHash))),
}

const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20260727' }),
}

const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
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
          etherscanService: fakeEtherscan as EtherscanService,
        }),
      inject: [DatabaseService],
    },
  ],
})
class CrossPathTestModule {}

describe.skipIf(!hasDatabaseUrl())(
  'on-chain hash consumption is CROSS-PATH (payout ⟷ historical claims, real DB)',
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

    async function clearAll() {
      await dbSvc.db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
      await dbSvc.db.delete(transactions).where(inArray(transactions.senderId, TEST_USER_IDS))
      await dbSvc.db.delete(transactions).where(eq(transactions.projectId, ADMIN_PROJECT_ID))
      await dbSvc.db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, TEST_USER_IDS))
      await sweepOrphanConsumedTxHashes(dbSvc)
    }

    /** Gate balance straight off the ledger — the figure that funds salaries. */
    async function balance(): Promise<number> {
      // S2 (D9): a settled payout now credits the sole ADMIN, not the company account.
      return (
        (await computeCompanyAccountBalanceFromLedger(dbSvc.db)) +
        (await adminPayoutCredit(dbSvc.db, ADMIN.id))
      )
    }

    async function seedPayout(
      owner: SessionUser,
      amount: string,
    ): Promise<{ requestId: string; payable: number }> {
      const [income] = await dbSvc.db
        .insert(transactions)
        .values(
          withPeriodMonth({
            type: 'SENIOR_INCOME',
            status: 'VALIDATED',
            amount,
            currency: 'USDT',
            receiverId: owner.id,
            seniorSharePercent: 26,
            createdBy: owner.id,
            txDate: resolveTransactionDate(null),
          }),
        )
        .returning()
      const pr = await svc.createPayoutRequest([income!.id], owner)
      return { requestId: pr.id, payable: parseFloat(pr.payableAmount) }
    }

    /**
     * S2: a historical company-funded ADMIN_INCOME (PAID, USDT) and its hash claim,
     * written the way the removed company path wrote them.
     */
    async function seedHistoricalCompanyIncome(
      receiptExternalUrl: string,
      amount: number,
    ): Promise<{ id: string }> {
      return dbSvc.db.transaction(async (dbtx) => {
        const [row] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'ADMIN_INCOME',
              status: 'PAID',
              amount: String(amount),
              currency: 'USDT',
              projectId: ADMIN_PROJECT_ID,
              // The removed company path stored the declaring admin as the receiver.
              receiverId: ADMIN.id,
              fundingSource: 'COMPANY_ACCOUNT',
              idempotencyKey: randomUUID(),
              receiptExternalUrl,
              txHash: extractOnChainTxHash(receiptExternalUrl) ?? null,
              createdBy: ADMIN.id,
              txDate: resolveTransactionDate(null),
            }),
          )
          .returning()
        await consumeTxHash(dbtx, {
          txHash: receiptExternalUrl,
          purpose: 'ADMIN_INCOME',
          referenceId: row!.id,
          consumedByUserId: ADMIN.id,
        })
        return { id: row!.id }
      })
    }

    /**
     * S2: a historical COMPANY_DEPOSIT, written the way the removed deposit path
     * wrote it. A PAID row carries its hash claim; a PENDING row never claimed.
     */
    async function seedHistoricalDeposit(
      hashOrLink: string,
      amount: number,
      status: 'PAID' | 'PENDING' = 'PAID',
    ): Promise<{ id: string }> {
      return dbSvc.db.transaction(async (dbtx) => {
        const [row] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'COMPANY_DEPOSIT',
              status,
              amount: String(amount),
              currency: 'USDT',
              senderId: SENIOR.id,
              senderLabel: SENIOR.displayName,
              receiverId: null,
              receiverLabel: COMPANY_ACCOUNT_LABEL,
              idempotencyKey: randomUUID(),
              txHash: extractOnChainTxHash(hashOrLink) ?? hashOrLink,
              createdBy: SENIOR.id,
              txDate: resolveTransactionDate(null),
            }),
          )
          .returning()
        if (status === 'PAID') {
          await consumeTxHash(dbtx, {
            txHash: hashOrLink,
            purpose: 'COMPANY_DEPOSIT',
            referenceId: row!.id,
            consumedByUserId: SENIOR.id,
          })
        }
        return { id: row!.id }
      })
    }

    /** Script a fully-valid on-chain transfer of `usdt` into the company wallet. */
    function scriptValid(hash: string, usdt: number): void {
      verifyScript.set(hash, {
        found: true,
        toMatches: true,
        fromAddress: EXCHANGE_WALLET,
        confirmed: true,
        confirmations: THRESHOLD,
        amountUsdt: usdt,
      })
    }

    beforeAll(async () => {
      try {
        const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probe.query('SELECT 1')
        const check = await probe.query(
          `SELECT table_name FROM information_schema.tables WHERE table_name='consumed_tx_hashes' LIMIT 1`,
        )
        await probe.end()
        if (check.rowCount === 0) {
          throw new Error('[onchain-tx cross-path] FAILED — consumed_tx_hashes table not found')
        }
      } catch {
        throw new Error('[onchain-tx cross-path] FAILED — no DB reachable at DATABASE_URL')
      }

      const moduleRef = await Test.createTestingModule({ imports: [CrossPathTestModule] }).compile()
      await moduleRef.init()
      svc = moduleRef.get(TransactionsService)
      dbSvc = moduleRef.get(DatabaseService)

      const db = dbSvc.db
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

      // ADMIN-owned project so `createAdminIncome` (HIGH-3) is authorised.
      //
      // ARCHIVED on purpose: `crm_qa` is shared between spec files, and other
      // suites assert on GLOBAL counters (hr-summary's `activeProjects` delta).
      // An archived project is excluded from every "active projects" query, so
      // this fixture cannot perturb them whatever the file order — while the
      // admin-income path itself does not gate on `archivedAt`.
      await db
        .insert(projects)
        .values({
          id: ADMIN_PROJECT_ID,
          name: 'XPath Admin Project',
          companyName: 'XPath Client Ltd',
          domain: 'AI',
          rate: 50,
          startDate: new Date('2026-01-01T00:00:00Z'),
          seniorId: ADMIN.id,
          archivedAt: new Date('2026-01-02T00:00:00Z'),
        })
        .onConflictDoNothing()

      await clearAll()
    }, 30_000)

    beforeEach(async () => {
      await clearAll()
      verifyScript.clear()
    })

    afterAll(async () => {
      try {
        await clearAll()
        // Remove the fixture project EXPLICITLY (not via the users cascade): a
        // stray non-archived project shifts the global project counts other
        // suites assert on (hr-summary activeProjects deltas).
        await dbSvc.db.delete(projects).where(eq(projects.id, ADMIN_PROJECT_ID))
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } catch {
        // non-fatal
      }
      await _pool?.end()
    }, 15_000)

    // ── A historical deposit's claim still blocks a payout with the same hash ──
    it('THE EXPLOIT: a historical deposit credited H, then a payout with H → rejected', async () => {
      const before = await balance()
      const { requestId } = await seedPayout(SENIOR, '1000')
      const HASH = '0x' + 'd2'.repeat(32)
      scriptValid(HASH, 500)

      await seedHistoricalDeposit(HASH, 500)
      const afterDeposit = await balance()
      expect(afterDeposit).toBeCloseTo(before + 500, 6)

      await expect(svc.payPayoutRequest(requestId, HASH, SENIOR)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
      })

      const pr = await dbSvc.db.query.payoutRequests.findFirst({
        where: eq(payoutRequests.id, requestId),
      })
      expect(pr?.status).toBe('PENDING') // payout NOT settled by someone else's deposit
      expect(await balance()).toBeCloseTo(afterDeposit, 6) // NOT doubled
    })

    // ── HIGH-1 (security-review PR #438): input FORMAT must not bypass the registry
    // The exploit needed no malice: pasting an explorer LINK into manual-confirm
    // credited the payout with a `tx_hash` the anchored registry regex could not
    // recognise → no claim → the same transfer was still free to be credited
    // again on another path, by a DIFFERENT user.
    it('THE FORMAT EXPLOIT: manual-confirm with an explorer LINK, then the same hash on another payout → rejected', async () => {
      const before = await balance()
      const { requestId, payable } = await seedPayout(SENIOR, '1000')
      const second = await seedPayout(SENIOR2, '1000') // identical payable
      const HASH = '0x' + 'd7'.repeat(32)
      const LINK = `https://etherscan.io/tx/${HASH}`
      scriptValid(HASH, payable)

      // ADMIN settles the payout off the on-chain path, pasting the LINK.
      const confirmed = await svc.manualConfirmPayout(requestId, 'ADMIN_USDT', ADMIN, {
        txHash: LINK,
      })
      expect(confirmed.status).toBe('PAID')
      const afterPayout = await balance()
      expect(afterPayout).toBeCloseTo(before + payable, 6)

      // ── The second half of the exploit — a DIFFERENT user, same transfer.
      // Asserted FIRST so a regression shows up as MONEY (a doubled balance),
      // not merely as a stored-format detail.
      await expect(svc.payPayoutRequest(second.requestId, HASH, SENIOR2)).rejects.toMatchObject({
        response: expect.objectContaining({ statusCode: 400 }),
      })
      expect(await balance()).toBeCloseTo(afterPayout, 6) // NOT doubled

      // The LINK must have been reduced to the bare, lowercase hash…
      const pr = await dbSvc.db.query.payoutRequests.findFirst({
        where: eq(payoutRequests.id, requestId),
      })
      expect(pr?.txHash).toBe(HASH)
      // …and claimed in the registry, so the transfer is spent.
      const registry = await dbSvc.db
        .select({ purpose: consumedTxHashes.purpose })
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.txHash, HASH))
      expect(registry.length).toBe(1)
    })

    it('THE FORMAT EXPLOIT, REVERSED: historical deposit claimed by LINK, then manual-confirm with the bare hash → rejected', async () => {
      const before = await balance()
      const { requestId } = await seedPayout(SENIOR, '1000')
      const HASH = '0x' + 'd8'.repeat(32)
      scriptValid(HASH, 500)

      await seedHistoricalDeposit(`https://etherscan.io/tx/${HASH}`, 500)
      const afterDeposit = await balance()
      // Credited exactly once by the historical deposit (C1: it still counts).
      expect(afterDeposit).toBeCloseTo(before + 500, 6)

      await expect(
        svc.manualConfirmPayout(requestId, 'ADMIN_USDT', ADMIN, { txHash: HASH }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
      })
      expect(await balance()).toBeCloseTo(afterDeposit, 6)
    })

    it('a MIXED-CASE hash in manual-confirm collides with the lowercase registry entry', async () => {
      const { requestId, payable } = await seedPayout(SENIOR, '1000')
      const second = await seedPayout(SENIOR2, '1000')
      const HASH = '0x' + 'd9'.repeat(32)
      scriptValid(HASH, payable)

      await svc.payPayoutRequest(requestId, HASH, SENIOR)
      const afterPayout = await balance()

      await expect(
        svc.manualConfirmPayout(second.requestId, 'ADMIN_USDT', ADMIN, {
          txHash: HASH.toUpperCase().replace('0X', '0x'),
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT' }),
      })
      expect(await balance()).toBeCloseTo(afterPayout, 6)
    })

    it('manual-confirm with an UNPARSEABLE hash fails loud (no unregistered credit)', async () => {
      const before = await balance()
      const { requestId } = await seedPayout(SENIOR, '1000')

      // Truncated hash — previously accepted verbatim (`length >= 10`), credited,
      // and left unregistered.
      await expect(
        svc.manualConfirmPayout(requestId, 'ADMIN_USDT', ADMIN, {
          txHash: '0xabcdef0123456789',
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'FINANCE_TX_HASH_INVALID' }),
      })

      const pr = await dbSvc.db.query.payoutRequests.findFirst({
        where: eq(payoutRequests.id, requestId),
      })
      expect(pr?.status).toBe('PENDING')
      expect(await balance()).toBe(before)
    })

    it('manual-confirm WITHOUT a hash still works (0xMANUAL marker, nothing claimed)', async () => {
      const { requestId, payable } = await seedPayout(SENIOR, '1000')
      const before = await balance()

      const confirmed = await svc.manualConfirmPayout(requestId, 'ADMIN_USDT', ADMIN, {})
      expect(confirmed.status).toBe('PAID')
      expect(await balance()).toBeCloseTo(before + payable, 6)

      const pr = await dbSvc.db.query.payoutRequests.findFirst({
        where: eq(payoutRequests.id, requestId),
      })
      expect(pr?.txHash).toMatch(/^0xMANUAL/)
      // Synthetic markers reference no on-chain transfer → nothing to consume.
      const registry = await dbSvc.db
        .select({ id: consumedTxHashes.id })
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.txHash, pr!.txHash!))
      expect(registry.length).toBe(0)
    })

    // ── HIGH-3 (security-review round 2): the SECOND ADMIN_INCOME writer ──────
    // `createAdminIncome` used to credit the pool and claim its hash. S2 made every
    // declaration personal; OD-HASH (2026-12-17): a personal income claims its hash too,
    // and a historical company-funded income's claim still blocks a second credit.
    describe('HIGH-3: admin income and the hash registry after company-account removal', () => {
      const RECEIPT_HASH = '0x' + 'c1'.repeat(32)

      it('THE EXPLOIT: a historical company income claim still blocks the same hash on a payout', async () => {
        const income = await seedHistoricalCompanyIncome(
          `https://etherscan.io/tx/${RECEIPT_HASH}`,
          5000,
        )
        const afterIncome = await balance()

        const registry = await dbSvc.db
          .select({ purpose: consumedTxHashes.purpose, referenceId: consumedTxHashes.referenceId })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, RECEIPT_HASH))
        expect(registry.length).toBe(1)
        expect(registry[0]!.purpose).toBe('ADMIN_INCOME')
        expect(registry[0]!.referenceId).toBe(income.id)

        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(RECEIPT_HASH, payable)
        await expect(svc.payPayoutRequest(requestId, RECEIPT_HASH, SENIOR)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
        })
        expect(await balance()).toBeCloseTo(afterIncome, 6) // NOT doubled
      })

      it('(a) a PERSONAL admin income claims its hash: the same transfer cannot then pay a SENIOR payout', async () => {
        const income = await svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: ADMIN_PROJECT_ID,
            amount: 250,
            currency: 'USDT',
            receiverId: ADMIN.id,
            receiptExternalUrl: `https://etherscan.io/tx/${RECEIPT_HASH}`,
          },
          ADMIN,
        )
        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, income.id),
        })
        expect(row).toMatchObject({ txHash: RECEIPT_HASH, fundingSource: null })
        const registry = await dbSvc.db
          .select({ purpose: consumedTxHashes.purpose, referenceId: consumedTxHashes.referenceId })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, RECEIPT_HASH))
        expect(registry).toEqual([{ purpose: 'ADMIN_INCOME', referenceId: income.id }])

        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(RECEIPT_HASH, payable)
        await expect(svc.payPayoutRequest(requestId, RECEIPT_HASH, SENIOR)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
        })
        const pr = await dbSvc.db.query.payoutRequests.findFirst({
          where: eq(payoutRequests.id, requestId),
        })
        expect(pr?.status).toBe('PENDING')
      })

      it('(a, idempotent) replaying the same declaration returns the row and claims nothing twice', async () => {
        const data = {
          idempotencyKey: randomUUID(),
          projectId: ADMIN_PROJECT_ID,
          amount: 260,
          currency: 'USDT' as const,
          receiverId: ADMIN.id,
          receiptExternalUrl: `https://etherscan.io/tx/${RECEIPT_HASH}`,
        }
        const first = await svc.createAdminIncome(data, ADMIN)
        const replay = await svc.createAdminIncome(data, ADMIN)
        expect(replay.id).toBe(first.id)
        const registry = await dbSvc.db
          .select({ id: consumedTxHashes.id })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, RECEIPT_HASH))
        expect(registry.length).toBe(1)
      })

      it('(b) a hash a SENIOR payout already spent refuses an admin income citing it; nothing inserted', async () => {
        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(RECEIPT_HASH, payable)
        const paid = await svc.payPayoutRequest(requestId, RECEIPT_HASH, SENIOR)
        expect(paid.status).toBe('PAID')

        const key = randomUUID()
        await expect(
          svc.createAdminIncome(
            {
              idempotencyKey: key,
              projectId: ADMIN_PROJECT_ID,
              amount: payable,
              currency: 'USDT',
              receiverId: ADMIN.id,
              receiptExternalUrl: `https://etherscan.io/tx/${RECEIPT_HASH}`,
            },
            ADMIN,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'FINANCE_TX_HASH_ALREADY_CONSUMED',
            statusCode: 400,
          }),
        })
        const inserted = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.idempotencyKey, key),
        })
        expect(inserted).toBeUndefined()
      })

      it('a hash spent by a historical deposit refuses a personal declaration; the deposit claim stays', async () => {
        const dep = await seedHistoricalDeposit(RECEIPT_HASH, 400)
        const afterDeposit = await balance()

        await expect(
          svc.createAdminIncome(
            {
              idempotencyKey: randomUUID(),
              projectId: ADMIN_PROJECT_ID,
              amount: 400,
              currency: 'USDT',
              receiverId: ADMIN.id,
              receiptExternalUrl: `https://etherscan.io/tx/${RECEIPT_HASH}`,
            },
            ADMIN,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
        })
        expect(await balance()).toBeCloseTo(afterDeposit, 6) // no second credit
        const registry = await dbSvc.db
          .select({ referenceId: consumedTxHashes.referenceId })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, RECEIPT_HASH))
        expect(registry).toEqual([{ referenceId: dep.id }])
      })

      it('two declarations citing one hash race: both are recorded, one claims it (owner decision 2026-12-27)', async () => {
        const declare = () =>
          svc.createAdminIncome(
            {
              idempotencyKey: randomUUID(),
              projectId: ADMIN_PROJECT_ID,
              amount: 300,
              currency: 'USDT',
              receiverId: ADMIN.id,
              receiptExternalUrl: `https://etherscan.io/tx/${RECEIPT_HASH}`,
            },
            ADMIN,
          )
        const results = await Promise.allSettled([declare(), declare()])
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
        const rows = await dbSvc.db.query.transactions.findMany({
          where: and(
            eq(transactions.projectId, ADMIN_PROJECT_ID),
            eq(transactions.txHash, RECEIPT_HASH),
          ),
        })
        expect(rows).toHaveLength(2)
        const claims = await dbSvc.db.query.consumedTxHashes.findMany({
          where: eq(consumedTxHashes.txHash, RECEIPT_HASH),
        })
        expect(claims).toHaveLength(1)
        expect(rows.map((row) => row.id)).toContain(claims[0]!.referenceId)
      })
    })

    // ── MED-E (security-review round 3): receipt swap cannot re-point a credit ─
    // A company-funded ADMIN_INCOME is credited on the strength of its receipt,
    // whose hash is claimed. Swapping that receipt afterwards was unchecked, so
    // the row could be re-pointed at a transfer another settlement had already
    // spent — two crediting rows, one transfer.
    describe('MED-E: receipt swap on a credited admin income', () => {
      it('REFUSES a new receipt whose hash is already spent elsewhere', async () => {
        const INCOME_HASH = '0x' + 'e1'.repeat(32)
        const DEPOSIT_HASH = '0x' + 'e2'.repeat(32)

        const income = await seedHistoricalCompanyIncome(
          `https://etherscan.io/tx/${INCOME_HASH}`,
          700,
        )
        // A separate, historical deposit consumed the OTHER transfer.
        await seedHistoricalDeposit(DEPOSIT_HASH, 700)
        const afterBoth = await balance()

        // Re-pointing the income's evidence at the deposit's transfer is refused.
        await expect(
          svc.attachOrReplaceReceipt(
            income.id,
            { receiptExternalUrl: `https://etherscan.io/tx/${DEPOSIT_HASH}` },
            ADMIN,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
        })

        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, income.id),
        })
        expect(row?.txHash).toBe(INCOME_HASH) // evidence unchanged
        expect(await balance()).toBeCloseTo(afterBoth, 6)
      })

      // ── MED-F (round 4): the SECOND receipt entrance must obey the same rule ──
      // Round 3 guarded `attachOrReplaceReceipt` only; `PATCH :id/admin-edit`
      // edits the same field on the same PAID crediting row.
      it('admin-edit REFUSES a receipt whose hash is already spent elsewhere', async () => {
        const INCOME_HASH = '0x' + 'e5'.repeat(32)
        const DEPOSIT_HASH = '0x' + 'e6'.repeat(32)

        const income = await seedHistoricalCompanyIncome(
          `https://etherscan.io/tx/${INCOME_HASH}`,
          800,
        )
        await seedHistoricalDeposit(DEPOSIT_HASH, 800)
        const afterBoth = await balance()

        await expect(
          svc.adminUpdateTransaction(
            income.id,
            { receiptExternalUrl: `https://etherscan.io/tx/${DEPOSIT_HASH}` },
            ADMIN,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
        })

        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, income.id),
        })
        expect(row?.txHash).toBe(INCOME_HASH) // evidence unchanged
        expect(row?.receiptExternalUrl).toBe(`https://etherscan.io/tx/${INCOME_HASH}`)
        expect(await balance()).toBeCloseTo(afterBoth, 6)
      })

      it('admin-edit claims the new transfer on an honest correction', async () => {
        const WRONG_HASH = '0x' + 'e7'.repeat(32)
        const RIGHT_HASH = '0x' + 'e8'.repeat(32)

        const income = await seedHistoricalCompanyIncome(
          `https://etherscan.io/tx/${WRONG_HASH}`,
          250,
        )

        await svc.adminUpdateTransaction(
          income.id,
          { receiptExternalUrl: `https://etherscan.io/tx/${RIGHT_HASH}` },
          ADMIN,
        )

        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, income.id),
        })
        expect(row?.txHash).toBe(RIGHT_HASH)
        const claimed = await dbSvc.db
          .select({ purpose: consumedTxHashes.purpose })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, RIGHT_HASH))
        expect(claimed.length).toBe(1)
      })

      // ── MED-G (round 4): the guard compares the claim OWNER, not the value ────
      it('re-attaching the row OWN receipt is allowed (no false rejection)', async () => {
        const HASH = '0x' + 'e9'.repeat(32)
        const income = await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 310)

        // The row already owns this claim — a value-only comparison would have
        // rejected the user on their own data.
        await expect(
          svc.attachOrReplaceReceipt(
            income.id,
            { receiptExternalUrl: `https://etherscan.io/tx/${HASH}?utm=mail` },
            ADMIN,
          ),
        ).resolves.toBeDefined()
        await expect(
          svc.adminUpdateTransaction(
            income.id,
            { receiptExternalUrl: `https://etherscan.io/tx/${HASH}#eventlog` },
            ADMIN,
          ),
        ).resolves.toBeDefined()

        const claimed = await dbSvc.db
          .select({ id: consumedTxHashes.id })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(claimed.length).toBe(1) // still exactly one claim
      })

      it('a receipt that DROPS the hash keeps the claim and records the divergence', async () => {
        const HASH = '0x' + 'ea'.repeat(32)
        const income = await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 150)

        await svc.attachOrReplaceReceipt(
          income.id,
          { receiptExternalUrl: 'https://etherscan.io/address/0xabc' },
          ADMIN,
        )

        // The claim STAYS — that transfer really funded this credit…
        const claimed = await dbSvc.db
          .select({ id: consumedTxHashes.id })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(claimed.length).toBe(1)
        // …the recorded hash stays with it (column and registry agree)…
        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, income.id),
        })
        expect(row?.txHash).toBe(HASH)
        // …and the divergence is recorded rather than silent.
        const divergences = () =>
          dbSvc.db
            .select({ id: transactionAuditLog.id })
            .from(transactionAuditLog)
            .where(
              and(
                eq(transactionAuditLog.targetId, income.id),
                eq(transactionAuditLog.action, 'RECEIPT_DROPPED_ONCHAIN_HASH'),
              ),
            )
        expect(await divergences()).toHaveLength(1)

        // From here the receipt does not carry the recorded hash, so replacing it drops nothing:
        // neither write path may journal a second divergence.
        await svc.attachOrReplaceReceipt(
          income.id,
          { receiptExternalUrl: 'https://etherscan.io/address/0xdef' },
          ADMIN,
        )
        await svc.adminUpdateTransaction(
          income.id,
          { receiptExternalUrl: 'https://etherscan.io/address/0x123' },
          ADMIN,
        )
        expect(await divergences()).toHaveLength(1)
        const after = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, income.id),
        })
        expect(after?.txHash).toBe(HASH)
        expect(after?.receiptExternalUrl).toBe('https://etherscan.io/address/0x123')
      })

      // Multipart salary deliberately removes the old receiver/month uniqueness.
      // Pin that the admin-edit path now accepts moving an unpaid salary onto a
      // month that already contains another part for the same receiver.
      it('admin-edit allows multiple salary parts for one receiver/month', async () => {
        const takenMonth = '2031-03'
        const freeMonth = '2031-04'

        await dbSvc.db.insert(transactions).values(
          withPeriodMonth({
            type: 'SALARY',
            status: 'PENDING',
            amount: '100',
            currency: 'USDT',
            receiverId: SENIOR.id,
            salaryMonth: takenMonth,
            createdBy: ADMIN.id,
            txDate: resolveTransactionDate(null),
          }),
        )
        const [editable] = await dbSvc.db
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'SALARY',
              status: 'PENDING',
              amount: '120',
              currency: 'USDT',
              receiverId: SENIOR.id,
              salaryMonth: freeMonth,
              createdBy: ADMIN.id,
              txDate: resolveTransactionDate(null),
            }),
          )
          .returning()

        await expect(
          svc.adminUpdateTransaction(editable!.id, { salaryMonth: takenMonth }, ADMIN),
        ).resolves.toBeDefined()

        const rows = await dbSvc.db.query.transactions.findMany({
          where: and(
            eq(transactions.type, 'SALARY'),
            eq(transactions.receiverId, SENIOR.id),
            eq(transactions.salaryMonth, takenMonth),
          ),
        })
        expect(rows).toHaveLength(2)

        await dbSvc.db
          .delete(transactions)
          .where(
            and(
              eq(transactions.type, 'SALARY'),
              inArray(transactions.salaryMonth, [takenMonth, freeMonth]),
            ),
          )
      })

      it('ALLOWS an honest correction and claims the new transfer', async () => {
        const WRONG_HASH = '0x' + 'e3'.repeat(32)
        const RIGHT_HASH = '0x' + 'e4'.repeat(32)

        const income = await seedHistoricalCompanyIncome(
          `https://etherscan.io/tx/${WRONG_HASH}`,
          400,
        )

        await svc.attachOrReplaceReceipt(
          income.id,
          { receiptExternalUrl: `https://etherscan.io/tx/${RIGHT_HASH}` },
          ADMIN,
        )

        const row = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, income.id),
        })
        expect(row?.txHash).toBe(RIGHT_HASH) // evidence AND recorded hash move together

        // The corrected transfer is now claimed…
        const claimed = await dbSvc.db
          .select({ purpose: consumedTxHashes.purpose })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, RIGHT_HASH))
        expect(claimed.length).toBe(1)
        expect(claimed[0]!.purpose).toBe('ADMIN_INCOME')

        // …so it can no longer be credited a second time on a payout.
        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(RIGHT_HASH, payable)
        await expect(svc.payPayoutRequest(requestId, RIGHT_HASH, SENIOR)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
        })
      })
    })

    // ── MED-G (round 4): a claim must be releasable, or the fix becomes a lock ──
    // A permanent claim turns a typo into a permanent burn and can strand a
    // settlement that can never be credited. The release is ADMIN-only and journaled.
    describe('MED-G: releasing a mis-claimed hash', () => {
      it('unsticks a payout whose hash a mis-pasted receipt claimed', async () => {
        const HASH = '0x' + 'f1'.repeat(32)
        // A historical receipt claimed the transfer by mistake (wrong link pasted).
        await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 90)
        const before = await balance()

        // The real payer's payout can NEVER be credited — this is the lock-out.
        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(HASH, payable)
        await expect(svc.payPayoutRequest(requestId, HASH, SENIOR)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' }),
        })

        // ADMIN releases the claim, with a reason.
        const released = await svc.releaseOnChainHash(HASH, 'receipt link pasted by mistake', ADMIN)
        expect(released.purpose).toBe('ADMIN_INCOME')

        // …and the payout can finally be settled.
        const paid = await svc.payPayoutRequest(requestId, HASH, SENIOR)
        expect(paid.status).toBe('PAID')
        expect(await balance()).toBeCloseTo(before + payable, 6)
      })

      it('is journaled: who, which hash, which claim, why', async () => {
        const HASH = '0x' + 'f2'.repeat(32)
        const income = await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 90)

        await svc.releaseOnChainHash(HASH, 'wrong receipt pasted by support', ADMIN)

        const audit = await dbSvc.db.query.transactionAuditLog.findFirst({
          where: and(
            eq(transactionAuditLog.targetId, income.id),
            eq(transactionAuditLog.action, 'ONCHAIN_HASH_RELEASED'),
          ),
        })
        expect(audit).toBeDefined()
        expect(audit?.actorId).toBe(ADMIN.id)
        expect(audit?.metadata).toMatchObject({
          txHash: HASH,
          purpose: 'ADMIN_INCOME',
          referenceId: income.id,
          reason: 'wrong receipt pasted by support',
        })
      })

      it('RBAC: only ADMIN may release; a reason is mandatory', async () => {
        const HASH = '0x' + 'f3'.repeat(32)
        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(HASH, payable)
        await svc.payPayoutRequest(requestId, HASH, SENIOR)

        // The submitter must NOT be able to un-spend their own transfer —
        // otherwise "release then re-spend" is the new double-spend.
        await expect(svc.releaseOnChainHash(HASH, 'let me redo it', SENIOR)).rejects.toBeInstanceOf(
          ForbiddenException,
        )
        await expect(svc.releaseOnChainHash(HASH, '   ', ADMIN)).rejects.toMatchObject({
          response: expect.objectContaining({ code: 'FINANCE_TX_HASH_RELEASE_REASON_REQUIRED' }),
        })

        // Still claimed after both refusals.
        const rows = await dbSvc.db
          .select({ id: consumedTxHashes.id })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(rows.length).toBe(1)
      })

      // ── MED-J (round 5): tombstone, not deletion ─────────────────────────────
      it('leaves a TOMBSTONE carrying who released it, when and why', async () => {
        const HASH = '0x' + 'f5'.repeat(32)
        const income = await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 60)

        await svc.releaseOnChainHash(HASH, 'duplicate receipt', ADMIN)

        // The row SURVIVES (a DELETE would erase the evidence while the double
        // credit stayed in the ledger).
        const rows = await dbSvc.db
          .select()
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(rows.length).toBe(1)
        expect(rows[0]!.releasedAt).not.toBeNull()
        expect(rows[0]!.releasedBy).toBe(ADMIN.id)
        expect(rows[0]!.releasedReason).toBe('duplicate receipt')
        expect(rows[0]!.referenceId).toBe(income.id)
      })

      it('records the RE-CLAIM of a released transfer (the other half of the pair)', async () => {
        const HASH = '0x' + 'f6'.repeat(32)
        await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 70)
        await svc.releaseOnChainHash(HASH, 'mistake', ADMIN)

        // Spent again — legitimate (that is what a release is FOR)…
        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(HASH, payable)
        const paid = await svc.payPayoutRequest(requestId, HASH, SENIOR)
        expect(paid.status).toBe('PAID')

        // …and the second half of the pair is now reconstructable.
        const audit = await dbSvc.db.query.transactionAuditLog.findFirst({
          where: and(
            eq(transactionAuditLog.targetId, requestId),
            eq(transactionAuditLog.action, 'ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE'),
          ),
        })
        expect(audit).toBeDefined()
        expect(audit?.metadata).toMatchObject({ path: 'applyPayoutPaidCascade', txHash: HASH })

        // Both rows coexist: the tombstone and the fresh ACTIVE claim.
        const rows = await dbSvc.db
          .select({ releasedAt: consumedTxHashes.releasedAt })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(rows.length).toBe(2)
        expect(rows.filter((r) => r.releasedAt === null).length).toBe(1)
      })

      // ── MED-K (round 5): look before you release ─────────────────────────────
      it('inspection shows the owner and whether the referent still credits', async () => {
        const HASH = '0x' + 'f7'.repeat(32)
        const income = await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 45)

        const before = await svc.inspectOnChainHash(HASH, ADMIN)
        expect(before).toMatchObject({
          claimed: true,
          purpose: 'ADMIN_INCOME',
          referenceId: income.id,
          consumedByUserId: ADMIN.id,
          // The decisive fact: the money is still on the books, so releasing
          // makes this transfer spendable a SECOND time.
          referent: { exists: true, settled: true, creditsCompanyAccount: true },
        })

        // The release reports the same consequence in its response.
        const released = await svc.releaseOnChainHash(HASH, 'checked first', ADMIN)
        expect(released.referent).toMatchObject({ settled: true, creditsCompanyAccount: true })

        // After the release the tombstone is still inspectable.
        const after = await svc.inspectOnChainHash(HASH, ADMIN)
        expect(after).toMatchObject({ claimed: false, releasedBy: ADMIN.id })
      })

      // ── MED-P (round 6): "does not credit" is NOT "safe to release" ──────────
      it('a CASH-settled payout reports settled=true with creditsCompanyAccount=false', async () => {
        const HASH = '0x' + 'fa'.repeat(32)
        const { requestId } = await seedPayout(SENIOR, '1000')

        // Manual CASH confirmation: a REAL transfer settled it, but the money
        // never entered the pool — `fundingSource` stays null.
        await svc.manualConfirmPayout(requestId, 'CASH', ADMIN, { txHash: HASH })

        const view = await svc.inspectOnChainHash(HASH, ADMIN)
        expect(view).toMatchObject({
          claimed: true,
          purpose: 'PAYOUT',
          referent: {
            exists: true,
            // The transfer WAS spent…
            settled: true,
            // …it just never credited the company account. Releasing this claim
            // still makes a real transfer spendable a second time.
            creditsCompanyAccount: false,
            fundingSource: null,
          },
        })
      })

      // ── LOW-1 (round 7): imported payouts have no PAYOUT stub row ────────────
      // The accounting import brought over settled payouts without the
      // placeholder ledger row `describeReferent` reads. Reporting "not found"
      // for those reads as "safe to release" — on REAL imported data.
      it('an imported payout with no PAYOUT ledger row still reports settled', async () => {
        const HASH = '0x' + 'fd'.repeat(32)

        // A payout_request settled the way the import left them: PAID, carrying
        // its hash, with NO PAYOUT transaction row behind it.
        const [imported] = await dbSvc.db
          .insert(payoutRequests)
          .values({
            seniorId: SENIOR.id,
            incomeAmount: '1000',
            payableAmount: '740',
            contractAddress: WALLET,
            txHash: HASH,
            status: 'PAID',
          })
          .returning()
        await dbSvc.db.insert(consumedTxHashes).values({
          txHash: HASH,
          purpose: 'PAYOUT',
          referenceId: imported!.id,
          consumedByUserId: SENIOR.id,
        })

        const view = await svc.inspectOnChainHash(HASH, ADMIN)
        expect(view).toMatchObject({
          claimed: true,
          purpose: 'PAYOUT',
          referent: {
            // The settlement is VISIBLE even without the stub row…
            exists: true,
            settled: true,
            status: 'PAID',
            // …and it correctly does not claim to credit the pool (no ledger row
            // for the balance formula to sum).
            creditsCompanyAccount: false,
          },
        })

        await dbSvc.db.delete(consumedTxHashes).where(eq(consumedTxHashes.txHash, HASH))
        await dbSvc.db.delete(payoutRequests).where(eq(payoutRequests.id, imported!.id))
      })

      it('inspection reports an unknown hash and is denied to non-finance roles', async () => {
        const UNKNOWN = '0x' + 'f8'.repeat(32)
        await expect(svc.inspectOnChainHash(UNKNOWN, ADMIN)).resolves.toMatchObject({
          claimed: false,
        })
        await expect(svc.inspectOnChainHash(UNKNOWN, SENIOR)).rejects.toBeInstanceOf(
          ForbiddenException,
        )
      })

      it('404s on a hash nobody claimed', async () => {
        await expect(
          svc.releaseOnChainHash('0x' + 'f4'.repeat(32), 'nothing to release', ADMIN),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'FINANCE_TX_HASH_NOT_CONSUMED',
            statusCode: 404,
          }),
        })
      })
    })

    // ── HIGH-4 (security-review round 2): the prod backfill must skip PENDING ──
    // The migration back-fills historic settlements into the registry. A PENDING
    // deposit never credited, so claiming it would burn a transfer for its real
    // payer. This test runs the migration's own deposit predicate against real
    // data. (S2: the confirm-flip that a bad claim would have bricked is gone with
    // the deposit path.)
    describe('HIGH-4: backfill claims only PAID deposits', () => {
      /**
       * Run the REAL migration file — not a hand-copied excerpt.
       *
       * LOW (security-review round 3): a transcribed SQL snippet drifts silently
       * from the file that actually ships to production, and this backfill is
       * exactly where a drift would be invisible AND expensive (see the bricking
       * test below). Executing the file means these tests fail if the shipped
       * predicate changes. The script is idempotent by construction, so running
       * it mid-suite is safe.
       */
      async function runMigrationFile(keepHashes: string[]) {
        const before = await dbSvc.db.select({ id: consumedTxHashes.id }).from(consumedTxHashes)
        const preExisting = new Set(before.map((r) => r.id))

        // Read the SHIPPED file and execute its BACKFILL statements — the part
        // under test. Extracting them (instead of transcribing) is what makes a
        // drift between this test and production impossible. The DDL
        // (CREATE TABLE/INDEX, ALTER) and the audit DO-block are deliberately
        // skipped: they are not what these tests assert, and running DDL mid-suite
        // takes ACCESS EXCLUSIVE locks on `transactions` for every other spec.
        const sqlPath = join(__dirname, '../../drizzle/manual/2026-07-27_consumed_tx_hashes.sql')
        const backfillStatements = readFileSync(sqlPath, 'utf8')
          .split(/;\s*\n/)
          .filter((stmt) => /INSERT\s+INTO\s+consumed_tx_hashes/i.test(stmt))
        expect(backfillStatements.length).toBe(3) // payout + deposit + admin-income
        for (const stmt of backfillStatements) {
          await dbSvc.db.execute(sql.raw(`${stmt};`))
        }

        // The script is GLOBAL by design — it back-fills EVERY historic
        // settlement in the database. Run mid-suite it therefore also claims
        // fixtures left behind by OTHER spec files (crm_qa is shared and rows
        // survive between files), whose fixed test hashes would then hit a
        // legitimate «уже использован» when those suites settle them. Keep only
        // the rows this test asserts on and undo the collateral, so exercising
        // the REAL file stays side-effect-free for everyone else.
        const after = await dbSvc.db
          .select({
            id: consumedTxHashes.id,
            txHash: consumedTxHashes.txHash,
            referenceId: consumedTxHashes.referenceId,
          })
          .from(consumedTxHashes)

        // MED-H (round 4): report what the backfill created BEFORE the cleanup.
        // Asserting after the cleanup made the "claims nothing" test unfalsifiable
        // — the cleanup deleted the very row a broken backfill would have written,
        // so it passed either way. Tests now assert on this snapshot.
        const createdByBackfill = after.filter((r) => !preExisting.has(r.id))

        const collateral = createdByBackfill
          .filter((r) => !keepHashes.includes(r.txHash))
          .map((r) => r.id)
        if (collateral.length > 0) {
          await dbSvc.db.delete(consumedTxHashes).where(inArray(consumedTxHashes.id, collateral))
        }
        return createdByBackfill
      }

      it('a PENDING deposit is NOT claimed by the backfill', async () => {
        const HASH = '0x' + 'c2'.repeat(32)
        const before = await balance()
        await seedHistoricalDeposit(HASH, 250, 'PENDING')
        expect(await balance()).toBeCloseTo(before, 6) // uncredited

        // Keep the hash so a wrong claim would SURVIVE to the assertion (MED-H).
        const created = await runMigrationFile([HASH])
        expect(created.filter((r) => r.txHash === HASH)).toEqual([])

        const rows = await dbSvc.db
          .select({ id: consumedTxHashes.id })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(rows.length).toBe(0)
      })

      // ── MED-N (round 6): the backfill must never undo a release ──────────────
      // `payout_requests.tx_hash` is immutable after settlement, so the row stays
      // in the backfill's SELECT forever. Without the NOT EXISTS guard every
      // deploy would hand the released hash a fresh ACTIVE claim — silently
      // cancelling the release and re-bricking the deposit it was granted for.
      it('a RELEASED claim survives repeated backfill runs (deploys)', async () => {
        const HASH = '0x' + 'fb'.repeat(32)
        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        scriptValid(HASH, payable)
        await svc.payPayoutRequest(requestId, HASH, SENIOR)

        await svc.releaseOnChainHash(HASH, 'settled with the wrong hash', ADMIN)

        // Three consecutive deploys.
        await runMigrationFile([HASH])
        await runMigrationFile([HASH])
        await runMigrationFile([HASH])

        const rows = await dbSvc.db
          .select({ releasedAt: consumedTxHashes.releasedAt })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        // Still exactly the tombstone — no resurrected ACTIVE claim.
        expect(rows.length).toBe(1)
        expect(rows.filter((r) => r.releasedAt === null).length).toBe(0)

        // …and the transfer is still settleable, which is the whole point.
        expect(await svc.inspectOnChainHash(HASH, ADMIN)).toMatchObject({ claimed: false })
      })

      it('a PAID deposit IS claimed by the backfill (historic settlements stay spent)', async () => {
        const HASH = '0x' + 'c3'.repeat(32)
        const dep = await seedHistoricalDeposit(HASH, 300)

        // Simulate a pre-migration world: drop the claim the seed made, then
        // let the backfill restore it.
        await dbSvc.db.delete(consumedTxHashes).where(eq(consumedTxHashes.txHash, HASH))
        await runMigrationFile([HASH])

        const rows = await dbSvc.db
          .select({ referenceId: consumedTxHashes.referenceId })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(rows.length).toBe(1)
        expect(rows[0]!.referenceId).toBe(dep.id)
      })

      // ── MED-D: the THIRD backfill term (admin income) had no coverage at all ──
      // It extracts the hash from a free-text receipt URL with `regexp_match` on
      // live money rows — the least verifiable statement in the script.
      it('back-fills a company-funded ADMIN_INCOME from its explorer receipt', async () => {
        const HASH = '0x' + 'c5'.repeat(32)
        const income = await seedHistoricalCompanyIncome(`https://etherscan.io/tx/${HASH}`, 900)

        // Pre-migration world: the app's own claim is removed, the backfill must
        // restore it from the receipt link alone.
        await dbSvc.db.delete(consumedTxHashes).where(eq(consumedTxHashes.txHash, HASH))
        await runMigrationFile([HASH])

        const rows = await dbSvc.db
          .select({ purpose: consumedTxHashes.purpose, referenceId: consumedTxHashes.referenceId })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(rows.length).toBe(1)
        expect(rows[0]!.purpose).toBe('ADMIN_INCOME')
        expect(rows[0]!.referenceId).toBe(income.id)
      })

      it('the backfill term itself does NOT claim a PERSONAL admin income', async () => {
        const HASH = '0x' + 'c6'.repeat(32)
        // No fundingSource → personal declaration. Since OD-HASH (2026-12-17) the WRITER claims
        // it at insert time; the historical backfill term still covers company-funded rows only,
        // so in a pre-migration world (app claim removed) it must not invent one.
        await svc.createAdminIncome(
          {
            idempotencyKey: randomUUID(),
            projectId: ADMIN_PROJECT_ID,
            amount: 120,
            currency: 'USDT',
            receiptExternalUrl: `https://etherscan.io/tx/${HASH}`,
          },
          ADMIN,
        )
        const appClaim = await dbSvc.db
          .delete(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
          .returning({ purpose: consumedTxHashes.purpose })
        expect(appClaim).toEqual([{ purpose: 'ADMIN_INCOME' }])

        // Keep the hash so a wrong claim would SURVIVE to the assertion (MED-H).
        const created = await runMigrationFile([HASH])
        expect(created.filter((r) => r.txHash === HASH)).toEqual([])

        const rows = await dbSvc.db
          .select({ id: consumedTxHashes.id })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.txHash, HASH))
        expect(rows.length).toBe(0)
      })

      it('does NOT back-fill an admin income whose receipt carries no hash', async () => {
        const income = await seedHistoricalCompanyIncome('https://etherscan.io/address/0xabc', 130)
        // MED-H: assert on what the backfill actually WROTE, captured before the
        // helper's collateral cleanup. Previously the cleanup removed any claim
        // this row produced BEFORE the assertion ran, so the test passed even on
        // a backfill that wrongly claimed — it could not fail.
        const created = await runMigrationFile([])
        expect(created.filter((r) => r.referenceId === income.id)).toEqual([])

        const rows = await dbSvc.db
          .select({ id: consumedTxHashes.id })
          .from(consumedTxHashes)
          .where(eq(consumedTxHashes.referenceId, income.id))
        expect(rows.length).toBe(0)
        // S2: the CREDIT_WITHOUT_ONCHAIN_CLAIM audit came from the removed company write path.
      })
    })

    // ── MED-4 (security-review PR #438): the dev-simulate switch is fail-CLOSED ─
    // `simulateResult:'success'` bypasses Etherscan entirely, synthesises a
    // `0xSIM…` marker (which the registry rightly ignores) and STILL credits the
    // company account — i.e. "not registered AND credits". The old gate was
    // `NODE_ENV !== 'production'`, so an UNSET or typo'd NODE_ENV ('staging', '')
    // opened it in a real deployment. It now mirrors the hardened EtherscanService
    // rule: only an explicit development/test is non-prod.
    describe('MED-4: dev-simulate is unreachable outside development/test', () => {
      const ORIGINAL_NODE_ENV = process.env['NODE_ENV']
      afterEach(() => {
        if (ORIGINAL_NODE_ENV === undefined) delete process.env['NODE_ENV']
        else process.env['NODE_ENV'] = ORIGINAL_NODE_ENV
      })

      it.each(['staging', 'production', ''])(
        'NODE_ENV=%o → simulate is IGNORED, real verification decides',
        async (nodeEnv) => {
          process.env['NODE_ENV'] = nodeEnv
          const before = await balance()
          const { requestId } = await seedPayout(SENIOR, '1000')

          // No hash + simulate: with the gate closed there is nothing to verify,
          // so the request is refused instead of minting a 0xSIM credit.
          await expect(
            svc.payPayoutRequest(requestId, undefined, SENIOR, 'success'),
          ).rejects.toMatchObject({
            response: expect.objectContaining({ code: 'FINANCE_TX_HASH_REQUIRED' }),
          })

          const pr = await dbSvc.db.query.payoutRequests.findFirst({
            where: eq(payoutRequests.id, requestId),
          })
          expect(pr?.status).toBe('PENDING')
          expect(await balance()).toBe(before)
        },
      )

      it('NODE_ENV=test → simulate still works (dev rehearsal preserved)', async () => {
        process.env['NODE_ENV'] = 'test'
        const { requestId, payable } = await seedPayout(SENIOR, '1000')
        const before = await balance()

        const result = await svc.payPayoutRequest(requestId, undefined, SENIOR, 'success')
        expect(result.status).toBe('PAID')
        expect(await balance()).toBeCloseTo(before + payable, 6)
      })
    })

    // ── The registry is the SINGLE source of truth ─────────────────────────────
    it('a settled payout registers its hash exactly once, attributed to the payer', async () => {
      const { requestId, payable } = await seedPayout(SENIOR, '1000')
      const HASH = '0x' + 'd3'.repeat(32)
      scriptValid(HASH, payable)
      await svc.payPayoutRequest(requestId, HASH, SENIOR)

      const rows = await dbSvc.db
        .select()
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.txHash, HASH))
      expect(rows.length).toBe(1)
      expect(rows[0]!.purpose).toBe('PAYOUT')
      expect(rows[0]!.referenceId).toBe(requestId)
      expect(rows[0]!.consumedByUserId).toBe(SENIOR.id)
    })

    it('case-flipping the hash does NOT bypass the registry', async () => {
      const { requestId, payable } = await seedPayout(SENIOR, '1000')
      const second = await seedPayout(SENIOR2, '1000') // identical payable
      const LOWER = '0x' + 'd4'.repeat(32)
      const UPPER = '0x' + 'D4'.repeat(32)
      scriptValid(LOWER, payable)
      scriptValid(UPPER, payable)

      await svc.payPayoutRequest(requestId, LOWER, SENIOR)
      const afterPayout = await balance()

      // Same transfer, different casing — normalisation must collapse them.
      await expect(svc.payPayoutRequest(second.requestId, UPPER, SENIOR2)).rejects.toMatchObject({
        response: expect.objectContaining({ statusCode: 400 }),
      })
      expect(await balance()).toBeCloseTo(afterPayout, 6)
    })

    // ── RACE (genuine concurrency, real Postgres) ──────────────────────────────
    it('RACE: two payouts settled in parallel with the SAME hash → exactly one PAID', async () => {
      const before = await balance()
      const first = await seedPayout(SENIOR, '1000')
      const second = await seedPayout(SENIOR2, '1000') // identical payable
      expect(second.payable).toBe(first.payable)

      const HASH = '0x' + 'd5'.repeat(32)
      scriptValid(HASH, first.payable)

      // Both requests pass their pre-checks before either commits — the unique
      // index on consumed_tx_hashes is what has to break the tie.
      const results = await Promise.allSettled([
        svc.payPayoutRequest(first.requestId, HASH, SENIOR),
        svc.payPayoutRequest(second.requestId, HASH, SENIOR2),
      ])

      const fulfilled = results.filter((r) => r.status === 'fulfilled')
      expect(fulfilled.length).toBe(1) // exactly one winner
      // Partition instead of `if (r.status === 'rejected') expect(...)` inside the
      // loop (task-lint-teeth): with the assertion behind the branch, a run where
      // nothing rejected checked nothing. Two settled promises with exactly one
      // winner means exactly one loser, so that count is pinned too.
      const rejections = results.filter((r) => r.status === 'rejected')
      expect(rejections.length).toBe(1)
      for (const r of rejections) {
        // The loser must be a clean 400, never a 500 / raw pg error.
        expect(r.reason).toMatchObject({ response: expect.objectContaining({ statusCode: 400 }) })
      }

      const paidRequests = await dbSvc.db
        .select({ id: payoutRequests.id })
        .from(payoutRequests)
        .where(
          and(
            inArray(payoutRequests.id, [first.requestId, second.requestId]),
            eq(payoutRequests.status, 'PAID'),
          ),
        )
      expect(paidRequests.length).toBe(1)

      const registry = await dbSvc.db
        .select({ id: consumedTxHashes.id })
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.txHash, HASH))
      expect(registry.length).toBe(1)

      // Credited ONCE.
      expect(await balance()).toBeCloseTo(before + first.payable, 6)
    })
  },
)
