/**
 * Project create, edit, archive, restore, member and senior share writes decide on the caller's locked
 * `users` row. REAL DB.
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
  projectFinanceSettings,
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
import { PROJECT_SENIOR_SHARE_SUBJECT_TYPE } from './project-access.service'
import { ProjectAuditLogService } from './project-audit-log.service'
import { writeProjectUpdate } from './project-update-data.util'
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
/** A MANAGER of nothing here. */
const OTHER_MANAGER_ID = '20280000-0000-4000-aa00-0000000000aa'
const USER_IDS = [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(uid), OTHER_MANAGER_ID]
/** LIVE has the JUNIOR member, FREE has none, OLD is archived with its senior and his team. */
const LIVE_ID = pid(1)
const FREE_ID = pid(2)
const OLD_ID = pid(3)
/** Live, with a senior share that waits for the senior. */
const PENDING_ID = pid(4)
const PROJECT_IDS = [LIVE_ID, FREE_ID, OLD_ID, PENDING_ID]
const UNKNOWN_ID = pid(9)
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
const OTHER_MANAGER = as(OTHER_MANAGER_ID, 'MANAGER')
const AS_MANAGER = { ...MANAGER, impersonatorId: ADMIN_ID } as SessionUser

let pool: Pool
let raw: Pool
let svc: DatabaseService
let service: ProjectsService
let teamsService: TeamsService
let race: ReturnType<typeof lockRace>

function build(db: DatabaseService): ProjectsService {
  const notify = new NotificationsService(db, { record: () => undefined } as never)
  const approvalsService = buildApprovalsService(db, { notifications: notify })
  const projectAudit = new ProjectAuditLogService(db)
  const teamAudit = new TeamAuditLogService(db)
  teamsService = new TeamsService(db, {} as never, teamAudit, notify)
  const usersService = new UsersService(
    db,
    new UsersAccessService(db),
    new AuditLogService(db),
    new TosService(db),
    teamAudit,
    projectAudit,
    teamsService,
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
      user(OTHER_MANAGER_ID, 'MANAGER', 'other-manager'),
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
  const project = (
    id: string,
    seniorId: string,
    more: Partial<typeof projects.$inferInsert> = {},
  ) => ({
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
      project(PENDING_ID, SENIOR_ID, { pendingSeniorSharePercentOverride: 40 }),
    ])
  await svc.db.insert(approvals).values({
    subjectType: PROJECT_SENIOR_SHARE_SUBJECT_TYPE,
    subjectId: PENDING_ID,
    approverUserId: SENIOR_ID,
    proposedByUserId: ADMIN_ID,
  })
  await svc.db.insert(projectMembers).values({ projectId: LIVE_ID, userId: MEMBER_ID })
}

const activeMembers = async (projectId: string): Promise<string[]> =>
  (
    await svc.db
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), isNull(projectMembers.leftAt)))
  ).map((m) => m.userId)

const projectRow = async (id: string) =>
  (await svc.db.select().from(projects).where(eq(projects.id, id)))[0]!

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
    update: {
      run: (user: SessionUser) => service.update(LIVE_ID, { companyName: 'Edited' }, user),
      done: async () => (await projectRow(LIVE_ID)).companyName === 'Edited',
    },
    // The second transaction of `update`: raced through `update`, the first one refuses the caller.
    writeUpdate: {
      run: async (user: SessionUser) =>
        writeProjectUpdate(
          svc.db,
          await projectRow(FREE_ID),
          { companyName: 'Edited' },
          undefined,
          user,
          async () => undefined,
        ),
      done: async () => (await projectRow(FREE_ID)).companyName === 'Edited',
    },
    // Its own transaction, after the one of the edit: raced here without the edit before it.
    proposeShare: {
      run: (user: SessionUser) =>
        service['shareChange'].proposeSeniorShareChange(
          FREE_ID,
          SENIOR_ID,
          30,
          user,
          COMPANY,
          undefined,
        ),
      done: async () => (await projectRow(FREE_ID)).pendingSeniorSharePercentOverride !== null,
    },
    cancelShare: {
      run: (user: SessionUser) => service.cancelSeniorShareChange(PENDING_ID, user),
      done: async () => (await projectRow(PENDING_ID)).pendingSeniorSharePercentOverride === null,
    },
  }
  type Write = keyof typeof writes
  /** What a role that may not do the write is told. */
  const roleRefusal = (name: Write): string =>
    name === 'cancelShare' ? 'SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY' : 'ForbiddenException'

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
      ['demoted', ADMIN, ADMIN_ID, `role = 'JUNIOR'`, roleRefusal(name)],
      ['archived', ADMIN, ADMIN_ID, `archived_at = now()`, 'FORBIDDEN_INSUFFICIENT_ROLE'],
      [
        'moved to another allowed role',
        ADMIN,
        ADMIN_ID,
        `role = 'MANAGER'`,
        'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
      ],
      ['impersonated, demoted', AS_MANAGER, MANAGER_ID, `role = 'JUNIOR'`, roleRefusal(name)],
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

    // `update` refuses such a role before it calls these two.
    it.skipIf(name === 'proposeShare' || name === 'writeUpdate')(
      'a session role that may not do it waits for no locked row',
      async () => {
        const { first } = await runAgainst(
          `SELECT 1 FROM projects p, users u WHERE p.id = ANY($1) AND u.id = ANY($2) FOR UPDATE`,
          [PROJECT_IDS, USER_IDS],
          () => write.run(as(MEMBER_ID, 'JUNIOR')),
        )
        expect(first).toBe(roleRefusal(name))
        await expectNothingWritten()
      },
    )
  })

  describe.each([
    ['create', 'PROJECT_NOT_IN_YOUR_TEAMS'],
    ['addMember', 'PROJECT_NOT_IN_YOUR_TEAMS'],
    ['removeMember', 'PROJECT_NOT_IN_YOUR_TEAMS'],
    ['update', 'ForbiddenException'],
  ] as const)('%s by an HR', (name, outOfScope) => {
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
      expect(answer).toBe(outOfScope)
      await expectNothingWritten()
    })

    it('whose role did not change meanwhile: done', async () => {
      const { answer } = await changeUser(`display_name = 'New'`, HR_ID, () => writes[name].run(HR))
      expect(answer).toBe('ok')
      expect(await writes[name].done()).toBe(true)
    })
  })

  it('create by an HR off the team, whose senior is archived meanwhile: told of his scope only', async () => {
    const { first, answer } = await runAgainst(
      `WITH gone AS (UPDATE users SET archived_at = now() WHERE id = $3 RETURNING 1)
       UPDATE team_members SET left_at = now() WHERE team_id = $2 AND user_id = $1`,
      [HR_ID, TEAM_ID, SENIOR_ID],
      () => writes.create.run(HR),
    )
    expect({ first, answer }).toEqual({ first: 'queued', answer: 'PROJECT_NOT_IN_YOUR_TEAMS' })
    await expectNothingWritten()
  })

  it('the finance settings of a project created under impersonation name the ADMIN behind it', async () => {
    await service.create({ ...NEW_PROJECT, seniorSharePercentOverride: 35 }, AS_MANAGER)
    const [created] = await createdProjects()
    const settings = await svc.db
      .select({ updatedBy: projectFinanceSettings.updatedBy })
      .from(projectFinanceSettings)
      .where(eq(projectFinanceSettings.projectId, created!.id))
    expect(settings).toEqual([{ updatedBy: ADMIN_ID }])
  })

  it('the new member is told the company name the project has when he joins', async () => {
    const { first, answer } = await runAgainst(
      `UPDATE projects SET company_name = 'Renamed' WHERE id = $1`,
      [FREE_ID],
      () => writes.addMember.run(ADMIN),
    )
    expect({ first, answer }).toEqual({ first: 'queued', answer: 'ok' })
    const told = await svc.db
      .select({ data: notifications.data })
      .from(notifications)
      .where(eq(notifications.userId, JOINER_ID))
    expect(told).toEqual([{ data: expect.objectContaining({ projectName: 'Renamed' }) }])
  })

  it.each([
    ['archive', LIVE_ID],
    ['unarchive', OLD_ID],
    ['cancelShare', PENDING_ID],
  ] as const)(
    '%s by a MANAGER of another project waits for no row but his own',
    async (name, id) => {
      const { first } = await runAgainst(
        `SELECT 1 FROM projects p, users u WHERE p.id = $1 AND u.id = ANY($2) FOR UPDATE`,
        [id, USER_IDS.filter((user) => user !== OTHER_MANAGER_ID)],
        () => writes[name].run(OTHER_MANAGER),
      )
      expect(first).toBe('MANAGER_PROJECT_OUT_OF_SCOPE')
      await expectNothingWritten()
    },
  )

  describe.each([
    ['archive', (id: string, user: SessionUser) => service.archive(id, user)],
    ['unarchive', (id: string, user: SessionUser) => service.unarchive(id, user)],
    [
      'update',
      (id: string, user: SessionUser) => service.update(id, { companyName: 'Edited' }, user),
    ],
    ['cancelShare', (id: string, user: SessionUser) => service.cancelSeniorShareChange(id, user)],
  ] as const)('%s by a caller changed before it', (name, run) => {
    it.each([
      ['a demoted ADMIN', ADMIN, `role = 'JUNIOR'`, roleRefusal(name)],
      ['an archived ADMIN', ADMIN, `archived_at = now()`, 'FORBIDDEN_INSUFFICIENT_ROLE'],
      ['a demoted MANAGER', MANAGER, `role = 'JUNIOR'`, roleRefusal(name)],
      [
        'an archived MANAGER of another project',
        OTHER_MANAGER,
        `archived_at = now()`,
        'FORBIDDEN_INSUFFICIENT_ROLE',
      ],
    ])('%s: one answer for a known and an unknown project', async (_l, user, change, refused) => {
      await raw.query(`UPDATE users SET ${change} WHERE id = $1`, [user.id])
      const ids = [LIVE_ID, OLD_ID, PENDING_ID, UNKNOWN_ID]
      const answers = await Promise.all(ids.map((id) => answerOf(run(id, user))))
      expect(answers).toEqual(ids.map(() => refused))
      await expectNothingWritten()
    })
  })

  it.each([
    ['another role', `role = 'JUNIOR'`],
    ['archived', `archived_at = now()`],
  ])('the new manager of an edit is %s meanwhile: refused, nothing written', async (_l, change) => {
    const { first, answer } = await changeUser(change, OTHER_MANAGER_ID, () =>
      service.update(LIVE_ID, { managerId: OTHER_MANAGER_ID }, ADMIN),
    )
    expect({ first, answer }).toEqual({ first: 'queued', answer: 'MANAGER_ASSIGN_NOT_A_MANAGER' })
    expect((await projectRow(LIVE_ID)).managerId).toBe(MANAGER_ID)
    await expectNothingWritten()
  })

  // An ADMIN gives a team or a project to another MANAGER whatever else its people are on
  // (`TeamsService.update`, `ProjectsService.update`), so a person may end up with ties to two of them.
  // Done during the MANAGER's write it leaves what it leaves when done right after it.
  describe('an ADMIN gives a tie of the person to another MANAGER', () => {
    const giveTeam = () =>
      teamsService.update(TEAM_ID, 'Locked actor team', undefined, ADMIN, {
        managerId: OTHER_MANAGER_ID,
      })
    const giveProject = () => service.update(LIVE_ID, { managerId: OTHER_MANAGER_ID }, ADMIN)
    const ties = async (userId: string) =>
      (
        await raw.query(
          `SELECT t.name, t.manager_id FROM team_members m JOIN teams t ON t.id = m.team_id
            WHERE m.user_id = $1 AND m.left_at IS NULL
           UNION ALL
           SELECT p.name, p.manager_id FROM projects p
            WHERE p.senior_id = $1 OR EXISTS (SELECT 1 FROM project_members m
                    WHERE m.project_id = p.id AND m.user_id = $1 AND m.left_at IS NULL)
           ORDER BY 1`,
          [userId],
        )
      ).rows

    it.each([
      ['addMember', JOINER_ID, 'teams', TEAM_ID, giveTeam],
      ['create', SENIOR_ID, 'teams', TEAM_ID, giveTeam],
      ['create', SENIOR_ID, 'projects', LIVE_ID, giveProject],
    ] as const)('%s: %s, one of the %s', async (name, userId, table, id, giveAfter) => {
      const joinTeam = () =>
        svc.db.insert(teamMembers).values({ teamId: TEAM_ID, userId: JOINER_ID })
      await joinTeam()
      const { first } = await runAgainst(
        `UPDATE ${table} SET manager_id = $1 WHERE id = $2`,
        [OTHER_MANAGER_ID, id],
        () => writes[name].run(MANAGER),
      )
      expect(first).toBe('ok')
      const during = await ties(userId)

      await wipe()
      await seed()
      await joinTeam()
      await writes[name].run(MANAGER)
      await giveAfter()

      expect(during).toEqual(await ties(userId))
      expect(new Set(during.map((t) => t.manager_id))).toEqual(
        new Set([MANAGER_ID, OTHER_MANAGER_ID]),
      )
    })

    it('unarchive: the team that comes back is locked, so it waits and is refused', async () => {
      const { first, answer } = await runAgainst(
        `UPDATE teams SET manager_id = $1 WHERE id = $2`,
        [OTHER_MANAGER_ID, OLD_TEAM_ID],
        () => writes.unarchive.run(MANAGER),
      )
      expect({ first, answer }).toEqual({ first: 'queued', answer: 'MANAGER_ARCHIVE_OUT_OF_SCOPE' })
      await expectNothingWritten()
    })
  })

  // A team write locks who it adds, so the create waits for it and reads the new team.
  it.each([
    ['the drop', LONE_DROP_ID, { dropId: LONE_DROP_ID }],
    ['the senior', LONE_SENIOR_ID, {}],
  ])('a new project gets the manager of a team %s joins meanwhile', async (_l, id, dto) => {
    const { first, answer } = await runAgainst(
      `WITH joins AS (SELECT id FROM users WHERE id = $3 FOR NO KEY UPDATE),
            team AS (INSERT INTO teams (id, name, manager_id) VALUES ($1, 'Locked actor new', $2) RETURNING id)
       INSERT INTO team_members (team_id, user_id) SELECT team.id, joins.id FROM team, joins`,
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
