/**
 * The writes of an interview board against a change of the caller, or of his scope, that commits
 * while the write waits. REAL DB, separate connections.
 *
 * INTERLEAVING, no sleeps: the first client holds a `users` or `teams` row, the other side starts on
 * the second one, and the spec waits until its backend is blocked on that row. The senior's id is
 * the lowest here, so a write that waits for him has passed its first check and has not locked its
 * caller yet.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run interviews.locked-actor.realdb
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { asc, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'
import { DatabaseService } from '../database/database.service'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
import * as schema from '../database/schema'
import {
  approvals,
  interviews,
  jobDirtyWork,
  meetingRecorderAuditLog,
  projectMembers,
  projects,
  teamMembers,
  teams,
  users,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { buildProjectsService } from '../projects/__test-helpers__/build-projects-service'
import { HIRED_PROJECT } from '../projects/__test-helpers__/hired-project'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { TeamsService } from '../teams/teams.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { InterviewAccessPolicyService } from './interview-access-policy.service'
import { InterviewsService } from './interviews.service'

// Stable id namespace 20482-
const SENIOR_ID = '20482000-0000-4000-aa00-000000000001'
const HR_ID = '20482000-0000-4000-aa00-000000000002'
const MANAGER_ID = '20482000-0000-4000-aa00-000000000003'
const ADMIN_ID = '20482000-0000-4000-aa00-000000000004'
const OPERATOR_ID = '20482000-0000-4000-aa00-000000000005'
const OTHER_HR_ID = '20482000-0000-4000-aa00-000000000006'
const NEXT_SENIOR_ID = '20482000-0000-4000-aa00-000000000007'
const USER_IDS = [SENIOR_ID, HR_ID, MANAGER_ID, ADMIN_ID, OPERATOR_ID, OTHER_HR_ID, NEXT_SENIOR_ID]
const TEAM_ID = '20482000-0000-4000-bb00-000000000001'
const DROP_TEAM_ID = '20482000-0000-4000-bb00-000000000002'
const TEAM_IDS = [TEAM_ID, DROP_TEAM_ID]
const CARD_ID = '20482000-0000-4000-cc00-000000000001'
const UNKNOWN_ID = '20482000-0000-4000-cc00-0000000000ff'

const session = (id: string, role: SessionUser['role']) => ({ id, role }) as SessionUser
const ADMIN = session(ADMIN_ID, 'ADMIN')
const HR = session(HR_ID, 'HR')
const MANAGER = session(MANAGER_ID, 'MANAGER')
const SENIOR = session(SENIOR_ID, 'SENIOR')
const AS_HR = { ...HR, impersonatorId: OPERATOR_ID } as SessionUser

type Client = {
  pool: Pool
  svc: DatabaseService
  /** Runs after the whole callback of a write, before COMMIT. */
  park: (() => Promise<void>) | undefined
  /** Set: the next write dies of a deadlock after its callback. */
  deadlockOnce: boolean
}

/** The short transaction that reads the caller's role returns his row; it is not the write. */
const isCallerCheck = (result: unknown) =>
  Array.isArray(result) && result.some((row) => row && 'role' in row)

function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, park: undefined, deadlockOnce: false }
  const original = db.transaction.bind(db)
  db.transaction = ((run: Parameters<typeof original>[0], config) =>
    original(async (tx) => {
      const result = await run(tx)
      if (isCallerCheck(result)) return result
      if (client.deadlockOnce) {
        client.deadlockOnce = false
        throw Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED })
      }
      await client.park?.()
      return result
    }, config)) as typeof db.transaction
  Object.assign(svc, { pool, db })
  return client
}

const APP_SECOND = 'crm-20482-second'
let first: Client
let second: Client
let observer: Client

/** Until the second client waits for a lock (true), or its call has settled (false). Bounded. */
async function blocksOnLock(call: Promise<unknown>): Promise<boolean> {
  let settled = false
  const mark = () => {
    settled = true
  }
  call.then(mark, mark)
  for (let i = 0; i < 200 && !settled; i += 1) {
    const { rows } = await observer.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock'`,
      [APP_SECOND],
    )
    if (Number(rows[0]?.n) > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

/** Until the second client waits for a lock of the backend `pid`. Bounded. */
async function secondWaitsFor(pid: number | undefined): Promise<boolean> {
  for (let i = 0; i < 200; i += 1) {
    const { rowCount } = await observer.pool.query(
      `SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = $1
          AND $2::int = ANY (pg_blocking_pids(pid))`,
      [APP_SECOND, pid],
    )
    if (rowCount) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

/** `winner` runs on the first client and is held before its COMMIT; `late` starts meanwhile. */
async function race(
  winner: () => Promise<unknown>,
  late: () => Promise<unknown>,
  whileBlocked: () => Promise<unknown> = async () => undefined,
) {
  let release!: () => void
  const open = new Promise<void>((r) => (release = r))
  let arrive!: () => void
  const reached = new Promise<void>((r) => (arrive = r))
  first.park = () => {
    arrive()
    return open
  }
  const won = winner()
  // A winner refused before it parks never gets there: surface its error, not a timeout.
  await Promise.race([reached, won])
  const started = late()
  const blocked = await blocksOnLock(started)
  if (blocked) await whileBlocked()
  release()
  const [w, l] = await Promise.allSettled([won, started])
  expect(w).toMatchObject({ status: 'fulfilled' })
  return { blocked, late: l }
}

const board = (client: Client) =>
  new InterviewsService(
    client.svc,
    buildProjectsService(client.svc, { approvals: buildApprovalsService(client.svc) }),
    new InterviewAccessPolicyService(client.svc),
  )

const WRITES = {
  create: (client: Client, actor: SessionUser, seniorId = SENIOR_ID) =>
    board(client).create({ seniorId, companyName: 'I20482 new' }, actor),
  update: (client: Client, actor: SessionUser, id = CARD_ID) =>
    board(client).update(id, { companyName: 'I20482 renamed' }, actor),
  move: (client: Client, actor: SessionUser, id = CARD_ID) =>
    board(client).move(id, { stage: 'REJECTED', position: 0 }, actor),
  hire: (client: Client, actor: SessionUser, id = CARD_ID) =>
    board(client).move(id, { stage: 'HIRED', position: 0, project: HIRED_PROJECT }, actor),
  remove: (client: Client, actor: SessionUser, id = CARD_ID) => board(client).remove(id, actor),
}
type Write = keyof typeof WRITES
const ALL: readonly Write[] = ['create', 'update', 'move', 'hire', 'remove']
const NOT_REMOVE = ALL.filter((write) => write !== 'remove')

type UserPatch = Partial<typeof users.$inferInsert>
const editUser = (client: Client, id: string, patch: UserPatch) =>
  client.svc.db.transaction((tx) => tx.update(users).set(patch).where(eq(users.id, id)))
const holdRow = (id: string, then: (tx: DrizzleTx) => Promise<unknown> = async () => undefined) =>
  first.svc.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM users WHERE id = ${id} FOR UPDATE`)
    await then(tx)
  })
const leaveTeam = (tx: DrizzleTx, userId: string) =>
  tx.update(teamMembers).set({ leftAt: new Date() }).where(eq(teamMembers.userId, userId))
const teamsOf = (client: Client) =>
  new TeamsService(
    client.svc,
    {} as never,
    new TeamAuditLogService(client.svc),
    makeNotificationsStub(),
  )
/** The real removal of the HR; the team keeps another one, as it must. */
const removeHr = (client: Client, teamId = TEAM_ID) =>
  teamsOf(client).removeMember(teamId, HR_ID, ADMIN)

/** Every card of the senior and the projects made for him. */
async function stored() {
  const db = observer.svc.db
  const cards = await db
    .select({ id: interviews.id, name: interviews.companyName, stage: interviews.stage })
    .from(interviews)
    .where(eq(interviews.seniorId, SENIOR_ID))
    .orderBy(asc(interviews.createdAt))
  const made = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.seniorId, SENIOR_ID))
  return { cards, projects: made.length }
}
const UNTOUCHED = {
  cards: [{ id: CARD_ID, name: 'I20482', stage: 'OFFER_RECEIVED' }],
  projects: 0,
}

async function wipe(): Promise<void> {
  const db = observer.svc.db
  await db.delete(approvals).where(inArray(approvals.approverUserId, USER_IDS))
  await db
    .delete(meetingRecorderAuditLog)
    .where(inArray(meetingRecorderAuditLog.actorUserId, USER_IDS))
  await db.delete(interviews).where(eq(interviews.seniorId, SENIOR_ID))
  await db.delete(projects).where(eq(projects.seniorId, SENIOR_ID))
  await db.delete(teams).where(inArray(teams.id, TEAM_IDS))
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, [...USER_IDS, ...TEAM_IDS]))
  await db.delete(users).where(inArray(users.id, USER_IDS))
}

const archived = { archivedAt: new Date('2026-12-01') }
const plain = { status: 403, response: { statusCode: 403, message: 'Forbidden' } }
const noRights = { status: 403, response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' } }
const changed = { status: 409, response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' } }

describe.skipIf(!hasDatabaseUrl())('board writes decide on the locked caller (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'interviews', column: 'created_project_id' }])
    first = makeClient('crm-20482-first')
    second = makeClient(APP_SECOND)
    observer = makeClient('crm-20482-observer')
  })

  beforeEach(async () => {
    first.park = undefined
    second.deadlockOnce = false
    await wipe()
    const user = (id: string, role: SessionUser['role']) => ({
      id,
      role,
      email: `i20482-${id}@test.spec`,
      displayName: `I20482 ${id.slice(-1)}`,
      googleId: `g-${id}`,
      technicalRoles: role === 'SENIOR' ? SENIOR_TECHNICAL_ROLES : [],
    })
    const db = observer.svc.db
    await db
      .insert(users)
      .values([
        user(SENIOR_ID, 'SENIOR'),
        user(HR_ID, 'HR'),
        user(MANAGER_ID, 'MANAGER'),
        user(ADMIN_ID, 'ADMIN'),
        user(OPERATOR_ID, 'ADMIN'),
        user(OTHER_HR_ID, 'HR'),
        user(NEXT_SENIOR_ID, 'SENIOR'),
      ])
    await db.insert(teams).values({ id: TEAM_ID, name: 'I20482 team', managerId: MANAGER_ID })
    await db.insert(teamMembers).values([
      { teamId: TEAM_ID, userId: SENIOR_ID },
      { teamId: TEAM_ID, userId: HR_ID },
    ])
    await db.insert(interviews).values({
      id: CARD_ID,
      seniorId: SENIOR_ID,
      companyName: 'I20482',
      stage: 'OFFER_RECEIVED',
      position: 0,
    })
  })

  afterAll(async () => {
    await wipe()
    await Promise.all([first, second, observer].map((client) => client.pool.end()))
  })

  const CALLERS = [
    ['an HR who is a JUNIOR by now', HR, HR_ID, { role: 'JUNIOR' }, plain],
    ['an archived HR', HR, HR_ID, archived, noRights],
    ['an ADMIN who is a DROP by now', ADMIN, ADMIN_ID, { role: 'DROP' }, plain],
    ['an ADMIN who is an HR by now', ADMIN, ADMIN_ID, { role: 'HR' }, changed],
    ['an operator who is an HR by now', AS_HR, OPERATOR_ID, { role: 'HR' }, noRights],
    ['an archived operator', AS_HR, OPERATOR_ID, archived, noRights],
  ] as const
  const MANAGERS = [
    ['a MANAGER who is a DROP by now', MANAGER, MANAGER_ID, { role: 'DROP' }, plain],
    ['a MANAGER who is an HR by now', MANAGER, MANAGER_ID, { role: 'HR' }, changed],
    ['an archived MANAGER', MANAGER, MANAGER_ID, archived, noRights],
  ] as const
  it.each([
    ...ALL.flatMap((write) => CALLERS.map((row) => [write, ...row] as const)),
    ...NOT_REMOVE.flatMap((write) => MANAGERS.map((row) => [write, ...row] as const)),
  ])(
    '%s: %s while the write waits for the senior: refused, nothing written',
    async (write, _label, actor, id, change, reason) => {
      const raced = await race(
        () => holdRow(SENIOR_ID),
        () => WRITES[write](second, actor),
        () => editUser(observer, id, change),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'rejected', reason } })
      expect(await stored()).toEqual(UNTOUCHED)
    },
  )

  it.each([
    ...ALL.map((write) => [write, 'an HR', HR, { role: 'JUNIOR' }, plain] as const),
    ...NOT_REMOVE.flatMap((write) => [
      [write, 'a SENIOR', SENIOR, { role: 'JUNIOR' }, plain] as const,
      [write, 'a SENIOR', SENIOR, { role: 'HR' }, changed] as const,
      [write, 'a SENIOR', SENIOR, archived, noRights] as const,
    ]),
  ])(
    '%s: the change of %s is under way when the write starts: it waits, then refuses',
    async (write, _label, actor, change, reason) => {
      const raced = await race(
        () => editUser(first, actor.id, change),
        () => WRITES[write](second, actor),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'rejected', reason } })
      expect(await stored()).toEqual(UNTOUCHED)
    },
  )

  it.each(ALL)('%s: a caller without the role gets one answer for any id', async (write) => {
    await editUser(observer, HR_ID, { role: 'JUNIOR' })
    await expect(WRITES[write](second, HR)).rejects.toMatchObject(plain)
    await expect(WRITES[write](second, HR, UNKNOWN_ID)).rejects.toMatchObject(plain)
  })

  it.each(
    ALL.flatMap((write) => [
      [write, 'the caller', HR_ID] as const,
      [write, 'the ADMIN behind him', OPERATOR_ID] as const,
    ]),
  )('%s: a role change of %s waits for the write', async (write, _label, id) => {
    const raced = await race(
      () => WRITES[write](first, AS_HR),
      () => editUser(second, id, { role: 'JUNIOR' }),
    )
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
    expect(await stored()).not.toEqual(UNTOUCHED)
  })

  const outOfTeam = { status: 403, response: { code: 'INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS' } }
  const noTeam = { status: 403, response: { code: 'INTERVIEW_NO_ACTIVE_TEAM' } }
  it.each([
    ['create', 'HR', HR, outOfTeam],
    ['update', 'HR', HR, plain],
    ['move', 'HR', HR, plain],
    ['hire', 'HR', HR, plain],
    ['remove', 'HR', HR, outOfTeam],
    ...NOT_REMOVE.map((write) => [write, 'SENIOR', SENIOR, noTeam] as const),
  ] as const)(
    '%s: the %s leaves the team while the write waits for the senior: refused',
    async (write, _label, actor, reason) => {
      const raced = await race(
        () => holdRow(SENIOR_ID, (tx) => leaveTeam(tx, actor.id)),
        // A SENIOR's own row is the one held, so his first check waits too.
        () => WRITES[write](second, actor),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'rejected', reason } })
      expect(await stored()).toEqual(UNTOUCHED)
    },
  )

  const REFUSED_HR = [
    ['create', outOfTeam],
    ['update', plain],
    ['move', plain],
    ['hire', plain],
    ['remove', outOfTeam],
  ] as const

  /** A team of type DROP with these people and no drop. */
  const makeDropTeam = async (...userIds: string[]) => {
    const db = observer.svc.db
    await db.insert(teams).values({ id: DROP_TEAM_ID, name: 'I20482 drop team', type: 'DROP' })
    await db.insert(teamMembers).values(userIds.map((userId) => ({ teamId: DROP_TEAM_ID, userId })))
  }

  describe('the removal of the HR from the team', () => {
    beforeEach(() =>
      observer.svc.db.insert(teamMembers).values({ teamId: TEAM_ID, userId: OTHER_HR_ID }),
    )

    it.each(ALL)('%s: a removal waits for the write', async (write) => {
      const raced = await race(
        () => WRITES[write](first, HR),
        () => removeHr(second),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await stored()).not.toEqual(UNTOUCHED)
    })

    it.each(REFUSED_HR)(
      '%s: the write waits for a removal, then refuses',
      async (write, reason) => {
        const raced = await race(
          () => removeHr(first),
          () => WRITES[write](second, HR),
        )
        expect(raced).toMatchObject({ blocked: true, late: { status: 'rejected', reason } })
        expect(await stored()).toEqual(UNTOUCHED)
      },
    )

    it.each(REFUSED_HR)(
      '%s: the HR joins another team of the senior while the write waits: not held, refused',
      async (write, reason) => {
        await makeDropTeam(SENIOR_ID, OTHER_HR_ID)
        const raced = await race(
          () => removeHr(first),
          () => WRITES[write](second, HR),
          () => teamsOf(observer).addMember(DROP_TEAM_ID, HR_ID, ADMIN),
        )
        expect(raced).toMatchObject({ blocked: true, late: { status: 'rejected', reason } })
        expect(await stored()).toEqual(UNTOUCHED)
      },
    )

    it.each(ALL)('%s: of two shared teams, a removal from either waits', async (write) => {
      await makeDropTeam(SENIOR_ID, HR_ID, OTHER_HR_ID)
      const raced = await race(
        () => WRITES[write](first, HR),
        () => removeHr(second, DROP_TEAM_ID),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await stored()).not.toEqual(UNTOUCHED)
    })

    it.each(ALL)('%s: an HR taken off one of two shared teams still writes', async (write) => {
      await makeDropTeam(SENIOR_ID, HR_ID, OTHER_HR_ID)
      const raced = await race(
        () => removeHr(first),
        () => WRITES[write](second, HR),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await stored()).not.toEqual(UNTOUCHED)
    })
  })

  describe('a SENIOR taken off the only team, a drop team', () => {
    beforeEach(async () => {
      await observer.svc.db.transaction((tx) => leaveTeam(tx, SENIOR_ID))
      await makeDropTeam(SENIOR_ID)
    })
    const DETACH = {
      archive: (client: Client) => teamsOf(client).archive(DROP_TEAM_ID, ADMIN),
      rotation: (client: Client) =>
        teamsOf(client).rotateSenior(DROP_TEAM_ID, NEXT_SENIOR_ID, ADMIN),
    }
    const CASES = NOT_REMOVE.flatMap((write) => [
      [write, 'archive'] as const,
      [write, 'rotation'] as const,
    ])

    it.each(CASES)('%s: the %s of the team waits for the write', async (write, detach) => {
      const raced = await race(
        () => WRITES[write](first, SENIOR),
        () => DETACH[detach](second),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await stored()).not.toEqual(UNTOUCHED)
    })

    it.each(CASES)('%s: the write waits for the %s, then refuses', async (write, detach) => {
      const raced = await race(
        () => DETACH[detach](first),
        () => WRITES[write](second, SENIOR),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'rejected', reason: noTeam } })
      expect(await stored()).toEqual(UNTOUCHED)
    })
  })

  const projectsOfHr = () =>
    observer.svc.db.$count(projectMembers, eq(projectMembers.userId, HR_ID))

  it('an HR archived while a hire waits is not seated on its project', async () => {
    const raced = await race(
      () =>
        holdRow(HR_ID, async (tx) => {
          await tx.update(users).set(archived).where(eq(users.id, HR_ID))
          await leaveTeam(tx, HR_ID)
        }),
      () => WRITES.hire(second, ADMIN),
    )
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
    expect(await projectsOfHr()).toBe(0)
  })

  it('an HR who joins while a hire waits, and is archived as it seats him, is not seated', async () => {
    const db = observer.svc.db
    await db.transaction((tx) => leaveTeam(tx, HR_ID))
    let archive: Promise<unknown> | undefined
    const raced = await race(
      () => holdRow(SENIOR_ID),
      () => WRITES.hire(second, ADMIN),
      // The hire has read the HR of the team by now.
      async () => {
        await db.insert(teamMembers).values({ teamId: TEAM_ID, userId: HR_ID })
        await new Promise<void>((held, failed) => {
          archive = db.transaction(async (tx) => {
            await tx.execute(sql`SELECT 1 FROM users WHERE id = ${HR_ID} FOR UPDATE`)
            await tx.update(users).set(archived).where(eq(users.id, HR_ID))
            const { rows } = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
            held()
            expect(await secondWaitsFor(rows[0]?.pid)).toBe(true)
          })
          archive.catch(failed)
        })
      },
    )
    await archive
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
    expect(await projectsOfHr()).toBe(0)
  })

  it('the HR of the team is seated on the project of a hire (control)', async () => {
    await WRITES.hire(second, ADMIN)
    expect(await projectsOfHr()).toBe(1)
  })

  it.each(ALL)('%s: runs again after a deadlock, once in effect', async (write) => {
    second.deadlockOnce = true
    await WRITES[write](second, ADMIN)
    const { cards, projects: made } = await stored()
    expect(cards).toHaveLength({ create: 2, update: 1, move: 1, hire: 1, remove: 0 }[write])
    expect(made).toBe(write === 'hire' ? 1 : 0)
  })
})
