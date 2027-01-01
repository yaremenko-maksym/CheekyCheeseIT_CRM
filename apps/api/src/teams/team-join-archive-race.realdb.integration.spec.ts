/**
 * PR #1690, SR-L-1: joining a team vs archiving the joining user. REAL DB, two interleaved clients.
 *
 * THE RACE THIS PINS
 * ------------------
 * The ADMIN/HR add to a regular team, team create, drop-team create, the senior rejoin, user create
 * and the edit of a senior's HR list checked `archivedAt` on an unlocked read only. An archive
 * committing between that read and the membership write left an ACTIVE membership of an archived user.
 * Each write now takes `FOR KEY SHARE` on the joining users, then does the archived check under it.
 *
 * Two more blocks are the other lock cycles of these writes: an add by an HR or a MANAGER against the
 * archive of the team's senior, and an add against a MANAGER's project create.
 *
 * DETERMINISTIC INTERLEAVING
 * --------------------------
 * The first transaction parks inside a service double after it has taken its locks. The second one
 * starts, and the spec waits, bounded, until its backend is blocked on a lock
 * (`pg_stat_activity.wait_event_type = 'Lock'`). Then the first is released.
 *
 * Deadlocks are counted on `db.transaction`, because `withDeadlockRetry` hides one behind a retry.
 * The notification savepoint swallows any other error, so those tests assert the rows it writes.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run team-join-archive-race.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { CreateProjectDto, SessionUser } from '@crm/shared'

import * as schema from '../database/schema'
import {
  approvals,
  jobDirtyWork,
  notifications,
  projectAuditLog,
  projects,
  teamAuditLog,
  teamMembers,
  teams,
  userAuditLog,
  users,
} from '../database/schema'
import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import { NotificationsService } from '../notifications/notifications.service'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { AuditLogService } from '../users/audit-log.service'
import { RejoinTeamService } from '../users/rejoin-team.service'
import { UserArchiveService } from '../users/user-archive.service'
import { UsersService } from '../users/users.service'
import { TeamAuditLogService } from './team-audit-log.service'
import { addTeamMember } from './team-membership.util'
import { TeamsService } from './teams.service'
import { buildProjectsService } from '../projects/__test-helpers__/build-projects-service'
import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'

// Stable id namespace 16900- (#1690)
const ADMIN_ID = '16900000-0000-4000-aa00-000000000001'
const SENIOR_ID = '16900000-0000-4000-aa00-000000000002'
const DROP_ID = '16900000-0000-4000-aa00-000000000003'
const HR1_ID = '16900000-0000-4000-aa00-000000000004'
const HR2_ID = '16900000-0000-4000-aa00-000000000005'
const MANAGER_ID = '16900000-0000-4000-aa00-000000000006'
const SENIOR2_ID = '16900000-0000-4000-aa00-000000000007'
const ALL_USER_IDS = [ADMIN_ID, SENIOR_ID, DROP_ID, HR1_ID, HR2_ID, MANAGER_ID, SENIOR2_ID]
const CREATED_EMAIL = 'i1690-created@test.spec'
const TEAM_ID = '16900000-0000-4000-cc00-000000000001'
const TEAM2_ID = '16900000-0000-4000-cc00-000000000002'
const DROP_TEAM_ID = '16900000-0000-4000-cc00-000000000003'

const APP_JOIN = 'crm-1690-join'
const APP_ARCHIVE = 'crm-1690-archive'

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const MANAGER = { id: MANAGER_ID, role: 'MANAGER' } as SessionUser

type Client = { pool: Pool; svc: DatabaseService; deadlocks: number; transactions: number }

/** A client on its own pool, its `db.transaction` wrapped to count the calls and 40P01 rejections. */
function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, deadlocks: 0, transactions: 0 }
  const original = db.transaction.bind(db)
  db.transaction = (async (...args: Parameters<typeof original>) => {
    client.transactions += 1
    try {
      return await original(...args)
    } catch (err) {
      if (isDeadlock(err)) client.deadlocks += 1
      throw err
    }
  }) as typeof db.transaction
  Object.assign(svc, { pool, db })
  return client
}

/** A point a transaction stops at: `reached` resolves there, `release` lets it go on. */
function makeGate() {
  let release!: () => void
  const open = new Promise<void>((r) => (release = r))
  let arrive!: () => void
  const reached = new Promise<void>((r) => (arrive = r))
  const pass = async (): Promise<void> => {
    arrive()
    await open
  }
  return { reached, release, pass }
}

let joiner: Client
let archiver: Client
let observer: Pool

/** Every team of the spec: the seeded ones and any a create path wrote (found by its members). */
async function specTeamIds(): Promise<string[]> {
  const rows = await joiner.svc.db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(inArray(teamMembers.userId, ALL_USER_IDS))
  return [...new Set([TEAM_ID, TEAM2_ID, DROP_TEAM_ID, ...rows.map((r) => r.teamId)])]
}

async function wipe(): Promise<void> {
  const db = joiner.svc.db
  const teamIds = await specTeamIds()
  const created = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, CREATED_EMAIL))
  const userIds = [...ALL_USER_IDS, ...created.map((u) => u.id)]
  const projectIds = (
    await db.select({ id: projects.id }).from(projects).where(eq(projects.seniorId, SENIOR_ID))
  ).map((p) => p.id)
  await db.delete(approvals).where(inArray(approvals.subjectId, projectIds))
  await db.delete(projectAuditLog).where(inArray(projectAuditLog.targetId, projectIds))
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, [...projectIds, ...userIds]))
  await db.delete(projects).where(inArray(projects.id, projectIds))
  await db.delete(notifications).where(inArray(notifications.userId, userIds))
  await db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, teamIds))
  await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds))
  await db.delete(teams).where(inArray(teams.id, teamIds))
  await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, userIds))
  await db.delete(users).where(inArray(users.id, userIds))
}

/** Bounded wait until a backend of the client is blocked on a heavyweight lock. */
async function waitForLockWait(applicationName: string): Promise<boolean> {
  for (let i = 0; i < 100; i += 1) {
    const { rows } = await observer.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock'`,
      [applicationName],
    )
    if (Number(rows[0]?.n) > 0) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

const notificationsOf = (client: Client) =>
  new NotificationsService(client.svc, { record: () => undefined } as never)

/** `addTeamMember`; with `pass`, its transaction parks before the notification insert. */
function addMember(
  client: Client,
  teamId: string,
  userId: string,
  pass?: () => Promise<void>,
  by = ADMIN,
) {
  const real = notificationsOf(client)
  const gated = Object.create(real) as NotificationsService
  gated.emitInTx = async (tx, produce) => {
    await pass?.()
    return real.emitInTx(tx, produce)
  }
  const deps = {
    db: client.svc.db,
    teamAuditLogService: new TeamAuditLogService(client.svc),
    notifications: gated,
  }
  return addTeamMember(deps, teamId, userId, by)
}

/**
 * User archive as the ADMIN; with `pass`, it parks before its last write, all its locks held. With
 * `passSenior`, the archive of a SENIOR parks with his row locked, before it updates his team.
 */
function archiveUser(
  userId: string,
  pass?: () => Promise<void>,
  passSenior: () => Promise<void> = async () => undefined,
) {
  const real = new AuditLogService(archiver.svc)
  const gated = Object.create(real) as AuditLogService
  gated.record = async (...args: Parameters<AuditLogService['record']>) => {
    await pass?.()
    return real.record(...args)
  }
  const service = new UserArchiveService(
    archiver.svc,
    new TeamAuditLogService(archiver.svc),
    {} as never, // ProjectAuditLogService: nobody here has a project
    gated,
    teamsService(archiver),
    { cancelShareProposalsInTx: passSenior } as never, // nobody here has a share proposal
  )
  return service.archive(userId, ADMIN_ID, { id: ADMIN_ID, role: 'ADMIN' })
}

const teamsService = (client = joiner) =>
  new TeamsService(
    client.svc,
    { cancelShareProposalsInTx: async () => undefined } as never, // UsersService: only archive / unarchive call it
    new TeamAuditLogService(client.svc),
    notificationsOf(client),
  )
const usersService = () =>
  new UsersService(
    joiner.svc,
    {} as never,
    new AuditLogService(joiner.svc),
    {} as never,
    new TeamAuditLogService(joiner.svc),
    {} as never,
    teamsService(),
    {} as never,
    { getStatusInTx: async () => 'NONE' as const } as never,
    notificationsOf(joiner),
    { cancelPendingOfSeniorInTx: async () => undefined } as never,
  )
const rejoinService = () =>
  new RejoinTeamService(joiner.svc, teamsService(), {
    findById: (id) => joiner.svc.db.query.users.findFirst({ where: eq(users.id, id) }),
  })

/** Project create as the MANAGER of both people: FOR UPDATE on the senior's row, then the drop's. */
function createProject() {
  const service = buildProjectsService(archiver.svc, {
    projectAuditLogService: new ProjectAuditLogService(archiver.svc),
    approvals: buildApprovalsService(archiver.svc, { notifications: notificationsOf(archiver) }),
    notifications: notificationsOf(archiver),
  })
  const dto = {
    name: 'I1690 Project',
    companyName: 'I1690 Client',
    domain: 'ai',
    startDate: '2026-01-01',
    seniorId: SENIOR_ID,
    dropId: DROP_ID,
    rate: 1000,
    currency: 'USDT',
  } as unknown as CreateProjectDto
  return service.create(dto, MANAGER)
}

async function activeMemberships(userId: string): Promise<string[]> {
  const rows = await joiner.svc.db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.userId, userId), isNull(teamMembers.leftAt)))
  return rows.map((r) => r.teamId)
}
async function isArchived(userId: string): Promise<boolean> {
  const row = await joiner.svc.db.query.users.findFirst({ where: eq(users.id, userId) })
  return row?.archivedAt != null
}

/** The audit row that makes the senior a former member of the drop team, so he may rejoin it. */
async function seedFormerMember(): Promise<void> {
  await joiner.svc.db.insert(teamAuditLog).values({
    targetId: DROP_TEAM_ID,
    action: 'team_member_removed',
    changes: {
      userId: { before: SENIOR_ID, after: null },
      role: { before: 'SENIOR', after: null },
    },
  })
}

/** A membership HR1 left, so the add takes its reactivation branch. */
async function seedLeftRow(): Promise<void> {
  await joiner.svc.db
    .insert(teamMembers)
    .values({ teamId: TEAM_ID, userId: HR1_ID, leftAt: new Date('2026-01-02T03:04:05.000Z') })
}

describe.skipIf(!hasDatabaseUrl())('#1690 SR-L-1: team join vs user archive (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'team_members', column: 'left_at' },
      { table: 'users', column: 'archived_at' },
    ])
    joiner = makeClient(APP_JOIN)
    archiver = makeClient(APP_ARCHIVE)
    observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
  })

  beforeEach(async () => {
    await wipe()
    for (const client of [joiner, archiver])
      Object.assign(client, { deadlocks: 0, transactions: 0 })
    const db = joiner.svc.db
    type Role = 'ADMIN' | 'SENIOR' | 'DROP' | 'HR' | 'MANAGER'
    const user = (id: string, role: Role, name: string) => ({
      id,
      role,
      email: `i1690-${name}@test.spec`,
      displayName: `I1690 ${name}`,
      googleId: `g-${id}`,
    })
    await db
      .insert(users)
      .values([
        user(ADMIN_ID, 'ADMIN', 'admin'),
        user(SENIOR_ID, 'SENIOR', 'senior'),
        user(DROP_ID, 'DROP', 'drop'),
        user(HR1_ID, 'HR', 'hr1'),
        user(HR2_ID, 'HR', 'hr2'),
        user(MANAGER_ID, 'MANAGER', 'manager'),
        user(SENIOR2_ID, 'SENIOR', 'senior2'),
      ])
    await db.insert(teams).values([
      { id: TEAM_ID, name: 'I1690 Team' },
      { id: TEAM2_ID, name: 'I1690 Team 2' },
      { id: DROP_TEAM_ID, name: 'I1690 Drop team', type: 'DROP' },
    ])
    await db.insert(teamMembers).values([
      { teamId: TEAM_ID, userId: HR2_ID },
      { teamId: DROP_TEAM_ID, userId: DROP_ID },
    ])
  })

  afterAll(async () => {
    if (joiner) await wipe()
    await joiner?.pool.end()
    await archiver?.pool.end()
    await observer?.end()
  })

  const joins: Array<{
    name: string
    victim: string
    seed?: () => Promise<void>
    join: () => Promise<unknown>
    code?: string
  }> = [
    {
      name: 'addTeamMember, insert branch',
      victim: HR1_ID,
      join: () => addMember(joiner, TEAM_ID, HR1_ID),
    },
    {
      name: 'addTeamMember, reactivation branch',
      victim: HR1_ID,
      seed: seedLeftRow,
      join: () => addMember(joiner, TEAM_ID, HR1_ID),
    },
    {
      name: 'team create',
      victim: HR1_ID,
      join: () => teamsService().create('I1690 New', SENIOR_ID, [HR2_ID, HR1_ID], ADMIN),
    },
    {
      name: 'drop-team create',
      victim: HR1_ID,
      join: () =>
        joiner.svc.db.transaction((tx) =>
          teamsService().createDropTeam(DROP_ID, [HR2_ID, HR1_ID], tx),
        ),
    },
    {
      name: 'senior rejoin, new team',
      victim: HR1_ID,
      join: () =>
        rejoinService().rejoinTeam(SENIOR_ID, { teamMode: 'CREATE_NEW', hrIds: [HR1_ID] }),
    },
    {
      name: 'senior rejoin, former drop team',
      victim: SENIOR_ID,
      seed: seedFormerMember,
      join: () =>
        rejoinService().rejoinTeam(SENIOR_ID, {
          teamMode: 'JOIN_DROP_TEAM',
          dropTeamId: DROP_TEAM_ID,
        }),
    },
    {
      name: 'user create, a senior with a new team',
      victim: HR1_ID,
      join: () =>
        usersService().createUser({
          email: CREATED_EMAIL,
          displayName: 'I1690 created',
          role: 'SENIOR',
          technicalRoles: SENIOR_TECHNICAL_ROLES,
          hrIds: [HR2_ID, HR1_ID],
          actorRole: 'ADMIN',
          actorId: ADMIN_ID,
          impersonatorId: undefined,
        }),
    },
    {
      name: "edit of a senior's HR list",
      victim: HR1_ID,
      seed: async () => {
        await joiner.svc.db.insert(teamMembers).values({ teamId: TEAM2_ID, userId: SENIOR_ID })
      },
      join: () => usersService().adminUpdateUser(SENIOR_ID, { hrIds: [HR1_ID] }, ADMIN_ID, ADMIN),
      code: 'TEAM_HR_MEMBER_MUST_BE_HR',
    },
  ]

  it.each(joins)(
    'archive first: $name waits for it and is refused',
    async ({ victim, seed, join, code = 'ARCHIVED_USER_CANNOT_JOIN_TEAM' }) => {
      await seed?.()
      const teamsBefore = await joiner.svc.db.$count(teams)
      const usersBefore = await joiner.svc.db.$count(users)
      const gate = makeGate()
      const archive = archiveUser(victim, gate.pass)
      await gate.reached
      const joining = join()
      const joinBlocked = await waitForLockWait(APP_JOIN)
      gate.release()
      const [joined, archived] = await Promise.allSettled([joining, archive])

      expect(joinBlocked).toBe(true)
      expect(archived.status).toBe('fulfilled')
      expect(joined).toMatchObject({
        status: 'rejected',
        reason: { status: 400, response: { code } },
      })
      expect(await isArchived(victim)).toBe(true)
      expect(await activeMemberships(victim)).toEqual([])
      expect(await joiner.svc.db.$count(teams)).toBe(teamsBefore)
      expect(await joiner.svc.db.$count(users)).toBe(usersBefore) // no senior left without a team
      expect(joiner.deadlocks + archiver.deadlocks).toBe(0)
    },
    20_000,
  )

  it.each([
    { name: 'insert branch', seed: async () => undefined },
    { name: 'reactivation branch', seed: seedLeftRow },
  ])(
    'add first, $name: the archive waits for it and closes the new membership',
    async ({ seed }) => {
      await seed()
      const gate = makeGate()
      const add = addMember(joiner, TEAM_ID, HR1_ID, gate.pass)
      await gate.reached
      const archive = archiveUser(HR1_ID)
      const archiveBlocked = await waitForLockWait(APP_ARCHIVE)
      gate.release()
      const results = await Promise.allSettled([add, archive])

      expect(archiveBlocked).toBe(true)
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
      expect(await isArchived(HR1_ID)).toBe(true)
      expect(await activeMemberships(HR1_ID)).toEqual([])
      expect(joiner.deadlocks + archiver.deadlocks).toBe(0)
    },
    20_000,
  )

  // SR-H-1 / SR-L-5: the other archive of the class, the one of the DROP team itself. It detaches the
  // team's senior once, so a senior who lands on the team after it could not be removed any more.
  const dropTeamJoins: Array<{
    name: string
    seed?: () => Promise<void>
    join: () => Promise<unknown>
  }> = [
    {
      name: 'user create, a senior on the drop team',
      join: () =>
        usersService().createUser({
          email: CREATED_EMAIL,
          displayName: 'I1690 created',
          role: 'SENIOR',
          technicalRoles: SENIOR_TECHNICAL_ROLES,
          teamMode: 'JOIN_DROP_TEAM',
          dropTeamId: DROP_TEAM_ID,
          actorRole: 'ADMIN',
          actorId: ADMIN_ID,
          impersonatorId: undefined,
        }),
    },
    {
      name: 'senior rejoin of his former drop team',
      seed: seedFormerMember,
      join: () =>
        rejoinService().rejoinTeam(SENIOR_ID, {
          teamMode: 'JOIN_DROP_TEAM',
          dropTeamId: DROP_TEAM_ID,
        }),
    },
    {
      name: 'ADMIN adds the senior, insert branch',
      join: () => addMember(joiner, DROP_TEAM_ID, SENIOR_ID),
    },
    {
      name: 'ADMIN adds the senior, reactivation branch',
      seed: async () => {
        await joiner.svc.db.insert(teamMembers).values({
          teamId: DROP_TEAM_ID,
          userId: SENIOR_ID,
          leftAt: new Date('2026-01-02T03:04:05.000Z'),
        })
      },
      join: () => addMember(joiner, DROP_TEAM_ID, SENIOR_ID),
    },
  ]
  const activeOnDropTeam = async (): Promise<string[]> => {
    const rows = await joiner.svc.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, DROP_TEAM_ID), isNull(teamMembers.leftAt)))
    return rows.map((r) => r.userId)
  }

  it.each(dropTeamJoins)(
    'drop-team archive first: $name waits for it and is refused',
    async ({ seed, join }) => {
      await seed?.()
      const usersBefore = await joiner.svc.db.$count(users)
      const gate = makeGate()
      const archive = archiveUser(DROP_ID, gate.pass)
      await gate.reached
      const joining = join()
      const joinBlocked = await waitForLockWait(APP_JOIN)
      gate.release()
      const [joined, archived] = await Promise.allSettled([joining, archive])

      expect(joinBlocked).toBe(true)
      expect(archived.status).toBe('fulfilled')
      expect(joined).toMatchObject({
        status: 'rejected',
        reason: { status: 400, response: { code: 'TEAM_ALREADY_ARCHIVED' } },
      })
      expect(await activeOnDropTeam()).toEqual([DROP_ID])
      expect(await joiner.svc.db.$count(users)).toBe(usersBefore)
      expect(joiner.deadlocks + archiver.deadlocks).toBe(0)
    },
    20_000,
  )

  it('drop-team join first: the archive waits for it and detaches the new senior', async () => {
    const gate = makeGate()
    const joining = joiner.svc.db.transaction(async (tx) => {
      await teamsService().addSeniorToDropTeam(DROP_TEAM_ID, SENIOR_ID, tx)
      await gate.pass()
    })
    await gate.reached
    const archive = archiveUser(DROP_ID)
    const archiveBlocked = await waitForLockWait(APP_ARCHIVE)
    gate.release()
    const results = await Promise.allSettled([joining, archive])

    expect(archiveBlocked).toBe(true)
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(await activeOnDropTeam()).toEqual([DROP_ID])
    expect(joiner.deadlocks + archiver.deadlocks).toBe(0)
  }, 20_000)

  // The drop-team archive detaches ONE senior: of two who joined at once, the other would stay.
  const joinDropTeam = (client: Client, userId: string, pass?: () => Promise<void>) =>
    client.svc.db.transaction(async (tx) => {
      await teamsService(client).addSeniorToDropTeam(DROP_TEAM_ID, userId, tx)
      await pass?.()
    })
  const adminAdds = (client: Client, userId: string, pass?: () => Promise<void>) =>
    addMember(client, DROP_TEAM_ID, userId, pass)

  it.each([
    { name: 'join, then join', first: joinDropTeam, second: joinDropTeam },
    { name: 'join, then ADMIN add', first: joinDropTeam, second: adminAdds },
    { name: 'ADMIN add, then join', first: adminAdds, second: joinDropTeam },
    { name: 'ADMIN add, then ADMIN add', first: adminAdds, second: adminAdds },
  ])(
    'two seniors, one drop team ($name): the second waits and is refused',
    async ({ first, second }) => {
      const gate = makeGate()
      const winner = first(joiner, SENIOR_ID, gate.pass)
      await gate.reached
      const loser = second(archiver, SENIOR2_ID)
      const loserBlocked = await waitForLockWait(APP_ARCHIVE)
      gate.release()
      const [won, lost] = await Promise.allSettled([winner, loser])

      expect(won.status).toBe('fulfilled')
      expect(lost).toMatchObject({
        status: 'rejected',
        reason: { status: 400, response: { code: 'TEAM_ALREADY_HAS_SENIOR' } },
      })
      expect(loserBlocked).toBe(true)
      expect((await activeOnDropTeam()).sort()).toEqual([SENIOR_ID, DROP_ID])
      expect(joiner.deadlocks + archiver.deadlocks).toBe(0)
    },
    20_000,
  )

  it('a senior join, then a rotation: the rotation waits and replaces him', async () => {
    const gate = makeGate()
    const joining = joinDropTeam(joiner, SENIOR_ID, gate.pass)
    await gate.reached
    const rotation = teamsService(archiver).rotateSenior(DROP_TEAM_ID, SENIOR2_ID, ADMIN)
    const rotationBlocked = await waitForLockWait(APP_ARCHIVE)
    gate.release()
    const results = await Promise.allSettled([joining, rotation])

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    expect((await activeOnDropTeam()).sort()).toEqual([DROP_ID, SENIOR2_ID])
    expect(rotationBlocked).toBe(true)
    expect(joiner.deadlocks + archiver.deadlocks).toBe(0)
  }, 20_000)

  it.each([
    { name: 'drop team', teamId: DROP_TEAM_ID, userId: SENIOR_ID },
    { name: 'regular team', teamId: TEAM_ID, userId: HR1_ID },
  ])('an ADMIN add to an archived $name is refused, no race needed', async ({ teamId, userId }) => {
    await joiner.svc.db.update(teams).set({ archivedAt: new Date() }).where(eq(teams.id, teamId))

    await expect(addMember(joiner, teamId, userId)).rejects.toMatchObject({
      status: 400,
      response: { code: 'TEAM_ALREADY_ARCHIVED' },
    })
    expect(await activeMemberships(userId)).toEqual([])
  })

  it('two adds that notify each other’s user do not deadlock (KEY SHARE, not FOR UPDATE)', async () => {
    // HR1 joins the team HR2 is on, HR2 joins the team HR1 is on. Both hold their own user's lock,
    // then each notification insert takes the FK KEY SHARE on the other one's row.
    await joiner.svc.db.insert(teamMembers).values({ teamId: TEAM2_ID, userId: HR1_ID })
    const first = makeGate()
    const second = makeGate()
    const adds = [
      addMember(joiner, TEAM_ID, HR1_ID, first.pass),
      addMember(archiver, TEAM2_ID, HR2_ID, second.pass),
    ]
    await Promise.all([first.reached, second.reached])
    first.release()
    second.release()
    const results = await Promise.allSettled(adds)

    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
    const told = await joiner.svc.db
      .select({ userId: notifications.userId, type: notifications.type })
      .from(notifications)
      .where(or(eq(notifications.userId, HR1_ID), eq(notifications.userId, HR2_ID)))
    expect(told.map((n) => `${n.userId} ${n.type}`).sort()).toEqual([
      `${HR1_ID} TEAM_MEMBER_ADDED`,
      `${HR1_ID} TEAM_NEW_MEMBER`,
      `${HR2_ID} TEAM_MEMBER_ADDED`,
      `${HR2_ID} TEAM_NEW_MEMBER`,
    ])
  }, 20_000)

  // The archive holds the senior's row and then updates the team. The add holds the team in a lock
  // that this update waits for, and its notification needs the senior's row.
  it.each([
    {
      by: { id: HR2_ID, role: 'HR' } as SessionUser,
      refused: { status: 400, response: { code: 'TEAM_ALREADY_ARCHIVED' } },
    },
    { by: MANAGER, refused: { status: 403, response: { code: 'MANAGER_TEAM_OUT_OF_SCOPE' } } },
  ])(
    'the archive of the team’s senior first: the add by $by.role waits on his row, no deadlock',
    async ({ by, refused }) => {
      const db = joiner.svc.db
      await db.update(teams).set({ managerId: MANAGER_ID }).where(eq(teams.id, TEAM_ID))
      await db.update(users).set({ createdById: MANAGER_ID }).where(eq(users.id, HR1_ID))
      await db.insert(teamMembers).values({ teamId: TEAM_ID, userId: SENIOR_ID })
      const gate = makeGate()
      const archive = archiveUser(SENIOR_ID, undefined, gate.pass)
      await gate.reached
      const add = addMember(joiner, TEAM_ID, HR1_ID, undefined, by)
      const addBlocked = await waitForLockWait(APP_JOIN)
      const { rows: waiting } = await observer.query<{ query: string }>(
        `SELECT query FROM pg_stat_activity
          WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock'`,
        [APP_JOIN],
      )
      gate.release()
      const [added, archived] = await Promise.allSettled([add, archive])

      expect(addBlocked).toBe(true)
      expect(waiting).toEqual([
        { query: expect.stringMatching(/^select .* from "users" .* for key share$/) },
      ])
      expect(archived.status).toBe('fulfilled')
      expect(added).toMatchObject({ status: 'rejected', reason: refused })
      expect(await activeMemberships(HR1_ID)).toEqual([])
      expect([joiner, archiver].map((c) => [c.transactions, c.deadlocks])).toEqual([
        [1, 0],
        [1, 0],
      ])
    },
    20_000,
  )

  // The add holds KEY SHARE on the drop and its notification needs the senior's row; the MANAGER's
  // create holds FOR UPDATE on the senior and needs the drop's. The side whose `deadlock_timeout`
  // (1 s) runs out with the cycle closed is the victim, so the moment the add goes on picks it.
  it.each([
    { name: 'the project create', closeAfterMs: 0, addDeadlocks: 0, createDeadlocks: 1 },
    { name: "the add's notification", closeAfterMs: 1_500, addDeadlocks: 1, createDeadlocks: 0 },
  ])(
    'a drop add against a project create, the victim is $name: both writes land, the senior is told',
    async ({ closeAfterMs, addDeadlocks, createDeadlocks }) => {
      const db = joiner.svc.db
      await db
        .update(teams)
        .set({ managerId: MANAGER_ID })
        .where(inArray(teams.id, [TEAM_ID, DROP_TEAM_ID]))
      await db.insert(teamMembers).values([
        { teamId: TEAM_ID, userId: SENIOR_ID },
        { teamId: TEAM_ID, userId: DROP_ID, leftAt: new Date('2026-01-02T03:04:05.000Z') },
      ])
      const gate = makeGate()
      const add = addMember(joiner, TEAM_ID, DROP_ID, gate.pass)
      await gate.reached
      const create = createProject()
      const createBlocked = await waitForLockWait(APP_ARCHIVE)
      await new Promise((r) => setTimeout(r, closeAfterMs))
      gate.release()
      const results = await Promise.allSettled([add, create])

      expect(createBlocked).toBe(true)
      expect(results).toMatchObject([{ status: 'fulfilled' }, { status: 'fulfilled' }])
      expect([joiner.deadlocks, archiver.deadlocks]).toEqual([addDeadlocks, createDeadlocks])
      expect((await activeMemberships(DROP_ID)).sort()).toEqual([TEAM_ID, DROP_TEAM_ID].sort())
      expect(await db.$count(projects, eq(projects.seniorId, SENIOR_ID))).toBe(1)
      const told = await db
        .select({ type: notifications.type })
        .from(notifications)
        .where(and(eq(notifications.userId, SENIOR_ID), eq(notifications.type, 'TEAM_NEW_MEMBER')))
      expect(told).toHaveLength(1)
    },
    20_000,
  )

  it('a repeated HR id makes one active membership (CR-L-1)', async () => {
    const team = await teamsService().create('I1690 New', SENIOR_ID, [HR2_ID, HR2_ID], ADMIN)
    const rows = await joiner.svc.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, team.id))
    expect(rows.map((r) => r.userId).sort()).toEqual([SENIOR_ID, HR2_ID])
  })
})
