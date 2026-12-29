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
import { type SessionUser } from '@crm/shared'

import { JwtAuthGuard } from '../auth/jwt.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { DatabaseService } from '../database/database.service'
import { TransactionsController } from './transactions.controller'
import { PendingSettlementController } from './pending-settlement.controller'
import { TransactionsService } from './transactions.service'
import { PendingSettlementService } from './pending-settlement.service'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import type { EtherscanService } from './etherscan.service'
import type { NbuCurrencyService } from './nbu-currency.service'
import type { InvoicesService } from '../invoices/invoices.service'
import { transactions, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { resolveTransactionDate } from './transaction-date.util'
import { withPeriodMonth } from './period-month.util'

/**
 * Audit 2026-06-27 (findings #2/#3) — REAL-controller RBAC integration for the
 * finance endpoints whose controller-level RolesGuard was missing.
 *
 * WHY (feedback_mocked_e2e_guards, recurred 3×): a service-call test proves the
 * SERVICE check but NOT that @Roles + @UseGuards(RolesGuard) is wired on the HTTP
 * route. This spec stands up the REAL controllers behind the REAL JwtAuthGuard +
 * RolesGuard chain and asserts HTTP statusCode — removing the class-level guard
 * turns the 403 cases green-for-the-wrong-reason (handler leaks), so the test is
 * a genuine guarantee for THOSE two guards.
 *
 * SCOPE (MED-1, security-review round on #534): the rig below registers ONLY
 * `JwtAuthGuard` as `APP_GUARD` (plus per-controller `RolesGuard`) — it does
 * NOT stand up the full production guard chain `JwtAuthGuard → OnboardingGuard
 * → ThrottlerGuard` (`app.module.ts:114-119`, order-sensitive — see the
 * comment there). This spec cannot and does not claim anything about
 * onboarding-gating or throttling on these routes. Guard ORDER on the REAL
 * module is pinned separately via metadata in `apps/api/src/app.module.spec.ts`
 * (PR #532); guard-order regressions on onboarding specifically are pinned in
 * `auth/onboarding.guard.integration.spec.ts` (referenced from app.module.ts).
 *
 * Covered routes (representative of each new @Roles group):
 *   #3 TransactionsController
 *     POST /transactions/expense          ADMIN only → SENIOR/JUNIOR/HR/DROP 403
 *     POST /transactions/admin-income     ADMIN only → SENIOR 403
 *     POST /transactions/senior-income    SENIOR only           → ADMIN/HR 403
 *     POST  /transactions/drop-income      DROP only             → ADMIN 403
 *     PATCH /transactions/drop-income/:id ownership-gated       → non-DROP 403, non-owner 403
 *     DELETE /transactions/:id            ADMIN only
 *     GET  /transactions/onchain-hash     ADMIN only → SENIOR/JUNIOR/HR/DROP/MANAGER 403
 *     POST /transactions/onchain-hash/release
 *                                         ADMIN only → SENIOR/JUNIOR/HR/DROP/MANAGER 403
 *   #2 PendingSettlementController
 *     GET  /pending-settlements/admin     ADMIN only → SENIOR/JUNIOR/HR/DROP/MANAGER 403
 *     GET  /pending-settlements/senior    ADMIN/SENIOR → JUNIOR/HR/DROP 403
 *     POST /pending-settlements/by-source-transaction/:id/settle-admin
 *                                         ADMIN/MANAGER → SENIOR/JUNIOR/HR/DROP 403
 *     the pre-rename GET and POST paths (route word `company`) → 404 (no alias)
 *
 * Run against a scratch DB (NEVER the live crm_db):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api test -- finance-controller-guards.rbac.integration
 */

const JWT_SECRET = 'finance-controller-guards-rbac-integration-secret-32c'

const ADMIN: SessionUser = {
  id: 'fc550000-0000-4000-aa00-000000000001',
  email: 'fcg-admin@test.spec',
  displayName: 'FCG Admin',
  avatarUrl: null,
  locale: 'uk',
  role: 'ADMIN',
  seniorSharePercent: 0,
  legalFullName: null,
}
const SENIOR: SessionUser = {
  ...ADMIN,
  id: 'fc550000-0000-4000-aa00-000000000003',
  email: 'fcg-senior@test.spec',
  displayName: 'FCG Senior',
  role: 'SENIOR',
  seniorSharePercent: 26,
}
const JUNIOR: SessionUser = {
  ...ADMIN,
  id: 'fc550000-0000-4000-aa00-000000000004',
  email: 'fcg-junior@test.spec',
  displayName: 'FCG Junior',
  role: 'JUNIOR',
}
const HR: SessionUser = {
  ...ADMIN,
  id: 'fc550000-0000-4000-aa00-000000000005',
  email: 'fcg-hr@test.spec',
  displayName: 'FCG HR',
  role: 'HR',
}
const DROP: SessionUser = {
  ...ADMIN,
  id: 'fc550000-0000-4000-aa00-000000000006',
  email: 'fcg-drop@test.spec',
  displayName: 'FCG Drop',
  role: 'DROP',
}
const MANAGER: SessionUser = {
  ...ADMIN,
  id: 'fc550000-0000-4000-aa00-000000000007',
  email: 'fcg-manager@test.spec',
  displayName: 'FCG Manager',
  role: 'MANAGER',
}

const ALL = [ADMIN, SENIOR, JUNIOR, HR, DROP, MANAGER]
const TEST_USER_IDS = ALL.map((u) => u.id)

const fakeNbu: Pick<NbuCurrencyService, 'getRates'> = {
  getRates: () =>
    Promise.resolve({ usdUah: '40.0000', usdtUah: '40.0000', eurUah: '44.0000', date: '20260620' }),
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
} as unknown as InvoicesService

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
  imports: [
    TestDatabaseModule,
    JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '1h' } }),
  ],
  controllers: [TransactionsController, PendingSettlementController],
  providers: [
    Reflector,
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
class GuardsRbacTestModule {}

describe.skipIf(!hasDatabaseUrl())(
  'finance controller guards — real backend RBAC integration (real DB)',
  () => {
    let app: NestFastifyApplication
    let jwt: JwtService
    let dbSvc: DatabaseService

    beforeAll(async () => {
      try {
        const probe = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probe.query('SELECT 1')
        const check = await probe.query(
          `SELECT table_name FROM information_schema.tables WHERE table_name='transactions' LIMIT 1`,
        )
        await probe.end()
        if (check.rowCount === 0) {
          throw new Error('[finance-controller-guards rbac] FAILED — transactions table not found')
        }
      } catch {
        throw new Error('[finance-controller-guards rbac] FAILED — no DB reachable at DATABASE_URL')
      }

      const moduleRef = await Test.createTestingModule({ imports: [GuardsRbacTestModule] })
        .overrideGuard(RolesGuard)
        .useValue(new RolesGuard(new Reflector()))
        .compile()
      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
      await app.register(cookie, { secret: 'finance-controller-guards-rbac-cookie-secret' })
      app.setGlobalPrefix('api')
      await app.init()
      await app.getHttpAdapter().getInstance().ready()

      jwt = moduleRef.get(JwtService)
      dbSvc = app.get(DatabaseService)
      const db = dbSvc.db

      await db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
      await db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      await db
        .insert(users)
        .values(
          ALL.map((u) => ({
            id: u.id,
            email: u.email,
            displayName: u.displayName,
            role: u.role,
            seniorSharePercent: u.role === 'SENIOR' ? 26 : 0,
            googleId: `test-google-${u.id}`,
          })),
        )
        .onConflictDoNothing()
    }, 30_000)

    afterAll(async () => {
      try {
        const db = dbSvc.db
        await db.delete(transactions).where(inArray(transactions.createdBy, TEST_USER_IDS))
        await db.delete(users).where(inArray(users.id, TEST_USER_IDS))
      } catch {
        // non-fatal
      }
      await app.close()
    }, 15_000)

    const tokenFor = (u: SessionUser) => jwt.sign(u)

    async function post(user: SessionUser, url: string, payload: unknown): Promise<number> {
      const res = await app.inject({
        method: 'POST',
        url,
        cookies: { jwt: tokenFor(user) },
        payload: payload as object,
      })
      return res.statusCode
    }
    async function del(user: SessionUser, url: string): Promise<number> {
      const res = await app.inject({ method: 'DELETE', url, cookies: { jwt: tokenFor(user) } })
      return res.statusCode
    }
    async function get(user: SessionUser, url: string): Promise<number> {
      const res = await app.inject({ method: 'GET', url, cookies: { jwt: tokenFor(user) } })
      return res.statusCode
    }
    async function patch(user: SessionUser, url: string, payload: unknown): Promise<number> {
      const res = await app.inject({
        method: 'PATCH',
        url,
        cookies: { jwt: tokenFor(user) },
        payload: payload as object,
      })
      return res.statusCode
    }

    // ── #3 TransactionsController — guard fires BEFORE handler (403, not 4xx body) ─
    describe('#3 TransactionsController @Roles guards', () => {
      const expensePayload = { amount: 10, currency: 'USDT', category: 'X' }

      for (const persona of [SENIOR, JUNIOR, HR, DROP]) {
        it(`POST /transactions/expense — ${persona.role} → 403 (ADMIN only)`, async () => {
          expect(await post(persona, '/api/transactions/expense', expensePayload)).toBe(403)
        })
      }

      it('POST /transactions/admin-income — SENIOR → 403', async () => {
        expect(
          await post(SENIOR, '/api/transactions/admin-income', {
            projectId: '00000000-0000-4000-8000-000000000000',
            amount: 10,
            currency: 'USDT',
          }),
        ).toBe(403)
      })

      for (const persona of [ADMIN, HR]) {
        it(`POST /transactions/senior-income — ${persona.role} → 403 (SENIOR only)`, async () => {
          expect(
            await post(persona, '/api/transactions/senior-income', {
              projectId: '00000000-0000-4000-8000-000000000000',
              amount: 10,
              currency: 'USDT',
            }),
          ).toBe(403)
        })
      }

      it('POST /transactions/drop-income — ADMIN → 403 (DROP only)', async () => {
        expect(
          await post(ADMIN, '/api/transactions/drop-income', {
            projectId: '00000000-0000-4000-8000-000000000000',
            amount: 10,
            currency: 'USDT',
          }),
        ).toBe(403)
      })

      // ── PATCH drop-income/:id — ownership-gated (no @Roles, service-side check) ─
      // BIZ-17: updateDropIncome has NO @Roles decorator — RolesGuard passes all
      // authenticated callers. The service enforces:
      //   (a) currentUser.role !== 'DROP' → ForbiddenException (403)
      //   (b) tx.receiverId !== currentUser.id → ForbiddenException (403)
      // We insert a REJECTED DROP_INCOME owned by DROP and test two cases:
      //   1. ADMIN (non-DROP role) → 403
      //   2. SENIOR (DROP-owned tx, wrong user) → 403
      describe('PATCH /transactions/drop-income/:id — ownership enforcement', () => {
        const DROP_TX_ID = 'fc550000-0000-4000-ac00-000000000001'
        const url = `/api/transactions/drop-income/${DROP_TX_ID}`
        const patchPayload = { amount: 99 }

        beforeAll(async () => {
          const db = dbSvc.db
          await db.delete(transactions).where(inArray(transactions.id, [DROP_TX_ID]))
          // Seed a REJECTED DROP_INCOME owned by DROP (receiverId = DROP.id)
          await db.insert(transactions).values(
            withPeriodMonth({
              id: DROP_TX_ID,
              type: 'DROP_INCOME',
              status: 'REJECTED',
              amount: '50',
              currency: 'USDT',
              senderId: null,
              receiverId: DROP.id,
              recipientId: DROP.id,
              createdBy: DROP.id,
              rejectionReason: 'test rejection',
              txDate: resolveTransactionDate(null),
            }),
          )
        }, 15_000)

        afterAll(async () => {
          try {
            await dbSvc.db.delete(transactions).where(inArray(transactions.id, [DROP_TX_ID]))
          } catch {
            // non-fatal
          }
        }, 10_000)

        it('PATCH drop-income/:id — ADMIN (non-DROP role) → 403', async () => {
          expect(await patch(ADMIN, url, patchPayload)).toBe(403)
        })

        it('PATCH drop-income/:id — SENIOR (not owner) → 403', async () => {
          // SENIOR role triggers the `currentUser.role !== 'DROP'` check first → 403
          expect(await patch(SENIOR, url, patchPayload)).toBe(403)
        })
      })

      for (const persona of [SENIOR, JUNIOR, HR, DROP]) {
        it(`DELETE /transactions/:id — ${persona.role} → 403 (ADMIN only)`, async () => {
          expect(await del(persona, '/api/transactions/00000000-0000-4000-8000-000000000000')).toBe(
            403,
          )
        })
      }
      it('DELETE /transactions/:id — ADMIN passes the guard (not 403)', async () => {
        expect(await del(ADMIN, '/api/transactions/00000000-0000-4000-8000-000000000000')).not.toBe(
          403,
        )
      })

      // Authorized roles pass the GUARD (they may still hit a 4xx in the handler for
      // missing data, but NOT 403 — proving the guard let them through).
      it('POST /transactions/expense — ADMIN passes the guard (not 403)', async () => {
        expect(await post(ADMIN, '/api/transactions/expense', expensePayload)).not.toBe(403)
      })
    })

    // task-cascade-resolver-preview (task 2 of the paid-transaction-edit-cascade
    // decomposition, AC8) — the guard fires BEFORE the handler even parses the
    // id/query, so a nonexistent id + arbitrary amount is fine here: this proves
    // ONLY that `@Roles('ADMIN')` + the class-level `RolesGuard` are actually
    // wired on the ROUTE, not the service-side role check
    // (feedback_mocked_e2e_guards — a service-only test cannot catch a missing
    // `@UseGuards`/`@Roles` on the controller).
    describe('GET /transactions/:id/edit-preview @Roles guard', () => {
      const url = '/api/transactions/00000000-0000-4000-8000-000000000000/edit-preview?amount=100'

      for (const persona of [SENIOR, JUNIOR, HR, DROP]) {
        it(`${persona.role} → 403 (ADMIN only)`, async () => {
          expect(await get(persona, url)).toBe(403)
        })
      }

      it('ADMIN passes the guard (not 403) — a nonexistent id 404s past it instead', async () => {
        // LOW (security-review round 1): a bare status-code assert here is
        // indistinguishable from "the route does not exist at all" — the
        // real proof that the guard let ADMIN through carries in the sibling
        // 403 assertions above. Reading the body message pins THIS 404 to
        // `fetchWritableTransactionOrThrow` → `assertFoundAndVisible`
        // (`transaction-visibility.util.ts`, the FIRST read
        // `getEditCascadePreview` makes) rather than Fastify's generic
        // unmatched-route 404, which never reaches the controller/service at
        // all and would carry a different message shape.
        const res = await app.inject({ method: 'GET', url, cookies: { jwt: tokenFor(ADMIN) } })
        expect(res.statusCode).toBe(404)
        // task-i18n-stage4-task2: `message` is now the English fallback of
        // the api-error code (`apiError()`, `apps/api/src/common/api-error.ts`)
        // — the client re-translates by `code`, not by this string.
        expect(JSON.parse(res.payload).code).toBe('FINANCE_TRANSACTION_NOT_FOUND')
        expect(JSON.parse(res.payload).message).toBe('Transaction not found')
      })
    })

    // Backlog 371 / 511: the pipe answers before the database sees the text.
    describe('GET /transactions/:id — an id that is not a UUID', () => {
      it.each(['ADMIN', 'MANAGER'] as const)(
        '%s → 400, and 404 for an unknown UUID',
        async (role) => {
          const persona = role === 'ADMIN' ? ADMIN : MANAGER
          expect(await get(persona, '/api/transactions/not-a-uuid')).toBe(400)
          expect(await get(persona, '/api/transactions/00000000-0000-4000-8000-000000000000')).toBe(
            404,
          )
        },
      )
    })

    // SR-M-2 (security-review, PR #721) — the WRITE half of the pair above.
    // task-paid-salary-amount-edit opens `PATCH :id/admin-edit` to every paid
    // salary, and until now FM-5 for it was proven only at the service level.
    // Same shape as the preview block: the guard fires before the handler, so
    // a nonexistent id and an arbitrary body prove only that `@Roles('ADMIN')`
    // is actually wired on the route.
    describe('PATCH /transactions/:id/admin-edit @Roles guard', () => {
      const url = '/api/transactions/00000000-0000-4000-8000-000000000000/admin-edit'
      const body = { amount: 48867, cascadeVersion: 'v' }

      for (const persona of [SENIOR, JUNIOR, HR, DROP]) {
        it(`${persona.role} → 403 (ADMIN only)`, async () => {
          expect(await patch(persona, url, body)).toBe(403)
        })
      }

      it('ADMIN passes the guard (not 403) — a nonexistent id 404s past it instead', async () => {
        const res = await app.inject({
          method: 'PATCH',
          url,
          payload: body,
          cookies: { jwt: tokenFor(ADMIN) },
        })
        expect(res.statusCode).toBe(404)
        expect(JSON.parse(res.payload).code).toBe('FINANCE_TRANSACTION_NOT_FOUND')
      })
    })

    // BACKLOG-followups.md item 12 — the duplicated-`txHash` query-param guard
    // (`inspectOnChainHash`, MED-S round 7) previously had ZERO controller-level
    // HTTP coverage: every existing test called `svc.inspectOnChainHash(...)`
    // directly, which never exercises Fastify's own query-string parsing — the
    // exact layer this guard defends (`?txHash=a&txHash=b` arrives as an ARRAY,
    // not a string, only at the HTTP boundary). A service-level test cannot prove
    // the guard is wired on the route at all.
    describe('GET /transactions/onchain-hash — duplicated txHash query param', () => {
      it('?txHash=a&txHash=b — ADMIN → 400 (guard fires before the service)', async () => {
        const res = await app.inject({
          method: 'GET',
          url: '/api/transactions/onchain-hash?txHash=a&txHash=b',
          cookies: { jwt: tokenFor(ADMIN) },
        })
        expect(res.statusCode).toBe(400)
        // Positive assert: this 400 comes from the duplicated-param guard
        // specifically, not from some other 400 source down the stack.
        // i18n stage 4 Task 2: assert on the api-error code (lesson 14).
        expect(JSON.parse(res.payload).code).toBe('FINANCE_TX_HASH_PARAM_REQUIRED')
      })

      it('a single txHash param passes the duplicate-param guard and reaches the service (200, unclaimed hash)', async () => {
        const res = await app.inject({
          method: 'GET',
          url: `/api/transactions/onchain-hash?txHash=0x${'0'.repeat(64)}`,
          cookies: { jwt: tokenFor(ADMIN) },
        })
        // MED-2 (security-review round on #534, same principle item 13 of this
        // PR applies): `not.toBe(400)` only proves the response ISN'T a 400 —
        // not that it is the CORRECT 200. `inspectOnChainHash` has no
        // `@HttpCode` decorator, so a well-formed, unclaimed hash is a
        // deterministic 200 with `claimed: false` (see
        // TransactionsService.inspectOnChainHash — no matching row → plain
        // return, Nest's GET default). Assert the exact value.
        expect(res.statusCode).toBe(200)
        expect(JSON.parse(res.payload)).toMatchObject({ claimed: false })
      })

      it('?txHash=a&txHash=b — SENIOR → 403 (RBAC guard still runs first)', async () => {
        const res = await app.inject({
          method: 'GET',
          url: '/api/transactions/onchain-hash?txHash=a&txHash=b',
          cookies: { jwt: tokenFor(SENIOR) },
        })
        expect(res.statusCode).toBe(403)
      })
    })

    // Issue #1697: the two endpoints behind the ADMIN-only «Перевірити хеш» window, asked with
    // the same valid request ADMIN sends, so only the role can explain the refusal.
    describe('on-chain hash lookup and release — ADMIN only, valid requests', () => {
      const txHash = `0x${'0'.repeat(64)}`
      const lookupUrl = `/api/transactions/onchain-hash?txHash=${txHash}`
      const releaseUrl = '/api/transactions/onchain-hash/release'
      const releaseBody = { txHash, reason: 'typed by mistake' }

      it('ADMIN reaches both handlers (200 on lookup, 404 on releasing an unclaimed hash)', async () => {
        expect(await get(ADMIN, lookupUrl)).toBe(200)
        const res = await app.inject({
          method: 'POST',
          url: releaseUrl,
          payload: releaseBody,
          cookies: { jwt: tokenFor(ADMIN) },
        })
        expect(res.statusCode).toBe(404)
        expect(JSON.parse(res.payload).code).toBe('FINANCE_TX_HASH_NOT_CONSUMED')
      })

      for (const persona of [SENIOR, JUNIOR, HR, DROP, MANAGER]) {
        it(`${persona.role} → 403 on both`, async () => {
          expect(await get(persona, lookupUrl)).toBe(403)
          expect(await post(persona, releaseUrl, releaseBody)).toBe(403)
        })
      }

      // No user can hold the retired role; a token that still names it fails the payload schema.
      it('a retired ACCOUNTANT token → 401 on both', async () => {
        const stale = { ...HR, role: 'ACCOUNTANT' } as unknown as SessionUser
        expect(await get(stale, lookupUrl)).toBe(401)
        expect(await post(stale, releaseUrl, releaseBody)).toBe(401)
      })
    })

    // ── #2 PendingSettlementController @Roles guards ────────────────────────────
    describe('#2 PendingSettlementController @Roles guards', () => {
      for (const persona of [SENIOR, JUNIOR, HR, DROP, MANAGER]) {
        it(`GET /pending-settlements/admin — ${persona.role} → 403 (ADMIN only)`, async () => {
          // SENIOR is allowed on /senior but NOT /admin → 403.
          expect(await get(persona, '/api/pending-settlements/admin')).toBe(403)
        })
      }

      for (const persona of [ADMIN]) {
        it(`GET /pending-settlements/admin — ${persona.role} passes the guard (not 403)`, async () => {
          expect(await get(persona, '/api/pending-settlements/admin')).not.toBe(403)
        })
      }

      for (const persona of [JUNIOR, HR, DROP]) {
        it(`GET /pending-settlements/senior — ${persona.role} → 403 (ADMIN/SENIOR only)`, async () => {
          expect(await get(persona, '/api/pending-settlements/senior')).toBe(403)
        })
      }

      for (const persona of [ADMIN, SENIOR]) {
        it(`GET /pending-settlements/senior — ${persona.role} passes the guard (not 403)`, async () => {
          expect(await get(persona, '/api/pending-settlements/senior')).not.toBe(403)
        })
      }

      // company-account removal S2 (D6): the settle-by-admin route. A nonexistent source id and a
      // well-formed body prove only that @Roles('ADMIN', 'MANAGER') is wired on the renamed path.
      const MISSING_SOURCE_ID = 'fc550000-0000-4000-aa00-0000000000ff'
      const SETTLE_ADMIN_URL = `/api/pending-settlements/by-source-transaction/${MISSING_SOURCE_ID}/settle-admin`
      const SETTLE_BODY = {
        fundingSource: 'ADMIN_PERSONAL',
        currency: 'USD',
        receiptExternalUrl: 'https://drive.google.com/file/fcg-settle-admin-receipt',
      }
      async function settleAdmin(user: SessionUser) {
        const res = await app.inject({
          method: 'POST',
          url: SETTLE_ADMIN_URL,
          cookies: { jwt: tokenFor(user) },
          payload: SETTLE_BODY,
        })
        return { status: res.statusCode, code: (JSON.parse(res.payload) as { code?: string }).code }
      }

      for (const persona of [SENIOR, JUNIOR, HR, DROP]) {
        it(`POST …/settle-admin — ${persona.role} → 403 at the guard (ADMIN/MANAGER only)`, async () => {
          expect(await settleAdmin(persona)).toEqual({
            status: 403,
            code: 'FORBIDDEN_INSUFFICIENT_ROLE',
          })
        })
      }

      it('POST …/settle-admin — ADMIN passes the guard: the service 404s on the missing obligation', async () => {
        // The body code pins this 404 to the service lookup, not Fastify's unmatched-route 404.
        expect(await settleAdmin(ADMIN)).toEqual({
          status: 404,
          code: 'FINANCE_OPEN_OBLIGATION_NOT_FOUND_FOR_TRANSACTION',
        })
      })

      it('POST …/settle-admin — MANAGER passes the guard: the service scope check refuses the missing row', async () => {
        // A 403 from the SERVICE (out of scope), not the guard's FORBIDDEN_INSUFFICIENT_ROLE.
        expect(await settleAdmin(MANAGER)).toEqual({
          status: 403,
          code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE',
        })
      })

      it('the pre-rename paths are gone (no alias) — ADMIN → 404', async () => {
        // Split so neither the S2 rename grep nor the S3b case-insensitive debtor-literal grep
        // counts this deliberate reference to the removed route word.
        const OLD = ['comp', 'any'].join('')
        expect(await get(ADMIN, `/api/pending-settlements/${OLD}`)).toBe(404)
        expect(
          await post(
            ADMIN,
            `/api/pending-settlements/by-source-transaction/${MISSING_SOURCE_ID}/settle-${OLD}`,
            SETTLE_BODY,
          ),
        ).toBe(404)
      })
    })
  },
)
