import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { randomUUID } from 'crypto'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { MAKSYM_ID } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { projectFinanceSettings, projects, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { isolateSoleAdmin } from './__test-helpers__/sole-admin-fixture'
import type { EtherscanService } from './etherscan.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import { ProjectFinanceSettingsService } from './project-finance-settings.service'
import { TransactionsService } from './transactions.service'

/**
 * SO-1 — `upsertProjectFinanceSettings` keeps the settings row and the projects row in step.
 * The senior income reads the projects row, so a split between them is a wrong share on screen.
 *
 *   - a field left out of the call changes nothing, in either row;
 *   - an explicit null puts the default back, in both rows;
 *   - a value is written to both rows.
 *
 * After every call a real SENIOR_INCOME is booked and its share snapshot is checked.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://…/crm_scratch pnpm --filter @crm/api test -- finance-settings-share-omitted.integration
 *
 * SEED: own rows in namespace e7f8a9b0-2c3d-4e5f-8a00-<seq>; the canonical admin row is upserted,
 * never deleted. DB-SKIP-GUARD: describe.skipIf(!hasDatabaseUrl()).
 */

const NS = 'e7f8a9b0-2c3d-4e5f-8a00-0000000000'
const SENIOR: SessionUser = {
  id: `${NS}01`,
  email: 'fsso-senior@test.spec',
  displayName: 'FSSO Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  locale: 'uk',
  legalFullName: null,
}
const ADMIN: SessionUser = {
  ...SENIOR,
  id: MAKSYM_ID,
  email: 'fsso-admin@test.spec',
  displayName: 'FSSO Admin',
  role: 'ADMIN',
}
const PROJECT_ID = `${NS}11`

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
class ShareOmittedTestModule {}

describe.skipIf(!hasDatabaseUrl())(
  'Finance settings: left out / null / value (real DB, SO-1)',
  () => {
    let txSvc: TransactionsService
    let settingsSvc: ProjectFinanceSettingsService
    let dbSvc: DatabaseService

    async function bothRows() {
      const [project] = await dbSvc.db
        .select({ share: projects.seniorSharePercentOverride })
        .from(projects)
        .where(eq(projects.id, PROJECT_ID))
      const [settings] = await dbSvc.db
        .select({
          share: projectFinanceSettings.seniorSharePercentOverride,
          junior: projectFinanceSettings.juniorSalaryOverride,
        })
        .from(projectFinanceSettings)
        .where(eq(projectFinanceSettings.projectId, PROJECT_ID))
      return {
        projectShare: project?.share,
        settingsShare: settings?.share,
        junior: settings?.junior,
      }
    }

    async function incomeShare() {
      const tx = await txSvc.createSeniorIncome(
        {
          projectId: PROJECT_ID,
          amount: 1000,
          currency: 'USD',
          idempotencyKey: randomUUID(),
          receiptExternalUrl: 'https://example.com/fsso-receipt',
        },
        SENIOR,
      )
      return { percent: tx.seniorSharePercent, source: tx.seniorSharePercentSource }
    }

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [ShareOmittedTestModule],
      }).compile()
      await moduleRef.init()
      txSvc = moduleRef.get(TransactionsService)
      dbSvc = moduleRef.get(DatabaseService)
      settingsSvc = new ProjectFinanceSettingsService(dbSvc)
      const db = dbSvc.db

      await db.delete(transactions).where(eq(transactions.projectId, PROJECT_ID))
      await db.delete(projects).where(eq(projects.id, PROJECT_ID))
      await db.delete(users).where(inArray(users.id, [SENIOR.id]))
      await db
        .insert(users)
        .values(
          [SENIOR, ADMIN].map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            role: u.role,
            seniorSharePercent: u.seniorSharePercent,
            googleId: `test-google-${u.id}`,
          })),
        )
        .onConflictDoNothing()
      await db.insert(projects).values({
        id: PROJECT_ID,
        name: 'FSSO 11',
        companyName: 'FSSO Corp',
        domain: 'ai',
        startDate: new Date('2025-01-01'),
        seniorId: SENIOR.id,
        currency: 'USD',
        rate: 1000,
      })
    }, 30_000)

    let restoreSoleAdmin: (() => Promise<void>) | undefined
    beforeEach(async () => {
      await dbSvc.db.delete(transactions).where(eq(transactions.projectId, PROJECT_ID))
      await dbSvc.db
        .delete(projectFinanceSettings)
        .where(eq(projectFinanceSettings.projectId, PROJECT_ID))
      await dbSvc.db
        .update(projects)
        .set({ seniorSharePercentOverride: null })
        .where(eq(projects.id, PROJECT_ID))
      restoreSoleAdmin = await isolateSoleAdmin(dbSvc.db, MAKSYM_ID)
    })
    afterEach(async () => {
      await restoreSoleAdmin?.()
      restoreSoleAdmin = undefined
    })

    afterAll(async () => {
      if (dbSvc) {
        await dbSvc.db.delete(transactions).where(eq(transactions.projectId, PROJECT_ID))
        await dbSvc.db.delete(projects).where(eq(projects.id, PROJECT_ID))
        await dbSvc.db.delete(users).where(inArray(users.id, [SENIOR.id]))
      }
      if (_pool) await _pool.end()
    }, 15_000)

    it('a value is written to both rows and the income uses it', async () => {
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { seniorSharePercentOverride: 30 },
        ADMIN,
      )
      expect(await bothRows()).toMatchObject({ projectShare: 30, settingsShare: 30 })
      expect(await incomeShare()).toEqual({ percent: 30, source: 'PROJECT' })
    })

    it('a share left out keeps the stored share in both rows (was: settings row nulled)', async () => {
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { seniorSharePercentOverride: 30 },
        ADMIN,
      )
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { juniorSalaryOverride: 500 },
        ADMIN,
      )
      expect(await bothRows()).toMatchObject({
        projectShare: 30,
        settingsShare: 30,
        junior: '500.00',
      })
      expect(await incomeShare()).toEqual({ percent: 30, source: 'PROJECT' })
    })

    it('an explicit null puts the default back in both rows', async () => {
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { seniorSharePercentOverride: 30 },
        ADMIN,
      )
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { seniorSharePercentOverride: null },
        ADMIN,
      )
      expect(await bothRows()).toMatchObject({ projectShare: null, settingsShare: null })
      expect(await incomeShare()).toEqual({ percent: 26, source: 'USER_DEFAULT' })
    })

    it('a junior salary left out keeps the stored salary (was: nulled)', async () => {
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { juniorSalaryOverride: 500 },
        ADMIN,
      )
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { seniorSharePercentOverride: 35 },
        ADMIN,
      )
      expect(await bothRows()).toEqual({ projectShare: 35, settingsShare: 35, junior: '500.00' })
      expect(await incomeShare()).toEqual({ percent: 35, source: 'PROJECT' })
    })

    it('an explicit null junior salary clears it and leaves the share alone', async () => {
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { seniorSharePercentOverride: 30, juniorSalaryOverride: 500 },
        ADMIN,
      )
      await settingsSvc.upsertProjectFinanceSettings(
        PROJECT_ID,
        { juniorSalaryOverride: null },
        ADMIN,
      )
      expect(await bothRows()).toEqual({ projectShare: 30, settingsShare: 30, junior: null })
      expect(await incomeShare()).toEqual({ percent: 30, source: 'PROJECT' })
    })
  },
)
