/**
 * PR #1690, SR-L-1: joining a team vs archiving the joining user. REAL DB, two interleaved clients.
 *
 * THE RACE THIS PINS
 * ------------------
 * The ADMIN/HR add to a regular team, team create, drop-team create and the senior rejoin checked
 * `archivedAt` on an unlocked read only. An archive committing between that read and the membership
 * write left an ACTIVE membership of an archived user. Each write now starts with `lockJoiningUsers`:
 * `FOR KEY SHARE` on the joining users, then the archived check on the rows read under it.
 *
 * DETERMINISTIC INTERLEAVING
 * --------------------------
 * The first transaction parks inside a service double after it has taken its locks. The second one
 * starts, and the spec waits, bounded, until its backend is blocked on a lock
 * (`pg_stat_activity.wait_event_type = 'Lock'`). Then the first is released.
 *
 * Deadlocks are counted on `db.transaction`, because `withDeadlockRetry` hides one behind a retry.
 * The notification savepoint swallows its own error, so those tests assert the rows it writes.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run team-join-archive-race.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import * as schema from '../database/schema'
import {
  jobDirtyWork,
  notifications,
  teamAuditLog,
  teamMembers,
  teams,
  userAuditLog,
  users,
} from '../database/schema'
import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import { NotificationsService } from '../notifications/notifications.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { AuditLogService } from '../users/audit-log.service'
import { RejoinTeamService } from '../users/rejoin-team.service'
import { UserArchiveService } from '../users/user-archive.service'
import { TeamAuditLogService } from './team-audit-log.service'
import { addTeamMember } from './team-membership.util'
import { TeamsService } from './teams.service'

// Stable id namespace 16900- (#1690)
const ADMIN_ID = '16900000-0000-4000-aa00-000000000001'
const SENIOR_ID = '16900000-0000-4000-aa00-000000000002'
const DROP_ID = '16900000-0000-4000-aa00-000000000003'
const HR1_ID = '16900000-0000-4000-aa00-000000000004'
const HR2_ID = '16900000-0000-4000-aa00-000000000005'
const ALL_USER_IDS = [ADMIN_ID, SENIOR_ID, DROP_ID, HR1_ID, HR2_ID]
const TEAM_ID = '16900000-0000-4000-cc00-000000000001'
const TEAM2_ID = '16900000-0000-4000-cc00-000000000002'
const DROP_TEAM_ID = '16900000-0000-4000-cc00-000000000003'

const APP_JOIN = 'crm-1690-join'
const APP_ARCHIVE = 'crm-1690-archive'

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser

type Client = { pool: Pool; svc: DatabaseService; deadlocks: number }

/** A client on its own pool, its `db.transaction` wrapped to count 40P01 rejections. */
function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, deadlocks: 0 }
  const original = db.transaction.bind(db)
  db.transaction = (async (...args: Parameters<typeof original>) => {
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
  await db.delete(notifications).where(inArray(notifications.userId, ALL_USER_IDS))
  await db.delete(teamAuditLog).where(inArray(teamAuditLog.targetId, teamIds))
  await db.delete(teamMembers).where(inArray(teamMembers.teamId, teamIds))
  await db.delete(teams).where(inArray(teams.id, teamIds))
  await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, ALL_USER_IDS))
  await db.delete(jobDirtyWork).where(eq(jobDirtyWork.entityId, SENIOR_ID))
  await db.delete(users).where(inArray(users.id, ALL_USER_IDS))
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

/** `addTeamMember` as the ADMIN; with `pass`, its transaction parks before the notification insert. */
function addMember(client: Client, teamId: string, userId: string, pass?: () => Promise<void>) {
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
  return addTeamMember(deps, teamId, userId, ADMIN)
}

/** User archive as the ADMIN; with `pass`, it parks before its last write, all its locks held. */
function archiveUser(userId: string, pass?: () => Promise<void>) {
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
    {} as never, // TeamsService: only the DROP branch calls it
  )
  return service.archive(userId, ADMIN_ID, { id: ADMIN_ID, role: 'ADMIN' })
}

const teamsService = () =>
  new TeamsService(
    joiner.svc,
    {} as never, // UsersService: only archive / unarchive call it
    new TeamAuditLogService(joiner.svc),
    notificationsOf(joiner),
  )
const rejoinService = () =>
  new RejoinTeamService(joiner.svc, teamsService(), {
    findById: (id) => joiner.svc.db.query.users.findFirst({ where: eq(users.id, id) }),
  })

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
    joiner.deadlocks = 0
    archiver.deadlocks = 0
    const db = joiner.svc.db
    const user = (id: string, role: 'ADMIN' | 'SENIOR' | 'DROP' | 'HR', name: string) => ({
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
          teamsService().createDropTeam(DROP_ID, [HR2_ID, HR1_ID], null, tx),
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
      seed: async () => {
        await joiner.svc.db.insert(teamAuditLog).values({
          targetId: DROP_TEAM_ID,
          action: 'team_member_removed',
          changes: {
            userId: { before: SENIOR_ID, after: null },
            role: { before: 'SENIOR', after: null },
          },
        })
      },
      join: () =>
        rejoinService().rejoinTeam(SENIOR_ID, {
          teamMode: 'JOIN_DROP_TEAM',
          dropTeamId: DROP_TEAM_ID,
        }),
    },
  ]

  it.each(joins)(
    'archive first: $name waits for it and is refused',
    async ({ victim, seed, join }) => {
      await seed?.()
      const teamsBefore = await joiner.svc.db.$count(teams)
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
        reason: { status: 400, response: { code: 'ARCHIVED_USER_CANNOT_JOIN_TEAM' } },
      })
      expect(await isArchived(victim)).toBe(true)
      expect(await activeMemberships(victim)).toEqual([])
      expect(await joiner.svc.db.$count(teams)).toBe(teamsBefore)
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

  it('a repeated HR id makes one active membership (CR-L-1)', async () => {
    const team = await teamsService().create('I1690 New', SENIOR_ID, [HR2_ID, HR2_ID], ADMIN)
    const rows = await joiner.svc.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(eq(teamMembers.teamId, team.id))
    expect(rows.map((r) => r.userId).sort()).toEqual([SENIOR_ID, HR2_ID])
  })
})
