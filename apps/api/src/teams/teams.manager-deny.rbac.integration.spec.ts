import { Controller, Get, Global, Inject, Module, Param, Query } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import cookie from '@fastify/cookie'
import { drizzle } from 'drizzle-orm/node-postgres'
import { inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { JwtAuthGuard } from '../auth/jwt.guard'
import { CurrentUser } from '../auth/current-user.decorator'
import { DatabaseService } from '../database/database.service'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsService } from './teams.service'
import { teamMembers, teams, users } from '../database/schema'
import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'

/**
 * Teams MANAGER default deny — real-backend integration spec (manager-role plan PR 2, AC 2 / AC 5).
 *
 * WHY: team membership is not a grant for a MANAGER. An ADMIN or HR can still add a MANAGER
 * user as a team member (only ADMIN is refused there), so the read gates must refuse him even
 * when he IS an active member. Over real HTTP with the real JwtAuthGuard and a real DB:
 *     1. MANAGER findAll returns [] while he is an active member of a team.
 *     2. MANAGER findOne of that team answers 403.
 *     3. ADMIN still sees the team (the deny is MANAGER-only).
 *
 * SEED: isolated rows (namespace b1c2d3e4-f5a6-4007-bc00-<seq>), cleaned up in afterAll.
 * DB-SKIP-GUARD: describe.skipIf(!hasDatabaseUrl()); a set but unusable DATABASE_URL fails.
 *
 * Rig copied from teams.hr.rbac.integration.spec.ts.
 */

const JWT_SECRET = 'teams-manager-deny-integration-secret-32c'

const MANAGER_USER: SessionUser = {
  id: 'b1c2d3e4-f5a6-4007-bc00-000000000001',
  email: 'manager-deny-teams@test.spec',
  displayName: 'Manager Deny Test',
  avatarUrl: null,
  locale: 'en',
  role: 'MANAGER',
  seniorSharePercent: 0,
  legalFullName: null,
}

const ADMIN: SessionUser = {
  id: 'b1c2d3e4-f5a6-4007-bc00-000000000002',
  email: 'admin-manager-deny-teams@test.spec',
  displayName: 'Admin Manager Deny Test',
  avatarUrl: null,
  locale: 'en',
  role: 'ADMIN',
  seniorSharePercent: 26,
  legalFullName: null,
}

const TEAM_ID = 'b1c2d3e4-f5a6-4007-bc00-000000000010'

// ── Sentinel controller — mirrors the findAll and findOne routes ──────────────

const TEAMS_SERVICE_TOKEN = 'TEAMS_SERVICE_TOKEN_MANAGER_DENY'

@Controller('teams')
class SentinelTeamsController {
  constructor(@Inject(TEAMS_SERVICE_TOKEN) private readonly svc: TeamsService) {}

  @Get()
  findAll(@CurrentUser() user: SessionUser, @Query('archived') archivedParam?: string) {
    const archived: boolean | 'all' = archivedParam === 'all' ? 'all' : archivedParam === 'true'
    return this.svc.findAll(user, { archived })
  }

  @Get(':id')
  findOne(@CurrentUser() user: SessionUser, @Param('id') id: string) {
    return this.svc.findOne(id, user)
  }
}

// ── TestDatabaseModule ────────────────────────────────────────────────────────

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

// ── Test module ───────────────────────────────────────────────────────────────

@Module({
  imports: [
    TestDatabaseModule,
    JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '1h' } }),
  ],
  controllers: [SentinelTeamsController],
  providers: [
    Reflector,
    {
      provide: TeamAuditLogService,
      useFactory: (db: DatabaseService) => new TeamAuditLogService(db),
      inject: [DatabaseService],
    },
    {
      provide: TeamsService,
      // UsersService is NOT exercised in findAll / findOne — pass null stub.
      useFactory: (db: DatabaseService) =>
        new TeamsService(db, null as never, {} as never, makeNotificationsStub()),
      inject: [DatabaseService],
    },
    {
      provide: TEAMS_SERVICE_TOKEN,
      useExisting: TeamsService,
    },
    {
      provide: APP_GUARD,
      useFactory: (jwtSvc: JwtService, reflector: Reflector) => new JwtAuthGuard(jwtSvc, reflector),
      inject: [JwtService, Reflector],
    },
  ],
})
class TeamsManagerDenyTestModule {}

// ── Helpers ───────────────────────────────────────────────────────────────────

function tokenFor(jwt: JwtService, user: SessionUser): string {
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, { secret: JWT_SECRET })
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe.skipIf(!hasDatabaseUrl())(
  'Teams MANAGER default deny — real backend integration (real DB, no mocks)',
  () => {
    let app: NestFastifyApplication
    let jwt: JwtService
    let dbSvc: DatabaseService

    const allTestUserIds = [MANAGER_USER.id, ADMIN.id]

    beforeAll(async () => {
      try {
        const probePool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        await probePool.query('SELECT 1')
        await probePool.end()
      } catch {
        throw new Error(
          '[teams-manager-deny integration] FAILED — no DB reachable at DATABASE_URL (expected in CI unit job)',
        )
      }

      const moduleRef = await Test.createTestingModule({
        imports: [TeamsManagerDenyTestModule],
      }).compile()

      app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
      await app.register(cookie, { secret: 'teams-manager-deny-integration-cookie-secret' })
      app.setGlobalPrefix('api')
      await app.init()
      await app.getHttpAdapter().getInstance().ready()

      jwt = moduleRef.get(JwtService)
      dbSvc = app.get(DatabaseService)
      const db = dbSvc.db

      await db.insert(users).values([
        {
          id: MANAGER_USER.id,
          email: MANAGER_USER.email,
          displayName: MANAGER_USER.displayName,
          role: 'MANAGER',
          googleId: `test-google-${MANAGER_USER.id}`,
        },
        {
          id: ADMIN.id,
          email: ADMIN.email,
          displayName: ADMIN.displayName,
          role: 'ADMIN',
          googleId: `test-google-${ADMIN.id}`,
        },
      ])
      await db
        .insert(teams)
        .values([{ id: TEAM_ID, name: 'Manager Deny Test — Team', type: 'SENIOR' }])
      // The MANAGER is an ACTIVE member (leftAt null): membership must still not grant access.
      await db.insert(teamMembers).values([{ teamId: TEAM_ID, userId: MANAGER_USER.id }])
    })

    afterAll(async () => {
      const db = dbSvc.db
      await db.delete(teamMembers).where(inArray(teamMembers.teamId, [TEAM_ID]))
      await db.delete(teams).where(inArray(teams.id, [TEAM_ID]))
      await db.delete(users).where(inArray(users.id, allTestUserIds))
      await app?.close()
    })

    it('DENY 1. MANAGER list is empty although he is an active member', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/teams',
        cookies: { jwt: tokenFor(jwt, MANAGER_USER) },
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual([])
    })

    it('DENY 2. MANAGER detail of his own team answers 403', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/teams/${TEAM_ID}`,
        cookies: { jwt: tokenFor(jwt, MANAGER_USER) },
      })
      expect(res.statusCode).toBe(403)
    })

    it('CONTROL 3. ADMIN sees the same team in the list and the detail', async () => {
      const list = await app.inject({
        method: 'GET',
        url: '/api/teams',
        cookies: { jwt: tokenFor(jwt, ADMIN) },
      })
      expect(list.statusCode).toBe(200)
      expect((list.json() as Array<{ id: string }>).map((t) => t.id)).toContain(TEAM_ID)

      const one = await app.inject({
        method: 'GET',
        url: `/api/teams/${TEAM_ID}`,
        cookies: { jwt: tokenFor(jwt, ADMIN) },
      })
      expect(one.statusCode).toBe(200)
      expect((one.json() as { id: string }).id).toBe(TEAM_ID)
    })
  },
)
