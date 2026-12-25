/**
 * Two things `addTeamMember` checked only before its transaction. REAL DB, two clients.
 *
 * 1. Two adds of one member who left once. Both read his row with `left_at` set and both brought it
 *    back, so both succeeded and everyone was told twice. The partial unique index does not see it:
 *    there is one row.
 * 2. A JUNIOR sits on one project. An ADMIN / HR add did not repeat that check under his row lock.
 *    The writer that puts him on a project here holds that lock, as a project add is to do: without
 *    it nothing makes the team add wait.
 *
 * INTERLEAVING, no sleeps: the first transaction parks after its whole callback, before COMMIT. The
 * add starts, and the spec waits until its backend is blocked on a lock or the call has settled.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run team-add-race.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  jobDirtyWork,
  notifications,
  projectMembers,
  projects,
  teamMembers,
  teams,
  users,
} from '../database/schema'
import { NotificationsService } from '../notifications/notifications.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { TeamAuditLogService } from './team-audit-log.service'
import { TeamsService } from './teams.service'

// Stable id namespace 17161- (stage review of S5, round 15)
const userId = (n: number) => `17161000-0000-4000-aa00-00000000000${n}`
const ADMIN_ID = userId(1)
const SENIOR_ID = userId(2)
const HR_ID = userId(3)
const RETURNING_ID = userId(4)
const JUNIOR_ID = userId(5)
const USER_IDS = [ADMIN_ID, SENIOR_ID, HR_ID, RETURNING_ID, JUNIOR_ID]
const TEAM_ID = '17161000-0000-4000-cc00-000000000001'
const PROJECT_ID = '17161000-0000-4000-bb00-000000000001'

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const HR = { id: HR_ID, role: 'HR' } as SessionUser

type Client = { pool: Pool; svc: DatabaseService; park: (() => Promise<void>) | undefined }

function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, park: undefined }
  const original = db.transaction.bind(db)
  db.transaction = (async (run: Parameters<typeof original>[0], config) =>
    original(async (tx) => {
      const result = await run(tx)
      await client.park?.()
      return result
    }, config)) as typeof db.transaction
  Object.assign(svc, { pool, db })
  return client
}

const APP_SECOND = 'crm-17161-second'
let first: Client
let second: Client
let observer: Pool

/** Until the second client waits for a lock (true), or its call has settled (false). Bounded. */
async function blocksOnLock(call: Promise<unknown>): Promise<boolean> {
  let settled = false
  const mark = () => {
    settled = true
  }
  call.then(mark, mark)
  for (let i = 0; i < 200 && !settled; i += 1) {
    const { rows } = await observer.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
        WHERE datname = current_database() AND application_name = $1 AND wait_event_type = 'Lock'`,
      [APP_SECOND],
    )
    if (Number(rows[0]?.n) > 0) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return false
}

/** `winner` parks on the first client before COMMIT; `add` starts on the second and must wait. */
async function race(winner: () => Promise<unknown>, add: () => Promise<unknown>) {
  let release!: () => void
  const open = new Promise<void>((r) => (release = r))
  let arrive!: () => void
  const reached = new Promise<void>((r) => (arrive = r))
  first.park = () => {
    arrive()
    return open
  }
  const won = winner()
  // A winner refused before its COMMIT never gets there: surface its error, not a timeout.
  await Promise.race([reached, won])
  const added = add()
  const blocked = await blocksOnLock(added)
  release()
  const [w, a] = await Promise.allSettled([won, added])
  expect(w).toMatchObject({ status: 'fulfilled' })
  return { blocked, add: a }
}

const addMember = (client: Client, id: string, actor: SessionUser) =>
  new TeamsService(
    client.svc,
    {} as never, // UsersService: only archive / unarchive call it
    new TeamAuditLogService(client.svc),
    new NotificationsService(client.svc, { record: () => undefined } as never),
  ).addMember(TEAM_ID, id, actor)

/** Puts the JUNIOR on the project in a transaction that holds his row. */
const joinProject = () =>
  first.svc.db.transaction(async (tx) => {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, JUNIOR_ID))
      .for('no key update')
    await tx.insert(projectMembers).values({ projectId: PROJECT_ID, userId: JUNIOR_ID })
  })

async function wipe(): Promise<void> {
  const db = first.svc.db
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, USER_IDS))
  await db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
  await db.delete(projectMembers).where(eq(projectMembers.projectId, PROJECT_ID))
  await db.delete(projects).where(eq(projects.id, PROJECT_ID))
  await db.delete(teamMembers).where(eq(teamMembers.teamId, TEAM_ID))
  await db.delete(teams).where(eq(teams.id, TEAM_ID))
  await db.delete(users).where(inArray(users.id, USER_IDS))
}

/** `type recipient` of every notification of the spec's users. */
async function told(): Promise<string[]> {
  const rows = await first.svc.db
    .select({ type: notifications.type, userId: notifications.userId })
    .from(notifications)
    .where(inArray(notifications.userId, USER_IDS))
  return rows.map((r) => `${r.type} ${r.userId.slice(-1)}`).sort()
}

/** Whether each `team_members` row of the user is active. */
async function rowsOf(id: string): Promise<boolean[]> {
  const rows = await first.svc.db
    .select({ leftAt: teamMembers.leftAt })
    .from(teamMembers)
    .where(eq(teamMembers.userId, id))
  return rows.map((r) => r.leftAt === null)
}

describe.skipIf(!hasDatabaseUrl())('two writes that race with a team add (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'team_members', column: 'left_at' }])
    first = makeClient('crm-17161-first')
    second = makeClient(APP_SECOND)
    observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
  })

  beforeEach(async () => {
    first.park = undefined
    await wipe()
    const db = first.svc.db
    const user = (id: string, role: 'ADMIN' | 'SENIOR' | 'HR' | 'JUNIOR') => ({
      id,
      role,
      email: `i17161-${id}@test.spec`,
      displayName: `I17161 ${id.slice(-1)}`,
      googleId: `g-${id}`,
      technicalRoles: role === 'SENIOR' ? SENIOR_TECHNICAL_ROLES : [],
      monthlySalary: role === 'HR' || role === 'JUNIOR' ? '1000' : null,
    })
    await db
      .insert(users)
      .values([
        user(ADMIN_ID, 'ADMIN'),
        user(SENIOR_ID, 'SENIOR'),
        user(HR_ID, 'HR'),
        user(RETURNING_ID, 'HR'),
        user(JUNIOR_ID, 'JUNIOR'),
      ])
    await db.insert(teams).values({ id: TEAM_ID, name: 'I17161 team' })
    await db.insert(teamMembers).values([
      { teamId: TEAM_ID, userId: SENIOR_ID },
      { teamId: TEAM_ID, userId: HR_ID },
      { teamId: TEAM_ID, userId: RETURNING_ID, leftAt: new Date('2026-01-02T03:04:05Z') },
    ])
    await db.insert(projects).values({
      id: PROJECT_ID,
      name: 'I17161 project',
      companyName: 'I17161',
      domain: 'OTHER',
      seniorId: SENIOR_ID,
      status: 'ACTIVE',
      startDate: new Date('2026-01-01'),
      rate: '1000',
    })
  })

  afterAll(async () => {
    await wipe()
    await Promise.all([first.pool.end(), second.pool.end(), observer.end()])
  })

  it.each([
    ['an ADMIN', ADMIN, ['TEAM_MEMBER_ADDED 4', 'TEAM_NEW_MEMBER 2', 'TEAM_NEW_MEMBER 3']],
    ['an HR of the team', HR, ['TEAM_MEMBER_ADDED 4', 'TEAM_NEW_MEMBER 2']],
  ])(
    'two adds of one returning member, %s first: one joins him, the other gets 400',
    async (_name, winner, toldOnce) => {
      const result = await race(
        () => addMember(first, RETURNING_ID, winner),
        () => addMember(second, RETURNING_ID, ADMIN),
      )

      expect(result).toMatchObject({
        blocked: true,
        add: {
          status: 'rejected',
          reason: { status: 400, response: { code: 'TEAM_USER_ALREADY_MEMBER' } },
        },
      })
      expect(await rowsOf(RETURNING_ID)).toEqual([true])
      expect(await told()).toEqual(toldOnce)
    },
  )

  it.each([
    ['an ADMIN', ADMIN],
    ['an HR of the team', HR],
  ])(
    'a JUNIOR who joins a project while the add by %s waits for his row: 400, nobody told',
    async (_name, actor) => {
      const result = await race(joinProject, () => addMember(second, JUNIOR_ID, actor))

      expect(result).toMatchObject({
        blocked: true,
        add: {
          status: 'rejected',
          reason: { status: 400, response: { code: 'JUNIOR_ALREADY_ON_ANOTHER_PROJECT' } },
        },
      })
      expect(await rowsOf(JUNIOR_ID)).toEqual([])
      expect(await told()).toEqual([])
    },
  )

  it('two re-adds of one SENIOR: the second is told he is already in the team (backlog 568)', async () => {
    await first.svc.db
      .update(teamMembers)
      .set({ leftAt: new Date('2026-01-02T03:04:05Z') })
      .where(eq(teamMembers.userId, SENIOR_ID))

    const result = await race(
      () => addMember(first, SENIOR_ID, ADMIN),
      () => addMember(second, SENIOR_ID, ADMIN),
    )

    expect(result).toMatchObject({
      blocked: true,
      add: {
        status: 'rejected',
        reason: { status: 400, response: { code: 'TEAM_USER_ALREADY_MEMBER' } },
      },
    })
    expect(await rowsOf(SENIOR_ID)).toEqual([true])
  })

  it('a JUNIOR on no project joins the team', async () => {
    await addMember(second, JUNIOR_ID, HR)
    expect(await rowsOf(JUNIOR_ID)).toEqual([true])
  })
})
