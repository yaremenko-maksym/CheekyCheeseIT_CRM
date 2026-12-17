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
import { and, eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import type { InvoicesService } from '../invoices/invoices.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import { consumedTxHashes, payoutRequests, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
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
  },
)
