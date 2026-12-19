import { randomUUID } from 'node:crypto'
import { Inject, Module } from '@nestjs/common'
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

import { ApprovalsService } from '../approvals/approvals.service'
import { JwtAuthGuard } from '../auth/jwt.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { HrAccessService } from '../common/hr-access.service'
import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { approvals, projectMembers, projects, teamMembers, teams, users } from '../database/schema'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import type { UsersService } from '../users/users.service'
import { PROJECT_APPROVAL_SUBJECT_TYPE } from './project-access.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { ProjectsController } from './projects.controller'
import { ProjectsService } from './projects.service'

/**
 * Backlog 163: what a DROP receives from the real `ProjectsController` routes, against a real DB.
 *
 * The assertions read the WHOLE response text, not named fields: a new field that carries an
 * e-mail, the rate or the internal notes fails here without anybody adding it to a list.
 * The ADMIN control proves that the same project really has all of them.
 */

const JWT_SECRET = 'projects-drop-masking-rbac-secret-32c'
const RATE = '98761'
const NOTES = 'drop-mask internal note'

const person = (role: SessionUser['role']): SessionUser => {
  const id = randomUUID()
  return {
    id,
    email: `drop-mask-${role.toLowerCase()}-${id}@test.spec`,
    displayName: `DropMask ${role}`,
    avatarUrl: null,
    role,
    seniorSharePercent: 26,
    legalFullName: null,
  }
}
const ADMIN = person('ADMIN')
const SENIOR = person('SENIOR')
const HR = person('HR')
const JUNIOR = person('JUNIOR')
const DROP = person('DROP')
const FORMER_DROP = person('DROP')
const PEOPLE = [ADMIN, SENIOR, HR, JUNIOR, DROP, FORMER_DROP]
const PROJECT_ID = randomUUID()
// DROP replaced FORMER_DROP on these two; the approval row still opens them for the former one.
const REPLACED = { DRAFT: randomUUID(), REJECTED: randomUUID() }
const PROJECT_IDS = [PROJECT_ID, ...Object.values(REPLACED)]
const TEAM_ID = randomUUID()

// esbuild emits no constructor metadata, so the real classes get their tokens by hand.
Inject(ProjectsService)(ProjectsController, undefined, 0)
Inject(ProjectAuditLogService)(ProjectsController, undefined, 1)
Inject(Reflector)(RolesGuard, undefined, 0)

const pool = hasDatabaseUrl() ? new Pool({ connectionString: process.env['DATABASE_URL'] }) : null
const db = drizzle(pool as Pool, { schema })
const dbService = { db } as unknown as DatabaseService

@Module({
  imports: [JwtModule.register({ secret: JWT_SECRET, signOptions: { expiresIn: '1h' } })],
  controllers: [ProjectsController],
  providers: [
    { provide: ProjectAuditLogService, useValue: new ProjectAuditLogService(dbService) },
    {
      provide: ProjectsService,
      useValue: new ProjectsService(
        dbService,
        new ProjectAuditLogService(dbService),
        {} as UsersService,
        new HrAccessService(dbService),
        new ApprovalsService(dbService, makeNotificationsStub()),
        makeNotificationsStub(),
      ),
    },
    {
      provide: APP_GUARD,
      useFactory: (jwt: JwtService, reflector: Reflector) => new JwtAuthGuard(jwt, reflector),
      inject: [JwtService, Reflector],
    },
  ],
})
class ProjectsDropMaskingTestModule {}

const emailsIn = (text: string): string[] =>
  [...new Set(text.match(/[^\s"@]+@[^\s"@]+/g) ?? [])].sort()

describe.skipIf(!hasDatabaseUrl())('GET /projects and /projects/:id as a DROP — real DB', () => {
  let app: NestFastifyApplication
  let jwt: JwtService

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'projects', column: 'notes_general' }])
    const moduleRef = await Test.createTestingModule({
      imports: [ProjectsDropMaskingTestModule],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.register(cookie, { secret: 'drop-mask-cookie-secret' })
    app.setGlobalPrefix('api')
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    jwt = moduleRef.get(JwtService)

    await db
      .insert(users)
      .values(PEOPLE.map(({ id, email, displayName, role }) => ({ id, email, displayName, role })))
    const project = {
      name: 'DropMask project',
      companyName: 'DropMask Corp',
      domain: 'fintech',
      startDate: new Date('2025-03-01'),
      seniorId: SENIOR.id,
      dropId: DROP.id,
      currency: 'USDT' as const,
      rate: RATE,
      notesGeneral: NOTES,
    }
    await db.insert(projects).values([
      { ...project, id: PROJECT_ID },
      { ...project, id: REPLACED.DRAFT, status: 'DRAFT' },
      { ...project, id: REPLACED.REJECTED, status: 'REJECTED' },
    ])
    await db.insert(approvals).values(
      Object.values(REPLACED).flatMap((subjectId) =>
        [DROP, FORMER_DROP].map(({ id }) => ({
          subjectType: PROJECT_APPROVAL_SUBJECT_TYPE,
          subjectId,
          approverUserId: id,
          proposedByUserId: ADMIN.id,
        })),
      ),
    )
    // The HR is in both lists a response builds: `members` and the senior's team.
    await db
      .insert(projectMembers)
      .values([JUNIOR, HR].map(({ id }) => ({ projectId: PROJECT_ID, userId: id })))
    await db.insert(teams).values({ id: TEAM_ID, name: `DropMask ${TEAM_ID}` })
    await db
      .insert(teamMembers)
      .values([SENIOR, HR].map(({ id }) => ({ teamId: TEAM_ID, userId: id })))
  }, 30_000)

  afterAll(async () => {
    await db.delete(approvals).where(inArray(approvals.subjectId, PROJECT_IDS))
    await db.delete(projectMembers).where(eq(projectMembers.projectId, PROJECT_ID))
    await db.delete(teamMembers).where(eq(teamMembers.teamId, TEAM_ID))
    await db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
    await db.delete(teams).where(eq(teams.id, TEAM_ID))
    await db.delete(users).where(
      inArray(
        users.id,
        PEOPLE.map(({ id }) => id),
      ),
    )
    await app?.close()
    await pool?.end()
  }, 15_000)

  /** The seeded project as `viewer` receives it, parsed and as text. */
  async function read(viewer: SessionUser, route: 'list' | 'detail', id = PROJECT_ID) {
    const res = await app.inject({
      method: 'GET',
      url: route === 'list' ? '/api/projects' : `/api/projects/${id}`,
      cookies: { jwt: jwt.sign(viewer) },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Record<string, unknown> | Record<string, unknown>[]
    const dto = Array.isArray(body) ? body.find((p) => p['id'] === id) : body
    expect(dto, 'the viewer receives the project').toBeDefined()
    return { dto: dto as Record<string, unknown>, text: JSON.stringify(dto) }
  }

  // The detail response also has `effectiveTeam`, with the DROP's own e-mail in its drop slot.
  it.each([
    ['list', []],
    ['detail', [DROP.email]],
  ] as const)(
    'DROP, %s: no e-mail of another person, no rate, no internal notes',
    async (route, ownEmails) => {
      const { dto, text } = await read(DROP, route)
      expect(emailsIn(text)).toEqual(ownEmails)
      expect(text).not.toContain(RATE)
      expect(text).not.toContain(NOTES)
      expect([dto['rate'], dto['notesGeneral']]).toEqual([null, null])
      // Not over-masked: the people stay in the response, by name.
      expect(text).toContain(HR.displayName)
      expect(text).toContain(JUNIOR.displayName)
    },
  )

  // SR-M-2 of #1693, then QA-M-1: his old approval row alone no longer opens the project, so nothing
  // of it reaches him, the new DROP's e-mail included.
  it.each(['DRAFT', 'REJECTED'] as const)(
    'a DROP who was replaced on a %s project gets 404, the current DROP reads it',
    async (status) => {
      const former = await app.inject({
        method: 'GET',
        url: `/api/projects/${REPLACED[status]}`,
        cookies: { jwt: jwt.sign(FORMER_DROP) },
      })
      expect(former.statusCode).toBe(404)
      expect(former.body).not.toContain(DROP.email)

      const current = await read(DROP, 'detail', REPLACED[status])
      expect(emailsIn(current.text)).toEqual([DROP.email])
    },
  )

  it.each([
    ['list', [HR.email, JUNIOR.email]],
    ['detail', [DROP.email, HR.email, JUNIOR.email, SENIOR.email]],
  ] as const)('ADMIN, %s (control): the same project carries them', async (route, emails) => {
    const { text } = await read(ADMIN, route)
    expect(emailsIn(text)).toEqual([...emails].sort())
    expect(text).toContain(RATE)
    expect(text).toContain(NOTES)
  })
})
