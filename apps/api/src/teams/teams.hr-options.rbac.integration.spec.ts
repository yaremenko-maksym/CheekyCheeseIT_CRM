import { Global, Module } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import cookie from '@fastify/cookie'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { teamHrOptionSchema, type Role } from '@crm/shared'

import { JwtAuthGuard } from '../auth/jwt.guard'
import { OnboardingGuard } from '../auth/onboarding.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { DatabaseService } from '../database/database.service'
import { users } from '../database/schema'
import * as schema from '../database/schema'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { hasDatabaseUrl } from '../test/require-real-db'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsController } from './teams.controller'
import { TeamsService } from './teams.service'

/**
 * Backlog 554: a SENIOR without a team chooses an HR for the new team, and `GET /users` refuses a
 * SENIOR. Real HTTP, the REAL TeamsController with its RolesGuard, the real JwtAuthGuard, a real DB:
 *   1. a SENIOR gets the active HR users, exactly `id` and `displayName`; no archived HR, no other role;
 *   2. every other role gets 403, no token or an archived SENIOR 401, an unfinished onboarding 403;
 *   3. `hr-options` does not fall into `GET /teams/:id` (that route answers 400 to a non-uuid).
 *
 * SEED: isolated rows (namespace b1c2d3e4-f5a6-4009-bc00-<seq>), removed in afterAll.
 * DB-SKIP-GUARD: describe.skipIf(!hasDatabaseUrl()); a set but unusable DATABASE_URL fails.
 */

// Vitest compiles without `emitDecoratorMetadata`, so Nest cannot see these constructors' types.
Reflect.defineMetadata('design:paramtypes', [TeamsService, TeamAuditLogService], TeamsController)
Reflect.defineMetadata('design:paramtypes', [Reflector], RolesGuard)

const JWT_SECRET = 'teams-hr-options-integration-secret-32ch'
const id = (seq: number) => `b1c2d3e4-f5a6-4009-bc00-${String(seq).padStart(12, '0')}`

const DENIED = ['ADMIN', 'HR', 'MANAGER', 'JUNIOR', 'DROP'] as const satisfies readonly Role[]
const SEED: { id: string; role: Role; name: string; archivedAt?: Date }[] = [
  { id: id(1), role: 'SENIOR', name: 'HR options — senior' },
  { id: id(2), role: 'HR', name: 'HR options — B active' },
  { id: id(3), role: 'HR', name: 'HR options — A active' },
  { id: id(4), role: 'HR', name: 'HR options — archived', archivedAt: new Date('2026-01-01') },
  { id: id(5), role: 'ADMIN', name: 'HR options — admin' },
  { id: id(6), role: 'MANAGER', name: 'HR options — manager' },
  { id: id(7), role: 'JUNIOR', name: 'HR options — junior' },
  { id: id(8), role: 'DROP', name: 'HR options — drop' },
  { id: id(9), role: 'SENIOR', name: 'HR options — left', archivedAt: new Date('2026-01-01') },
  { id: id(10), role: 'SENIOR', name: 'HR options — onboarding' },
]
const ARCHIVED_SENIOR = id(9)
const NEW_SENIOR = id(10)

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        const pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        return Object.assign(instance, {
          pool,
          db: drizzle(pool, { schema }),
          onModuleInit: () => Promise.resolve(),
          onModuleDestroy: () => pool.end(),
        })
      },
    },
  ],
  exports: [DatabaseService],
})
class TestDatabaseModule {}

@Module({
  imports: [TestDatabaseModule, JwtModule.register({ secret: JWT_SECRET })],
  controllers: [TeamsController],
  providers: [
    Reflector,
    {
      provide: TeamAuditLogService,
      useFactory: (db: DatabaseService) => new TeamAuditLogService(db),
      inject: [DatabaseService],
    },
    {
      provide: TeamsService,
      useFactory: (db: DatabaseService) =>
        new TeamsService(db, null as never, {} as never, makeNotificationsStub()),
      inject: [DatabaseService],
    },
    {
      provide: APP_GUARD,
      // Only the user lookup of UsersService, on the real rows: the guard refuses an archived user.
      useFactory: (jwt: JwtService, reflector: Reflector, { db }: DatabaseService) =>
        new JwtAuthGuard(jwt, reflector, {
          findById: (userId: string) => db.query.users.findFirst({ where: eq(users.id, userId) }),
        } as never),
      inject: [JwtService, Reflector, DatabaseService],
    },
    {
      // The real guard; the status itself (contract, ToS) has its own specs.
      provide: APP_GUARD,
      useValue: new OnboardingGuard({
        getStatus: (userId: string) =>
          Promise.resolve({ requiresContract: userId === NEW_SENIOR, requiresTos: false }),
      } as never),
    },
  ],
})
class TeamsHrOptionsTestModule {}

describe.skipIf(!hasDatabaseUrl())('GET /teams/hr-options (real HTTP, real DB)', () => {
  let app: NestFastifyApplication
  let jwt: JwtService

  const get = (who?: string) => {
    const user = SEED.find((u) => u.role === who || u.id === who)
    return app.inject({
      method: 'GET',
      url: '/api/teams/hr-options',
      ...(user && {
        cookies: {
          jwt: jwt.sign({ id: user.id, email: `${user.id}@test.spec`, role: user.role }),
        },
      }),
    })
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TeamsHrOptionsTestModule],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.register(cookie, { secret: 'teams-hr-options-integration-cookie-secret' })
    app.setGlobalPrefix('api')
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    jwt = moduleRef.get(JwtService)

    await app
      .get(DatabaseService)
      .db.insert(users)
      .values(
        SEED.map((u) => ({
          id: u.id,
          email: `${u.id}@test.spec`,
          displayName: u.name,
          role: u.role,
          googleId: `test-google-${u.id}`,
          archivedAt: u.archivedAt ?? null,
        })),
      )
  })

  afterAll(async () => {
    await app
      .get(DatabaseService)
      .db.delete(users)
      .where(
        inArray(
          users.id,
          SEED.map((u) => u.id),
        ),
      )
    await app.close()
  })

  it('a SENIOR gets the active HR users in name order, id and name only', async () => {
    const res = await get('SENIOR')
    expect(res.statusCode).toBe(200)
    // Strict schema: one more field in a row (email, phone, rate) fails the parse.
    const rows = teamHrOptionSchema.array().parse(res.json())
    const seeded = new Set(SEED.map((u) => u.id))
    expect(rows.filter((r) => seeded.has(r.id))).toEqual([
      { id: id(3), displayName: 'HR options — A active' },
      { id: id(2), displayName: 'HR options — B active' },
    ])
  })

  it.each(DENIED)('%s gets 403', async (role) => {
    const res = await get(role)
    expect(res.statusCode).toBe(403)
  })

  it('a request without a token gets 401', async () => {
    expect((await get()).statusCode).toBe(401)
  })

  it('an archived SENIOR gets 401', async () => {
    expect((await get(ARCHIVED_SENIOR)).statusCode).toBe(401)
  })

  it('a SENIOR who has not finished onboarding gets 403 ONBOARDING_REQUIRED', async () => {
    const res = await get(NEW_SENIOR)
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ error: 'ONBOARDING_REQUIRED', missing: ['contract'] })
  })
})
