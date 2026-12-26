import { Body, Controller, Global, Inject, Module, Param, Patch, Post } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import cookie from '@fastify/cookie'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'
import { JwtAuthGuard } from '../auth/jwt.guard'
import { CurrentUser } from '../auth/current-user.decorator'
import { HrAccessService } from '../common/hr-access.service'
import { DatabaseService } from '../database/database.service'
import { approvals, projectFinanceSettings, projects, users } from '../database/schema'
import * as schema from '../database/schema'
import { ProjectFinanceSettingsService } from '../finance/project-finance-settings.service'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { hasDatabaseUrl } from '../test/require-real-db'
import { PROJECT_SENIOR_SHARE_SUBJECT_TYPE } from './project-access.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import type { ProjectsService } from './projects.service'
import { buildProjectsService } from './__test-helpers__/build-projects-service'

/**
 * Manager-role plan PR 5b, owner decision 2026-12-03 — real-backend integration spec.
 *
 * On a manager-owned project (`seniorId = managerId`) senior% is always 0, so every senior-share
 * setter is refused with `PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN`, for an ADMIN and for the
 * MANAGER alike, over real HTTP with the real JwtAuthGuard and a real DB:
 *     1. PATCH /projects/:id with a senior override — as ADMIN and as the MANAGER.
 *     2. PATCH /projects/:id/finance-settings with a senior override — as ADMIN.
 *     3. Approving a pending proposal — as the MANAGER (the approver) — and it stays PENDING.
 * The stored override is unchanged after every refusal.
 *
 * The project cannot be made manager-owned through the API (a senior is SENIOR or ADMIN, a manager
 * is MANAGER), so the fixture writes it directly: the case is a user whose role changed.
 *
 * SEED: isolated rows (namespace c5d6e7f8-a9b0-4c1d-8e00-<seq>), cleaned up in afterAll.
 * DB-SKIP-GUARD: describe.skipIf(!hasDatabaseUrl()); a set but unusable DATABASE_URL fails.
 *
 * Rig copied from teams.manager-deny.rbac.integration.spec.ts.
 */

const JWT_SECRET = 'manager-owned-senior-share-integration-32c'
const CODE = 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN'

const MANAGER: SessionUser = {
  id: 'c5d6e7f8-a9b0-4c1d-8e00-000000000001',
  email: 'manager-owned-share@test.spec',
  displayName: 'Manager Owned Share',
  avatarUrl: null,
  locale: 'en',
  role: 'MANAGER',
  seniorSharePercent: 26,
  legalFullName: null,
}

const ADMIN: SessionUser = {
  id: 'c5d6e7f8-a9b0-4c1d-8e00-000000000002',
  email: 'admin-manager-owned-share@test.spec',
  displayName: 'Admin Manager Owned Share',
  avatarUrl: null,
  locale: 'en',
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
}

const PROJECT_ID = 'c5d6e7f8-a9b0-4c1d-8e00-000000000010'

const SERVICES = 'MANAGER_OWNED_SHARE_SERVICES'
interface Services {
  projects: ProjectsService
  financeSettings: ProjectFinanceSettingsService
}

@Controller('projects')
class SentinelProjectsController {
  constructor(@Inject(SERVICES) private readonly svc: Services) {}

  @Patch(':id')
  update(@CurrentUser() user: SessionUser, @Param('id') id: string, @Body() body: never) {
    return this.svc.projects.update(id, body, user)
  }

  @Patch(':id/finance-settings')
  financeSettings(
    @CurrentUser() user: SessionUser,
    @Param('id') id: string,
    @Body() body: { seniorSharePercentOverride?: number | null },
  ) {
    return this.svc.financeSettings.upsertProjectFinanceSettings(id, body, user)
  }

  @Post(':id/senior-share/approve')
  approve(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return this.svc.projects.approveSeniorShareChange(id, user)
  }
}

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

@Module({
  imports: [
    TestDatabaseModule,
    JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '1h' } }),
  ],
  controllers: [SentinelProjectsController],
  providers: [
    Reflector,
    {
      provide: SERVICES,
      useFactory: (db: DatabaseService): Services => {
        const notifications = makeNotificationsStub()
        return {
          // UsersService is not reached on these paths.
          projects: buildProjectsService(db, {
            projectAuditLogService: new ProjectAuditLogService(db),
            usersService: null as never,
            hrAccess: new HrAccessService(db),
            approvals: buildApprovalsService(db, { notifications }),
            notifications,
          }),
          financeSettings: new ProjectFinanceSettingsService(db),
        }
      },
      inject: [DatabaseService],
    },
    {
      provide: APP_GUARD,
      useFactory: (jwtSvc: JwtService, reflector: Reflector) => new JwtAuthGuard(jwtSvc, reflector),
      inject: [JwtService, Reflector],
    },
  ],
})
class ManagerOwnedShareTestModule {}

function tokenFor(jwt: JwtService, user: SessionUser): string {
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, { secret: JWT_SECRET })
}

describe.skipIf(!hasDatabaseUrl())(
  'Manager-owned project — senior-share setters refused (real DB, real HTTP)',
  () => {
    let app: NestFastifyApplication
    let jwt: JwtService
    let dbSvc: DatabaseService

    const as = (user: SessionUser, method: 'PATCH' | 'POST', url: string, payload?: object) =>
      app.inject({
        method,
        url,
        ...(payload && { payload }),
        cookies: { jwt: tokenFor(jwt, user) },
      })

    const storedOverrides = async () => {
      const [row] = await dbSvc.db
        .select({
          active: projects.seniorSharePercentOverride,
          pending: projects.pendingSeniorSharePercentOverride,
        })
        .from(projects)
        .where(eq(projects.id, PROJECT_ID))
      return row
    }

    beforeAll(async () => {
      try {
        const probePool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probePool.query('SELECT 1')
        await probePool.end()
      } catch {
        throw new Error(
          '[manager-owned-senior-share integration] FAILED — no DB reachable at DATABASE_URL',
        )
      }

      const moduleRef = await Test.createTestingModule({
        imports: [ManagerOwnedShareTestModule],
      }).compile()
      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
      await app.register(cookie, { secret: 'manager-owned-senior-share-cookie-secret' })
      app.setGlobalPrefix('api')
      await app.init()
      await app.getHttpAdapter().getInstance().ready()

      jwt = moduleRef.get(JwtService)
      dbSvc = app.get(DatabaseService)
      const db = dbSvc.db

      await db.insert(users).values([
        {
          id: MANAGER.id,
          email: MANAGER.email,
          displayName: MANAGER.displayName,
          role: 'MANAGER',
          seniorSharePercent: 26,
          googleId: `test-google-${MANAGER.id}`,
        },
        {
          id: ADMIN.id,
          email: ADMIN.email,
          displayName: ADMIN.displayName,
          role: 'ADMIN',
          googleId: `test-google-${ADMIN.id}`,
        },
      ])
      // Direct write: the MANAGER is both the senior and the manager (a role changed later).
      await db.insert(projects).values({
        id: PROJECT_ID,
        name: 'Manager Owned Share Project',
        companyName: 'Manager Owned Share Co',
        domain: 'Other',
        status: 'ACTIVE',
        startDate: new Date('2026-01-01'),
        seniorId: MANAGER.id,
        managerId: MANAGER.id,
        rate: 100,
        currency: 'USD',
        seniorSharePercentOverride: null,
        pendingSeniorSharePercentOverride: 30,
      })
      // A proposal left open from before the project became manager-owned.
      await db.insert(approvals).values({
        subjectType: PROJECT_SENIOR_SHARE_SUBJECT_TYPE,
        subjectId: PROJECT_ID,
        approverUserId: MANAGER.id,
        proposedByUserId: ADMIN.id,
      })
    }, 30_000)

    afterAll(async () => {
      const db = dbSvc?.db
      if (db) {
        await db.delete(approvals).where(eq(approvals.subjectId, PROJECT_ID))
        await db
          .delete(projectFinanceSettings)
          .where(eq(projectFinanceSettings.projectId, PROJECT_ID))
        await db.delete(projects).where(eq(projects.id, PROJECT_ID))
        await db.delete(users).where(inArray(users.id, [MANAGER.id, ADMIN.id]))
      }
      await app?.close()
    })

    it.each([
      ['ADMIN', ADMIN],
      ['the MANAGER', MANAGER],
    ])('1. %s cannot set a senior override through the project update', async (_, user) => {
      const res = await as(user, 'PATCH', `/api/projects/${PROJECT_ID}`, {
        seniorSharePercentOverride: 40,
      })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ code: CODE })
      expect(await storedOverrides()).toEqual({ active: null, pending: 30 })
    })

    it('2. ADMIN cannot set a senior override through the finance settings', async () => {
      const res = await as(ADMIN, 'PATCH', `/api/projects/${PROJECT_ID}/finance-settings`, {
        seniorSharePercentOverride: 40,
      })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ code: CODE })
      expect(await storedOverrides()).toEqual({ active: null, pending: 30 })
    })

    it('3. the MANAGER cannot approve a pending proposal, and it stays open', async () => {
      const res = await as(MANAGER, 'POST', `/api/projects/${PROJECT_ID}/senior-share/approve`)
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ code: CODE })
      expect(await storedOverrides()).toEqual({ active: null, pending: 30 })
      const [approval] = await dbSvc.db
        .select({ status: approvals.status })
        .from(approvals)
        .where(eq(approvals.subjectId, PROJECT_ID))
      expect(approval?.status).toBe('PENDING')
    })
  },
)
