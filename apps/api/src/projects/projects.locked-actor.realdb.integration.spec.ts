/**
 * Project create, archive, restore and member writes decide on the caller's locked `users` row. REAL DB.
 *
 * A raw session changes a row and keeps its transaction open, the service call starts, and the spec
 * waits until Postgres reports the call queued behind that session (or the call is over). Then the
 * change commits: the call must answer on the committed row.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run projects.locked-actor.realdb.integration.spec
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { CreateProjectDto, SessionUser } from '@crm/shared'

import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'
import { HrAccessService } from '../common/hr-access.service'
import type { Refusal } from '../common/testing/capture-rejection'
import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  approvals,
  jobDirtyWork,
  notifications,
  projectAuditLog,
  projectMembers,
  projects,
  teamAuditLog,
  teamMembers,
  teams,
  userAuditLog,
  users,
} from '../database/schema'
import { NotificationsService } from '../notifications/notifications.service'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { TeamsService } from '../teams/teams.service'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { TosService } from '../tos/tos.service'
import { AuditLogService } from '../users/audit-log.service'
import { UsersAccessService } from '../users/users-access.service'
import { UsersService } from '../users/users.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { ProjectsService } from './projects.service'

const APP = 'crm-projects-locked-actor'
const uid = (n: number) => `20280000-0000-4000-aa00-00000000000${n}`
const pid = (n: number) => `20280000-0000-4000-bb00-00000000000${n}`
const tid = (n: number) => `20280000-0000-4000-cc00-00000000000${n}`
const ADMIN_ID = uid(1)
const MANAGER_ID = uid(2)
const HR_ID = uid(3)
const SENIOR_ID = uid(4)
const OLD_SENIOR_ID = uid(5)
const JOINER_ID = uid(6)
const MEMBER_ID = uid(7)
/** On no team: nobody's until a race puts them on a team of the MANAGER. */
const LONE_SENIOR_ID = uid(8)
const LONE_DROP_ID = uid(9)
const USER_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(uid)
/** LIVE has the JUNIOR member, FREE has none, OLD is archived with its senior and his team. */
const LIVE_ID = pid(1)
const FREE_ID = pid(2)
const OLD_ID = pid(3)
const PROJECT_IDS = [LIVE_ID, FREE_ID, OLD_ID]
const TEAM_ID = tid(1)
const OLD_TEAM_ID = tid(2)
const NEW_TEAM_ID = tid(3)
const TEAM_IDS = [TEAM_ID, OLD_TEAM_ID, NEW_TEAM_ID]
const COMPANY = 'Locked actor'
const NEW_PROJECT: CreateProjectDto = {
  name: 'Locked actor new',
  companyName: COMPANY,
  domain: 'FinTech',
  startDate: '2026-12-01T00:00:00.000Z',
  seniorId: SENIOR_ID,
  rate: 1000,
  currency: 'USD',
}

const as = (id: string, role: string) => ({ id, role }) as SessionUser
const ADMIN = as(ADMIN_ID, 'ADMIN')
const MANAGER = as(MANAGER_ID, 'MANAGER')
const HR = as(HR_ID, 'HR')
const AS_MANAGER = { ...MANAGER, impersonatorId: ADMIN_ID } as SessionUser

let pool: Pool
let raw: Pool
let svc: DatabaseService
let service: ProjectsService
let race: ReturnType<typeof lockRace>

function build(db: DatabaseService): ProjectsService {
  const notify = new NotificationsService(db, { record: () => undefined } as never)
  const approvalsService = buildApprovalsService(db, { notifications: notify })
  const projectAudit = new ProjectAuditLogService(db)
  const teamAudit = new TeamAuditLogService(db)
  const usersService = new UsersService(
    db,
    new UsersAccessService(db),
    new AuditLogService(db),
    new TosService(db),
    teamAudit,
    projectAudit,
    new TeamsService(db, {} as never, teamAudit, notify),
    {} as never,
    approvalsService,
    notify,
    {} as never, // no write below asks the users service about a share proposal
  )
  const hrAccess = new HrAccessService(db)
  return new ProjectsService(db, projectAudit, usersService, hrAccess, approvalsService, notify)
}

/** 'ok', or the code (the exception name when it has none) of the refusal. */
const answerOf = (call: Promise<unknown>): Promise<string> =>
  call.then(
    () => 'ok',
    (err: Error & NonNullable<Refusal>) => err.response?.code ?? err.name,
  )

/**
 * Runs `call` while `statement` is applied and not committed, then commits it. `first` is what came
 * first: the answer, or 'queued' behind the raw session.
 */
async function runAgainst(
  statement: string,
  params: unknown[],
  call: () => Promise<unknown>,
): Promise<{ first: string; answer: string }> {
  const client = await raw.connect()
  try {
    await client.query('BEGIN')
    await client.query(statement, params)
    const answer = answerOf(call())
    const first = await Promise.race([answer, race.untilQueued(1).then(() => 'queued')])
    await client.query('COMMIT')
    return { first, answer: await answer }
  } finally {
    client.release()
  }
}

const changeUser = (change: string, id: string, call: () => Promise<unknown>) =>
  runAgainst(`UPDATE users SET ${change} WHERE id = $1`, [id], call)

const createdProjects = () =>
  svc.db
    .select({ id: projects.id, managerId: projects.managerId })
    .from(projects)
    .where(eq(projects.name, NEW_PROJECT.name))

async function wipe(): Promise<void> {
  const projectIds = [...PROJECT_IDS, ...(await createdProjects()).map((p) => p.id)]
  await svc.db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
  await svc.db.delete(projectAuditLog).where(inArray(projectAuditLog.targetId, projectIds))
  await svc.db.delete(approvals).where(inArray(approvals.approverUserId, USER_IDS))
  await svc.db.delete(projectMembers).where(inArray(projectMembers.projectId, projectIds))
  await svc.db.delete(projects).where(inArray(projects.id, projectIds))
  await svc.db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, TEAM_IDS))
  await svc.db.delete(teamMembers).where(inArray(teamMembers.teamId, TEAM_IDS))
  await svc.db.delete(teams).where(inArray(teams.id, TEAM_IDS))
  await svc.db.delete(userAuditLog).where(inArray(userAuditLog.targetId, USER_IDS))
  await svc.db
    .delete(jobDirtyWork)
    .where(inArray(jobDirtyWork.entityId, [...USER_IDS, ...projectIds]))
  await svc.db.delete(users).where(inArray(users.id, USER_IDS))
}

async function seed(): Promise<void> {
  const archivedAt = new Date('2026-06-01')
  const user = (
    id: string,
    role: NonNullable<typeof users.$inferInsert.role>,
    name: string,
    more: Partial<typeof users.$inferInsert> = {},
  ) => ({
    id,
    role,
    email: `locked-actor-${name}@test.spec`,
    displayName: `Locked actor ${name}`,
    googleId: `g-${id}`,
    ...more,
  })
  await svc.db.insert(users).values(user(MANAGER_ID, 'MANAGER', 'manager'))
  await svc.db
    .insert(users)
    .values([
      user(ADMIN_ID, 'ADMIN', 'admin'),
      user(HR_ID, 'HR', 'hr'),
      user(SENIOR_ID, 'SENIOR', 'senior'),
      user(OLD_SENIOR_ID, 'SENIOR', 'old-senior', { archivedAt }),
      user(JOINER_ID, 'JUNIOR', 'joiner', { createdById: MANAGER_ID }),
      user(MEMBER_ID, 'JUNIOR', 'member', { createdById: MANAGER_ID }),
      user(LONE_SENIOR_ID, 'SENIOR', 'lone-senior'),
      user(LONE_DROP_ID, 'DROP', 'lone-drop'),
    ])
  await svc.db.insert(teams).values([
    { id: TEAM_ID, name: 'Locked actor team', managerId: MANAGER_ID },
    { id: OLD_TEAM_ID, name: 'Locked actor old team', managerId: MANAGER_ID, archivedAt },
  ])
  await svc.db.insert(teamMembers).values([
    { teamId: TEAM_ID, userId: SENIOR_ID },
    { teamId: TEAM_ID, userId: HR_ID },
    { teamId: OLD_TEAM_ID, userId: OLD_SENIOR_ID },
  ])
  const project = (id: string, seniorId: string, more: { archivedAt?: Date } = {}) => ({
    id,
    name: `Locked actor project ${id.slice(-1)}`,
    companyName: COMPANY,
    domain: 'OTHER' as const,
    seniorId,
    managerId: MANAGER_ID,
    status: 'ACTIVE' as const,
    startDate: new Date('2026-01-01'),
    rate: 1000,
    ...more,
  })
  await svc.db
    .insert(projects)
    .values([
      project(LIVE_ID, SENIOR_ID),
      project(FREE_ID, SENIOR_ID),
      project(OLD_ID, OLD_SENIOR_ID, { archivedAt }),
    ])
  await svc.db.insert(projectMembers).values({ projectId: LIVE_ID, userId: MEMBER_ID })
}

const activeMembers = async (projectId: string): Promise<string[]> =>
  (
    await svc.db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt)))
  ).map((m) => m.userId)

const isArchived = async (table: 'projects' | 'teams' | 'users', id: string): Promise<boolean> =>
  (await raw.query(`SELECT archived_at IS NOT NULL AS yes FROM ${table} WHERE id = $1`, [id]))
    .rows[0].yes

describe.skipIf(!hasDatabaseUrl())('project writes decide on the locked caller (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'project_members', column: 'left_at' },
      { table: 'projects', column: 'manager_id' },
    ])
    const connectionString = process.env['DATABASE_URL']
    pool = new Pool({ connectionString, application_name: APP })
    raw = new Pool({ connectionString })
    svc = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(svc, { pool, db: drizzle(pool, { schema }) })
    race = lockRace(raw, APP)
    service = build(svc)
  })

  beforeEach(async () => {
    await wipe()
    await seed()
  })

  afterAll(async () => {
    if (svc) await wipe()
    await pool?.end()
    await raw?.end()
  })

  const writes = {
    create: {
      run: (user: SessionUser) => service.create(NEW_PROJECT, user),
      done: async () => (await createdProjects()).length > 0,
    },
    archive: {
      run: (user: SessionUser) => service.archive(LIVE_ID, user),
      done: () => isArchived('projects', LIVE_ID),
    },
    unarchive: {
      run: (user: SessionUser) => service.unarchive(OLD_ID, user, true),
      done: async () => !(await isArchived('projects', OLD_ID)),
    },
    addMember: {
      run: (user: SessionUser) => service.addMember(FREE_ID, JOINER_ID, user),
      done: async () => (await activeMembers(FREE_ID)).includes(JOINER_ID),
    },
    removeMember: {
      run: (user: SessionUser) => service.removeMember(LIVE_ID, MEMBER_ID, user),
      done: async () => !(await activeMembers(LIVE_ID)).includes(MEMBER_ID),
    },
  }
  type Write = keyof typeof writes

  async function expectNothingWritten(): Promise<void> {
    for (const [name, write] of Object.entries(writes)) {
      expect([name, await write.done()]).toEqual([name, false])
    }
    expect(await isArchived('users', OLD_SENIOR_ID)).toBe(true)
    expect(await isArchived('teams', OLD_TEAM_ID)).toBe(true)
    const rows = await raw.query(
      `SELECT target_id FROM project_audit_log WHERE target_id = ANY($1)
       UNION ALL SELECT target_id FROM team_audit_log WHERE target_id = ANY($1)
       UNION ALL SELECT target_id FROM user_audit_log WHERE target_id = ANY($1)
       UNION ALL SELECT user_id FROM notifications WHERE user_id = ANY($1)`,
      [[...PROJECT_IDS, ...TEAM_IDS, ...USER_IDS]],
    )
    expect(rows.rows).toEqual([])
  }

  describe.each(Object.keys(writes) as Write[])('%s', (name) => {
    const write = writes[name]

    it.each([
      ['demoted', ADMIN, ADMIN_ID, `role = 'JUNIOR'`, 'ForbiddenException'],
      ['archived', ADMIN, ADMIN_ID, `archived_at = now()`, 'FORBIDDEN_INSUFFICIENT_ROLE'],
      [
        'moved to another allowed role',
        ADMIN,
        ADMIN_ID,
        `role = 'MANAGER'`,
        'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
      ],
      ['impersonated, demoted', AS_MANAGER, MANAGER_ID, `role = 'JUNIOR'`, 'ForbiddenException'],
      [
        'impersonated, archived',
        AS_MANAGER,
        MANAGER_ID,
        `archived_at = now()`,
        'FORBIDDEN_INSUFFICIENT_ROLE',
      ],
      [
        'impersonated, the ADMIN behind demoted',
        AS_MANAGER,
        ADMIN_ID,
        `role = 'JUNIOR'`,
        'FORBIDDEN_INSUFFICIENT_ROLE',
      ],
      [
        'impersonated, the ADMIN behind archived',
        AS_MANAGER,
        ADMIN_ID,
        `archived_at = now()`,
        'FORBIDDEN_INSUFFICIENT_ROLE',
      ],
    ])('%s meanwhile: refused, nothing written', async (_l, user, changedId, change, refused) => {
      expect(await changeUser(change, changedId, () => write.run(user))).toEqual({
        first: 'queued',
        answer: refused,
      })
      await expectNothingWritten()
    })

    it.each([
      ['ADMIN', ADMIN],
      ['MANAGER', MANAGER],
      ['impersonated MANAGER', AS_MANAGER],
    ])('%s whose role did not change meanwhile: done', async (_l, user) => {
      const { answer } = await changeUser(`display_name = 'New'`, user.id, () => write.run(user))
      expect(answer).toBe('ok')
      expect(await write.done()).toBe(true)
    })

    it('holds the rows of the caller and of the ADMIN behind him until it is over', async () => {
      const client = await raw.connect()
      try {
        await client.query('BEGIN')
        // Reads pass, a row lock or an insert waits.
        await client.query('LOCK TABLE projects IN EXCLUSIVE MODE')
        const answer = answerOf(write.run(AS_MANAGER))
        await race.untilQueued(1) // behind the projects, so the users pass is over
        const free = await raw.query(
          `SELECT id FROM users WHERE id = ANY($1) FOR NO KEY UPDATE SKIP LOCKED`,
          [[MANAGER_ID, ADMIN_ID]],
        )
        await client.query('COMMIT')
        expect(await answer).toBe('ok')
        expect(free.rows).toEqual([])
      } finally {
        client.release()
      }
    })

    it('a session role that may not do it waits for no locked row', async () => {
      const { first } = await runAgainst(
        `SELECT 1 FROM projects p, users u WHERE p.id = ANY($1) AND u.id = ANY($2) FOR UPDATE`,
        [PROJECT_IDS, USER_IDS],
        () => write.run(as(MEMBER_ID, 'JUNIOR')),
      )
      expect(first).toBe('ForbiddenException')
      await expectNothingWritten()
    })
  })

  describe.each(['create', 'addMember', 'removeMember'] as const)('%s by an HR', (name) => {
    it.each([
      ['demoted', `role = 'JUNIOR'`, 'ForbiddenException'],
      ['archived', `archived_at = now()`, 'FORBIDDEN_INSUFFICIENT_ROLE'],
      ['made a MANAGER', `role = 'MANAGER'`, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'],
    ])('%s meanwhile: refused, nothing written', async (_l, change, refused) => {
      const { answer } = await changeUser(change, HR_ID, () => writes[name].run(HR))
      expect(answer).toBe(refused)
      await expectNothingWritten()
    })

    it('taken off the team of the senior meanwhile: refused, nothing written', async () => {
      const { answer } = await runAgainst(
        `WITH also AS (UPDATE users SET display_name = 'New' WHERE id = $1 RETURNING 1)
         UPDATE team_members SET left_at = now() WHERE team_id = $2 AND user_id = $1`,
        [HR_ID, TEAM_ID],
        () => writes[name].run(HR),
      )
      expect(answer).toBe('PROJECT_NOT_IN_YOUR_TEAMS')
      await expectNothingWritten()
    })

    it('whose role did not change meanwhile: done', async () => {
      const { answer } = await changeUser(`display_name = 'New'`, HR_ID, () => writes[name].run(HR))
      expect(answer).toBe('ok')
      expect(await writes[name].done()).toBe(true)
    })
  })

  // A team write commits while the create waits: for the drop it adds, or for the caller's own row.
  it.each([
    ['the drop', LONE_DROP_ID, { dropId: LONE_DROP_ID }, `SELECT 1`],
    [
      'the senior',
      LONE_SENIOR_ID,
      {},
      `UPDATE users SET display_name = 'New' WHERE id = '${ADMIN_ID}' RETURNING 1`,
    ],
  ])('a new project gets the manager of a team %s joins meanwhile', async (_l, id, dto, also) => {
    const { first, answer } = await runAgainst(
      `WITH also AS (${also}),
            team AS (INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Locked actor new', $2) RETURNING id)
       INSERT INTO team_members (team_id, user_id) SELECT id, $3 FROM team`,
      [NEW_TEAM_ID, MANAGER_ID, id],
      () => service.create({ ...NEW_PROJECT, seniorId: LONE_SENIOR_ID, ...dto }, ADMIN),
    )
    expect({ first, answer }).toEqual({ first: 'queued', answer: 'ok' })
    expect((await createdProjects()).map((p) => p.managerId)).toEqual([MANAGER_ID])
  })

  it.each([
    ['ADMIN', ADMIN],
    ['MANAGER', MANAGER],
  ])('the answer to %s is the project after the write', async (_l, user) => {
    expect((await service.archive(LIVE_ID, user)).archivedAt).not.toBeNull()
    expect((await service.unarchive(LIVE_ID, user)).archivedAt).toBeNull()
  })
})
