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
import { teamRejoinOptionSchema, type Role } from '@crm/shared'

import { JwtAuthGuard } from '../auth/jwt.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { DatabaseService } from '../database/database.service'
import { teamAuditLog, teamMembers, teams, users } from '../database/schema'
import * as schema from '../database/schema'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { hasDatabaseUrl } from '../test/require-real-db'
import { RejoinTeamService } from '../users/rejoin-team.service'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsController } from './teams.controller'
import { TeamsService } from './teams.service'

/**
 * `GET /teams/rejoin-options`: the drop teams a SENIOR without a team may join again. Real HTTP, the
 * REAL TeamsController with its RolesGuard, the real JwtAuthGuard, a real DB:
 *   1. a SENIOR sees only the live, free drop teams they left as SENIOR, exactly `id` and `name`;
 *   2. the list and the write agree: `RejoinTeamService` refuses every other team, takes the listed one;
 *   3. every other role gets 403, a request without a token 401.
 *
 * SEED: isolated rows (namespace b1c2d3e4-f5a6-4011-bc00-<seq>), removed in afterAll.
 * DB-SKIP-GUARD: describe.skipIf(!hasDatabaseUrl()); a set but unusable DATABASE_URL fails.
 */

// Vitest compiles without `emitDecoratorMetadata`, so Nest cannot see these constructors' types.
Reflect.defineMetadata('design:paramtypes', [TeamsService, TeamAuditLogService], TeamsController)
Reflect.defineMetadata('design:paramtypes', [Reflector], RolesGuard)

const JWT_SECRET = 'teams-rejoin-options-integration-secret'
const id = (seq: number) => `b1c2d3e4-f5a6-4011-bc00-${String(seq).padStart(12, '0')}`

const SENIOR = id(1)
const OTHER_SENIOR = id(2)
const NEVER_ON_A_TEAM = id(3)
const DENIED = ['ADMIN', 'HR', 'MANAGER', 'JUNIOR', 'DROP'] as const satisfies readonly Role[]
const USERS: { id: string; role: Role }[] = [
  { id: SENIOR, role: 'SENIOR' },
  { id: OTHER_SENIOR, role: 'SENIOR' },
  { id: NEVER_ON_A_TEAM, role: 'SENIOR' },
  ...DENIED.map((role, i) => ({ id: id(10 + i), role })),
]

const FREE = id(101)
const TEAMS = [
  { id: FREE, name: 'Rejoin — free' },
  { id: id(102), name: 'Rejoin — left by another senior' },
  { id: id(103), name: 'Rejoin — taken by another senior' },
  { id: id(104), name: 'Rejoin — archived', archivedAt: new Date('2026-01-01') },
  { id: id(105), name: 'Rejoin — left as HR' },
  { id: id(106), name: 'Rejoin — left without an audit row' },
  { id: id(107), name: 'Rejoin — regular team', type: 'SENIOR' as const },
]
const REFUSED = TEAMS.filter((t) => t.id !== FREE)

const detached = (teamId: string, userId: string, role: Role = 'SENIOR') => ({
  actorId: null,
  targetId: teamId,
  action: 'team_member_removed' as const,
  changes: { userId: { before: userId, after: null }, role: { before: role, after: null } },
})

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
      useFactory: (jwt: JwtService, reflector: Reflector, { db }: DatabaseService) =>
        new JwtAuthGuard(jwt, reflector, {
          findById: (userId: string) => db.query.users.findFirst({ where: eq(users.id, userId) }),
        } as never),
      inject: [JwtService, Reflector, DatabaseService],
    },
  ],
})
class TeamsRejoinOptionsTestModule {}

describe.skipIf(!hasDatabaseUrl())('GET /teams/rejoin-options (real HTTP, real DB)', () => {
  let app: NestFastifyApplication
  let jwt: JwtService
  let db: DatabaseService['db']
  let rejoin: RejoinTeamService

  const get = (userId?: string) => {
    const user = USERS.find((u) => u.id === userId)
    return app.inject({
      method: 'GET',
      url: '/api/teams/rejoin-options',
      ...(user && {
        cookies: {
          jwt: jwt.sign({ id: user.id, email: `${user.id}@test.spec`, role: user.role }),
        },
      }),
    })
  }
  // Strict schema: one more field in a row (members, manager, share) fails the parse.
  const list = async (userId: string) => {
    const res = await get(userId)
    expect(res.statusCode).toBe(200)
    return teamRejoinOptionSchema.array().parse(res.json())
  }
  const join = (dropTeamId: string) =>
    rejoin.rejoinTeam(SENIOR, { teamMode: 'JOIN_DROP_TEAM', dropTeamId })

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TeamsRejoinOptionsTestModule],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.register(cookie, { secret: 'teams-rejoin-options-integration-cookie' })
    app.setGlobalPrefix('api')
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    jwt = moduleRef.get(JwtService)
    const dbService = app.get(DatabaseService)
    db = dbService.db
    rejoin = new RejoinTeamService(dbService, app.get(TeamsService), {
      findById: (userId) => db.query.users.findFirst({ where: eq(users.id, userId) }),
    })

    await db.insert(users).values(
      USERS.map((u) => ({
        id: u.id,
        email: `${u.id}@test.spec`,
        displayName: `Rejoin options — ${u.role}`,
        role: u.role,
        googleId: `test-google-${u.id}`,
      })),
    )
    await db.insert(teams).values(TEAMS.map((t) => ({ type: 'DROP' as const, ...t })))
    await db.insert(teamMembers).values([
      { teamId: id(103), userId: OTHER_SENIOR },
      { teamId: id(106), userId: SENIOR, leftAt: new Date('2026-01-01') },
    ])
    await db
      .insert(teamAuditLog)
      .values([
        detached(FREE, SENIOR),
        detached(id(102), OTHER_SENIOR),
        detached(id(103), SENIOR),
        detached(id(104), SENIOR),
        detached(id(105), SENIOR, 'HR'),
        detached(id(107), SENIOR),
      ])
  })

  afterAll(async () => {
    const teamIds = TEAMS.map((t) => t.id)
    await db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, teamIds))
    await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds))
    await db.delete(teams).where(inArray(teams.id, teamIds))
    await db.delete(users).where(
      inArray(
        users.id,
        USERS.map((u) => u.id),
      ),
    )
    await app.close()
  })

  it('a SENIOR sees only the live, free drop team they left as SENIOR, id and name only', async () => {
    expect(await list(SENIOR)).toEqual([{ id: FREE, name: 'Rejoin — free' }])
  })

  it('a SENIOR who never was on a team sees none', async () => {
    expect(await list(NEVER_ON_A_TEAM)).toEqual([])
  })

  it('a SENIOR who is on a team sees none, even with a free team they left', async () => {
    expect(await list(OTHER_SENIOR)).toEqual([])
  })

  it.each(DENIED)('%s gets 403', async (role) => {
    expect((await get(USERS.find((u) => u.role === role)?.id)).statusCode).toBe(403)
  })

  it('a request without a token gets 401', async () => {
    expect((await get()).statusCode).toBe(401)
  })

  it.each(REFUSED)('the rejoin refuses the team that is not listed: $name', async (team) => {
    await expect(join(team.id)).rejects.toThrow()
  })

  it('the rejoin accepts the listed team, and the list is empty after it', async () => {
    await expect(join(FREE)).resolves.toEqual({ teamId: FREE })
    expect(await list(SENIOR)).toEqual([])
  })
})
