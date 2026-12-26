import { randomUUID } from 'node:crypto'
import { Global, Module } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import cookie from '@fastify/cookie'
import { drizzle } from 'drizzle-orm/node-postgres'
import { inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { COMPANY_ACCOUNT_RECEIVER, kyivToday, type SessionUser } from '@crm/shared'

import { JwtAuthGuard } from '../auth/jwt.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { TransactionsController } from './transactions.controller'
import { DatabaseService } from '../database/database.service'
import { ZodExceptionFilter } from '../zod-exception.filter'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { TransactionsService } from './transactions.service'
import type { InvoicesService } from '../invoices/invoices.service'
import { documents, projects, transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * Transaction create endpoints — real-backend RBAC integration spec
 * (real Postgres, no mocks). MANDATORY finance/RBAC coverage.
 *
 * WHY (feedback_mocked_e2e_guards, recurred 3×): mocked E2E gives false
 * confidence for endpoints behind guards. The four admin-set transaction
 * endpoints are ADMIN-only (the accountant role is retired, plan PR 1b). This
 * spec exercises the REAL TransactionsService against REAL PostgreSQL through a
 * JWT + Fastify request so each role gate is proven, not stubbed:
 *
 *   POST /transactions/admin-income   — ADMIN 201, JUNIOR/HR/SENIOR/DROP 403
 *   POST /transactions/expense        — ADMIN 201, JUNIOR/HR/SENIOR/DROP 403
 *   POST /transactions/salary         — ADMIN 201, JUNIOR/HR/SENIOR/DROP 403
 *   POST /transactions/admin-transfer — ADMIN 201, JUNIOR/HR/SENIOR/DROP 403
 *
 * DB-SKIP-GUARD:
 *   describe.skipIf(!hasDatabaseUrl()) when DATABASE_URL is unset (reports
 *   SKIPPED). A DATABASE_URL that IS set but unusable throws in beforeAll
 *   (reports FAILED). Neither case can look like "passed" with zero assertions.
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_scratch \
 *     pnpm --filter @crm/api test -- transactions.create.rbac.integration
 */

const JWT_SECRET = 'create-acct-rbac-integration-secret-32chars'

const ADMIN: SessionUser = {
  id: '5acc0000-0000-4000-aa00-000000000002',
  email: 'create-acct-admin@test.spec',
  displayName: 'Create Acct Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
// A second ADMIN so ADMIN_TRANSFER always has two distinct admin parties.
const ADMIN2: SessionUser = {
  id: '5acc0000-0000-4000-aa00-000000000007',
  email: 'create-acct-admin2@test.spec',
  displayName: 'Create Acct Admin Two',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const SENIOR: SessionUser = {
  id: '5acc0000-0000-4000-aa00-000000000003',
  email: 'create-acct-senior@test.spec',
  displayName: 'Create Acct Senior',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  legalFullName: null,
  locale: 'uk',
}
const JUNIOR: SessionUser = {
  id: '5acc0000-0000-4000-aa00-000000000004',
  email: 'create-acct-junior@test.spec',
  displayName: 'Create Acct Junior',
  avatarUrl: null,
  role: 'JUNIOR',
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}
const HR: SessionUser = {
  id: '5acc0000-0000-4000-aa00-000000000005',
  email: 'create-acct-hr@test.spec',
  displayName: 'Create Acct HR',
  avatarUrl: null,
  role: 'HR',
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}
const DROP: SessionUser = {
  id: '5acc0000-0000-4000-aa00-000000000006',
  email: 'create-acct-drop@test.spec',
  displayName: 'Create Acct Drop',
  avatarUrl: null,
  role: 'DROP',
  seniorSharePercent: 0,
  legalFullName: null,
  locale: 'uk',
}

// An ADMIN may also transfer to a MANAGER: the second possible receiver.
const MANAGER_RECEIVER_ID = '5acc0000-0000-4000-acc0-0000000000a1'
const MANAGER_RECEIVER: SessionUser = {
  ...ADMIN2,
  id: MANAGER_RECEIVER_ID,
  email: 'create-acct-manager@test.local',
  displayName: 'Create Acct Manager',
  role: 'MANAGER',
}
const MANAGER_2: SessionUser = {
  ...MANAGER_RECEIVER,
  id: '5acc0000-0000-4000-acc0-0000000000a2',
  email: 'create-acct-manager-2@test.local',
  displayName: 'Create Acct Manager 2',
}
const ALL_PERSONAS = [ADMIN, ADMIN2, SENIOR, JUNIOR, HR, DROP, MANAGER_RECEIVER, MANAGER_2]
const TEST_USER_IDS = ALL_PERSONAS.map((u) => u.id)

// An admin-owned project (senior = ADMIN). ADMIN_INCOME by its owner targets
// this project.
// 4th group starts with a/8/9/b so z.string().uuid() variant check passes.
const ADMIN_PROJECT_ID = '5acc0000-0000-4000-acc0-000000000001'
// Owned by SENIOR (SR-L-1): the own-project rule cannot refuse him, only the role check can.
const SENIOR_PROJECT_ID = '5acc0000-0000-4000-acc0-000000000002'
// ADMIN's second project (SR-M-3): the same key must not move an income to it.
const ADMIN_PROJECT_2_ID = '5acc0000-0000-4000-acc0-000000000003'
// Owned by ADMIN2: only the key's creator check can refuse him there.
const ADMIN2_PROJECT_ID = '5acc0000-0000-4000-acc0-000000000004'
const TEST_PROJECT_IDS = [
  ADMIN_PROJECT_ID,
  SENIOR_PROJECT_ID,
  ADMIN_PROJECT_2_ID,
  ADMIN2_PROJECT_ID,
]

const FORBIDDEN: Array<[string, SessionUser]> = [
  ['SENIOR', SENIOR],
  ['JUNIOR', JUNIOR],
  ['HR', HR],
  ['DROP', DROP],
]

// ── TestDatabaseModule (real Pool) ──────────────────────────────────────────
let _testPool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        _testPool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        const db = drizzle(_testPool, { schema })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool: _testPool, db })
        Object.defineProperty(instance, 'onModuleInit', {
          value: () => Promise.resolve(),
          writable: false,
          enumerable: false,
          configurable: true,
        })
        Object.defineProperty(instance, 'onModuleDestroy', {
          value: () => _testPool?.end() ?? Promise.resolve(),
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

// safeAutoCreateInvoice (createSalary path) swallows invoice errors, so a stub
// InvoicesService that throws is harmless. DocumentsService is only touched for
// receipt binding, which these payloads never use.
@Module({
  imports: [
    TestDatabaseModule,
    JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '1h' } }),
  ],
  controllers: [TransactionsController],
  providers: [
    Reflector,
    {
      provide: TransactionsService,
      useFactory: (db: DatabaseService) =>
        makeTransactionsService({
          db,
          invoicesService: {
            autoCreateForSalary: () => Promise.reject(new Error('stub')),
          } as unknown as InvoicesService,
        }),
      inject: [DatabaseService],
    },
    {
      provide: APP_GUARD,
      useFactory: (jwtSvc: JwtService, reflector: Reflector) => new JwtAuthGuard(jwtSvc, reflector),
      inject: [JwtService, Reflector],
    },
  ],
})
class CreateAcctRbacTestModule {}

// ── Suite ───────────────────────────────────────────────────────────────────
describe.skipIf(!hasDatabaseUrl())(
  'transactions create — ADMIN parity RBAC (real DB, no mocks)',
  () => {
    let app: NestFastifyApplication
    let jwt: JwtService
    let dbSvc: DatabaseService
    const createdTxIds: string[] = []
    const createdDocIds: string[] = []

    beforeAll(async () => {
      try {
        const probePool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probePool.query('SELECT 1')
        const schemaCheck = await probePool.query(
          `SELECT table_name FROM information_schema.tables
         WHERE table_name='transactions' LIMIT 1`,
        )
        await probePool.end()
        if (schemaCheck.rowCount === 0) {
          throw new Error('[create-acct-rbac integration] FAILED — transactions table not found')
        }
      } catch {
        throw new Error(
          '[create-acct-rbac integration] FAILED — no DB reachable at DATABASE_URL (expected in CI unit job)',
        )
      }

      const moduleRef = await Test.createTestingModule({
        imports: [CreateAcctRbacTestModule],
      })
        .overrideGuard(RolesGuard)
        .useValue(new RolesGuard(new Reflector()))
        .compile()

      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
      await app.register(cookie, { secret: 'create-acct-rbac-integration-cookie-secret' })
      app.setGlobalPrefix('api')
      app.useGlobalFilters(new ZodExceptionFilter())
      await app.init()
      await app.getHttpAdapter().getInstance().ready()

      jwt = moduleRef.get(JwtService)
      dbSvc = app.get(DatabaseService)
      const db = dbSvc.db

      // Surgical cleanup of leftover rows from a previous run BEFORE seeding.
      await db
        .delete(transactions)
        .where(inArray(transactions.receiverId, [ADMIN.id, ADMIN2.id, JUNIOR.id]))
      await db
        .delete(transactions)
        .where(inArray(transactions.senderId, [ADMIN.id, ADMIN2.id, ADMIN.id]))
      await db.delete(projects).where(inArray(projects.id, TEST_PROJECT_IDS))
      await db.delete(users).where(inArray(users.id, TEST_USER_IDS))

      await db
        .insert(users)
        .values(
          ALL_PERSONAS.map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            role: u.role,
            googleId: `test-google-${u.id}`,
          })),
        )
        .onConflictDoNothing()

      // Admin-owned project (senior = ADMIN). Used by both ADMIN_INCOME cases.
      await db
        .insert(projects)
        .values([
          {
            id: ADMIN_PROJECT_ID,
            name: 'Create Acct Admin Project',
            companyName: 'Acct Income Corp',
            domain: 'ai',
            startDate: new Date('2025-01-01'),
            seniorId: ADMIN.id,
            currency: 'USDT',
            rate: 1000,
          },
          {
            id: SENIOR_PROJECT_ID,
            name: 'Create Acct Senior Project',
            companyName: 'Acct Income Corp',
            domain: 'ai',
            startDate: new Date('2025-01-01'),
            seniorId: SENIOR.id,
            // Also its manager: the cash scope of the expense path cannot refuse him either.
            managerId: SENIOR.id,
            currency: 'USD',
            rate: 1000,
          },
          {
            id: ADMIN_PROJECT_2_ID,
            name: 'Create Acct Admin Project 2',
            companyName: 'Acct Income Corp',
            domain: 'ai',
            startDate: new Date('2025-01-01'),
            seniorId: ADMIN.id,
            currency: 'USD',
            rate: 1000,
          },
          {
            id: ADMIN2_PROJECT_ID,
            name: 'Create Acct Admin2 Project',
            companyName: 'Acct Income Corp',
            domain: 'ai',
            startDate: new Date('2025-01-01'),
            seniorId: ADMIN2.id,
            currency: 'USD',
            rate: 1000,
          },
        ])
        .onConflictDoNothing()
    }, 30_000)

    afterAll(async () => {
      try {
        const db = dbSvc.db
        if (createdTxIds.length) {
          await db.delete(transactions).where(inArray(transactions.id, createdTxIds))
        }
        if (createdDocIds.length) {
          await db.delete(documents).where(inArray(documents.id, createdDocIds))
        }
        await db.delete(projects).where(inArray(projects.id, TEST_PROJECT_IDS))
        await db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } catch {
        // non-fatal
      }
      await app.close()
    }, 15_000)

    function tokenFor(user: SessionUser): string {
      return jwt.sign(user)
    }

    async function post(
      url: string,
      user: SessionUser,
      payload: Record<string, unknown>,
    ): Promise<{ status: number; json: unknown }> {
      const res = await app.inject({
        method: 'POST',
        url,
        cookies: { jwt: tokenFor(user) },
        payload,
      })
      let json: unknown = null
      try {
        json = res.json()
      } catch {
        json = null
      }
      // Track created rows for surgical cleanup.
      if (res.statusCode === 201 && json && typeof json === 'object' && 'id' in json) {
        createdTxIds.push((json as { id: string }).id)
      }
      return { status: res.statusCode, json }
    }

    // task-receipts-backend (review round 1): receipt is now MANDATORY on these
    // create endpoints (currency='USDT' → explorer-only, MED-2 defense-in-depth).
    // This spec is pure RBAC (who can call the endpoint) — a fixed valid explorer
    // receipt keeps every role assertion (201/403) deterministic and unrelated to
    // the receipt gate itself (covered by finance.receipts.spec.ts).
    const RECEIPT = { receiptExternalUrl: 'https://etherscan.io/address/0xcreateacctrbacspec' }

    // Payload builders — minimal valid bodies per endpoint.
    const adminIncomePayload = () => ({
      projectId: ADMIN_PROJECT_ID,
      amount: 1000,
      currency: 'USDT',
      idempotencyKey: randomUUID(),
      ...RECEIPT,
    })
    const expensePayload = () => ({
      amount: 50,
      currency: 'USDT',
      category: 'Прочее',
      idempotencyKey: randomUUID(),
      ...RECEIPT,
    })
    // task-salary-pay-flow: this spec is pure RBAC (who can call the endpoint).
    // createSalary now creates a NEUTRAL PENDING reminder — no funding source, no
    // balance gate at creation — so the role assertions (201/403) are deterministic
    // regardless of the company-account balance. No funding fields needed here.
    // Multipart salary permits several rows for one receiver/month. This RBAC
    // spec still uses explicit months simply to keep fixtures easy to identify;
    // both privileged roles get 201 and forbidden roles get 403.
    const salaryPayload = (salaryMonth = '2025-03') => ({
      receiverId: JUNIOR.id,
      amount: 500,
      currency: 'USD',
      salaryMonth,
      idempotencyKey: randomUUID(),
    })
    // ADMIN may omit the sender (defaults to self) or pass it explicitly.
    // Receiver is always the other admin.
    const adminTransferPayload = (senderId?: string) => ({
      ...(senderId !== undefined ? { senderId } : {}),
      receiverId: ADMIN2.id,
      amount: 200,
      currency: 'USDT',
      idempotencyKey: randomUUID(),
      ...RECEIPT,
    })

    // Backlog 529: an ADMIN pays a MANAGER; the receiver must be a MANAGER.
    const managerPayoutPayload = () => ({
      receiverId: MANAGER_RECEIVER_ID,
      amount: 300,
      currency: 'USDT',
      idempotencyKey: randomUUID(),
      ...RECEIPT,
    })

    const SENIOR_PROJECT_EXPENSE = { expenseScope: 'PROJECT', projectId: SENIOR_PROJECT_ID }
    // What ADMIN2 may submit himself, so that nothing before the key's creator check refuses him.
    const OWN_FOR_ADMIN2: Record<string, Record<string, unknown>> = {
      expense: {},
      'admin-income': { projectId: ADMIN2_PROJECT_ID },
      'admin-transfer': { receiverId: MANAGER_RECEIVER_ID },
      'manager-payout': {},
    }
    // Relative to today: a fixed day would leave the 31-day window and start to need a reason.
    const kyivDaysAgo = (days: number) =>
      new Date(Date.parse(`${kyivToday()}T00:00:00Z`) - days * 86_400_000)
        .toISOString()
        .slice(0, 10)
    const OTHER_LINK = { receiptExternalUrl: 'https://etherscan.io/address/0xcreateacctrbacother' }
    const COMMON: Array<[string, Record<string, unknown>]> = [
      ['amount', { amount: 77 }],
      ['currency', { currency: 'USD' }],
      ['note', { notes: 'other' }],
      ['receipt link', OTHER_LINK],
      ['date', { txDate: kyivDaysAgo(1) }],
    ]
    const OTHER_DATA: Record<string, Array<[string, Record<string, unknown>]>> = {
      expense: [
        ...COMMON,
        ['category', { category: 'Other' }],
        ['expense category', { expenseCategory: 'TAX' }],
        ['scope and project', { expenseScope: 'PROJECT', projectId: ADMIN_PROJECT_ID }],
      ],
      'admin-income': [
        ...COMMON,
        ['project', { projectId: ADMIN_PROJECT_2_ID }],
        ['receiver', { receiverId: ADMIN2.id }],
      ],
      'admin-transfer': [...COMMON, ['receiver', { receiverId: MANAGER_RECEIVER_ID }]],
      'manager-payout': [...COMMON, ['receiver', { receiverId: MANAGER_2.id }]],
    }
    // Company-account removal S2: company funding and the pool receiver are no longer valid
    // data, so the same key with them is a 400 at the schema, before the replay lookup (AC 1).
    const COMPANY_DATA: Record<string, Array<[string, Record<string, unknown>, string]>> = {
      expense: [['funding source', { fundingSource: 'COMPANY_ACCOUNT' }, 'fundingSource']],
      'admin-income': [
        ['receiver (company pool)', { receiverId: COMPANY_ACCOUNT_RECEIVER }, 'receiverId'],
      ],
      'admin-transfer': [],
      'manager-payout': [],
    }

    describe.each([
      ['expense', 'EXPENSE', expensePayload],
      ['admin-income', 'ADMIN_INCOME', adminIncomePayload],
      ['admin-transfer', 'ADMIN_TRANSFER', adminTransferPayload],
      ['manager-payout', 'MANAGER_PAYOUT', managerPayoutPayload],
    ] as const)('POST /transactions/%s idempotency', (route, type, makePayload) => {
      const url = `/api/transactions/${route}`

      it('replays the same row for a repeated key', async () => {
        const payload = makePayload()
        const first = await post(url, ADMIN, payload)
        const replay = await post(url, ADMIN, payload)
        expect(first.status).toBe(201)
        expect(replay.status).toBe(201)
        expect((replay.json as { id: string }).id).toBe((first.json as { id: string }).id)
        const rows = await dbSvc.db.query.transactions.findMany({
          where: (t, { and, eq }) =>
            and(eq(t.type, type), eq(t.idempotencyKey, payload.idempotencyKey)),
        })
        expect(rows.map(({ id }) => id)).toEqual([(first.json as { id: string }).id])
      })

      it('rejects a create without a key', async () => {
        const payload = { ...makePayload(), idempotencyKey: undefined }
        expect((await post(url, ADMIN, payload)).status).toBe(400)
      })

      it('a different key creates a second row', async () => {
        const payload = makePayload()
        const first = await post(url, ADMIN, payload)
        const second = await post(url, ADMIN, { ...payload, idempotencyKey: randomUUID() })
        expect(first.status).toBe(201)
        expect(second.status).toBe(201)
        expect((second.json as { id: string }).id).not.toBe((first.json as { id: string }).id)
      })

      it('replays concurrent creates with the same key', async () => {
        const payload = makePayload()
        const [first, replay] = await Promise.all([
          post(url, ADMIN, payload),
          post(url, ADMIN, payload),
        ])
        expect(first.status).toBe(201)
        expect(replay.status).toBe(201)
        expect((replay.json as { id: string }).id).toBe((first.json as { id: string }).id)
      })

      const rowsForKey = (key: string) =>
        dbSvc.db.query.transactions.findMany({
          where: (t, { and, eq }) => and(eq(t.type, type), eq(t.idempotencyKey, key)),
        })

      // SR-M-1: a deleted row is not replayed as a success.
      it('a replay of a deleted row is refused with 409 and writes nothing', async () => {
        const payload = makePayload()
        const first = await post(url, ADMIN, payload)
        expect(first.status).toBe(201)
        const id = (first.json as { id: string }).id
        await dbSvc.db
          .update(transactions)
          .set({ deletedAt: new Date() })
          .where(inArray(transactions.id, [id]))

        const replay = await post(url, ADMIN, payload)
        expect(replay.status).toBe(409)
        expect(replay.json).toMatchObject({
          code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
          reason: 'DELETED',
          existingTransactionId: id,
        })
        expect((await rowsForKey(payload.idempotencyKey)).map((r) => r.id)).toEqual([id])
      })

      // SR-M-3 (owner decision 2026-12-12): the same key with other data is refused.
      const today = kyivToday()
      const dated = () => ({ ...makePayload(), txDate: kyivDaysAgo(3) })

      it('replays a date and an amount written another way (today, 10 and 10.00)', async () => {
        const payload = { ...makePayload(), amount: 10, txDate: today }
        const first = await post(url, ADMIN, payload)
        expect(first.status, JSON.stringify(first.json)).toBe(201)
        const raw = JSON.stringify(payload).replace('"amount":10,', '"amount":10.00,')
        expect(raw).toContain('10.00')
        const res = await app.inject({
          method: 'POST',
          url,
          cookies: { jwt: tokenFor(ADMIN) },
          headers: { 'content-type': 'application/json' },
          payload: raw,
        })
        expect(res.statusCode).toBe(201)
        expect(res.json().id).toBe((first.json as { id: string }).id)
        expect(await rowsForKey(payload.idempotencyKey)).toHaveLength(1)
      })

      it.each(OTHER_DATA[route]!)(
        'refuses the key with another %s: 409, one row',
        async (_f, d) => {
          const payload = dated()
          const first = await post(url, ADMIN, payload)
          expect(first.status, JSON.stringify(first.json)).toBe(201)
          const id = (first.json as { id: string }).id

          const other = await post(url, ADMIN, { ...payload, ...d })
          expect(other.status, JSON.stringify(other.json)).toBe(409)
          expect(other.json).toMatchObject({
            code: 'FINANCE_CREATE_IDEMPOTENCY_CONFLICT',
            reason: 'INTENT_MISMATCH',
            existingTransactionId: id,
          })
          expect((await rowsForKey(payload.idempotencyKey)).map((r) => r.id)).toEqual([id])
        },
      )

      // admin-transfer and manager-payout have no company field: register nothing (no skipped test).
      if (COMPANY_DATA[route]!.length > 0)
        it.each(COMPANY_DATA[route]!)(
          'the key with company %s is rejected by the schema (400), one row',
          async (_f, d, field) => {
            const payload = dated()
            const first = await post(url, ADMIN, payload)
            expect(first.status, JSON.stringify(first.json)).toBe(201)
            const id = (first.json as { id: string }).id

            const other = await post(url, ADMIN, { ...payload, ...d })
            expect(other.status, JSON.stringify(other.json)).toBe(400)
            expect(
              (other.json as { errors?: { path: string }[] }).errors?.map((e) => e.path),
            ).toEqual([field])
            expect((await rowsForKey(payload.idempotencyKey)).map((r) => r.id)).toEqual([id])
          },
        )

      it('a race of one key with two amounts writes one row and refuses the other', async () => {
        const payload = makePayload()
        const answers = await Promise.all([
          post(url, ADMIN, payload),
          post(url, ADMIN, { ...payload, amount: payload.amount + 1 }),
        ])
        expect(answers.map((a) => a.status).sort()).toEqual([201, 409])
        expect(answers.find((a) => a.status === 409)!.json).toMatchObject({
          reason: 'INTENT_MISMATCH',
        })
        expect(await rowsForKey(payload.idempotencyKey)).toHaveLength(1)
      })

      it("another ADMIN's key with other data still answers the bare 403", async () => {
        const payload = makePayload()
        expect((await post(url, ADMIN, payload)).status).toBe(201)
        const foreign = await post(url, ADMIN2, {
          ...payload,
          ...OWN_FOR_ADMIN2[route],
          amount: payload.amount + 1,
        })
        expect(foreign.status).toBe(403)
        expect(foreign.json).toMatchObject({ message: 'Forbidden' })
        expect(foreign.json).not.toHaveProperty('reason')
        expect(foreign.json).not.toHaveProperty('existingTransactionId')
      })

      // SR-L-4: a key names its creator's intent; another ADMIN cannot read the row through it.
      it("another ADMIN replaying the creator's key gets 403 and no row", async () => {
        const payload = makePayload()
        const first = await post(url, ADMIN, payload)
        expect(first.status).toBe(201)

        const foreign = await post(url, ADMIN2, { ...payload, ...OWN_FOR_ADMIN2[route] })
        expect(foreign.status).toBe(403)
        expect(foreign.json).toMatchObject({ message: 'Forbidden' })
        expect(foreign.json).not.toHaveProperty('id')
        expect(await rowsForKey(payload.idempotencyKey)).toHaveLength(1)
      })

      it('an id in upper case is the same id', async () => {
        const ids = { projectId: ADMIN_PROJECT_ID, receiverId: ADMIN2.id }
        const own = {
          expense: { expenseScope: 'PROJECT', projectId: ids.projectId },
          'admin-income': ids,
          'admin-transfer': { receiverId: ids.receiverId },
          'manager-payout': { receiverId: MANAGER_2.id },
        }[route]
        const payload: Record<string, unknown> = { ...makePayload(), ...own }
        const first = await post(url, ADMIN, payload)
        expect(first.status, JSON.stringify(first.json)).toBe(201)
        const upper = Object.fromEntries(
          Object.entries(own).map(([k, v]) => [k, k.endsWith('Id') ? v.toUpperCase() : v]),
        )
        expect(upper).not.toEqual(own)
        const replay = await post(url, ADMIN, { ...payload, ...upper })
        expect(replay.status, JSON.stringify(replay.json)).toBe(201)
        expect((replay.json as { id: string }).id).toBe((first.json as { id: string }).id)
      })
    })

    // Backlog 529: both creates pass the replay read before either inserts. The test holds the
    // receiver row, so both wait on their FOR SHARE read and then insert together: only the
    // partial unique index can turn the second insert into a replay.
    it('POST /transactions/manager-payout: a held receiver lets two creates of one key race; one row', async () => {
      const payload = managerPayoutPayload()
      const holder = await _testPool!.connect()
      let answers: Array<{ status: number; json: unknown }> = []
      try {
        await holder.query('BEGIN')
        await holder.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [MANAGER_RECEIVER_ID])
        const racing = Promise.all([
          post('/api/transactions/manager-payout', ADMIN, payload),
          post('/api/transactions/manager-payout', ADMIN, payload),
        ])
        let waiting = 0
        for (let i = 0; i < 200 && waiting < 2; i++) {
          await new Promise((r) => setTimeout(r, 25))
          const { rows } = await holder.query<{ n: string }>(
            `SELECT count(*) AS n FROM pg_stat_activity
             WHERE pg_backend_pid() = ANY (pg_blocking_pids(pid))`,
          )
          waiting = Number(rows[0]!.n)
        }
        expect(waiting).toBe(2)
        await holder.query('COMMIT')
        answers = await racing
      } finally {
        holder.release()
      }
      expect(answers.map((a) => a.status)).toEqual([201, 201])
      const ids = answers.map((a) => (a.json as { id: string }).id)
      expect(ids[1]).toBe(ids[0])
      const rows = await dbSvc.db.query.transactions.findMany({
        where: (t, { and, eq }) =>
          and(eq(t.type, 'MANAGER_PAYOUT'), eq(t.idempotencyKey, payload.idempotencyKey)),
      })
      expect(rows.map((r) => r.id)).toEqual([ids[0]])
    })

    // The web form sends one of these three shapes (`expenseScopeFields`); older clients send none.
    describe('POST /transactions/expense: the scope belongs to the compared data', () => {
      const url = '/api/transactions/expense'
      const general = { expenseScope: 'GENERAL' }
      const project = { expenseScope: 'PROJECT', projectId: ADMIN_PROJECT_ID }
      const settlement = {
        expenseScope: 'MANAGER_SETTLEMENT',
        managerId: MANAGER_RECEIVER_ID,
        expenseCategory: 'TRANSFER_FEE',
      }

      it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
        ['no scope', {}, {}],
        ['no scope, then the default spelled out', {}, { ...general, expenseCategory: 'OTHER' }],
        ['GENERAL', general, general],
        ['PROJECT', project, project],
        ['MANAGER_SETTLEMENT', settlement, settlement],
      ])('%s: an honest retry replays the one row', async (_name, sent, again) => {
        const payload = expensePayload()
        const first = await post(url, ADMIN, { ...payload, ...sent })
        expect(first.status, JSON.stringify(first.json)).toBe(201)
        const replay = await post(url, ADMIN, { ...payload, ...again })
        expect(replay.status, JSON.stringify(replay.json)).toBe(201)
        expect((replay.json as { id: string }).id).toBe((first.json as { id: string }).id)
      })

      it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
        ['GENERAL to PROJECT', general, project],
        ['GENERAL to MANAGER_SETTLEMENT', general, settlement],
        ['PROJECT to GENERAL', project, general],
        ['PROJECT to no scope', project, {}],
        ['another project', project, { ...project, projectId: ADMIN_PROJECT_2_ID }],
        ['MANAGER_SETTLEMENT to GENERAL', settlement, general],
        ['another manager', settlement, { ...settlement, managerId: MANAGER_2.id }],
        ['another category', settlement, { ...settlement, expenseCategory: 'TAX' }],
        ['a dropped category', settlement, { ...settlement, expenseCategory: undefined }],
      ])('%s: 409 and still one row', async (_name, sent, changed) => {
        const payload = expensePayload()
        const first = await post(url, ADMIN, { ...payload, ...sent })
        expect(first.status, JSON.stringify(first.json)).toBe(201)
        const other = await post(url, ADMIN, { ...payload, ...changed })
        expect(other.status, JSON.stringify(other.json)).toBe(409)
        expect(other.json).toMatchObject({
          reason: 'INTENT_MISMATCH',
          existingTransactionId: (first.json as { id: string }).id,
        })
        const rows = await dbSvc.db.query.transactions.findMany({
          where: (t, { eq }) => eq(t.idempotencyKey, payload.idempotencyKey),
        })
        expect(rows).toHaveLength(1)
      })
    })

    // The HTTP 403 cases below pass on RolesGuard alone. These call the service, so each route goes
    // red when its own role check is removed. That check answers the bare 403; every other refusal
    // on these paths carries an error code.
    describe.each([
      ['createExpense', () => ({ ...expensePayload(), ...SENIOR_PROJECT_EXPENSE })],
      ['createAdminIncome', () => ({ ...adminIncomePayload(), projectId: SENIOR_PROJECT_ID })],
      ['createAdminTransfer', () => adminTransferPayload()],
      ['createSalary', () => salaryPayload()],
    ] as const)('%s: the role check in the service', (method, makePayload) => {
      it.each(FORBIDDEN)('%s is refused and nothing is written', async (_label, persona) => {
        const svc = app.get(TransactionsService)
        const payload = makePayload()
        await expect(svc[method](payload as never, persona)).rejects.toMatchObject({
          status: 403,
          message: 'Forbidden',
        })
        const written = await dbSvc.db.query.transactions.findMany({
          where: (t, { eq }) => eq(t.idempotencyKey, payload.idempotencyKey),
        })
        expect(written).toHaveLength(0)
      })
    })

    // ── admin-income ────────────────────────────────────────────────────────────
    describe('POST /transactions/admin-income', () => {
      it('ADMIN → 201 (regression, credited to self)', async () => {
        const { status, json } = await post(
          '/api/transactions/admin-income',
          ADMIN,
          adminIncomePayload(),
        )
        expect(status).toBe(201)
        const row = await dbSvc.db.query.transactions.findFirst({
          where: (t, { eq }) => eq(t.id, (json as { id: string }).id),
        })
        expect(row?.receiverId).toBe(ADMIN.id)
      })

      // task-admin-income-unified (§2, owner decision 2026-08-12). ADMIN may now
      // pick a DIFFERENT active admin as the receiver — the same "who gets
      // credited" freedom `declareUsdtProjectIncome` already had, extended to
      // this non-USDT path (see the schema/service doc comments).
      it('ADMIN with an explicit receiverId → 201, credits THAT admin (not self)', async () => {
        const { status, json } = await post('/api/transactions/admin-income', ADMIN, {
          ...adminIncomePayload(),
          receiverId: ADMIN2.id,
        })
        expect(status).toBe(201)
        const row = await dbSvc.db.query.transactions.findFirst({
          where: (t, { eq }) => eq(t.id, (json as { id: string }).id),
        })
        expect(row?.receiverId).toBe(ADMIN2.id)
        expect(row?.createdBy).toBe(ADMIN.id)
      })

      for (const [label, persona] of FORBIDDEN) {
        it(`${label} → 403`, async () => {
          const { status } = await post(
            '/api/transactions/admin-income',
            persona,
            adminIncomePayload(),
          )
          expect(status).toBe(403)
        })
      }
    })

    // ── expense ───────────────────────────────────────────────────────────────
    describe('POST /transactions/expense', () => {
      it('ADMIN → 201 (regression)', async () => {
        const { status } = await post('/api/transactions/expense', ADMIN, expensePayload())
        expect(status).toBe(201)
      })

      it('a receipt file bound to another expense → 409, not a 500', async () => {
        const docId = randomUUID()
        await dbSvc.db.insert(documents).values({
          id: docId,
          ownerId: ADMIN.id,
          projectId: null,
          category: 'RECEIPT',
          name: `create-rbac-${docId}.pdf`,
          originalName: `create-rbac-${docId}.pdf`,
          s3Key: `test/create-rbac/${docId}.pdf`,
          thumbnailS3Key: null,
          sizeBytes: 512,
          mimeType: 'application/pdf',
          uploadedBy: ADMIN.id,
        })
        createdDocIds.push(docId)
        // A non-USDT expense takes a receipt file; each submit is a new operation (its own key).
        const withFile = () => ({
          amount: 50,
          currency: 'USD',
          category: 'Прочее',
          idempotencyKey: randomUUID(),
          receiptDocumentId: docId,
        })
        const first = await post('/api/transactions/expense', ADMIN, withFile())
        expect(first.status).toBe(201)
        const second = await post('/api/transactions/expense', ADMIN, withFile())
        expect(second.status).toBe(409)
        expect(second.json).toMatchObject({ code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND' })
      })

      for (const [label, persona] of FORBIDDEN) {
        it(`${label} → 403`, async () => {
          const { status } = await post('/api/transactions/expense', persona, expensePayload())
          expect(status).toBe(403)
        })
      }
    })

    // ── salary ──────────────────────────────────────────────────────────────────
    describe('POST /transactions/salary', () => {
      it('ADMIN → 201 (regression)', async () => {
        const { status } = await post('/api/transactions/salary', ADMIN, salaryPayload('2025-04'))
        expect(status).toBe(201)
      })

      it('missing idempotencyKey → 400 so stale clients cannot create an unprotected salary', async () => {
        const { idempotencyKey: _omitted, ...withoutKey } = salaryPayload('2025-06')
        const { status } = await post('/api/transactions/salary', ADMIN, withoutKey)
        expect(status).toBe(400)
      })

      it('same receiver/month with two intent keys → two salary parts', async () => {
        const dupMonth = '2025-05'
        const first = await post('/api/transactions/salary', ADMIN, salaryPayload(dupMonth))
        expect(first.status).toBe(201)
        const second = await post('/api/transactions/salary', ADMIN, salaryPayload(dupMonth))
        expect(second.status).toBe(201)
        expect((second.json as { id: string }).id).not.toBe((first.json as { id: string }).id)
      })

      for (const [label, persona] of FORBIDDEN) {
        it(`${label} → 403`, async () => {
          const { status } = await post('/api/transactions/salary', persona, salaryPayload())
          expect(status).toBe(403)
        })
      }
    })

    // ── admin-transfer ──────────────────────────────────────────────────────────
    describe('POST /transactions/admin-transfer', () => {
      it('ADMIN → 201 (regression, self as sender)', async () => {
        const { status, json } = await post(
          '/api/transactions/admin-transfer',
          ADMIN,
          adminTransferPayload(),
        )
        expect(status).toBe(201)
        const row = await dbSvc.db.query.transactions.findFirst({
          where: (t, { eq }) => eq(t.id, (json as { id: string }).id),
        })
        expect(row?.senderId).toBe(ADMIN.id)
        expect(row?.receiverId).toBe(ADMIN2.id)
      })

      for (const [label, persona] of FORBIDDEN) {
        it(`${label} → 403`, async () => {
          const { status } = await post(
            '/api/transactions/admin-transfer',
            persona,
            adminTransferPayload(ADMIN.id),
          )
          expect(status).toBe(403)
        })
      }
    })
  },
)
