/**
 * OD-HASH (owner decision 2026-12-17), finding F2 / SR-M-1 — the manual `confirmPayout` CRYPTO
 * path spends the on-chain transfer it cites, like every other settlement path.
 *
 * Before: the hash was stored as free text and never claimed, so one transfer could confirm
 * two payouts (or a payout and an income). Now the confirmation parses the hash, claims it in
 * the registry inside its own transaction, and stamps it on the linked payout request.
 *
 * Run against a scratch DB only (never the live crm_db):
 *   DATABASE_URL=postgresql://…@127.0.0.1:5432/<scratch> \
 *     pnpm --filter @crm/api exec vitest run src/finance/payout-confirmation-txhash.integration.spec.ts
 */
import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import type { InvoicesService } from '../invoices/invoices.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import {
  consumedTxHashes,
  payoutRequests,
  transactionAuditLog,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { consumeTxHash } from './onchain-tx'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'

const persona = (n: number, role: SessionUser['role']): SessionUser => ({
  id: `0d4a5000-0000-4000-aa00-00000000000${n}`,
  email: `odhash-${n}@test.spec`,
  displayName: `OD-HASH ${n}`,
  avatarUrl: null,
  role,
  seniorSharePercent: role === 'SENIOR' ? 26 : 0,
  legalFullName: null,
})
const ADMIN = persona(1, 'ADMIN')
const ADMIN2 = persona(2, 'ADMIN')
const SENIOR = persona(3, 'SENIOR')
const ALL = [ADMIN, ADMIN2, SENIOR]
const TEST_USER_IDS = ALL.map((u) => u.id)

const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20260703' }),
}
const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
} as unknown as InvoicesService

let _pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        _pool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 5 })
        const db = drizzle(_pool, { schema })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool: _pool, db })
        // The pool above is ours: Nest must not re-open it from config or close it twice.
        Object.defineProperty(instance, 'onModuleInit', { value: () => Promise.resolve() })
        Object.defineProperty(instance, 'onModuleDestroy', { value: () => Promise.resolve() })
        return instance
      },
    },
  ],
  exports: [DatabaseService],
})
class TestDbModule {}

@Module({
  imports: [TestDbModule],
  providers: [
    {
      provide: TransactionsService,
      useFactory: (db: DatabaseService) =>
        makeTransactionsService({
          db,
          invoicesService: stubInvoices,
          nbuCurrencyService: fakeNbu as NbuCurrencyService,
        }),
      inject: [DatabaseService],
    },
  ],
})
class TestModule {}

/** A distinct, valid transfer hash per call, so re-runs never collide in the registry. */
function freshHash(): string {
  const hex = Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16))
  return '0x' + hex.join('')
}

describe.skipIf(!hasDatabaseUrl())(
  'confirmPayout CRYPTO claims its transfer (OD-HASH, real DB)',
  () => {
    let svc: TransactionsService
    let dbSvc: DatabaseService

    async function cleanup() {
      const db = dbSvc.db
      await db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.senderId, TEST_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.receiverId, TEST_USER_IDS))
      await db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, TEST_USER_IDS))
      await sweepOrphanConsumedTxHashes(dbSvc)
    }

    /** A PENDING payout request R and its PAYOUT row P in PENDING_PAYMENT (or a bare P). */
    let seq = 0
    async function seedPayout(
      opts: { withRequest?: boolean } = {},
    ): Promise<{ requestId: string | null; payoutTxId: string; amount: string }> {
      // A distinct amount per payout: a PAYOUT_CONFIRMED row has no link back to a bare PAYOUT.
      const amount = String(500 + ++seq)
      let requestId: string | null = null
      if (opts.withRequest ?? true) {
        const [req] = await dbSvc.db
          .insert(payoutRequests)
          .values({
            seniorId: SENIOR.id,
            incomeAmount: amount,
            payableAmount: amount,
            contractAddress: '0x0000000000000000000000000000000000000000',
            status: 'PENDING',
          })
          .returning()
        requestId = req!.id
      }
      const [payout] = await dbSvc.db
        .insert(transactions)
        .values(
          withPeriodMonth({
            type: 'PAYOUT',
            status: 'PENDING_PAYMENT',
            amount,
            currency: 'USDT',
            senderId: SENIOR.id,
            payoutRequestId: requestId,
            createdBy: SENIOR.id,
            txDate: resolveTransactionDate(null),
          }),
        )
        .returning()
      return { requestId, payoutTxId: payout!.id, amount }
    }

    const registryFor = (hash: string) =>
      dbSvc.db
        .select({ purpose: consumedTxHashes.purpose, referenceId: consumedTxHashes.referenceId })
        .from(consumedTxHashes)
        .where(eq(consumedTxHashes.txHash, hash))
    const statusOf = async (id: string) =>
      (await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, id) }))?.status
    const requestOf = (id: string) =>
      dbSvc.db.query.payoutRequests.findFirst({ where: eq(payoutRequests.id, id) })
    const confirmedFor = (p: { amount: string }) =>
      dbSvc.db.query.transactions.findMany({
        where: and(
          eq(transactions.type, 'PAYOUT_CONFIRMED'),
          inArray(transactions.receiverId, [ADMIN.id, ADMIN2.id]),
          eq(transactions.amount, p.amount),
        ),
      })

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({ imports: [TestModule] }).compile()
      await moduleRef.init()
      svc = moduleRef.get(TransactionsService)
      dbSvc = moduleRef.get(DatabaseService)
      await cleanup()
      await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      await dbSvc.db.insert(users).values(
        ALL.map((u) => ({
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          role: u.role,
          seniorSharePercent: u.seniorSharePercent,
          googleId: `test-google-odhash-${u.id}`,
        })),
      )
    }, 30_000)

    afterAll(async () => {
      try {
        await cleanup()
        await dbSvc.db.delete(users).where(inArray(users.id, TEST_USER_IDS))
        await sweepOrphanConsumedTxHashes(dbSvc)
      } finally {
        await _pool?.end()
      }
    }, 15_000)

    beforeEach(async () => {
      await cleanup()
    })

    it('(c) P1 claims H and stamps it on its request; the same H on P2 → 400 ALREADY_CONSUMED, P2 untouched', async () => {
      const H = freshHash()
      const p1 = await seedPayout()
      const p2 = await seedPayout()

      await svc.confirmPayout(p1.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H })
      expect(await registryFor(H)).toEqual([{ purpose: 'PAYOUT', referenceId: p1.requestId }])
      expect(await requestOf(p1.requestId!)).toMatchObject({ status: 'PAID', txHash: H })

      await expect(
        svc.confirmPayout(p2.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' },
      })
      expect(await statusOf(p2.payoutTxId)).toBe('PENDING_PAYMENT')
      expect(await requestOf(p2.requestId!)).toMatchObject({ status: 'PENDING', txHash: null })
      expect(await confirmedFor(p2)).toEqual([])
      expect(await registryFor(H)).toHaveLength(1)
    }, 30_000)

    it('stores the NORMALISED hash (lower case, first 64 hex) on the rows and in the registry', async () => {
      const H = freshHash()
      const p = await seedPayout()
      await svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, {
        method: 'CRYPTO',
        txHash: `  ${H.toUpperCase().replace('0X', '0x')}ff  `,
      })
      const payout = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, p.payoutTxId),
      })
      expect(payout?.txHash).toBe(H)
      const [confirmed] = await confirmedFor(p)
      expect(confirmed?.txHash).toBe(H)
      expect(await registryFor(H)).toHaveLength(1)
    }, 30_000)

    it('a payout with no request claims under its own PAYOUT row id', async () => {
      const H = freshHash()
      const p = await seedPayout({ withRequest: false })
      await svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H })
      expect(await registryFor(H)).toEqual([{ purpose: 'PAYOUT', referenceId: p.payoutTxId }])
      expect(await svc.inspectOnChainHash(H, ADMIN)).toMatchObject({ claimed: true })
    }, 30_000)

    it('a PAID request already carrying H (legacy, no claim) → 400 FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT', async () => {
      const H = freshHash()
      const legacy = await seedPayout()
      await dbSvc.db
        .update(payoutRequests)
        .set({ status: 'PAID', txHash: H })
        .where(eq(payoutRequests.id, legacy.requestId!))
      const p = await seedPayout()
      await expect(
        svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H }),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT' },
      })
      expect(await statusOf(p.payoutTxId)).toBe('PENDING_PAYMENT')
      expect(await registryFor(H)).toEqual([])
    }, 30_000)

    it('(d) CASH is unchanged: no claim, no hash on the rows', async () => {
      const p = await seedPayout()
      await svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CASH', txHash: null })
      expect(await requestOf(p.requestId!)).toMatchObject({ status: 'PAID', txHash: null })
      const [confirmed] = await confirmedFor(p)
      expect(confirmed?.txHash).toBeNull()
      const claims = await dbSvc.db
        .select({ id: consumedTxHashes.id })
        .from(consumedTxHashes)
        .where(inArray(consumedTxHashes.referenceId, [p.requestId!, p.payoutTxId]))
      expect(claims).toEqual([])
    }, 30_000)

    it('(e) a 10+ character string that is not a transfer hash → 400 FINANCE_TX_HASH_INVALID, nothing written', async () => {
      const p = await seedPayout()
      await expect(
        svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, {
          method: 'CRYPTO',
          txHash: 'not-a-transfer-hash',
        }),
      ).rejects.toMatchObject({ status: 400, response: { code: 'FINANCE_TX_HASH_INVALID' } })
      expect(await statusOf(p.payoutTxId)).toBe('PENDING_PAYMENT')
      expect(await confirmedFor(p)).toEqual([])
    }, 30_000)

    it('a real race: two confirmations citing one H on P1/P2 → one wins, the loser is a 400, not a 500', async () => {
      const H = freshHash()
      const p1 = await seedPayout()
      const p2 = await seedPayout()
      const results = await Promise.allSettled([
        svc.confirmPayout(p1.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H }),
        svc.confirmPayout(p2.payoutTxId, ADMIN2.id, ADMIN, { method: 'CRYPTO', txHash: H }),
      ])
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      expect(rejected).toHaveLength(1)
      expect(rejected[0]!.reason).toMatchObject({ status: 400 })
      expect([
        'FINANCE_TX_HASH_ALREADY_CONSUMED',
        'FINANCE_TX_HASH_USED_FOR_OTHER_PAYOUT',
      ]).toContain((rejected[0]!.reason as { response: { code: string } }).response.code)
      const statuses = [await statusOf(p1.payoutTxId), await statusOf(p2.payoutTxId)].sort()
      expect(statuses).toEqual(['PAID', 'PENDING_PAYMENT'])
      const confirmed = [...(await confirmedFor(p1)), ...(await confirmedFor(p2))]
      expect(confirmed).toHaveLength(1)
      expect(await registryFor(H)).toHaveLength(1)
    }, 30_000)

    // ── QA-LOW-3: restore of a personal ADMIN_INCOME claims its transfer again ──────────────────

    const CONSUMED = { status: 400, response: { code: 'FINANCE_TX_HASH_ALREADY_CONSUMED' } }

    /** A live personal ADMIN_INCOME that holds the active claim on `hash`, as creation leaves it. */
    async function seedClaimedIncome(hash: string): Promise<string> {
      return dbSvc.db.transaction(async (dbtx) => {
        const [income] = await dbtx
          .insert(transactions)
          .values(
            withPeriodMonth({
              type: 'ADMIN_INCOME',
              status: 'PAID',
              amount: '700',
              currency: 'USDT',
              receiverId: ADMIN.id,
              createdBy: ADMIN.id,
              txHash: hash,
              txDate: resolveTransactionDate(null),
            }),
          )
          .returning({ id: transactions.id })
        await consumeTxHash(dbtx, {
          txHash: hash,
          purpose: 'ADMIN_INCOME',
          referenceId: income!.id,
          consumedByUserId: ADMIN.id,
        })
        return income!.id
      })
    }
    const activeClaimsFor = (hash: string) =>
      dbSvc.db
        .select({ purpose: consumedTxHashes.purpose, referenceId: consumedTxHashes.referenceId })
        .from(consumedTxHashes)
        .where(and(eq(consumedTxHashes.txHash, hash), isNull(consumedTxHashes.releasedAt)))
    const deletedAtOf = async (id: string) => {
      const row = await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, id) })
      return row!.deletedAt
    }
    const journalOf = async (id: string) =>
      (
        await dbSvc.db
          .select({ action: transactionAuditLog.action })
          .from(transactionAuditLog)
          .where(eq(transactionAuditLog.targetId, id))
      ).map((r) => r.action)

    it('QA-LOW-3: delete income, release H, spend H on a payout → the restore is a 400 and restores nothing', async () => {
      const H = freshHash()
      const incomeId = await seedClaimedIncome(H)
      const p = await seedPayout()
      await svc.adminDeleteTransaction(incomeId, 'entered twice', ADMIN)
      await svc.releaseOnChainHash(H, 'the income was deleted', ADMIN)
      await svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H })
      const journalBefore = await journalOf(incomeId)

      await expect(
        svc.restoreTransaction(incomeId, 'deleted by mistake', ADMIN),
      ).rejects.toMatchObject(CONSUMED)

      expect(await deletedAtOf(incomeId)).toBeInstanceOf(Date)
      expect(await journalOf(incomeId)).toEqual(journalBefore)
      expect(await activeClaimsFor(H)).toEqual([{ purpose: 'PAYOUT', referenceId: p.requestId }])
    }, 30_000)

    it('QA-LOW-3: H released and not spent → the restore claims it again, so a later payout cannot spend it', async () => {
      const H = freshHash()
      const incomeId = await seedClaimedIncome(H)
      const p = await seedPayout()
      await svc.adminDeleteTransaction(incomeId, 'entered twice', ADMIN)
      await svc.releaseOnChainHash(H, 'the income was deleted', ADMIN)

      await svc.restoreTransaction(incomeId, 'deleted by mistake', ADMIN)

      expect(await deletedAtOf(incomeId)).toBeNull()
      expect(await activeClaimsFor(H)).toEqual([{ purpose: 'ADMIN_INCOME', referenceId: incomeId }])
      expect(await journalOf(incomeId)).toContain('ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE')
      await expect(
        svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H }),
      ).rejects.toMatchObject(CONSUMED)
    }, 30_000)

    it('QA-LOW-3: the income still holds its claim → the restore succeeds with that one claim', async () => {
      const H = freshHash()
      const incomeId = await seedClaimedIncome(H)
      await svc.adminDeleteTransaction(incomeId, 'entered twice', ADMIN)

      await svc.restoreTransaction(incomeId, 'deleted by mistake', ADMIN)

      expect(await deletedAtOf(incomeId)).toBeNull()
      expect(await registryFor(H)).toEqual([{ purpose: 'ADMIN_INCOME', referenceId: incomeId }])
      expect(await journalOf(incomeId)).not.toContain('ONCHAIN_HASH_RECLAIMED_AFTER_RELEASE')
    }, 30_000)

    it('QA-LOW-3: the restore waits on an uncommitted claim of H, then loses on the unique index → 400, not 500', async () => {
      const H = freshHash()
      const incomeId = await seedClaimedIncome(H)
      await svc.adminDeleteTransaction(incomeId, 'entered twice', ADMIN)
      await svc.releaseOnChainHash(H, 'the income was deleted', ADMIN)

      // The rival has inserted its claim and not committed: the restore's read finds no owner, so
      // only the index can refuse it.
      const rival = await _pool!.connect()
      try {
        await rival.query('BEGIN')
        await rival.query(
          `INSERT INTO consumed_tx_hashes (tx_hash, purpose, reference_id) VALUES ($1, 'PAYOUT', $2)`,
          [H, SENIOR.id],
        )
        const restore = outcomeOf(svc.restoreTransaction(incomeId, 'deleted by mistake', ADMIN))
        await waitUntilBlockedBy(rival)
        await rival.query('COMMIT')
        expect(await restore).toMatchObject(CONSUMED)
      } finally {
        // Destroyed, not reused: a failed step must not hand an open transaction to the pool.
        rival.release(true)
      }
      expect(await deletedAtOf(incomeId)).toBeInstanceOf(Date)
      expect(await activeClaimsFor(H)).toEqual([{ purpose: 'PAYOUT', referenceId: SENIOR.id }])
    }, 30_000)

    // ── SR-M-2: the two confirmation paths lock the same two rows in opposite orders ────────────

    /** The rejection reason, or null when the promise fulfilled. */
    const outcomeOf = (running: Promise<unknown>): Promise<unknown> =>
      running.then(
        () => null,
        (err: unknown) => err,
      )

    /** Returns once some backend is blocked by `client`'s transaction: a fact, not a sleep. */
    async function waitUntilBlockedBy(client: PoolClient): Promise<void> {
      const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      await expect
        .poll(
          async () =>
            (
              await _pool!.query(
                'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))',
                [rows[0]!.pid],
              )
            ).rowCount,
          { timeout: 5_000, interval: 25 },
        )
        .toBeGreaterThan(0)
    }

    type LockedRow = { table: 'transactions' | 'payout_requests'; id: string }

    /**
     * One real 40P01 with the service as the victim. The rival holds the row the service locks
     * second, waits until the service blocks on it, then asks for the row the service already
     * holds. The rival's own `deadlock_timeout` is raised, so the service's check fires first and
     * Postgres aborts the service transaction.
     */
    async function runIntoDeadlock(
      rows: { lockedFirst: LockedRow; lockedSecond: LockedRow },
      action: () => Promise<unknown>,
    ): Promise<void> {
      const lock = (client: PoolClient, row: LockedRow) =>
        client.query(`SELECT 1 FROM ${row.table} WHERE id = $1 FOR UPDATE`, [row.id])
      const transactionSpy = vi.spyOn(dbSvc.db, 'transaction')
      const rival = await _pool!.connect()
      try {
        await rival.query('BEGIN')
        await rival.query(`SET LOCAL deadlock_timeout = '20s'`)
        await lock(rival, rows.lockedSecond)
        const running = outcomeOf(action())
        await waitUntilBlockedBy(rival)
        // Granted only after Postgres has aborted the service transaction.
        await lock(rival, rows.lockedFirst)
        await rival.query('ROLLBACK')
        expect(await running).toBeNull()
        // The first attempt really died of 40P01; a plain lock wait would prove nothing.
        const firstAttempt = await outcomeOf(transactionSpy.mock.results[0]!.value)
        expect(isDeadlock(firstAttempt)).toBe(true)
        expect(transactionSpy).toHaveBeenCalledTimes(2)
      } finally {
        rival.release(true)
        transactionSpy.mockRestore()
      }
    }

    it('SR-M-2: confirmPayout is the victim of a real deadlock → it retries and confirms once', async () => {
      const H = freshHash()
      const p = await seedPayout()
      await runIntoDeadlock(
        {
          lockedFirst: { table: 'transactions', id: p.payoutTxId },
          lockedSecond: { table: 'payout_requests', id: p.requestId! },
        },
        () => svc.confirmPayout(p.payoutTxId, ADMIN.id, ADMIN, { method: 'CRYPTO', txHash: H }),
      )
      expect(await statusOf(p.payoutTxId)).toBe('PAID')
      expect(await requestOf(p.requestId!)).toMatchObject({ status: 'PAID', txHash: H })
      expect(await confirmedFor(p)).toHaveLength(1)
      expect(await registryFor(H)).toHaveLength(1)
    }, 30_000)

    it('SR-M-2: the payout cascade is the victim of a real deadlock → it retries and settles once', async () => {
      const H = freshHash()
      const p = await seedPayout()
      const restoreAdmins = await isolateSoleAdmin(dbSvc.db, ADMIN.id)
      try {
        await runIntoDeadlock(
          {
            lockedFirst: { table: 'payout_requests', id: p.requestId! },
            lockedSecond: { table: 'transactions', id: p.payoutTxId },
          },
          () => svc.manualConfirmPayout(p.requestId!, 'ADMIN_USDT', ADMIN, { txHash: H }),
        )
      } finally {
        await restoreAdmins()
      }
      expect(await statusOf(p.payoutTxId)).toBe('PAID')
      expect(await requestOf(p.requestId!)).toMatchObject({ status: 'PAID', txHash: H })
      expect(await confirmedFor(p)).toHaveLength(1)
      expect(await registryFor(H)).toHaveLength(1)
    }, 30_000)
  },
)
