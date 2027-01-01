/**
 * User writes decide on the rows they lock. REAL DB.
 *
 * A second transaction changes rows (a raw statement, or another writer's own statements) and stays
 * open, the service call starts, and the spec waits until Postgres reports the call queued behind it.
 * Then the change commits: the call must answer on the committed rows.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run users.locked-decisions.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull, like, or, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import * as schema from '../database/schema'
import {
  jobDirtyWork,
  projectAuditLog,
  projectMembers,
  projects,
  teamAuditLog,
  teamMembers,
  teams,
  userAuditLog,
  userEmails,
  users,
} from '../database/schema'
import { DatabaseService } from '../database/database.service'
import type { Refusal } from '../common/testing/capture-rejection'
import { lockUserRowsFirst } from '../common/lock-order'
import type { DrizzleTx } from '../database/types'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { lockJoiningUsers } from '../teams/team-members-write.util'
import { TeamsService } from '../teams/teams.service'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { AdminUserUpdateService } from './admin-user-update.service'
import { AuditLogService } from './audit-log.service'
import { DropCreationService } from './drop-creation.service'
import { PersonalEmailInviteService } from './personal-email-invite.service'
import { SalaryService } from './salary.service'
import { dropTeamIdOf } from './team-lookup.util'
import { UserArchiveService } from './user-archive.service'
import { UsersService } from './users.service'
import { UserCreationService, type CreateUserInput } from './user-creation.service'

const APP = 'crm-users-locked-decisions'
const uid = (n: number) => `20270001-0000-4000-aa00-00000000000${n}`
const tid = (n: number) => `20270001-0000-4000-cc00-00000000000${n}`
const PROJECT_ID = '20270001-0000-4000-dd00-000000000001'
const [ADMIN_ID, HR_ID, SENIOR_ID, DROP_ID, MANAGER_ID, MANAGER2_ID, OLD_HR_ID] = [
  uid(1),
  uid(2),
  uid(3),
  uid(4),
  uid(5),
  uid(6),
  uid(7),
]
const USER_IDS = [ADMIN_ID, HR_ID, SENIOR_ID, DROP_ID, MANAGER_ID, MANAGER2_ID, OLD_HR_ID]
const [TEAM_ID, DROP_TEAM_ID] = [tid(1), tid(2)]
const NEW_EMAIL = 'users-locked-new@test.spec'
const PERSONAL_EMAIL = 'users-locked-personal@test.spec'

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const MANAGER = { id: MANAGER_ID, role: 'MANAGER' } as SessionUser

let pool: Pool
let raw: Pool
let svc: DatabaseService
let race: ReturnType<typeof lockRace>

// Nobody here has a share proposal.
const noProposals = { cancelShareProposalsInTx: async () => undefined }

const archiveService = () =>
  new UserArchiveService(
    svc,
    new TeamAuditLogService(svc),
    new ProjectAuditLogService(svc),
    new AuditLogService(svc),
    {} as never, // no DROP here has a drop team, so nothing reaches TeamsService
    noProposals as never,
  )

const updateService = () => {
  const audit = new AuditLogService(svc)
  return new AdminUserUpdateService(svc, {
    ...noProposals,
    findById: (id: string) => userRow(id),
    diff: audit.diff.bind(audit),
    recordAudit: audit.record.bind(audit),
  } as never)
}

const salaryService = () => {
  const audit = new AuditLogService(svc)
  return new SalaryService(svc, {
    ...noProposals,
    findById: (id: string) => userRow(id),
    diff: audit.diff.bind(audit),
    recordAudit: audit.record.bind(audit),
  } as never)
}

const inviteService = () => new PersonalEmailInviteService(svc, new AuditLogService(svc))

// `updateProfile` reads the database and the audit log service alone.
const usersService = () => {
  const none = {} as never
  return new UsersService(
    svc,
    none,
    new AuditLogService(svc),
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
  )
}

const teamsService = () =>
  new TeamsService(svc, {} as never, new TeamAuditLogService(svc), {} as never)

const dropService = () =>
  new DropCreationService(
    svc,
    new AuditLogService(svc),
    new TeamAuditLogService(svc),
    teamsService(),
    {
      findByEmail: async () => undefined,
      assertEmailAvailable: async () => undefined,
      writeUserEmailOrConflict: (write: () => unknown) => write(),
    } as never,
  )

const creationService = (audit: Pick<AuditLogService, 'record'> = new AuditLogService(svc)) =>
  new UserCreationService(svc, teamsService(), audit as never, {} as never, {
    findByEmail: async () => undefined,
    assertEmailAvailable: async () => undefined,
    writeUserEmailOrConflict: (write) => write(),
    issuePersonalEmailInviteTx: async () => 'unused',
  })

/** 'ok', or the code (the exception name when it has none) of the refusal. */
const answerOf = (call: Promise<unknown>): Promise<string> =>
  call.then(
    () => 'ok',
    (err: Error & NonNullable<Refusal>) => err.response?.code ?? err.name,
  )

const newUser = (extra: Partial<CreateUserInput>): CreateUserInput => ({
  email: NEW_EMAIL,
  displayName: 'Locked new',
  role: 'HR',
  monthlySalary: 1000,
  actorId: ADMIN_ID,
  actorRole: 'ADMIN',
  impersonatorId: undefined,
  ...extra,
})
const newSenior = {
  role: 'SENIOR',
  monthlySalary: null,
  technicalRoles: ['BACKEND_ENGINEER'],
} satisfies Partial<CreateUserInput>

/** How many sessions of the services wait for a lock the session `pid` holds. */
async function queuedBehind(pid: number): Promise<number> {
  const { rows } = await raw.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE application_name = $1 AND $2 = ANY(pg_blocking_pids(pid))`,
    [APP, pid],
  )
  return rows[0]!.n
}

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
    const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    await client.query(statement, params)
    const answer = answerOf(call())
    const first = await Promise.race([answer, race.untilQueued(1).then(() => 'queued')])
    if (first === 'queued') expect(await queuedBehind(rows[0]!.pid)).toBe(1)
    await client.query('COMMIT')
    return { first, answer: await answer }
  } finally {
    client.release()
  }
}

/** The answer of a call that really queued behind the statement. */
async function answerAfter(...args: Parameters<typeof runAgainst>): Promise<string> {
  const { first, answer } = await runAgainst(...args)
  expect(first).toBe('queued')
  return answer
}

/** `answerAfter` behind the statements of another writer of the application. */
async function answerAfterWrite(
  hold: (tx: DrizzleTx) => Promise<unknown>,
  call: () => Promise<unknown>,
): Promise<string> {
  let answer = Promise.resolve('never called')
  await drizzle(raw, { schema }).transaction(async (tx) => {
    const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    await hold(tx)
    answer = answerOf(call())
    const first = await Promise.race([answer, race.untilQueued(1).then(() => 'queued')])
    expect(first).toBe('queued')
    expect(await queuedBehind(rows[0]!.pid)).toBe(1)
  })
  return answer
}

/** The statements of a join: the lock on the person, then the membership row. */
const joinOfHr = (teamId: string, userId: string) => async (tx: DrizzleTx) => {
  await lockJoiningUsers(tx, { HR: [userId] })
  await tx.insert(teamMembers).values({ teamId, userId })
}

/** The statements of a removal: the person, the team row, then the membership. */
const removalOf = (teamId: string, userId: string) => async (tx: DrizzleTx) => {
  await lockUserRowsFirst(tx, [[userId, 'share']])
  await tx.select({ id: teams.id }).from(teams).where(eq(teams.id, teamId)).for('no key update')
  await tx
    .update(teamMembers)
    .set({ leftAt: new Date() })
    .where(
      and(
        eq(teamMembers.teamId, teamId),
        eq(teamMembers.userId, userId),
        isNull(teamMembers.leftAt),
      ),
    )
}

const HAND_OVER_TEAM = `UPDATE teams SET manager_id = $2 WHERE id = $1`
const HAND_OVER_PROJECT = `UPDATE projects SET manager_id = $2 WHERE id = $1`

const userRow = async (id: string) =>
  (await svc.db.select().from(users).where(eq(users.id, id)))[0]!
const byEmail = async (email: string) =>
  (await svc.db.select().from(users).where(eq(users.email, email)))[0]

async function wipe(): Promise<void> {
  const created = await byEmail(NEW_EMAIL)
  const userIds = created ? [...USER_IDS, created.id] : USER_IDS
  const memberTeams = await svc.db
    .select({ id: teamMembers.teamId })
    .from(teamMembers)
    .where(inArray(teamMembers.userId, userIds))
  const teamIds = [TEAM_ID, DROP_TEAM_ID, ...memberTeams.map((t) => t.id)]
  await svc.db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, teamIds))
  await svc.db.delete(projectAuditLog).where(eq(projectAuditLog.targetId, PROJECT_ID))
  await svc.db
    .delete(userAuditLog)
    .where(or(inArray(userAuditLog.targetId, userIds), inArray(userAuditLog.actorId, userIds)))
  await svc.db.delete(projectMembers).where(eq(projectMembers.projectId, PROJECT_ID))
  await svc.db.delete(projects).where(eq(projects.id, PROJECT_ID))
  await svc.db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds))
  await svc.db.delete(teams).where(inArray(teams.id, teamIds))
  await svc.db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, userIds))
  await svc.db.delete(userEmails).where(inArray(userEmails.userId, userIds))
  await svc.db.delete(users).where(inArray(users.id, userIds))
}

describe.skipIf(!hasDatabaseUrl())('user writes decide on the locked rows (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'team_members', column: 'left_at' },
      { table: 'projects', column: 'manager_id' },
    ])
    const connectionString = process.env['DATABASE_URL']
    pool = new Pool({ connectionString, application_name: APP })
    raw = new Pool({ connectionString })
    svc = Object.create(DatabaseService.prototype) as DatabaseService
    Object.assign(svc, { pool, db: drizzle(pool, { schema }) })
    race = lockRace(raw, APP)
  })

  beforeEach(async () => {
    await wipe()
    const user = (id: string, role: typeof users.$inferInsert.role, name: string) => ({
      id,
      role,
      email: `users-locked-${name}@test.spec`,
      displayName: `Locked ${name}`,
      googleId: `g-${id}`,
      createdById: MANAGER_ID,
    })
    await svc.db
      .insert(users)
      .values([
        { ...user(MANAGER_ID, 'MANAGER', 'manager'), createdById: null },
        user(MANAGER2_ID, 'MANAGER', 'manager2'),
        user(ADMIN_ID, 'ADMIN', 'admin'),
        user(HR_ID, 'HR', 'hr'),
        user(SENIOR_ID, 'SENIOR', 'senior'),
        user(DROP_ID, 'DROP', 'drop'),
        { ...user(OLD_HR_ID, 'HR', 'old-hr'), archivedAt: new Date('2027-01-01') },
      ])
    await svc.db.insert(teams).values([
      { id: TEAM_ID, name: 'Locked team', managerId: MANAGER_ID },
      { id: DROP_TEAM_ID, name: 'Locked drop team', type: 'DROP', managerId: MANAGER_ID },
    ])
  })

  afterAll(async () => {
    if (svc) await wipe()
    await pool?.end()
    await raw?.end()
  })

  const payHr = () => svc.db.update(users).set({ monthlySalary: '1000' }).where(eq(users.id, HR_ID))

  const addProject = () =>
    svc.db.insert(projects).values({
      id: PROJECT_ID,
      name: 'Locked project',
      companyName: 'Locked corp',
      domain: 'ai',
      startDate: new Date('2027-01-01'),
      seniorId: SENIOR_ID,
      dropId: DROP_ID,
      managerId: MANAGER_ID,
      currency: 'USDT',
      rate: 1000,
    })

  describe('archive by a MANAGER: a tie handed over meanwhile is out of his scope', () => {
    it.each([
      ['archive', () => archiveService().archive(DROP_ID, MANAGER_ID, MANAGER)],
      ['archiveDrop', () => archiveService().archiveDrop(DROP_ID, MANAGER)],
    ])('%s: a project of a DROP without a drop team', async (_door, call) => {
      await addProject()
      const answer = await answerAfter(HAND_OVER_PROJECT, [PROJECT_ID, MANAGER2_ID], call)
      expect(answer).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
      expect((await userRow(DROP_ID)).archivedAt).toBeNull()
    })

    it('another drop team of a DROP', async () => {
      await svc.db.update(teams).set({ type: 'DROP' }).where(eq(teams.id, TEAM_ID))
      await svc.db.insert(teamMembers).values([
        { teamId: TEAM_ID, userId: DROP_ID },
        { teamId: DROP_TEAM_ID, userId: DROP_ID },
      ])
      const own = await dropTeamIdOf(svc.db, DROP_ID)
      const other = own === TEAM_ID ? DROP_TEAM_ID : TEAM_ID
      const answer = await answerAfter(HAND_OVER_TEAM, [other, MANAGER2_ID], () =>
        archiveService().archive(DROP_ID, MANAGER_ID, MANAGER),
      )
      expect(answer).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
      expect((await userRow(DROP_ID)).archivedAt).toBeNull()
    })

    it('a project an HR is a member of', async () => {
      await addProject()
      await svc.db.insert(projectMembers).values({ projectId: PROJECT_ID, userId: HR_ID })
      const answer = await answerAfter(HAND_OVER_PROJECT, [PROJECT_ID, MANAGER2_ID], () =>
        archiveService().archive(HR_ID, MANAGER_ID, MANAGER),
      )
      expect(answer).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
      expect((await userRow(HR_ID)).archivedAt).toBeNull()
    })

    it('the drop team of a SENIOR who has a regular team too', async () => {
      await svc.db.insert(teamMembers).values([
        { teamId: TEAM_ID, userId: SENIOR_ID },
        { teamId: DROP_TEAM_ID, userId: SENIOR_ID },
      ])
      const answer = await answerAfter(HAND_OVER_TEAM, [DROP_TEAM_ID, MANAGER2_ID], () =>
        archiveService().archive(SENIOR_ID, MANAGER_ID, MANAGER),
      )
      expect(answer).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
      expect((await userRow(SENIOR_ID)).archivedAt).toBeNull()
    })
  })

  it('unarchive by a MANAGER: a team handed over meanwhile stays archived with its senior', async () => {
    const archivedAt = new Date('2027-01-01')
    await svc.db.insert(teamMembers).values({ teamId: TEAM_ID, userId: SENIOR_ID })
    await svc.db.update(users).set({ archivedAt }).where(eq(users.id, SENIOR_ID))
    await svc.db.update(teams).set({ archivedAt }).where(eq(teams.id, TEAM_ID))
    const answer = await answerAfter(HAND_OVER_TEAM, [TEAM_ID, MANAGER2_ID], () =>
      archiveService().unarchive(SENIOR_ID, MANAGER_ID, MANAGER),
    )
    expect(answer).toBe('MANAGER_ARCHIVE_OUT_OF_SCOPE')
    expect((await userRow(SENIOR_ID)).archivedAt).toEqual(archivedAt)
    const [team] = await svc.db.select().from(teams).where(eq(teams.id, TEAM_ID))
    expect(team!.archivedAt).toEqual(archivedAt)
  })

  describe('an ADMIN edit of a user whose role changed meanwhile is refused', () => {
    it('adminUpdateUser: the role sent back with the form does not undo the change', async () => {
      const answer = await answerAfter(
        `UPDATE users SET role = 'HR' WHERE id = $1`,
        [DROP_ID],
        () => updateService().adminUpdateUser(DROP_ID, { role: 'DROP' }, ADMIN_ID, ADMIN),
      )
      expect(answer).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
      expect((await userRow(DROP_ID)).role).toBe('HR')
    })

    it('changeRole: a role that became SENIOR meanwhile is not replaced', async () => {
      await payHr()
      const answer = await answerAfter(
        `UPDATE users SET role = 'SENIOR', technical_roles = '{BACKEND_ENGINEER}' WHERE id = $1`,
        [HR_ID],
        () => updateService().changeRole(HR_ID, 'JUNIOR', ADMIN_ID, ADMIN),
      )
      expect(answer).toBe('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING')
      expect((await userRow(HR_ID)).role).toBe('SENIOR')
      expect(
        await svc.db.select().from(jobDirtyWork).where(eq(jobDirtyWork.entityId, HR_ID)),
      ).toEqual([])
    })
  })

  it('archive: a target who became an ADMIN meanwhile is refused under the lock', async () => {
    const answer = await answerAfter(`UPDATE users SET role = 'ADMIN' WHERE id = $1`, [HR_ID], () =>
      archiveService().archive(HR_ID, ADMIN_ID, ADMIN),
    )
    expect(answer).toBe('CANNOT_ARCHIVE_ANOTHER_ADMIN')
    expect((await userRow(HR_ID)).archivedAt).toBeNull()
  })

  it('changeSalary: one salary_change record for a change, none for a repeat', async () => {
    await payHr()
    const change = () =>
      salaryService().changeSalary(HR_ID, { monthlySalary: 2000 }, ADMIN_ID, ADMIN)
    await change()
    await change()
    const audit = await svc.db.select().from(userAuditLog).where(eq(userAuditLog.targetId, HR_ID))
    expect(audit.map((row) => [row.action, row.actorId])).toEqual([['salary_change', ADMIN_ID]])
  })

  describe('createUser', () => {
    it('the user and the first audit record commit together', async () => {
      await creationService().createUser(newUser({}))
      const created = await byEmail(NEW_EMAIL)
      const audit = await svc.db
        .select()
        .from(userAuditLog)
        .where(eq(userAuditLog.targetId, created!.id))
      expect(audit.map((row) => row.action)).toEqual(['profile_created'])
    })

    it('a failed audit record leaves no user behind', async () => {
      const failing = {
        record: async () => {
          throw new Error('audit down')
        },
      }
      await expect(creationService(failing).createUser(newUser({}))).rejects.toThrow('audit down')
      expect(await byEmail(NEW_EMAIL)).toBeUndefined()
    })

    it('a chosen team manager archived meanwhile: neither the senior nor the team', async () => {
      const answer = await answerAfter(
        `UPDATE users SET archived_at = now() WHERE id = $1`,
        [MANAGER2_ID],
        () => creationService().createUser(newUser({ ...newSenior, teamManagerId: MANAGER2_ID })),
      )
      expect(answer).toBe('MANAGER_ASSIGN_NOT_A_MANAGER')
      expect(await byEmail(NEW_EMAIL)).toBeUndefined()
    })

    it('an HR whose membership of the drop team ended meanwhile: refused, nothing written', async () => {
      await svc.db.insert(teamMembers).values([
        { teamId: DROP_TEAM_ID, userId: HR_ID },
        { teamId: DROP_TEAM_ID, userId: DROP_ID },
      ])
      const answer = await answerAfterWrite(removalOf(DROP_TEAM_ID, HR_ID), () =>
        creationService().createUser(
          newUser({
            ...newSenior,
            teamMode: 'JOIN_DROP_TEAM',
            dropTeamId: DROP_TEAM_ID,
            actorId: HR_ID,
            actorRole: 'HR',
          }),
        ),
      )
      expect(answer).toBe('HR_JOIN_OWN_DROP_TEAM_ONLY')
      expect(await byEmail(NEW_EMAIL)).toBeUndefined()
    })

    it('joining an archived team that is no drop team: refused as archived, nobody is made', async () => {
      await svc.db
        .update(teams)
        .set({ archivedAt: new Date('2027-02-02') })
        .where(eq(teams.id, TEAM_ID))
      const join = { teamMode: 'JOIN_DROP_TEAM' as const, dropTeamId: TEAM_ID }
      const answer = await answerOf(
        creationService().createUser(newUser({ ...newSenior, ...join })),
      )
      expect(answer).toBe('TEAM_ALREADY_ARCHIVED')
      expect(await byEmail(NEW_EMAIL)).toBeUndefined()
    })
  })

  describe('a creation by a MANAGER reads the ties of the HRs under locks', () => {
    const creations = {
      createUser: () =>
        creationService().createUser(
          newUser({ ...newSenior, hrIds: [HR_ID], actorId: MANAGER_ID, actorRole: 'MANAGER' }),
        ),
      createDrop: () =>
        dropService().createDrop({ email: NEW_EMAIL, displayName: 'New', hrIds: [HR_ID] }, MANAGER),
    }

    const insertHrInTeam = () =>
      svc.db.insert(teamMembers).values({ teamId: TEAM_ID, userId: HR_ID })

    const ties: Record<string, () => Promise<[statement: string, params: string[]]>> = {
      'a team that changes its manager': async () => {
        await insertHrInTeam()
        return [HAND_OVER_TEAM, [TEAM_ID, MANAGER2_ID]]
      },
      'a project that changes its manager': async () => {
        await addProject()
        await svc.db.insert(projectMembers).values({ projectId: PROJECT_ID, userId: HR_ID })
        return [HAND_OVER_PROJECT, [PROJECT_ID, MANAGER2_ID]]
      },
      'an archived team that is restored': async () => {
        await insertHrInTeam()
        await svc.db
          .update(teams)
          .set({ managerId: MANAGER2_ID, archivedAt: new Date('2027-02-02') })
          .where(eq(teams.id, TEAM_ID))
        return [`UPDATE teams SET archived_at = NULL WHERE id = $1`, [TEAM_ID]]
      },
    }

    describe.each(Object.entries(creations))('%s', (_door, create) => {
      it.each(Object.entries(ties))('waits for %s', async (_tie, arrange) => {
        const [statement, params] = await arrange()
        const answer = await answerAfter(statement, params, create)
        expect(answer).toBe('MANAGER_USER_NOT_EXCLUSIVE')
        expect(await byEmail(NEW_EMAIL)).toBeUndefined()
      })
    })
  })

  describe('a failed audit record leaves the write undone', () => {
    const failing = {
      record: async () => {
        throw new Error('audit down')
      },
    }

    it('a user edit', async () => {
      const audit = new AuditLogService(svc)
      const service = new AdminUserUpdateService(svc, {
        ...noProposals,
        findById: (id: string) => userRow(id),
        diff: audit.diff.bind(audit),
        recordAudit: failing.record,
      } as never)
      await expect(service.setAdminNote(HR_ID, 'Noted', ADMIN)).rejects.toThrow('audit down')
      expect((await userRow(HR_ID)).adminNote).toBeNull()
    })

    it('a change of the personal email', async () => {
      const service = new PersonalEmailInviteService(svc, {
        ...failing,
        diff: () => ({}),
      } as never)
      await expect(service.changePersonalEmail(HR_ID, PERSONAL_EMAIL, ADMIN)).rejects.toThrow(
        'audit down',
      )
      expect(await byEmail(PERSONAL_EMAIL)).toBeUndefined()
      expect(
        await svc.db.select().from(userEmails).where(eq(userEmails.email, PERSONAL_EMAIL)),
      ).toEqual([])
    })
  })

  it('the two records of one edit of the legal name have a fixed order', async () => {
    await updateService().adminUpdateUser(
      HR_ID,
      { legalFullName: 'Locked Legal Name' },
      ADMIN_ID,
      ADMIN,
    )

    const { entries } = await new AuditLogService(svc).list(HR_ID, 1, 10)
    expect(entries.map((e) => e.action)).toEqual(['profile_edit', 'legal_name_change'])
    const { rows } = await raw.query<{ n: number }>(
      `SELECT count(DISTINCT created_at)::int AS n FROM user_audit_log WHERE target_id = $1`,
      [HR_ID],
    )
    expect(rows[0]?.n).toBe(2)
  })

  const writes = {
    adminUpdateUser: (by: SessionUser) =>
      updateService().adminUpdateUser(HR_ID, { displayName: 'Renamed' }, by.id, by),
    changeRole: (by: SessionUser) => updateService().changeRole(HR_ID, 'JUNIOR', by.id, by),
    setAdminNote: (by: SessionUser) => updateService().setAdminNote(HR_ID, 'Noted', by),
    changeSalary: (by: SessionUser) =>
      salaryService().changeSalary(HR_ID, { monthlySalary: 2000 }, by.id, by),
    archive: (by: SessionUser) => archiveService().archive(HR_ID, by.id, by),
    'archive of a DROP': (by: SessionUser) => archiveService().archive(DROP_ID, by.id, by),
    archiveDrop: (by: SessionUser) => archiveService().archiveDrop(DROP_ID, by),
    unarchive: (by: SessionUser) => archiveService().unarchive(OLD_HR_ID, by.id, by),
    createDrop: (by: SessionUser) =>
      dropService().createDrop({ email: NEW_EMAIL, displayName: 'New', hrIds: [HR_ID] }, by),
    createUser: (by: SessionUser) =>
      creationService().createUser(
        newUser({
          ...newSenior,
          hrIds: [HR_ID],
          actorId: by.id,
          actorRole: by.role,
          impersonatorId: by.impersonatorId,
        }),
      ),
  }
  const doors = Object.entries({
    ...writes,
    updateRequisites: (by: SessionUser) =>
      updateService().updateRequisites(
        HR_ID,
        { paymentMethod: 'USDT_ERC20', walletUsdtErc20: `0x${'1'.repeat(40)}` } as never,
        by,
      ),
    changePersonalEmail: (by: SessionUser) =>
      inviteService().changePersonalEmail(HR_ID, PERSONAL_EMAIL, by),
    resendPersonalEmailInvite: (by: SessionUser) =>
      inviteService().resendPersonalEmailInvite(HR_ID, by),
    'PATCH users/me': (by: SessionUser) =>
      usersService().updateProfile(by.id, { displayName: 'Renamed' }, by),
  })
  const everyone = () =>
    svc.db.select().from(users).where(inArray(users.id, USER_IDS)).orderBy(users.id)

  const AS_MANAGER = { ...MANAGER, impersonatorId: ADMIN_ID } as SessionUser
  const NO_ROLE = 'FORBIDDEN_INSUFFICIENT_ROLE'
  const DEMOTED = { role: 'JUNIOR' } as const
  const ARCHIVED = { archivedAt: new Date('2027-02-02') }

  it.each(['createDrop', 'createUser'] as const)(
    '%s by a MANAGER: an HR who joins a team of another manager meanwhile is refused',
    async (door) => {
      await svc.db.update(teams).set({ managerId: MANAGER2_ID }).where(eq(teams.id, TEAM_ID))
      const answer = await answerAfterWrite(joinOfHr(TEAM_ID, HR_ID), () => writes[door](MANAGER))
      expect(answer).toBe('MANAGER_USER_NOT_EXCLUSIVE')
      expect(await byEmail(NEW_EMAIL)).toBeUndefined()
    },
  )

  // The drop routes refuse a demoted session user with their own code, under the lock as before it.
  const ROUTE_REFUSAL: Record<string, string> = {
    archiveDrop: 'DROP_ARCHIVE_ADMIN_ONLY',
    createDrop: 'DROP_CREATE_ADMIN_ONLY',
  }

  describe.each(doors)('%s: the session user is read under the lock', (door, write) => {
    it.each([
      ['demoted', ADMIN, ADMIN_ID, DEMOTED, true],
      ['archived', ADMIN, ADMIN_ID, ARCHIVED, false],
      ['demoted under impersonation', AS_MANAGER, MANAGER_ID, DEMOTED, true],
      ['the ADMIN behind an impersonation demoted', AS_MANAGER, ADMIN_ID, DEMOTED, false],
      ['the ADMIN behind an impersonation archived', AS_MANAGER, ADMIN_ID, ARCHIVED, false],
    ])('%s meanwhile: refused, nothing written', async (_l, by, changedId, change, byRoute) => {
      await payHr()
      // In the MANAGER's scope for `unarchive`, or he is refused before any lock.
      await svc.db.insert(teamMembers).values({ teamId: TEAM_ID, userId: OLD_HR_ID })
      const before = await everyone()
      const answer = await answerAfter(
        'role' in change
          ? `UPDATE users SET role = $2 WHERE id = $1`
          : `UPDATE users SET archived_at = $2 WHERE id = $1`,
        [changedId, 'role' in change ? change.role : change.archivedAt],
        () => write(by),
      )
      expect(answer).toBe(byRoute ? (ROUTE_REFUSAL[door] ?? NO_ROLE) : NO_ROLE)
      expect(await everyone()).toEqual(
        before.map((user) => (user.id === changedId ? { ...user, ...change } : user)),
      )
      expect(await byEmail(NEW_EMAIL)).toBeUndefined()
      // Nor the team that `createDrop` makes for the new drop.
      expect(await svc.db.select().from(teams).where(like(teams.name, '%New'))).toEqual([])
    })
  })

  it.each(Object.entries(writes))('a refused %s waits for no locked row', async (_door, write) => {
    await payHr()
    await svc.db.update(users).set({ createdById: MANAGER2_ID }).where(inArray(users.id, USER_IDS))
    await svc.db.update(teams).set({ managerId: MANAGER2_ID }).where(eq(teams.id, TEAM_ID))
    await svc.db
      .insert(teamMembers)
      .values([HR_ID, DROP_ID, OLD_HR_ID].map((userId) => ({ teamId: TEAM_ID, userId })))
    const before = await everyone()
    const { first } = await runAgainst(
      `SELECT 1 FROM teams t, users u WHERE t.id = $1 AND u.id = ANY($2) FOR UPDATE`,
      [TEAM_ID, USER_IDS],
      () => write(MANAGER),
    )
    expect(first).toMatch(/^MANAGER_/)
    expect(await everyone()).toEqual(before)
  })
})
