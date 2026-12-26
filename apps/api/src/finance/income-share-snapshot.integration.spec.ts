import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { randomBytes, randomUUID } from 'crypto'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import type { SessionUser } from '@crm/shared'
import { MAKSYM_ID, MONEY_SCALE } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { pendingObligations, projects, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import type { EtherscanService } from './etherscan.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import { TransactionsService } from './transactions.service'

/**
 * Manager-role plan PR 5b — real-DB integration: every income writer stores the senior% and drop%
 * snapshots of a period after the cutoff (AC 1), an admin income on a drop project is refused
 * (AC 3), a manager-owned project snapshots senior% 0 (owner decision 2026-12-03), and the USDT
 * path's IOUs equal gross × (senior% + drop%) (AC 2).
 *
 * The incomes are dated today (no txDate), so their period is the current Kyiv month, which is
 * after the cutoff (2026-11) for any run of this spec.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm5b \
 *     pnpm --filter @crm/api test -- income-share-snapshot.integration
 *
 * SEED: own rows in namespace d6e7f809-1a2b-4c3d-8e00-<seq>; the canonical admin row is upserted,
 * never deleted. DB-SKIP-GUARD: describe.skipIf(!hasDatabaseUrl()).
 */

const NS = 'd6e7f809-1a2b-4c3d-8e00-0000000000'
const user = (seq: string, role: SessionUser['role'], email: string): SessionUser => ({
  id: `${NS}${seq}`,
  email,
  displayName: `ISS ${role}`,
  avatarUrl: null,
  role,
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
})
const SENIOR = user('01', 'SENIOR', 'iss-senior@test.spec')
const DROP = user('02', 'DROP', 'iss-drop@test.spec')
const MANAGER = user('03', 'MANAGER', 'iss-manager@test.spec')
const ADMIN_MAKSYM: SessionUser = { ...user('00', 'ADMIN', 'iss-maksym@test.spec'), id: MAKSYM_ID }
const OWN_USERS = [SENIOR, DROP, MANAGER]
const OWN_USER_IDS = OWN_USERS.map((u) => u.id)
const DROP_SHARE = 10

const FOP_DROP = `${NS}11`
const FOP_MANAGER_OWNED = `${NS}12`
const ADMIN_FOP = `${NS}13`
const ADMIN_FOP_DROP = `${NS}14`
const USDT_DROP = `${NS}15`
const USDT_MANAGER_OWNED = `${NS}16`
const PROJECT_IDS = [
  FOP_DROP,
  FOP_MANAGER_OWNED,
  ADMIN_FOP,
  ADMIN_FOP_DROP,
  USDT_DROP,
  USDT_MANAGER_OWNED,
]

const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20261201' }),
}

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
          invoicesService: {
            autoCreateForPayout: () => Promise.resolve(),
            autoCreateForSeniorPayout: () => Promise.resolve(),
            autoCreateForSalary: () => Promise.resolve(),
          } as never,
          documentsService: {} as never,
          nbuCurrencyService: fakeNbu as NbuCurrencyService,
          etherscanService: {} as unknown as EtherscanService,
        }),
      inject: [DatabaseService],
    },
  ],
})
class IncomeShareSnapshotTestModule {}

const explorerUrl = () => `https://etherscan.io/tx/0x${randomBytes(32).toString('hex')}`
const scaled = (v: string | number) => Math.round(Number(v) * MONEY_SCALE)

describe.skipIf(!hasDatabaseUrl())('Income share snapshots per writer (real DB, PR 5b)', () => {
  let svc: TransactionsService
  let dbSvc: DatabaseService

  async function clearLedger() {
    await dbSvc.db
      .delete(pendingObligations)
      .where(inArray(pendingObligations.creditorUserId, OWN_USER_IDS))
    await dbSvc.db.delete(transactions).where(inArray(transactions.projectId, PROJECT_IDS))
  }

  async function storedRow(id: string) {
    const [row] = await dbSvc.db
      .select({
        periodMonth: transactions.periodMonth,
        seniorSharePercent: transactions.seniorSharePercent,
        seniorSharePercentSource: transactions.seniorSharePercentSource,
        dropSharePercent: transactions.dropSharePercent,
        dropSharePercentSource: transactions.dropSharePercentSource,
      })
      .from(transactions)
      .where(eq(transactions.id, id))
    return row
  }

  async function iousFor(creditorId: string): Promise<number[]> {
    const rows = await dbSvc.db
      .select({ amount: pendingObligations.amount })
      .from(pendingObligations)
      .where(eq(pendingObligations.creditorUserId, creditorId))
    return rows.map((r) => scaled(r.amount))
  }

  const fopIncome = (projectId: string) => ({
    projectId,
    amount: 1000.01,
    currency: 'USD' as const,
    idempotencyKey: randomUUID(),
    receiptExternalUrl: 'https://example.com/iss-receipt',
  })

  beforeAll(async () => {
    try {
      const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
      await probe.query('SELECT 1')
      await probe.end()
    } catch {
      throw new Error('[income-share-snapshot] FAILED — no DB reachable at DATABASE_URL')
    }

    const moduleRef = await Test.createTestingModule({
      imports: [IncomeShareSnapshotTestModule],
    }).compile()
    await moduleRef.init()
    svc = moduleRef.get(TransactionsService)
    dbSvc = moduleRef.get(DatabaseService)
    const db = dbSvc.db

    await db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
    await clearLedger()
    await db.delete(users).where(inArray(users.id, OWN_USER_IDS))
    await db
      .insert(users)
      .values(
        [...OWN_USERS, ADMIN_MAKSYM].map((u) => ({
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

    const project = (
      id: string,
      seniorId: string,
      extra: Partial<typeof projects.$inferInsert>,
    ): typeof projects.$inferInsert => ({
      id,
      name: `ISS ${id.slice(-2)}`,
      companyName: `ISS Corp ${id.slice(-2)}`,
      domain: 'ai',
      startDate: new Date('2025-01-01'),
      seniorId,
      currency: 'USD',
      rate: 1000,
      ...extra,
    })
    // A manager-owned project cannot be made through the API (a senior is SENIOR or ADMIN, a
    // manager is MANAGER): it is a user whose role changed, so the fixture writes it directly.
    const managerOwned = { managerId: MANAGER.id, dropId: DROP.id }
    await db.insert(projects).values([
      project(FOP_DROP, SENIOR.id, { dropId: DROP.id }),
      project(FOP_MANAGER_OWNED, MANAGER.id, managerOwned),
      project(ADMIN_FOP, MAKSYM_ID, {}),
      project(ADMIN_FOP_DROP, MAKSYM_ID, { dropId: DROP.id }),
      project(USDT_DROP, SENIOR.id, { dropId: DROP.id, paymentType: 'USDT', currency: 'USDT' }),
      project(USDT_MANAGER_OWNED, MANAGER.id, {
        ...managerOwned,
        paymentType: 'USDT',
        currency: 'USDT',
      }),
    ])
  }, 30_000)

  beforeEach(async () => {
    await clearLedger()
  })

  // S2 (L-B, D11): IOU booking and settle resolve the sole active ADMIN; archive the others per test.
  let restoreSoleAdmin: (() => Promise<void>) | undefined
  beforeEach(async () => {
    restoreSoleAdmin = await isolateSoleAdmin(drizzle(_pool as Pool), MAKSYM_ID)
  })
  afterEach(async () => {
    await restoreSoleAdmin?.()
    restoreSoleAdmin = undefined
  })

  afterAll(async () => {
    if (dbSvc) {
      await clearLedger()
      await dbSvc.db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
      await dbSvc.db.delete(users).where(inArray(users.id, OWN_USER_IDS))
    }
    if (_pool) await _pool.end()
  }, 15_000)

  it('SENIOR_INCOME stores the senior% and the drop%', async () => {
    const tx = await svc.createSeniorIncome(fopIncome(FOP_DROP), SENIOR)
    expect(await storedRow(tx.id)).toMatchObject({
      seniorSharePercent: 26,
      seniorSharePercentSource: 'USER_DEFAULT',
      dropSharePercent: DROP_SHARE,
      dropSharePercentSource: 'USER_DEFAULT',
    })
    expect(tx).toMatchObject({ seniorSharePercent: 26, seniorSharePercentSource: 'USER_DEFAULT' })
    expect(tx).not.toHaveProperty('dropSharePercent')
  })

  it('DROP_INCOME stores the drop% and the senior% the company owes', async () => {
    const tx = await svc.createDropIncome(fopIncome(FOP_DROP), DROP)
    expect(await storedRow(tx.id)).toMatchObject({
      seniorSharePercent: 26,
      seniorSharePercentSource: 'USER_DEFAULT',
      dropSharePercent: DROP_SHARE,
      dropSharePercentSource: 'USER_DEFAULT',
    })
    // The DROP reads his own row: the senior's % stays out of his DTO, as before this PR.
    expect(tx).toMatchObject({ seniorSharePercent: null, seniorSharePercentSource: null })
  })

  it('DROP_INCOME on a manager-owned project stores senior% 0', async () => {
    const tx = await svc.createDropIncome(fopIncome(FOP_MANAGER_OWNED), DROP)
    expect(await storedRow(tx.id)).toMatchObject({
      seniorSharePercent: 0,
      seniorSharePercentSource: null,
      dropSharePercent: DROP_SHARE,
    })
  })

  it('ADMIN_INCOME (FOP) stores 0 / 0', async () => {
    const tx = await svc.createAdminIncome(
      {
        projectId: ADMIN_FOP,
        amount: 500,
        currency: 'EUR',
        idempotencyKey: randomUUID(),
        receiptExternalUrl: explorerUrl(),
      },
      ADMIN_MAKSYM,
    )
    expect(await storedRow(tx.id)).toMatchObject({
      seniorSharePercent: 0,
      seniorSharePercentSource: null,
      dropSharePercent: 0,
      dropSharePercentSource: null,
    })
  })

  it('ADMIN_INCOME (FOP) on a drop project is refused and writes nothing (AC 3)', async () => {
    await expect(
      svc.createAdminIncome(
        {
          projectId: ADMIN_FOP_DROP,
          amount: 500,
          currency: 'EUR',
          idempotencyKey: randomUUID(),
          receiptExternalUrl: explorerUrl(),
        },
        ADMIN_MAKSYM,
      ),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_DROP_PROJECT_ADMIN_INCOME_FORBIDDEN' } })
    const rows = await dbSvc.db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.projectId, ADMIN_FOP_DROP))
    expect(rows).toEqual([])
  })

  it('ADMIN_INCOME (USDT) stores the cuts it books; IOUs = gross × (senior% + drop%) (AC 2)', async () => {
    const tx = await svc.declareUsdtProjectIncome(
      {
        projectId: USDT_DROP,
        amount: 1000.01,
        receiverId: MAKSYM_ID, // S2: the company pool is gone; the admin receives
        idempotencyKey: randomUUID(),
        receiptExternalUrl: explorerUrl(),
      },
      ADMIN_MAKSYM,
    )
    expect(await storedRow(tx.id)).toMatchObject({
      seniorSharePercent: 26,
      dropSharePercent: DROP_SHARE,
    })
    const seniorIous = await iousFor(SENIOR.id)
    const dropIous = await iousFor(DROP.id)
    expect(seniorIous).toEqual([scaled(260.0026)])
    expect(dropIous).toEqual([scaled(100.001)])
    // The company keeps gross × (1 − 26% − 10%), to the micro-unit.
    expect(scaled(1000.01) - seniorIous[0]! - dropIous[0]!).toBe(640_006_400)
  })

  it('ADMIN_INCOME (USDT) on a manager-owned project stores senior% 0 and books no senior IOU', async () => {
    const tx = await svc.declareUsdtProjectIncome(
      {
        projectId: USDT_MANAGER_OWNED,
        amount: 1000,
        receiverId: MAKSYM_ID, // S2: the company pool is gone; the admin receives
        idempotencyKey: randomUUID(),
        receiptExternalUrl: explorerUrl(),
      },
      ADMIN_MAKSYM,
    )
    expect(await storedRow(tx.id)).toMatchObject({
      seniorSharePercent: 0,
      dropSharePercent: DROP_SHARE,
    })
    expect(await iousFor(MANAGER.id)).toEqual([])
    expect(await iousFor(DROP.id)).toEqual([scaled(100)])
  })
})
