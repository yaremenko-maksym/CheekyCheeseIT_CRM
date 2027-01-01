/**
 * Security review of #1710, SR-L-2 and SR-L-3: a deadlock must not lose notifications. REAL DB.
 *
 * A member add holds the `teams` row and then waits for the `users` row of each recipient: the
 * foreign-key check of the notification insert, inside the savepoint of `emitInTx`. The edit and the
 * archive of a recipient lock them the other way round. Postgres kills the add (its wait is the
 * older one), and before this fix the savepoint swallowed the 40P01: the member joined, nobody was
 * told. Now it reaches `withDeadlockRetry`, which runs the membership and the records again.
 *
 * INTERLEAVING, no sleeps: the edit or archive parks just before the statement that needs the team
 * row (`client.parkBefore`); the add starts and must be blocked on a lock; then the other goes on and
 * closes the cycle. `add.deadlocks` proves that the cycle happened.
 *
 * An add by an HR locks the senior of the team before the team (#2042), so an edit of that senior and
 * the add cannot form the cycle: the SR-H-1 cases check that neither side had a deadlock.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run notification-deadlock-retry.realdb.integration.spec
 */
import { Pool, type PoolClient } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import * as schema from '../database/schema'
import {
  jobDirtyWork,
  notificationEmails,
  notifications,
  teamAuditLog,
  teamMembers,
  teams,
  userAuditLog,
  users,
} from '../database/schema'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { TeamsService } from '../teams/teams.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { AuditLogService } from '../users/audit-log.service'
import { UsersService } from '../users/users.service'
import { NotificationsService } from './notifications.service'

// Stable id namespace 17122- (#1712 follow-up)
const userId = (n: number) => `17122000-0000-4000-aa00-00000000000${n}`
const ADMIN_ID = userId(1)
const MANAGER_ID = userId(2)
const SENIOR_ID = userId(3)
const HR_ID = userId(4)
const OTHER_HR_ID = userId(5)
const ADDED_ID = userId(6)
const USER_IDS = [ADMIN_ID, MANAGER_ID, SENIOR_ID, HR_ID, OTHER_HR_ID, ADDED_ID]
const TEAM_ID = '17122000-0000-4000-cc00-000000000001'

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const MANAGER = { id: MANAGER_ID, role: 'MANAGER' } as SessionUser
const OTHER_HR = { id: OTHER_HR_ID, role: 'HR' } as SessionUser

type Client = {
  pool: Pool
  svc: DatabaseService
  deadlocks: number
  /** Called before every statement with its SQL; a promise holds the statement back. */
  parkBefore: ((text: string) => Promise<void> | undefined) | undefined
}

function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, deadlocks: 0, parkBefore: undefined }
  pool.on('connect', (connection: PoolClient) => {
    const query = connection.query.bind(connection) as (...args: unknown[]) => Promise<unknown>
    connection.query = (async (...args: unknown[]) => {
      const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text: string }).text
      await client.parkBefore?.(text)
      return query(...args)
    }) as unknown as typeof connection.query
  })
  const transaction = db.transaction.bind(db)
  db.transaction = (async (...args: Parameters<typeof transaction>) => {
    try {
      return await transaction(...args)
    } catch (err) {
      if (isDeadlock(err)) client.deadlocks += 1
      throw err
    }
  }) as typeof db.transaction
  Object.assign(svc, { pool, db })
  return client
}

const ADD_APP = 'crm-17122-add'
let add: Client
let other: Client
let observer: Pool

const notificationsOf = (client: Client) =>
  new NotificationsService(client.svc, { record: () => undefined } as never)
const teamsService = (client: Client) =>
  new TeamsService(
    client.svc,
    {} as never, // UsersService: only archive / unarchive call it
    new TeamAuditLogService(client.svc),
    notificationsOf(client),
  )
const usersService = (client: Client) =>
  new UsersService(
    client.svc,
    {} as never,
    new AuditLogService(client.svc),
    {} as never,
    new TeamAuditLogService(client.svc),
    {} as never,
    teamsService(client),
    {} as never,
    { getStatusInTx: async () => 'NONE' as const } as never, // no share proposal in this file
    notificationsOf(client),
    { cancelPendingOfSeniorInTx: async () => undefined } as never,
  )

async function wipe(): Promise<void> {
  const db = other.svc.db
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, USER_IDS))
  await db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
  await db.delete(teamAuditLog).where(eq(teamAuditLog.targetId, TEAM_ID))
  await db.delete(teamMembers).where(eq(teamMembers.teamId, TEAM_ID))
  await db.delete(teams).where(eq(teams.id, TEAM_ID))
  await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, USER_IDS))
  await db.delete(users).where(inArray(users.id, USER_IDS))
}

/** Until the add waits for a lock. Bounded; a call that settled instead fails the spec. */
async function addWaitsForLock(call: Promise<unknown>): Promise<boolean> {
  let settled = false
  const mark = () => {
    settled = true
  }
  call.then(mark, mark)
  for (let i = 0; i < 200 && !settled; i += 1) {
    const { rows } = await observer.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock'`,
      [ADD_APP],
    )
    if (Number(rows[0]?.n) > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

/** `first` stops before the statement `teamStatement`, `actor` adds the member, `first` goes on. */
async function race(
  first: () => Promise<unknown>,
  teamStatement: RegExp,
  actor: SessionUser,
): Promise<PromiseSettledResult<unknown>[]> {
  let go!: () => void
  const released = new Promise<void>((r) => (go = r))
  let arrive!: () => void
  const reached = new Promise<void>((r) => (arrive = r))
  other.parkBefore = (text) => {
    if (!teamStatement.test(text)) return undefined
    arrive()
    return released
  }
  const running = first()
  // A call refused before that statement surfaces its own error, not a timeout.
  await Promise.race([reached, running])
  const added = teamsService(add).addMember(TEAM_ID, ADDED_ID, actor)
  expect(await addWaitsForLock(added)).toBe(true)
  go()
  return Promise.allSettled([running, added])
}

async function told(): Promise<string[]> {
  const rows = await other.svc.db
    .select({ type: notifications.type, userId: notifications.userId })
    .from(notifications)
    .where(inArray(notifications.userId, USER_IDS))
  return rows.map((r) => `${r.type} ${r.userId.slice(-1)}`).sort()
}

/** Active membership rows of the added HR. */
async function joined(): Promise<number> {
  const rows = await other.svc.db
    .select({ id: teamMembers.id })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.teamId, TEAM_ID),
        eq(teamMembers.userId, ADDED_ID),
        isNull(teamMembers.leftAt),
      ),
    )
  return rows.length
}

/** Outbox rows of the notifications above (they go with the notification, ON DELETE CASCADE). */
async function mails(): Promise<number> {
  const rows = await other.svc.db
    .select({ id: notificationEmails.id })
    .from(notificationEmails)
    .innerJoin(notifications, eq(notifications.id, notificationEmails.notificationId))
    .where(inArray(notifications.userId, USER_IDS))
  return rows.length
}

/** An ADMIN edit of the senior: the HR list, and a new e-mail when the case needs his row locked. */
const editSenior = (hrIds: string[], email?: string) => () =>
  usersService(other).adminUpdateUser(
    SENIOR_ID,
    { hrIds, ...(email && { email }) },
    ADMIN_ID,
    ADMIN,
  )
const NEW_EMAIL = 'i17122-new@test.spec'
const TEAM_ROW_LOCK = /from "teams".*for (no key )?update/is
const TEAM_AUDIT_INSERT = /insert into "team_audit_log"/i

const BOTH_DONE = [{ status: 'fulfilled' }, { status: 'fulfilled' }]
/** The added HR, the senior, and `hr`: the one of the two HRs who neither left nor acts. */
const toldWith = (hr: 4 | 5) => [
  'TEAM_MEMBER_ADDED 6',
  'TEAM_NEW_MEMBER 3',
  `TEAM_NEW_MEMBER ${hr}`,
]

describe.skipIf(!hasDatabaseUrl())('a deadlock loses no notification (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'team_members', column: 'left_at' }])
    add = makeClient(ADD_APP)
    other = makeClient('crm-17122-other')
    observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
  })

  beforeEach(async () => {
    other.parkBefore = undefined
    add.deadlocks = 0
    other.deadlocks = 0
    await wipe()
    const db = other.svc.db
    const user = (id: string, role: 'ADMIN' | 'MANAGER' | 'SENIOR' | 'HR') => ({
      id,
      role,
      email: `i17122-${id}@test.spec`,
      displayName: `I17122 ${id.slice(-1)}`,
      googleId: `g-${id}`,
      // Created by the MANAGER and tied to nobody else: exclusively his, so his add passes.
      createdById: role === 'ADMIN' || role === 'MANAGER' ? null : MANAGER_ID,
      technicalRoles: role === 'SENIOR' ? SENIOR_TECHNICAL_ROLES : [],
      monthlySalary: role === 'HR' ? '1000' : null,
    })
    await db.insert(users).values([user(ADMIN_ID, 'ADMIN'), user(MANAGER_ID, 'MANAGER')])
    await db
      .insert(users)
      .values([
        user(SENIOR_ID, 'SENIOR'),
        user(HR_ID, 'HR'),
        user(OTHER_HR_ID, 'HR'),
        user(ADDED_ID, 'HR'),
      ])
    await db.insert(teams).values({ id: TEAM_ID, name: 'I17122 team', managerId: MANAGER_ID })
    await db
      .insert(teamMembers)
      .values([SENIOR_ID, HR_ID, OTHER_HR_ID].map((id) => ({ teamId: TEAM_ID, userId: id })))
  })

  afterAll(async () => {
    await wipe()
    await Promise.all([add, other].map((client) => client.pool.end()))
    await observer.end()
  })

  it('SR-L-2: an edit of the e-mail and the HR list of the senior, and a member add', async () => {
    const results = await race(editSenior([HR_ID], NEW_EMAIL), TEAM_ROW_LOCK, ADMIN)

    expect(results).toMatchObject(BOTH_DONE)
    expect(await told()).toEqual(toldWith(4)) // CR-L-1 of #1716: the edit removed HR 5
    expect(add.deadlocks).toBe(1)
  })

  it('SR-L-3: the archive of an HR of the team, and a member add by a MANAGER', async () => {
    const results = await race(
      () => usersService(other).archive(HR_ID, ADMIN_ID, ADMIN),
      TEAM_AUDIT_INSERT,
      MANAGER,
    )

    expect(results).toMatchObject(BOTH_DONE)
    expect(await told()).toEqual(toldWith(5)) // CR-L-1 of #1716: the archive removed HR 4
    expect(add.deadlocks).toBe(1)
    expect(await joined()).toBe(1)
  })

  // SR-H-1 of #1716: whether the HR who acts is on the team is read again under the team lock.
  it.each([
    ['the senior', NEW_EMAIL, TEAM_ROW_LOCK],
    ['the team', undefined, TEAM_AUDIT_INSERT],
  ])(
    'SR-H-1: an HR whom the edit removes from the team adds nobody: the add waits for %s',
    async (_name, email, teamStatement) => {
      const [edit, added] = await race(editSenior([HR_ID], email), teamStatement, OTHER_HR)

      expect(edit).toMatchObject({ status: 'fulfilled' })
      expect(added).toMatchObject({ status: 'rejected', reason: { status: 403 } })
      expect(await joined()).toBe(0)
      expect(await told()).toEqual([])
      expect(await mails()).toBe(0)
      expect([add.deadlocks, other.deadlocks]).toEqual([0, 0])
    },
  )

  it('SR-H-1: an HR who stays on the team adds the member after the edit', async () => {
    const results = await race(editSenior([HR_ID, OTHER_HR_ID], NEW_EMAIL), TEAM_ROW_LOCK, OTHER_HR)

    expect(results).toMatchObject(BOTH_DONE)
    expect(await joined()).toBe(1)
    expect(await told()).toEqual(toldWith(4))
    expect(await mails()).toBe(3)
    expect([add.deadlocks, other.deadlocks]).toEqual([0, 0])
  })
})
