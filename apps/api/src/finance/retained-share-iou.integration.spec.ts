import { Global, Module } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import cookie from '@fastify/cookie'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { KOSTYA_ID, MAKSYM_ID } from '@crm/shared'

import { JwtAuthGuard } from '../auth/jwt.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { DatabaseService } from '../database/database.service'
import {
  companyAccount,
  payoutRequests,
  pendingObligations,
  projects,
  transactions,
  users,
} from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { computeCompanyAccountBalanceFromLedger } from './company-account-balance'
import type { DepositVerification, EtherscanService } from './etherscan.service'
import { sweepOrphanConsumedTxHashes } from './__test-helpers__/consumed-tx-hashes'
import { withDerivedMinorUnits, type ScriptedVerification } from './__test-helpers__/etherscan-fake'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import type { NbuCurrencyService } from './nbu-currency.service'
import { PendingSettlementController } from './pending-settlement.controller'
import { PendingSettlementService } from './pending-settlement.service'
import { withPeriodMonth } from './period-month.util'
import { RETAINED_SHARE_FUNDING_SOURCE } from './retained-share.util'
import { resolveTransactionDate } from './transaction-date.util'
import { TransactionsService } from './transactions.service'
import { adminPayoutCredit } from './__test-helpers__/admin-payout-credit'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import { ZodExceptionFilter } from '../zod-exception.filter'

/**
 * Owner decision 2026-12-05 (PR #1592 follow-up) — REAL-DB + real-HTTP integration.
 *
 * The payer of a drop-project income keeps its own share before it transfers the rest to the
 * company (`createPayoutRequest`: payable = gross × (1 − kept%)). The payout cascade still books an
 * IOU for that same share. Such an IOU is a bookkeeping record only: booked settled-by-retention
 * (status PAID, `funding_source = 'RETAINED'`, obligation CANCELLED), never counted as owed, and
 * refused on every settle path — also for an old row booked before this fix (dynamic predicate:
 * the IOU's recipient is the payer of its payout request). An IOU for a share the payer did NOT
 * keep is unchanged.
 */

const CODE = 'FINANCE_OBLIGATION_RETAINED_SHARE_NOT_PAYABLE'
const JWT_SECRET = 'retained-share-iou-integration-32chars'
const WALLET = '0x' + '7'.repeat(40)
const THRESHOLD = 12

const SENIOR: SessionUser = {
  id: 'cb7a0000-0000-4000-bb00-000000000001',
  email: 'riou-senior@test.spec',
  displayName: 'RIOU Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const DROP: SessionUser = {
  ...SENIOR,
  id: 'cb7a0000-0000-4000-bb00-000000000002',
  email: 'riou-drop@test.spec',
  displayName: 'RIOU Drop',
  role: 'DROP',
}
const ADMIN_MAKSYM: SessionUser = {
  ...SENIOR,
  id: MAKSYM_ID,
  email: 'riou-maksym@test.spec',
  displayName: 'RIOU Maksym',
  role: 'ADMIN',
  seniorSharePercent: 0,
}
const ADMIN_KOSTYA: SessionUser = {
  ...ADMIN_MAKSYM,
  id: KOSTYA_ID,
  email: 'riou-kostya@test.spec',
  displayName: 'RIOU Kostya',
}
const OWN_USERS = [SENIOR, DROP]
const OWN_USER_IDS = OWN_USERS.map((u) => u.id)
const DROP_PROJECT = 'cb7a0000-0000-4000-dd00-000000000001'
const ACCOUNT_ID = 'cb7a0000-0000-4000-cc00-000000000001'
const DROP_SHARE = 5
const SENIOR_SHARE = 26

const verifyScript = new Map<string, ScriptedVerification>()
const fakeEtherscan: Pick<EtherscanService, 'verifyDeposit'> = {
  verifyDeposit: (txHash: string): Promise<DepositVerification> =>
    Promise.resolve(withDerivedMinorUnits(verifyScript.get(txHash))),
}
const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20260620' }),
}
const stubInvoices = {
  autoCreateForPayout: () => Promise.resolve(),
  autoCreateForSeniorPayout: () => Promise.resolve(),
  autoCreateForSalary: () => Promise.resolve(),
} as never

let _pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        _pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool: _pool, db: drizzle(_pool, { schema }) })
        Object.defineProperty(instance, 'onModuleInit', {
          value: () => Promise.resolve(),
          configurable: true,
        })
        Object.defineProperty(instance, 'onModuleDestroy', {
          value: () => _pool?.end() ?? Promise.resolve(),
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
  imports: [TestDatabaseModule, JwtModule.register({ secret: JWT_SECRET })],
  controllers: [PendingSettlementController],
  providers: [
    Reflector,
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
    {
      provide: PendingSettlementService,
      useFactory: (db: DatabaseService) =>
        new PendingSettlementService(db, stubInvoices, fakeNbu as NbuCurrencyService),
      inject: [DatabaseService],
    },
    {
      provide: APP_GUARD,
      useFactory: (jwtSvc: JwtService, reflector: Reflector) => new JwtAuthGuard(jwtSvc, reflector),
      inject: [JwtService, Reflector],
    },
  ],
})
class RetainedShareTestModule {}

const ADMIN_PERSONAL = (receipt: string) => ({
  fundingSource: 'ADMIN_PERSONAL' as const,
  payerAdminId: ADMIN_MAKSYM.id,
  receiptExternalUrl: `https://etherscan.io/tx/0x${Buffer.from(receipt).toString('hex').padStart(64, '0')}`,
})
const COMPANY_ACCOUNT = (receipt: string) => ({
  fundingSource: 'COMPANY_ACCOUNT' as const,
  receiptExternalUrl: `https://etherscan.io/tx/0x${Buffer.from(receipt).toString('hex').padStart(64, '0')}`,
})

describe.skipIf(!hasDatabaseUrl())(
  'retained-share IOU is a record only (real DB, real HTTP)',
  () => {
    let app: NestFastifyApplication
    let jwt: JwtService
    let dbSvc: DatabaseService
    let svc: TransactionsService
    let settleSvc: PendingSettlementService
    let hashSeq = 0

    async function clearLedger() {
      const db = dbSvc.db
      await db
        .delete(pendingObligations)
        .where(inArray(pendingObligations.creditorUserId, OWN_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.createdBy, OWN_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.receiverId, OWN_USER_IDS))
      await db.delete(transactions).where(inArray(transactions.senderId, OWN_USER_IDS))
      await db.delete(payoutRequests).where(inArray(payoutRequests.seniorId, OWN_USER_IDS))
      await sweepOrphanConsumedTxHashes(dbSvc)
    }

    /**
     * The payer bundles VALIDATED incomes on the drop project and pays the company on-chain. An
     * income without both share snapshots is a legacy row (the payout sizes from the live shares);
     * `snapshot` stamps both. `beforePay` runs between the request and the payment.
     */
    async function payOwnIncome(
      payer: SessionUser,
      gross: number | number[],
      opts: { snapshot?: boolean; beforePay?: () => Promise<unknown> } = {},
    ): Promise<{ payoutId: string; payable: number; income: number }> {
      const incomes = await dbSvc.db
        .insert(transactions)
        .values(
          (Array.isArray(gross) ? gross : [gross]).map((amount) =>
            withPeriodMonth({
              type: payer.role === 'DROP' ? 'DROP_INCOME' : 'SENIOR_INCOME',
              status: 'VALIDATED',
              amount: String(amount),
              currency: 'USDT',
              senderLabel: 'RIOU Corp',
              receiverId: payer.id,
              recipientId: payer.id,
              projectId: DROP_PROJECT,
              ...(payer.role === 'SENIOR' || opts.snapshot
                ? { seniorSharePercent: SENIOR_SHARE }
                : {}),
              ...(opts.snapshot ? { dropSharePercent: DROP_SHARE } : {}),
              createdBy: payer.id,
              txDate: resolveTransactionDate(null),
            }),
          ),
        )
        .returning()
      const pr = await svc.createPayoutRequest(
        incomes.map((i) => i.id),
        payer,
      )
      await opts.beforePay?.()
      const payable = parseFloat(pr.payableAmount)
      hashSeq += 1
      const hash = '0x' + hashSeq.toString(16).padStart(64, 'a')
      verifyScript.set(hash, {
        found: true,
        toMatches: true,
        confirmed: true,
        confirmations: THRESHOLD,
        amountUsdt: payable,
      })
      await svc.payPayoutRequest(pr.id, hash, payer)
      return { payoutId: pr.id, payable, income: parseFloat(pr.incomeAmount) }
    }

    /** Every IOU of one type booked for a payout, retained part first. */
    async function iouParts(
      payoutId: string,
      type: 'DROP_PENDING_PAYOUT' | 'SENIOR_PENDING_PAYOUT',
    ) {
      const rows = await dbSvc.db.query.transactions.findMany({
        where: and(eq(transactions.payoutRequestId, payoutId), eq(transactions.type, type)),
      })
      const parts = await Promise.all(
        rows.map(async (tx) => ({
          tx,
          obligation: (await dbSvc.db.query.pendingObligations.findFirst({
            where: eq(pendingObligations.sourceTransactionId, tx.id),
          }))!,
        })),
      )
      return parts.sort((a, b) =>
        a.tx.fundingSource === RETAINED_SHARE_FUNDING_SOURCE
          ? -1
          : b.tx.fundingSource === RETAINED_SHARE_FUNDING_SOURCE
            ? 1
            : 0,
      )
    }

    const setSeniorShare = (percent: number) =>
      dbSvc.db.update(users).set({ seniorSharePercent: percent }).where(eq(users.id, SENIOR.id))

    async function iou(payoutId: string, type: 'DROP_PENDING_PAYOUT' | 'SENIOR_PENDING_PAYOUT') {
      const tx = await dbSvc.db.query.transactions.findFirst({
        where: and(eq(transactions.payoutRequestId, payoutId), eq(transactions.type, type)),
      })
      expect(tx, `${type} booked for payout ${payoutId}`).toBeTruthy()
      const obligation = await dbSvc.db.query.pendingObligations.findFirst({
        where: eq(pendingObligations.sourceTransactionId, tx!.id),
      })
      expect(obligation, `obligation for ${type}`).toBeTruthy()
      return { tx: tx!, obligation: obligation! }
    }

    /** Rewrites a retained IOU to the shape it had before this fix: open, unmarked. */
    async function revertToLegacyShape(iouId: string) {
      await dbSvc.db
        .update(transactions)
        .set({ status: 'PENDING_PAYMENT', fundingSource: null })
        .where(eq(transactions.id, iouId))
      await dbSvc.db
        .update(pendingObligations)
        .set({ status: 'PENDING' })
        .where(eq(pendingObligations.sourceTransactionId, iouId))
    }

    // S2 (D9): a settled payout now credits the sole ADMIN (PAYOUT_CONFIRMED), not the company.
    const balance = async () =>
      (await computeCompanyAccountBalanceFromLedger(dbSvc.db)) +
      (await adminPayoutCredit(dbSvc.db, MAKSYM_ID))
    const settleHttp = (iouId: string, body: object) =>
      app.inject({
        method: 'POST',
        url: `/api/pending-settlements/by-source-transaction/${iouId}/settle-admin`,
        payload: body,
        cookies: {
          jwt: jwt.sign(
            { id: ADMIN_MAKSYM.id, email: ADMIN_MAKSYM.email, role: 'ADMIN' },
            { secret: JWT_SECRET },
          ),
        },
      })

    /**
     * S2 (D8): the settle body schema accepts only ADMIN_PERSONAL, so a COMPANY_ACCOUNT body is
     * refused with a 400 before the service runs, and the IOU stays open.
     */
    async function expectCompanyBodyRefused(iouId: string) {
      const res = await settleHttp(iouId, COMPANY_ACCOUNT('refused'))
      expect(res.statusCode).toBe(400)
      const row = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, iouId),
      })
      expect(row!.status).toBe('PENDING_PAYMENT')
    }

    /** Every settle path refuses the IOU with the new code, and nothing changes. */
    async function expectRefusedEverywhere(iouId: string, obligationId: string) {
      const txBefore = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, iouId),
      })
      const obBefore = await dbSvc.db.query.pendingObligations.findFirst({
        where: eq(pendingObligations.id, obligationId),
      })
      const balanceBefore = await balance()
      const refusal = expect.objectContaining({
        status: 400,
        response: expect.objectContaining({ code: CODE }),
      })
      await expect(
        settleSvc.settleByAdminSourceTransaction(iouId, ADMIN_MAKSYM, ADMIN_PERSONAL('ap')),
      ).rejects.toEqual(refusal)
      await expect(
        settleSvc.settleByAdminSourceTransaction(iouId, ADMIN_MAKSYM, COMPANY_ACCOUNT('ca')),
      ).rejects.toEqual(refusal)
      await expect(
        settleSvc.settleByAdmin(obligationId, ADMIN_MAKSYM, ADMIN_PERSONAL('ob')),
      ).rejects.toEqual(refusal)
      await expect(settleSvc.settleByAdmin(obligationId, ADMIN_MAKSYM)).rejects.toEqual(refusal)

      const http = await settleHttp(iouId, ADMIN_PERSONAL('http'))
      expect(http.statusCode).toBe(400)
      expect(http.json()).toMatchObject({ code: CODE })

      expect(
        await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, iouId) }),
      ).toEqual(txBefore)
      expect(
        await dbSvc.db.query.pendingObligations.findFirst({
          where: eq(pendingObligations.id, obligationId),
        }),
      ).toEqual(obBefore)
      expect(await balance()).toBeCloseTo(balanceBefore, 6)
    }

    beforeAll(async () => {
      // The real RolesGuard; vitest emits no decorator metadata, so its Reflector is passed by hand.
      const moduleRef = await Test.createTestingModule({
        imports: [RetainedShareTestModule],
      })
        .overrideGuard(RolesGuard)
        .useValue(new RolesGuard(new Reflector()))
        .compile()
      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
      await app.register(cookie, { secret: 'retained-share-iou-cookie-secret' })
      app.setGlobalPrefix('api')
      // As main.ts does: a refused body is a 400, not an unmapped ZodError 500.
      app.useGlobalFilters(new ZodExceptionFilter())
      await app.init()
      await app.getHttpAdapter().getInstance().ready()
      jwt = moduleRef.get(JwtService)
      dbSvc = app.get(DatabaseService)
      svc = app.get(TransactionsService)
      settleSvc = app.get(PendingSettlementService)

      const db = dbSvc.db
      await db.delete(projects).where(eq(projects.id, DROP_PROJECT))
      await clearLedger()
      await db.delete(users).where(inArray(users.id, OWN_USER_IDS))
      await db
        .insert(users)
        .values(
          [...OWN_USERS, ADMIN_MAKSYM, ADMIN_KOSTYA].map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            role: u.role,
            seniorSharePercent: u.seniorSharePercent,
            ...(u.role === 'DROP' ? { dropSharePercent: DROP_SHARE } : {}),
            googleId: `test-google-${u.id}`,
          })),
        )
        .onConflictDoNothing()
      await db.insert(projects).values({
        id: DROP_PROJECT,
        name: 'RIOU Drop Project',
        companyName: 'RIOU Corp',
        domain: 'fintech',
        startDate: new Date('2025-01-01'),
        seniorId: SENIOR.id,
        dropId: DROP.id,
        currency: 'USDT',
        rate: 1000,
      })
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
          updatedBy: ADMIN_MAKSYM.id,
        })
      }
    }, 30_000)

    beforeEach(async () => {
      await clearLedger()
      verifyScript.clear()
    })

    // S2 (L-B, design note D11): booking and a default-payer settle resolve the sole active ADMIN.
    let restoreSoleAdmin: (() => Promise<void>) | undefined
    beforeEach(async () => {
      // S2 (D3/D9): a payout needs the sole ADMIN's USDT wallet; never rely on the seed.
      await dbSvc.db.update(users).set({ walletUsdtErc20: WALLET }).where(eq(users.id, MAKSYM_ID))
      restoreSoleAdmin = await isolateSoleAdmin(dbSvc.db, MAKSYM_ID)
    })
    afterEach(async () => {
      await restoreSoleAdmin?.()
      restoreSoleAdmin = undefined
    })

    afterAll(async () => {
      try {
        await clearLedger()
        await dbSvc.db.delete(projects).where(eq(projects.id, DROP_PROJECT))
        await dbSvc.db.delete(users).where(inArray(users.id, OWN_USER_IDS))
      } finally {
        await app?.close()
      }
    }, 15_000)

    it('DROP pays its own income: the drop IOU is booked settled-by-retention and is not owed; the senior IOU stays open', async () => {
      const gross = 1000
      const before = await balance()
      const ledgerBefore = await computeCompanyAccountBalanceFromLedger(dbSvc.db)
      const { payoutId, payable } = await payOwnIncome(DROP, gross)

      const drop = await iou(payoutId, 'DROP_PENDING_PAYOUT')
      expect(drop.tx.status).toBe('PAID')
      expect(drop.tx.fundingSource).toBe(RETAINED_SHARE_FUNDING_SOURCE)
      expect(parseFloat(drop.tx.amount)).toBeCloseTo((gross * DROP_SHARE) / 100, 6)
      expect(drop.tx.settledAmount).toBeNull()
      expect(drop.obligation.status).toBe('CANCELLED')
      expect(drop.obligation.closingTransactionId).toBeNull()

      const senior = await iou(payoutId, 'SENIOR_PENDING_PAYOUT')
      expect(senior.tx.status).toBe('PENDING_PAYMENT')
      expect(senior.tx.fundingSource).toBeNull()
      expect(senior.obligation.status).toBe('PENDING')

      const self = await svc.getDropSelfSummary(DROP)
      expect(self.pendingObligationAmount).toBe(0)
      expect(self.balance).toBe(0)
      // The retained IOU moves no money: the company holds the payable, nothing else.
      expect(await balance()).toBeCloseTo(before + payable, 6)
      // S2 (D9): the credit is the sole ADMIN's, the company ledger itself does not move.
      expect(await computeCompanyAccountBalanceFromLedger(dbSvc.db)).toBeCloseTo(ledgerBefore, 6)
      const open = await settleSvc.listAdminObligations(ADMIN_MAKSYM)
      expect(open.map((o) => o.sourceTransactionId)).not.toContain(drop.tx.id)
      expect(open.map((o) => o.sourceTransactionId)).toContain(senior.tx.id)
    })

    it('a retained drop IOU is refused on every settle path, for every funding source, and over HTTP', async () => {
      const { payoutId } = await payOwnIncome(DROP, 1000)
      const drop = await iou(payoutId, 'DROP_PENDING_PAYOUT')
      await expectRefusedEverywhere(drop.tx.id, drop.obligation.id)
      expect((await svc.getDropSelfSummary(DROP)).balance).toBe(0)
    })

    it('an OLD retained drop IOU (booked open before this fix) is refused too — no data migration needed', async () => {
      const { payoutId } = await payOwnIncome(DROP, 1000)
      const drop = await iou(payoutId, 'DROP_PENDING_PAYOUT')
      await revertToLegacyShape(drop.tx.id)
      await expectRefusedEverywhere(drop.tx.id, drop.obligation.id)
      expect((await svc.getDropSelfSummary(DROP)).balance).toBe(0)
    })

    it('SENIOR pays its own income on a drop project: the senior IOU is retained and refused (new and old shape); the drop IOU stays payable', async () => {
      const gross = 1000
      const { payoutId, payable } = await payOwnIncome(SENIOR, gross)
      expect(payable).toBeCloseTo(gross * (1 - SENIOR_SHARE / 100), 6)

      const senior = await iou(payoutId, 'SENIOR_PENDING_PAYOUT')
      expect(senior.tx.status).toBe('PAID')
      expect(senior.tx.fundingSource).toBe(RETAINED_SHARE_FUNDING_SOURCE)
      expect(senior.obligation.status).toBe('CANCELLED')
      await expectRefusedEverywhere(senior.tx.id, senior.obligation.id)
      await revertToLegacyShape(senior.tx.id)
      await expectRefusedEverywhere(senior.tx.id, senior.obligation.id)

      // The drop did not keep its share here (it went to the company), so its IOU is a real debt.
      const drop = await iou(payoutId, 'DROP_PENDING_PAYOUT')
      expect(drop.tx.status).toBe('PENDING_PAYMENT')
      expect(drop.obligation.status).toBe('PENDING')
      const res = await settleHttp(drop.tx.id, ADMIN_PERSONAL('dropok'))
      expect(res.statusCode).toBe(201)
      const settled = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, drop.tx.id),
      })
      expect(settled!.type).toBe('PAYOUT_DROP')
      expect(settled!.status).toBe('PAID')
      expect((await svc.getDropSelfSummary(DROP)).balance).toBeCloseTo(
        (gross * DROP_SHARE) / 100,
        6,
      )
    })

    it('S2 over HTTP: a COMPANY_ACCOUNT body on a senior-paid drop IOU is refused (400); the ADMIN_PERSONAL settle pays it as the sole ADMIN; the company account is not debited', async () => {
      const gross = 1000
      const dropShare = (gross * DROP_SHARE) / 100
      const { payoutId } = await payOwnIncome(SENIOR, gross)
      const drop = await iou(payoutId, 'DROP_PENDING_PAYOUT')
      const before = await balance()
      await expectCompanyBodyRefused(drop.tx.id)
      expect(await balance()).toBeCloseTo(before, 6)
      const res = await settleHttp(drop.tx.id, ADMIN_PERSONAL('dropca'))
      expect(res.statusCode).toBe(201)
      expect(await balance()).toBeCloseTo(before, 6)
      const settled = await dbSvc.db.query.transactions.findFirst({
        where: eq(transactions.id, drop.tx.id),
      })
      expect(settled).toMatchObject({
        type: 'PAYOUT_DROP',
        status: 'PAID',
        fundingSource: 'ADMIN_PERSONAL',
        senderId: ADMIN_MAKSYM.id,
      })
      expect((await svc.getDropSelfSummary(DROP)).balance).toBeCloseTo(dropShare, 6)
      // No double booking: the flipped row is no longer an open IOU, so a repeat is refused.
      const again = await settleHttp(drop.tx.id, ADMIN_PERSONAL('dropca2'))
      expect(again.statusCode).toBe(404)
      expect(await balance()).toBeCloseTo(before, 6)
    })

    it('S2: a DROP-paid batch owed to another user (the project drop changed before the payment): a COMPANY_ACCOUNT body is refused (400), the ADMIN_PERSONAL settle pays the drop IOU; company unchanged', async () => {
      const setProjectDrop = (dropId: string) =>
        dbSvc.db.update(projects).set({ dropId }).where(eq(projects.id, DROP_PROJECT))
      try {
        const { payoutId } = await payOwnIncome(DROP, 1000, {
          beforePay: () => setProjectDrop(SENIOR.id),
        })
        const owed = await iou(payoutId, 'DROP_PENDING_PAYOUT')
        expect(owed.obligation.creditorUserId).toBe(SENIOR.id)
        expect(owed.obligation.status).toBe('PENDING')
        const before = await balance()
        await expectCompanyBodyRefused(owed.tx.id)
        const res = await settleHttp(owed.tx.id, ADMIN_PERSONAL('reassigned'))
        expect(res.statusCode).toBe(201)
        const settled = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, owed.tx.id),
        })
        expect(settled).toMatchObject({
          status: 'PAID',
          fundingSource: 'ADMIN_PERSONAL',
          senderId: ADMIN_MAKSYM.id,
        })
        expect(await balance()).toBeCloseTo(before, 6)
      } finally {
        await setProjectDrop(DROP.id)
      }
    })

    it('a non-retained senior IOU (DROP paid) still settles exactly as before', async () => {
      const { payoutId } = await payOwnIncome(DROP, 1000)
      const senior = await iou(payoutId, 'SENIOR_PENDING_PAYOUT')
      const settled = await settleSvc.settleByAdmin(
        senior.obligation.id,
        ADMIN_MAKSYM,
        ADMIN_PERSONAL('snr'),
      )
      expect(settled.obligation.status).toBe('PAID')
      expect(settled.created.find((c) => c.type === 'SENIOR_INCOME')?.amount).toBeDefined()
    })

    it('a retained IOU cannot be reopened: delete and admin edit are refused, nothing changes', async () => {
      const { payoutId } = await payOwnIncome(DROP, 1000)
      const drop = await iou(payoutId, 'DROP_PENDING_PAYOUT')
      await expect(
        svc.adminDeleteTransaction(drop.tx.id, 'reopen attempt', ADMIN_MAKSYM),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'FINANCE_DELETE_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
        }),
      })
      await expect(
        svc.adminUpdateTransaction(drop.tx.id, { amount: 1 } as never, ADMIN_MAKSYM),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'FINANCE_EDIT_LINKED_TO_PAYOUT_REQUEST_FORBIDDEN',
        }),
      })
      expect(
        await dbSvc.db.query.transactions.findFirst({ where: eq(transactions.id, drop.tx.id) }),
      ).toEqual(drop.tx)
      expect(
        await dbSvc.db.query.pendingObligations.findFirst({
          where: eq(pendingObligations.id, drop.obligation.id),
        }),
      ).toEqual(drop.obligation)
    })

    describe('SR-H-1: the payer retains only what it kept', () => {
      afterEach(() => setSeniorShare(SENIOR_SHARE))

      it('legacy batch, senior share raised 26 -> 40 before the payment on $1000: 260 retained, 140 open and payable', async () => {
        const { payoutId, payable } = await payOwnIncome(SENIOR, 1000, {
          beforePay: () => setSeniorShare(40),
        })
        expect(payable).toBeCloseTo(740, 6)
        const [retained, open, extra] = await iouParts(payoutId, 'SENIOR_PENDING_PAYOUT')
        expect(extra).toBeUndefined()
        expect(retained!.tx).toMatchObject({ status: 'PAID', fundingSource: 'RETAINED' })
        expect(parseFloat(retained!.tx.amount)).toBeCloseTo(260, 6)
        expect(retained!.obligation.status).toBe('CANCELLED')
        expect(open!.tx).toMatchObject({ status: 'PENDING_PAYMENT', fundingSource: null })
        expect(parseFloat(open!.tx.amount)).toBeCloseTo(140, 6)
        expect(open!.obligation.status).toBe('PENDING')
        expect(parseFloat(open!.obligation.amount)).toBeCloseTo(140, 6)

        const listed = (await settleSvc.listAdminObligations(ADMIN_MAKSYM)).map(
          (o) => o.sourceTransactionId,
        )
        expect(listed).toContain(open!.tx.id)
        expect(listed).not.toContain(retained!.tx.id)
        await expectRefusedEverywhere(retained!.tx.id, retained!.obligation.id)

        const res = await settleHttp(open!.tx.id, ADMIN_PERSONAL('remainder'))
        expect(res.statusCode).toBe(201)
        const settled = await dbSvc.db.query.transactions.findFirst({
          where: eq(transactions.id, open!.tx.id),
        })
        expect(settled!.status).toBe('PAID')
        expect(parseFloat(settled!.amount)).toBeCloseTo(140, 6)
      })

      // S2: the cascade-origin refusal went with the company account; the open remainder of a
      // DROP-paid payout settles like any other IOU, from the sole ADMIN's own pocket.
      it('legacy batch, drop share raised 5 -> 15 before the payment: the open drop remainder refuses a COMPANY_ACCOUNT body (400) and settles ADMIN_PERSONAL; company unchanged', async () => {
        const setDropShare = (percent: number) =>
          dbSvc.db.update(users).set({ dropSharePercent: percent }).where(eq(users.id, DROP.id))
        try {
          const { payoutId } = await payOwnIncome(DROP, 1000, { beforePay: () => setDropShare(15) })
          const [retained, open, extra] = await iouParts(payoutId, 'DROP_PENDING_PAYOUT')
          expect(extra).toBeUndefined()
          expect(parseFloat(retained!.tx.amount)).toBeCloseTo(50, 6)
          expect(parseFloat(open!.tx.amount)).toBeCloseTo(100, 6)
          const before = await balance()
          await expectCompanyBodyRefused(open!.tx.id)
          const res = await settleHttp(open!.tx.id, ADMIN_PERSONAL('rmd2'))
          expect(res.statusCode).toBe(201)
          const settled = await dbSvc.db.query.transactions.findFirst({
            where: eq(transactions.id, open!.tx.id),
          })
          expect(settled).toMatchObject({ status: 'PAID', fundingSource: 'ADMIN_PERSONAL' })
          expect(parseFloat(settled!.amount)).toBeCloseTo(100, 6)
          expect(await balance()).toBeCloseTo(before, 6)
        } finally {
          await setDropShare(DROP_SHARE)
        }
      })

      it('legacy batch, senior share lowered 26 -> 10: retains only the $100 IOU, nothing open', async () => {
        const { payoutId } = await payOwnIncome(SENIOR, 1000, {
          beforePay: () => setSeniorShare(10),
        })
        const parts = await iouParts(payoutId, 'SENIOR_PENDING_PAYOUT')
        expect(parts).toHaveLength(1)
        expect(parts[0]!.tx).toMatchObject({ status: 'PAID', fundingSource: 'RETAINED' })
        expect(parseFloat(parts[0]!.tx.amount)).toBeCloseTo(100, 6)
      })

      it('legacy batch, share unchanged: a single retained row for the whole kept share', async () => {
        const { payoutId, payable, income } = await payOwnIncome(SENIOR, 1000)
        const parts = await iouParts(payoutId, 'SENIOR_PENDING_PAYOUT')
        expect(parts).toHaveLength(1)
        expect(parts[0]!.tx).toMatchObject({ status: 'PAID', fundingSource: 'RETAINED' })
        expect(parseFloat(parts[0]!.tx.amount)).toBeCloseTo(income - payable, 6)
      })

      it('snapshot batch (two incomes, odd amounts): kept == IOU, one retained row per group, nothing open', async () => {
        const { payoutId, payable, income } = await payOwnIncome(DROP, [333.333333, 666.666667], {
          snapshot: true,
        })
        const parts = await iouParts(payoutId, 'DROP_PENDING_PAYOUT')
        expect(parts).toHaveLength(1)
        expect(parts[0]!.tx).toMatchObject({ status: 'PAID', fundingSource: 'RETAINED' })
        expect(parts[0]!.obligation.status).toBe('CANCELLED')
        expect(Math.round(parseFloat(parts[0]!.tx.amount) * 1e6)).toBe(
          Math.round(income * 1e6) - Math.round(payable * 1e6),
        )
        // The drop's own share is not in the senior's IOU, which stays a real debt.
        const [senior, extra] = await iouParts(payoutId, 'SENIOR_PENDING_PAYOUT')
        expect(extra).toBeUndefined()
        expect(senior!.tx.status).toBe('PENDING_PAYMENT')
      })

      // SO-1 / SO-3: per-income rounding in createPayoutRequest vs one rounding of the IOU leaves
      // 0.000001 of noise (kept 5.2 / 1.0 vs IOU 5.200001 / 1.000001); it is retained, not left open.
      it.each([
        ['legacy', SENIOR, 10.000001, 'SENIOR_PENDING_PAYOUT', {}],
        ['snapshot', DROP, 10.000006, 'DROP_PENDING_PAYOUT', { snapshot: true }],
      ] as const)(
        '%s batch, two incomes, share unchanged, rounding dust: a single retained row',
        async (_path, payer, amount, type, opts) => {
          const { payoutId, payable, income } = await payOwnIncome(payer, [amount, amount], opts)
          const parts = await iouParts(payoutId, type)
          expect(parts).toHaveLength(1)
          expect(parts[0]!.tx).toMatchObject({ status: 'PAID', fundingSource: 'RETAINED' })
          const keptMinor = Math.round(income * 1e6) - Math.round(payable * 1e6)
          expect(Math.round(parseFloat(parts[0]!.tx.amount) * 1e6) - keptMinor).toBe(1)
        },
      )

      it('SO-2: an OLD fully-open IOU of the payer beside a new retained row is still refused', async () => {
        const { payoutId } = await payOwnIncome(DROP, 1000)
        const [retained] = await iouParts(payoutId, 'DROP_PENDING_PAYOUT')
        // An open IOU of the same payout / type / payer, booked in another transaction.
        const [old] = await dbSvc.db
          .insert(transactions)
          .values({
            ...retained!.tx,
            id: undefined,
            status: 'PENDING_PAYMENT',
            fundingSource: null,
            createdAt: undefined,
            updatedAt: undefined,
          })
          .returning()
        const [oldObligation] = await dbSvc.db
          .insert(pendingObligations)
          .values({
            ...retained!.obligation,
            id: undefined,
            sourceTransactionId: old!.id,
            status: 'PENDING',
            createdAt: undefined,
            updatedAt: undefined,
          })
          .returning()
        await expectRefusedEverywhere(old!.id, oldObligation!.id)
      })

      it('soft delete: a deleted retained sibling no longer makes the open remainder payable', async () => {
        const { payoutId } = await payOwnIncome(SENIOR, 1000, {
          beforePay: () => setSeniorShare(40),
        })
        const [retained, open] = await iouParts(payoutId, 'SENIOR_PENDING_PAYOUT')
        await dbSvc.db
          .update(transactions)
          .set({ deletedAt: new Date() })
          .where(eq(transactions.id, retained!.tx.id))
        await expectRefusedEverywhere(open!.tx.id, open!.obligation.id)
      })
    })
  },
)
