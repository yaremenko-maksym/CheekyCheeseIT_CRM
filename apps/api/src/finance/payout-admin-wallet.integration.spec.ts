import { Global, Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { consumedTxHashes, payoutRequests, projects, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { TransactionsService } from './transactions.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { withDerivedMinorUnits, type ScriptedVerification } from './__test-helpers__/etherscan-fake'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { EtherscanService, type DepositVerification } from './etherscan.service'
import { creditsHolding, debitsHolding } from './holding'
import type { NbuCurrencyService } from './nbu-currency.service'
import { withPeriodMonth } from './period-month.util'

/**
 * Company-account removal S2 (leaf L-A) over a REAL PostgreSQL scratch DB (never crm_db): every
 * payout lands with the sole ADMIN `A`, credited by exactly ONE `PAYOUT_CONFIRMED` row.
 *
 *   AC5  a request whose stored wallet is a company wallet or A's former wallet → 409
 *        FINANCE_PAYOUT_WALLET_NOT_CURRENT, nothing written, the request stays PENDING.
 *   AC6  A without a USDT wallet → FINANCE_ADMIN_WALLET_NOT_SET, at create and at pay.
 *   AC7  for each entry point (on-chain pay; manual CASH / ADMIN_USDT; confirmPayout by ADMIN;
 *        confirmPayout by a MANAGER picking himself): the requester's HOLDING falls once, the
 *        recipient's rises once, no other HOLDING moves, one credit row copying the PAYOUT's
 *        period / manager snapshot / project / tx_date; a second settlement is refused with the
 *        claim error in both orders; a forced 23505 on the per-request index maps to it too.
 *   AC9  (integration half) the request's creation instant reaches the verifier as `notBefore`,
 *        and a transfer older than the request is refused.
 *
 * The Etherscan layer is a scripted fake; DB, cascade and confirmation are real.
 *
 * Run (NEVER against crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_s2_la \
 *     pnpm --filter @crm/api exec vitest run src/finance/payout-admin-wallet.integration.spec.ts
 */

const A_WALLET = '0xA11CE00000000000000000000000000000000A11'
const FORMER_WALLET = '0xf0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0'
const COMPANY_WALLET = '0xc0ffee0000000000000000000000000000000abc'

const base = {
  avatarUrl: null,
  seniorSharePercent: 26,
  legalFullName: null,
} as const
const SENIOR: SessionUser = {
  ...base,
  id: 'a5200000-0000-4000-aa00-000000000001',
  email: 'la-senior@test.spec',
  displayName: 'LA Senior',
  role: 'SENIOR',
  locale: 'uk',
}
const ADMIN: SessionUser = {
  ...base,
  id: 'a5200000-0000-4000-aa00-000000000002',
  email: 'la-admin@test.spec',
  displayName: 'LA Admin',
  role: 'ADMIN',
  seniorSharePercent: 0,
  locale: 'uk',
}
const MANAGER: SessionUser = {
  ...base,
  id: 'a5200000-0000-4000-aa00-000000000003',
  email: 'la-manager@test.spec',
  displayName: 'LA Manager',
  role: 'MANAGER',
  seniorSharePercent: 0,
  locale: 'uk',
}
const ALL = [SENIOR, ADMIN, MANAGER]
const USER_IDS = ALL.map((u) => u.id)
const PROJECT_ID = 'a5200000-0000-4000-bb00-000000000001'

const verifyScript = new Map<string, ScriptedVerification>()
const verifyCalls: Array<{ txHash: string; to: string | null; notBefore?: Date | undefined }> = []
const fakeEtherscan: Pick<EtherscanService, 'verifyDeposit'> = {
  verifyDeposit: (txHash, to, _threshold, opts): Promise<DepositVerification> => {
    verifyCalls.push({ txHash, to, notBefore: opts?.notBefore })
    return Promise.resolve(withDerivedMinorUnits(verifyScript.get(txHash)))
  },
}
const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20261216' }),
}
const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
} as never

let pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool, db: drizzle(pool, { schema }) })
        // The real hooks would open a second pool from ConfigService; the spec owns this one.
        Object.defineProperty(instance, 'onModuleInit', { value: () => Promise.resolve() })
        Object.defineProperty(instance, 'onModuleDestroy', { value: () => Promise.resolve() })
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
          documentsService: {} as never,
          nbuCurrencyService: fakeNbu as NbuCurrencyService,
          etherscanService: fakeEtherscan as EtherscanService,
        }),
      inject: [DatabaseService],
    },
  ],
})
class PayoutTestModule {}

interface Seeded {
  requestId: string
  payoutTxId: string
  payable: number
  periodMonth: string | null
}

describe.skipIf(!hasDatabaseUrl())('S2 — payouts land with the sole admin (real DB)', () => {
  let svc: TransactionsService
  let dbSvc: DatabaseService
  let restoreAdmins: (() => Promise<void>) | null = null
  let hashSeq = 0

  const nextHash = () => '0x' + (++hashSeq).toString(16).padStart(64, 'a')
  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => 'resolved',
      (e: { response?: { code?: string } }) => e.response?.code ?? String(e),
    )

  async function clearAll() {
    const db = dbSvc.db
    await db
      .delete(transactions)
      .where(
        or(
          inArray(transactions.createdBy, USER_IDS),
          inArray(transactions.senderId, USER_IDS),
          inArray(transactions.receiverId, USER_IDS),
        ),
      )
    await db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, USER_IDS))
    await sweepOrphanConsumedTxHashes(dbSvc)
  }

  async function setAdminWallet(wallet: string | null) {
    await dbSvc.db.update(users).set({ walletUsdtErc20: wallet }).where(eq(users.id, ADMIN.id))
  }

  /** A validated SENIOR_INCOME with the manager snapshot, batched into a payout request. */
  async function seedPayout(amount = '1000'): Promise<Seeded> {
    const [income] = await dbSvc.db
      .insert(transactions)
      .values(
        withPeriodMonth({
          type: 'SENIOR_INCOME',
          status: 'VALIDATED',
          amount,
          currency: 'USDT',
          receiverId: SENIOR.id,
          projectId: PROJECT_ID,
          seniorSharePercent: 26,
          managerId: MANAGER.id,
          managerSharePercent: 10,
          managerSharePercentSource: 'USER_DEFAULT',
          txDate: new Date(),
          createdBy: SENIOR.id,
        }),
      )
      .returning()
    const pr = await svc.createPayoutRequest([income!.id], SENIOR)
    const payout = await dbSvc.db.query.transactions.findFirst({
      where: and(eq(transactions.payoutRequestId, pr.id), eq(transactions.type, 'PAYOUT')),
    })
    return {
      requestId: pr.id,
      payoutTxId: payout!.id,
      payable: parseFloat(pr.payableAmount),
      periodMonth: income!.periodMonth,
    }
  }

  /** HOLDING per test user, in USDT (every row here is USDT): the shared received/paid sets. */
  async function holdings(): Promise<Record<string, number>> {
    const rows = await dbSvc.db
      .select({
        id: transactions.id,
        type: transactions.type,
        amount: transactions.amount,
        currency: transactions.currency,
        senderId: transactions.senderId,
        receiverId: transactions.receiverId,
        fundingSource: transactions.fundingSource,
        txDate: transactions.txDate,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.status, 'PAID'),
          isNull(transactions.deletedAt),
          or(inArray(transactions.senderId, USER_IDS), inArray(transactions.receiverId, USER_IDS)),
        ),
      )
    const out: Record<string, number> = {}
    for (const id of USER_IDS) {
      out[id] = rows.reduce(
        (sum, r) =>
          sum +
          (creditsHolding(r, id) ? parseFloat(r.amount) : 0) -
          (debitsHolding(r, id) ? parseFloat(r.amount) : 0),
        0,
      )
    }
    return out
  }

  const credits = (requestId: string) =>
    dbSvc.db
      .select()
      .from(transactions)
      .where(
        and(eq(transactions.payoutRequestId, requestId), eq(transactions.type, 'PAYOUT_CONFIRMED')),
      )

  const payoutOf = async (s: Seeded) =>
    (await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, s.payoutTxId) }))!
  const requestOf = async (s: Seeded) =>
    (await dbSvc.db.query.payoutRequests.findFirst({
      where: eq(payoutRequests.id, s.requestId),
    }))!

  function scriptValid(payable: number): string {
    const hash = nextHash()
    verifyScript.set(hash, {
      found: true,
      toMatches: true,
      confirmed: true,
      confirmations: 12,
      amountUsdt: payable,
    })
    return hash
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [PayoutTestModule] }).compile()
    await moduleRef.init()
    svc = moduleRef.get(TransactionsService)
    dbSvc = moduleRef.get(DatabaseService)
    const db = dbSvc.db

    // The per-request credit index ships in S2's staged DDL; the scratch DB gets it here.
    await pool!.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_transactions_payout_confirmed_per_request ON transactions (payout_request_id) WHERE type = 'PAYOUT_CONFIRMED' AND payout_request_id IS NOT NULL;`,
    )

    await clearAll()
    await db.delete(projects).where(eq(projects.id, PROJECT_ID))
    await db.delete(users).where(inArray(users.id, USER_IDS))
    await db.insert(users).values(
      ALL.map((u) => ({
        id: u.id,
        email: u.email,
        displayName: u.displayName,
        role: u.role,
        googleId: `test-google-${u.id}`,
      })),
    )
    await pool!.query(
      `INSERT INTO projects (id, name, company_name, domain, start_date, senior_id, rate, status, manager_id)
       VALUES ($1, 'LA payout', 'LA Co', 'Other', now(), $2, 1000, 'ACTIVE', $3)`,
      [PROJECT_ID, SENIOR.id, MANAGER.id],
    )
  }, 60_000)

  beforeEach(async () => {
    restoreAdmins = await isolateSoleAdmin(dbSvc.db, ADMIN.id)
    await setAdminWallet(A_WALLET)
    await clearAll()
    verifyScript.clear()
    verifyCalls.length = 0
  })

  afterEach(async () => {
    await restoreAdmins?.()
    restoreAdmins = null
  })

  afterAll(async () => {
    try {
      await clearAll()
      await dbSvc.db.delete(projects).where(eq(projects.id, PROJECT_ID))
      await dbSvc.db.delete(users).where(inArray(users.id, USER_IDS))
    } finally {
      await pool?.end()
    }
  }, 30_000)

  // ── Contract 1: the request names A's wallet ────────────────────────────────
  it('a new request stores the sole admin wallet, lowercased', async () => {
    const s = await seedPayout()
    expect((await requestOf(s)).contractAddress).toBe(A_WALLET.toLowerCase())
  })

  // ── AC6 ────────────────────────────────────────────────────────────────────
  it('AC6: no admin wallet → FINANCE_ADMIN_WALLET_NOT_SET at create, nothing written', async () => {
    await setAdminWallet(null)
    await expect(codeOf(seedPayout())).resolves.toBe('FINANCE_ADMIN_WALLET_NOT_SET')
    const left = await dbSvc.db
      .select({ id: payoutRequests.id })
      .from(payoutRequests)
      .where(eq(payoutRequests.seniorId, SENIOR.id))
    expect(left).toEqual([])
  })

  it('AC6: wallet cleared after create → FINANCE_ADMIN_WALLET_NOT_SET at pay, still PENDING', async () => {
    const s = await seedPayout()
    await setAdminWallet(null)
    const hash = scriptValid(s.payable)
    await expect(codeOf(svc.payPayoutRequest(s.requestId, hash, SENIOR))).resolves.toBe(
      'FINANCE_ADMIN_WALLET_NOT_SET',
    )
    expect((await requestOf(s)).status).toBe('PENDING')
    expect(verifyCalls).toEqual([])
  })

  // ── AC5 ────────────────────────────────────────────────────────────────────
  it.each([
    ['a company wallet', COMPANY_WALLET],
    ["A's former wallet", FORMER_WALLET],
  ])('AC5: a request stored for %s → 409 WALLET_NOT_CURRENT, nothing written', async (_l, w) => {
    const s = await seedPayout()
    await dbSvc.db
      .update(payoutRequests)
      .set({ contractAddress: w })
      .where(eq(payoutRequests.id, s.requestId))
    const before = await holdings()
    const hash = scriptValid(s.payable)
    await expect(codeOf(svc.payPayoutRequest(s.requestId, hash, SENIOR))).resolves.toBe(
      'FINANCE_PAYOUT_WALLET_NOT_CURRENT',
    )
    expect(verifyCalls).toEqual([])
    expect((await requestOf(s)).status).toBe('PENDING')
    expect((await payoutOf(s)).status).toBe('PENDING_PAYMENT')
    expect(await credits(s.requestId)).toEqual([])
    expect(await holdings()).toEqual(before)
  })

  it("AC5: A's wallet changed after create → the old request is refused 409", async () => {
    const s = await seedPayout()
    await setAdminWallet(FORMER_WALLET)
    const hash = scriptValid(s.payable)
    await expect(codeOf(svc.payPayoutRequest(s.requestId, hash, SENIOR))).resolves.toBe(
      'FINANCE_PAYOUT_WALLET_NOT_CURRENT',
    )
    expect((await requestOf(s)).status).toBe('PENDING')
  })

  it('verifies against A wallet with the request creation instant as notBefore', async () => {
    const s = await seedPayout()
    await svc.payPayoutRequest(s.requestId, scriptValid(s.payable), SENIOR)
    expect(verifyCalls).toHaveLength(1)
    expect(verifyCalls[0]!.to!.toLowerCase()).toBe(A_WALLET.toLowerCase())
    expect(verifyCalls[0]!.notBefore).toEqual((await requestOf(s)).createdAt)
  })

  // ── Issue #1709: no Etherscan key in production ─────────────────────────────
  it('no key in production: 503 VERIFIER_UNAVAILABLE, no hash claimed, nothing written', async () => {
    const s = await seedPayout()
    const before = await holdings()
    const hash = nextHash()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const keyless = makeTransactionsService({
      db: dbSvc,
      invoicesService: stubInvoices,
      documentsService: {} as never,
      nbuCurrencyService: fakeNbu as NbuCurrencyService,
      etherscanService: new EtherscanService(
        new ConfigService({ NODE_ENV: 'production', ETHERSCAN_API_KEY: '' }),
      ),
    })

    await expect(keyless.payPayoutRequest(s.requestId, hash, SENIOR)).rejects.toMatchObject({
      status: 503,
      response: { code: 'FINANCE_TX_VERIFIER_UNAVAILABLE' },
    })

    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
    expect(await requestOf(s)).toMatchObject({ status: 'PENDING', txHash: null })
    expect(await payoutOf(s)).toMatchObject({ status: 'PENDING_PAYMENT', txHash: null })
    expect(await credits(s.requestId)).toEqual([])
    expect(await holdings()).toEqual(before)
    const claims = await dbSvc.db
      .select()
      .from(consumedTxHashes)
      .where(eq(consumedTxHashes.txHash, hash))
    expect(claims).toEqual([])

    // The hash was not burnt: the same one settles the request once the verifier answers.
    verifyScript.set(hash, {
      found: true,
      toMatches: true,
      confirmed: true,
      confirmations: 12,
      amountUsdt: s.payable,
    })
    await svc.payPayoutRequest(s.requestId, hash, SENIOR)
    expect((await requestOf(s)).status).toBe('PAID')
  })

  // ── AC9 (integration half) ───────────────────────────────────────────────────
  it('AC9: a transfer older than the request → FINANCE_PAYOUT_TX_BEFORE_REQUEST, still PENDING', async () => {
    const s = await seedPayout()
    const hash = nextHash()
    verifyScript.set(hash, {
      found: true,
      toMatches: true,
      confirmed: false,
      predatesNotBefore: true,
      amountUsdt: s.payable,
    })
    await expect(codeOf(svc.payPayoutRequest(s.requestId, hash, SENIOR))).resolves.toBe(
      'FINANCE_PAYOUT_TX_BEFORE_REQUEST',
    )
    expect((await requestOf(s)).status).toBe('PENDING')
    expect(await credits(s.requestId)).toEqual([])
  })

  // ── AC7: one credit per request, through every entry point ─────────────────
  type Family = 'cascade' | 'confirm'
  interface Entry {
    name: string
    family: Family
    receiver: string
    label: string
    settle: (s: Seeded) => Promise<unknown>
  }
  const ENTRIES: Entry[] = [
    {
      name: 'on-chain pay',
      family: 'cascade',
      receiver: ADMIN.id,
      label: 'PAYOUT_METHOD:CRYPTO',
      settle: (s) => svc.payPayoutRequest(s.requestId, scriptValid(s.payable), SENIOR),
    },
    {
      name: 'manual CASH',
      family: 'cascade',
      receiver: ADMIN.id,
      label: 'PAYOUT_METHOD:CASH',
      settle: (s) => svc.manualConfirmPayout(s.requestId, 'CASH', ADMIN),
    },
    {
      name: 'manual ADMIN_USDT',
      family: 'cascade',
      receiver: ADMIN.id,
      label: 'PAYOUT_METHOD:ADMIN_USDT',
      settle: (s) => svc.manualConfirmPayout(s.requestId, 'ADMIN_USDT', ADMIN),
    },
    {
      name: 'confirmPayout by ADMIN',
      family: 'confirm',
      receiver: ADMIN.id,
      label: 'PAYOUT_METHOD:CASH',
      settle: (s) => svc.confirmPayout(s.payoutTxId, ADMIN.id, ADMIN, { method: 'CASH' }),
    },
    {
      name: 'confirmPayout by a MANAGER picking himself',
      family: 'confirm',
      receiver: MANAGER.id,
      label: 'PAYOUT_METHOD:CASH',
      settle: (s) => svc.confirmPayout(s.payoutTxId, MANAGER.id, MANAGER, { method: 'CASH' }),
    },
  ]
  const claimCode = (f: Family) =>
    f === 'cascade' ? 'FINANCE_PAYOUT_REQUEST_ALREADY_PAID' : 'FINANCE_PAYOUT_NOT_PENDING_PAYMENT'
  // A settlement of the OTHER family, for the race in both orders.
  const rivalOf = (e: Entry): Entry => ENTRIES[e.family === 'cascade' ? 3 : 1]!

  describe.each(ENTRIES)('AC7 — $name', (entry) => {
    it('moves exactly the requester down and the recipient up, once, with one copied credit row', async () => {
      const s = await seedPayout()
      const before = await holdings()
      await entry.settle(s)
      const after = await holdings()

      const delta = Object.fromEntries(USER_IDS.map((id) => [id, after[id]! - before[id]!]))
      const expected = Object.fromEntries(USER_IDS.map((id) => [id, 0]))
      expected[SENIOR.id] = -s.payable
      expected[entry.receiver] = s.payable
      for (const id of USER_IDS) expect(delta[id]).toBeCloseTo(expected[id]!, 6)

      const payout = await payoutOf(s)
      expect(payout.status).toBe('PAID')
      expect(payout.fundingSource).toBeNull()
      const rows = await credits(s.requestId)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({
        status: 'PAID',
        senderId: null,
        senderLabel: entry.label,
        receiverId: entry.receiver,
        recipientId: entry.receiver,
        amount: payout.amount,
        currency: payout.currency,
        projectId: payout.projectId,
        periodMonth: payout.periodMonth,
        managerId: payout.managerId,
        managerSharePercent: payout.managerSharePercent,
        managerSharePercentSource: payout.managerSharePercentSource,
        txDate: payout.txDate,
      })
      expect(payout.periodMonth).toBe(s.periodMonth)
      expect(payout.managerId).toBe(MANAGER.id)
      expect(payout.projectId).toBe(PROJECT_ID)
      expect((await requestOf(s)).status).toBe('PAID')
    })

    it('a second settlement through the same entry point is refused with the claim error', async () => {
      const s = await seedPayout()
      await entry.settle(s)
      const before = await holdings()
      await expect(codeOf(entry.settle(s))).resolves.toBe(claimCode(entry.family))
      expect(await credits(s.requestId)).toHaveLength(1)
      expect(await holdings()).toEqual(before)
    })

    it('this entry first, then the rival path: the rival is refused', async () => {
      const rival = rivalOf(entry)
      const s = await seedPayout()
      await entry.settle(s)
      await expect(codeOf(rival.settle(s))).resolves.toBe(claimCode(rival.family))
      expect(await credits(s.requestId)).toHaveLength(1)
    })

    it('the rival path first, then this entry: this entry is refused', async () => {
      const rival = rivalOf(entry)
      const s = await seedPayout()
      await rival.settle(s)
      await expect(codeOf(entry.settle(s))).resolves.toBe(claimCode(entry.family))
      expect(await credits(s.requestId)).toHaveLength(1)
    })

    it('a forced 23505 on the per-request credit index maps to the claim error, nothing written', async () => {
      const s = await seedPayout()
      const payout = await payoutOf(s)
      // A credit row already booked for this request (the index's own scenario).
      await dbSvc.db.insert(transactions).values({
        type: 'PAYOUT_CONFIRMED',
        status: 'PAID',
        amount: payout.amount,
        currency: payout.currency,
        receiverId: ADMIN.id,
        recipientId: ADMIN.id,
        payoutRequestId: s.requestId,
        periodMonth: payout.periodMonth,
        txDate: payout.txDate,
        createdBy: ADMIN.id,
      })
      const before = await holdings()
      await expect(codeOf(entry.settle(s))).resolves.toBe(claimCode(entry.family))
      expect(await credits(s.requestId)).toHaveLength(1)
      expect((await requestOf(s)).status).toBe('PENDING')
      expect((await payoutOf(s)).status).toBe('PENDING_PAYMENT')
      expect(await holdings()).toEqual(before)
    })
  })
})
