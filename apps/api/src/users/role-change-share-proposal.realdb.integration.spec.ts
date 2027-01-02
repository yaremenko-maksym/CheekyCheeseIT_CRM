/**
 * Owner decision 2026-12-25: a pending share proposal is cancelled when the person stops being a
 * senior. Real `UsersController`, guards, audit interceptor, `ApprovalsService` and
 * `NotificationsService` on real Postgres; the races hold real row locks (`test/lock-race.ts`).
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())`; a set-but-unusable DATABASE_URL fails
 * `beforeAll` loudly.
 */
import { Global, Module } from '@nestjs/common'
import { APP_GUARD, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import cookie from '@fastify/cookie'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'
import { JwtAuthGuard } from '../auth/jwt.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { AuditInterceptor } from '../common/interceptors/audit.interceptor'
import { DatabaseService } from '../database/database.service'
import { approvals, jobDirtyWork, notifications, userAuditLog, users } from '../database/schema'
import * as schema from '../database/schema'
import { NotificationsService } from '../notifications/notifications.service'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { ProjectShareChangeService } from '../projects/project-share-change.service'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { TeamsService } from '../teams/teams.service'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { TosService } from '../tos/tos.service'
import { ZodExceptionFilter } from '../zod-exception.filter'
import { AuditLogService } from './audit-log.service'
import { PersonalEmailInviteMailerService } from './personal-email-invite-mailer.service'
import { SENIOR_SHARE_SUBJECT_TYPE } from './user-profile.service'
import { UsersAccessService } from './users-access.service'
import { UsersController } from './users.controller'
import { UsersService } from './users.service'

const APP_NAME = 'role-change-share-proposal'
const ACTIVE = 40
const PROPOSED = 35

const ADMIN_ID = '5c5a0000-0000-4000-aa00-000000000001'
const PERSON_ID = '5c5a0000-0000-4000-aa00-000000000002'
const MANAGER_ID = '5c5a0000-0000-4000-aa00-000000000003'
const IDS = [ADMIN_ID, PERSON_ID, MANAGER_ID]
type Role = 'ADMIN' | 'SENIOR' | 'MANAGER'
const emailOf = (id: string) => `rcsp-${id.slice(-2)}@test.spec`

let pool: Pool | null = null

@Global()
@Module({
  providers: [
    {
      provide: DatabaseService,
      useFactory: (): DatabaseService => {
        pool = new Pool({
          connectionString: process.env['DATABASE_URL'],
          application_name: APP_NAME,
        })
        const instance = Object.create(DatabaseService.prototype) as DatabaseService
        Object.assign(instance, { pool, db: drizzle(pool, { schema }) })
        // The real hooks read ConfigService; this pool is owned by the spec.
        Object.defineProperty(instance, 'onModuleInit', { value: () => Promise.resolve() })
        Object.defineProperty(instance, 'onModuleDestroy', {
          value: () => pool?.end() ?? Promise.resolve(),
        })
        return instance
      },
    },
  ],
  exports: [DatabaseService],
})
class TestDatabaseModule {}

function buildUsersService(db: DatabaseService): UsersService {
  const notify = new NotificationsService(db, { record: () => undefined } as never)
  const teamAuditLogService = new TeamAuditLogService(db)
  const teamsService = new TeamsService(db, {} as never, teamAuditLogService, notify)
  const approvalsService = buildApprovalsService(db, { notifications: notify })
  const projectAuditLogService = new ProjectAuditLogService(db)
  const usersService = new UsersService(
    db,
    new UsersAccessService(db),
    new AuditLogService(db),
    new TosService(db),
    teamAuditLogService,
    projectAuditLogService,
    teamsService,
    {} as never,
    approvalsService,
    notify,
    new ProjectShareChangeService(
      db,
      approvalsService,
      {} as never,
      projectAuditLogService,
      notify,
    ),
  )
  ;(teamsService as unknown as { usersService: UsersService }).usersService = usersService
  return usersService
}

@Module({
  imports: [
    TestDatabaseModule,
    JwtModule.register({
      secret: 'role-change-share-proposal-secret-32c',
      signOptions: { expiresIn: '1h' },
    }),
  ],
  controllers: [UsersController],
  providers: [
    Reflector,
    { provide: UsersService, useFactory: buildUsersService, inject: [DatabaseService] },
    {
      provide: AuditLogService,
      useFactory: (db: DatabaseService) => new AuditLogService(db),
      inject: [DatabaseService],
    },
    {
      provide: UsersAccessService,
      useFactory: (db: DatabaseService) => new UsersAccessService(db),
      inject: [DatabaseService],
    },
    { provide: PersonalEmailInviteMailerService, useValue: { sendInvite: async () => undefined } },
    {
      provide: APP_GUARD,
      useFactory: (jwtSvc: JwtService, reflector: Reflector, usersService: UsersService) =>
        new JwtAuthGuard(jwtSvc, reflector, usersService),
      inject: [JwtService, Reflector, UsersService],
    },
  ],
})
class RoleChangeTestModule {}

describe.skipIf(!hasDatabaseUrl())('Role change and the pending share proposal (real DB)', () => {
  let app: NestFastifyApplication
  let jwt: JwtService
  let db: DatabaseService['db']
  let raw: Pool

  const call = async (
    method: 'POST' | 'PATCH' | 'DELETE',
    path: string,
    as: { id: string; role: Role },
    payload?: object,
  ) => {
    const res = await app.inject({
      method,
      url: `/api/users/${PERSON_ID}${path}`,
      cookies: { jwt: jwt.sign({ id: as.id, email: emailOf(as.id), role: as.role }) },
      ...(payload && { payload }),
    })
    const body = (res.body ? res.json() : {}) as {
      code?: string
      role?: string
      pendingSeniorShare?: { percent: number } | null
    }
    return { status: res.statusCode, body }
  }
  const admin = { id: ADMIN_ID, role: 'ADMIN' as const }
  const self = { id: PERSON_ID, role: 'SENIOR' as const }
  const manager = { id: MANAGER_ID, role: 'MANAGER' as const }

  const ROLE_PATHS = [
    { via: 'PATCH /:id/role', path: '/role' },
    { via: 'PATCH /:id', path: '' },
  ]
  const setRole = (path: string, role: string, as: typeof admin | typeof manager = admin) =>
    call('PATCH', path, as, { role })
  const PROPOSE_PATHS = [
    { door: 'PATCH /:id/salary', path: '/salary' },
    { door: 'PATCH /:id', path: '' },
  ]
  const propose = (path = '/salary') => call('PATCH', path, admin, { seniorSharePercent: PROPOSED })
  const approve = () => call('POST', '/senior-share/approve', self)

  const person = async () => (await db.query.users.findFirst({ where: eq(users.id, PERSON_ID) }))!
  const setPerson = (patch: Partial<typeof users.$inferInsert>) =>
    db.update(users).set(patch).where(eq(users.id, PERSON_ID))
  const proposals = () =>
    db
      .select({
        status: approvals.status,
        decided: approvals.decidedAt,
        superseded: approvals.supersededAt,
      })
      .from(approvals)
      .where(
        and(
          eq(approvals.subjectType, SENIOR_SHARE_SUBJECT_TYPE),
          eq(approvals.subjectId, PERSON_ID),
        ),
      )
  const notices = async () =>
    (
      await db
        .select({ type: notifications.type })
        .from(notifications)
        .where(inArray(notifications.userId, IDS))
    ).map((n) => n.type)
  const audit = (action: 'role_change' | 'profile_edit') =>
    db
      .select({ actorId: userAuditLog.actorId, changes: userAuditLog.changes })
      .from(userAuditLog)
      .where(and(eq(userAuditLog.targetId, PERSON_ID), eq(userAuditLog.action, action)))

  const expectCancelled = async () => {
    expect(await proposals()).toEqual([
      { status: 'CANCELLED', decided: expect.any(Date), superseded: expect.any(Date) },
    ])
    expect(await person()).toMatchObject({
      pendingSeniorSharePercent: null,
      seniorSharePercent: ACTIVE,
    })
  }
  const expectStillPending = async () => {
    expect(await proposals()).toEqual([{ status: 'PENDING', decided: null, superseded: null }])
    expect(await person()).toMatchObject({
      pendingSeniorSharePercent: PROPOSED,
      seniorSharePercent: ACTIVE,
    })
  }

  async function clean(): Promise<void> {
    await db.delete(approvals).where(eq(approvals.subjectId, PERSON_ID))
    await db.delete(notifications).where(inArray(notifications.userId, IDS))
    await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, IDS))
    await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, IDS))
    await db.delete(users).where(inArray(users.id, IDS))
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'users', column: 'pending_senior_share_percent' }])
    raw = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const moduleRef = await Test.createTestingModule({ imports: [RoleChangeTestModule] })
      .overrideGuard(RolesGuard)
      .useValue(new RolesGuard(new Reflector()))
      .overrideInterceptor(AuditInterceptor)
      .useFactory({
        factory: (auditLog: AuditLogService, usersService: UsersService) =>
          new AuditInterceptor(new Reflector(), auditLog, usersService),
        inject: [AuditLogService, UsersService],
      })
      .compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.register(cookie, { secret: 'role-change-share-cookie-secret' })
    app.setGlobalPrefix('api')
    app.useGlobalFilters(new ZodExceptionFilter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    jwt = moduleRef.get(JwtService)
    // vitest/esbuild strips constructor param metadata — wire the controller by hand.
    Object.assign(app.get(UsersController), {
      usersService: moduleRef.get(UsersService),
      auditLogService: moduleRef.get(AuditLogService),
      accessService: moduleRef.get(UsersAccessService),
      inviteMailer: { sendInvite: async () => undefined },
    })
    db = moduleRef.get(DatabaseService).db
  })

  beforeEach(async () => {
    await clean()
    await db.insert(users).values([
      { id: ADMIN_ID, email: emailOf(ADMIN_ID), displayName: 'RCSP Admin', role: 'ADMIN' },
      { id: MANAGER_ID, email: emailOf(MANAGER_ID), displayName: 'RCSP Manager', role: 'MANAGER' },
    ])
    await db.insert(users).values([
      {
        id: PERSON_ID,
        email: emailOf(PERSON_ID),
        displayName: 'RCSP Person',
        role: 'SENIOR',
        technicalRoles: ['BACKEND_ENGINEER'],
        seniorSharePercent: ACTIVE,
        // JUNIOR and HR need a monthly salary; the row keeps one so only the proposal is judged.
        monthlySalary: '1000',
        // On no team and no project, so the person is this manager's alone.
        createdById: MANAGER_ID,
      },
    ])
  })

  afterAll(async () => {
    try {
      if (db) await clean()
    } finally {
      await Promise.all([app?.close(), raw?.end()])
    }
  })

  describe.each(ROLE_PATHS)('$via', ({ path }) => {
    it.each(['JUNIOR', 'HR'])('SENIOR -> %s cancels the pending proposal', async (role) => {
      expect((await propose()).status).toBe(200)
      await expectStillPending()
      const before = await notices()

      const res = await setRole(path, role)

      expect(res).toMatchObject({ status: 200, body: { role } })
      expect((await person()).role).toBe(role)
      await expectCancelled()
      expect(await notices()).toEqual(before)
    })

    it('records who cancelled and why in the audit row of the role change', async () => {
      await propose()
      await setRole(path, 'JUNIOR')

      expect(await audit(path ? 'role_change' : 'profile_edit')).toEqual([
        {
          actorId: ADMIN_ID,
          changes: expect.objectContaining({
            role: { before: 'SENIOR', after: 'JUNIOR' },
            pendingSeniorSharePercent: { before: PROPOSED, after: null },
          }),
        },
      ])
    })

    // For a person who is not a SENIOR the answer never carries a proposal, so the first `null` alone
    // proves nothing; the answer that makes the person a SENIOR again would show one left behind.
    it('the answer carries no proposal, also when the person becomes a SENIOR again', async () => {
      expect((await propose()).body.pendingSeniorShare).toMatchObject({ percent: PROPOSED })
      expect((await setRole(path, 'JUNIOR')).body.pendingSeniorShare).toBeNull()
      // The change above cleared them, and a SENIOR needs at least one.
      await setPerson({ technicalRoles: ['BACKEND_ENGINEER'] })
      expect(await setRole(path, 'SENIOR')).toMatchObject({
        status: 200,
        body: { role: 'SENIOR', pendingSeniorShare: null },
      })
    })

    it('a MANAGER who changes the role cancels the proposal too', async () => {
      await propose()
      expect((await setRole(path, 'JUNIOR', manager)).status).toBe(200)

      await expectCancelled()
      expect(await audit(path ? 'role_change' : 'profile_edit')).toMatchObject([
        {
          actorId: MANAGER_ID,
          changes: { pendingSeniorSharePercent: { before: PROPOSED, after: null } },
        },
      ])
    })

    it('leaves the approval row as a normal cancel does', async () => {
      await propose()
      expect((await call('POST', '/senior-share/cancel', admin)).status).toBeLessThan(300)
      await expectCancelled()
      await db.delete(approvals).where(eq(approvals.subjectId, PERSON_ID))

      await propose()
      await setRole(path, 'JUNIOR')
      await expectCancelled()
    })

    it('with no proposal the role still changes', async () => {
      expect(await setRole(path, 'JUNIOR')).toMatchObject({ status: 200, body: { role: 'JUNIOR' } })
      expect(await proposals()).toEqual([])
    })

    it('leaves an approved share alone', async () => {
      await propose()
      expect((await approve()).status).toBeLessThan(300)
      const approved = await proposals()

      expect((await setRole(path, 'JUNIOR')).status).toBe(200)

      expect(await proposals()).toEqual(approved)
      expect(approved).toMatchObject([{ status: 'APPROVED' }])
      expect((await person()).seniorSharePercent).toBe(PROPOSED)
    })

    it('SENIOR -> SENIOR keeps the proposal', async () => {
      await propose()
      expect((await setRole(path, 'SENIOR')).status).toBe(200)
      await expectStillPending()
    })

    it('JUNIOR -> HR touches no proposal', async () => {
      await propose()
      await setPerson({ role: 'JUNIOR' })
      expect((await setRole(path, 'HR')).status).toBe(200)
      await expectStillPending()
    })

    it('a refused role change keeps the proposal', async () => {
      await propose()
      await setPerson({ archivedAt: new Date() })
      expect(await setRole(path, 'JUNIOR')).toMatchObject({ status: 400 })
      await expectStillPending()
    })
  })

  describe('one save that changes the role and the share', () => {
    const save = (role: string, seniorSharePercent: number) =>
      call('PATCH', '', admin, { role, seniorSharePercent })

    it('SENIOR -> JUNIOR: the share is ignored, the pending proposal is cancelled', async () => {
      await propose()
      expect(await save('JUNIOR', PROPOSED - 5)).toMatchObject({
        status: 200,
        body: { role: 'JUNIOR' },
      })
      await expectCancelled()
    })

    it('JUNIOR -> SENIOR: the share is proposed', async () => {
      await setPerson({ role: 'JUNIOR' })
      expect(await save('SENIOR', PROPOSED)).toMatchObject({
        status: 200,
        body: { role: 'SENIOR', pendingSeniorShare: { percent: PROPOSED } },
      })
      await expectStillPending()
    })
  })

  describe('a proposal already stuck on a person who is not a SENIOR', () => {
    beforeEach(async () => {
      await propose()
      await setPerson({ role: 'JUNIOR' })
    })

    it('approving is refused and writes nothing', async () => {
      const before = await notices()
      expect(await approve()).toMatchObject({
        status: 400,
        body: { code: 'USER_NOT_SENIOR_OR_ADMIN' },
      })
      await expectStillPending()
      expect(await notices()).toEqual(before)
    })

    it('someone who is not the approver still gets the usual 404', async () => {
      expect(await call('POST', '/senior-share/approve', admin)).toMatchObject({
        status: 404,
        body: { code: 'APPROVAL_NOT_FOUND_OR_CLOSED' },
      })
    })

    it('rejecting works', async () => {
      const res = await call('POST', '/senior-share/reject', self, { reason: 'not relevant' })
      expect(res.status).toBeLessThan(300)
      expect(await proposals()).toMatchObject([{ status: 'REJECTED' }])
      expect((await person()).pendingSeniorSharePercent).toBeNull()
    })

    it('cancelling works', async () => {
      expect((await call('POST', '/senior-share/cancel', admin)).status).toBeLessThan(300)
      await expectCancelled()
    })
  })

  // Owner decision 2026-12-26; every archive path: `share-proposal-cancel.realdb.integration.spec.ts`.
  it('archiving cancels the proposal, and approving it is refused', async () => {
    await propose()
    expect((await call('DELETE', '', admin)).status).toBeLessThan(300)
    expect((await person()).archivedAt).not.toBeNull()
    await expectCancelled()
    expect((await approve()).status).toBeGreaterThanOrEqual(400)
    await expectCancelled()
  })

  describe('races', () => {
    /** `first` queues for the person's row before `second`; both have read the old state by then. */
    async function race<A, B>(first: () => Promise<A>, second: () => Promise<B>) {
      const { untilQueued, whileHolding } = lockRace(raw, APP_NAME)
      let a: Promise<A> | undefined
      let b: Promise<B> | undefined
      try {
        await whileHolding(
          'SELECT id FROM users WHERE id = $1 FOR UPDATE',
          [PERSON_ID],
          async (release) => {
            a = first()
            await untilQueued(1)
            b = second()
            await untilQueued(2)
            await release()
          },
        )
      } finally {
        // After a queue timeout too: `clean()` must not meet a request that still runs.
        await Promise.allSettled([a, b])
      }
      return Promise.all([a!, b!])
    }
    const livePending = () =>
      db
        .select({ id: approvals.id })
        .from(approvals)
        .where(
          and(
            eq(approvals.subjectId, PERSON_ID),
            eq(approvals.status, 'PENDING'),
            isNull(approvals.supersededAt),
          ),
        )
    const expectNothingPending = async (share: number) => {
      expect(await livePending()).toEqual([])
      expect(await person()).toMatchObject({
        role: 'JUNIOR',
        pendingSeniorSharePercent: null,
        seniorSharePercent: share,
      })
    }
    const ok = expect.toSatisfy((status: number) => status >= 200 && status < 300)

    describe.each(ROLE_PATHS)('$via', ({ path }) => {
      it('role change before approve: cancelled, the approve is refused', async () => {
        await propose()
        const [role, approved] = await race(() => setRole(path, 'JUNIOR'), approve)
        expect(role.status).toBe(200)
        expect(approved).toMatchObject({
          status: 404,
          body: { code: 'APPROVAL_NOT_FOUND_OR_CLOSED' },
        })
        await expectNothingPending(ACTIVE)
      })

      it('approve before role change: applied, then the role changes', async () => {
        await propose()
        const [approved, role] = await race(approve, () => setRole(path, 'JUNIOR'))
        expect([approved.status, role.status]).toEqual([ok, ok])
        expect(await proposals()).toMatchObject([{ status: 'APPROVED' }])
        await expectNothingPending(PROPOSED)
      })

      it.each(PROPOSE_PATHS)(
        'role change before propose ($door): the propose is refused',
        async (door) => {
          const [role, proposed] = await race(
            () => setRole(path, 'JUNIOR'),
            () => propose(door.path),
          )
          expect(role.status).toBe(200)
          expect(proposed).toMatchObject({
            status: 409,
            body: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
          })
          expect(await proposals()).toEqual([])
          await expectNothingPending(ACTIVE)
        },
      )

      it.each(PROPOSE_PATHS)(
        'propose ($door) before role change: opened, then cancelled',
        async (door) => {
          const [proposed, role] = await race(
            () => propose(door.path),
            () => setRole(path, 'JUNIOR'),
          )
          expect([proposed.status, role.status]).toEqual([200, 200])
          await expectCancelled()
          await expectNothingPending(ACTIVE)
        },
      )

      it('cancel before role change: both succeed', async () => {
        await propose()
        const [cancelled, role] = await race(
          () => call('POST', '/senior-share/cancel', admin),
          () => setRole(path, 'JUNIOR'),
        )
        expect([cancelled.status, role.status]).toEqual([ok, ok])
        await expectNothingPending(ACTIVE)
      })

      it('role change before cancel: the late cancel finds nothing to cancel', async () => {
        await propose()
        const [role, cancelled] = await race(
          () => setRole(path, 'JUNIOR'),
          () => call('POST', '/senior-share/cancel', admin),
        )
        expect([role.status, cancelled.status]).toEqual([200, 404])
        await expectNothingPending(ACTIVE)
      })

      it('two role changes: the one that read the old role is refused', async () => {
        await propose()
        const [first, second] = await race(
          () => setRole(path, 'HR'),
          () => setRole(path, 'JUNIOR'),
        )
        expect(first.status).toBe(200)
        expect(second).toMatchObject({
          status: 409,
          body: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
        })
        expect((await person()).role).toBe('HR')
        await expectCancelled()
      })
    })

    it('a role change decided on a stale role is refused: the new proposal stays', async () => {
      await setPerson({ role: 'JUNIOR' })
      const [promoted, demoted] = await race(
        () => call('PATCH', '', admin, { role: 'SENIOR', seniorSharePercent: PROPOSED }),
        () => setRole('/role', 'HR'),
      )
      expect(promoted.status).toBe(200)
      expect(demoted).toMatchObject({
        status: 409,
        body: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      })
      expect(await person()).toMatchObject({
        role: 'SENIOR',
        pendingSeniorSharePercent: PROPOSED,
        seniorSharePercent: ACTIVE,
      })
      expect(await livePending()).toHaveLength(1)
    })
  })
})
