/**
 * What a project write checked only before its transaction. REAL DB, two clients.
 *
 * 1. `addMember` decided on unlocked reads, and no unique index covers the active rows of
 *    `project_members`: two adds at once could leave one member twice on a project, two JUNIORs on
 *    one project or one JUNIOR on two. The actor's scope and both archived states could change while
 *    it waited, too.
 * 2. `update` with a new drop waits for the project row. A MANAGER who lost the project, or whose
 *    project was archived in that time (or before a deadlock retry), still changed it. So did an HR
 *    whose teams had lost it: he overwrote the drop an ADMIN had just set.
 * 3. `removeMember` counted the HRs on an unlocked read: two removals at once could take the last two.
 *
 * INTERLEAVING, no sleeps: the first transaction parks after its whole callback, before COMMIT. The
 * second write starts, and the spec waits until its backend is blocked on a lock or the call has
 * settled.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run project-write-race.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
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
import type { DrizzleTx } from '../database/types'
import { NotificationsService } from '../notifications/notifications.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { buildProjectsService } from './__test-helpers__/build-projects-service'

// Stable id namespace 17162- (stage review of S5, round 15)
const userId = (n: number) => `17162000-0000-4000-aa00-00000000000${n.toString(16)}`
const ADMIN_ID = userId(1)
const MANAGER_ID = userId(2)
const OTHER_MANAGER_ID = userId(3)
const SENIOR_ID = userId(4)
const FOREIGN_SENIOR_ID = userId(5)
const TEAM_HR_ID = userId(6)
const JUNIOR_ID = userId(7)
const JUNIOR_2_ID = userId(8)
const HR_ID = userId(9)
const DROP_ID = userId(10)
/** Teammates of the HR; the project of the HR's drop edit is in his scope only through the first. */
const TEAM_DROP_ID = userId(11)
const TEAM_DROP_2_ID = userId(12)
const USER_IDS = Array.from({ length: 12 }, (_, i) => userId(i + 1))
const TEAM_ID = '17162000-0000-4000-cc00-000000000001'
const OTHER_TEAM_ID = '17162000-0000-4000-cc00-000000000002'
const TEAM_IDS = [TEAM_ID, OTHER_TEAM_ID]
const PROJECT_ID = '17162000-0000-4000-bb00-00000000000a'
const PROJECT_2_ID = '17162000-0000-4000-bb00-00000000000b'
const PROJECT_IDS = [PROJECT_ID, PROJECT_2_ID]

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const MANAGER = { id: MANAGER_ID, role: 'MANAGER' } as SessionUser
const TEAM_HR = { id: TEAM_HR_ID, role: 'HR' } as SessionUser

type Client = {
  pool: Pool
  svc: DatabaseService
  /** Runs after the whole callback, before COMMIT. */
  park: (() => Promise<void>) | undefined
  /** Set: the next transaction dies of a deadlock after its callback; this runs before the retry. */
  deadlockOnce: (() => Promise<unknown>) | undefined
}

function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, park: undefined, deadlockOnce: undefined }
  const original = db.transaction.bind(db)
  db.transaction = (async (run: Parameters<typeof original>[0], config) => {
    const beforeRetry = client.deadlockOnce
    client.deadlockOnce = undefined
    try {
      return await original(async (tx) => {
        const result = await run(tx)
        if (beforeRetry) {
          throw Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED })
        }
        await client.park?.()
        return result
      }, config)
    } catch (err) {
      await beforeRetry?.()
      throw err
    }
  }) as typeof db.transaction
  Object.assign(svc, { pool, db })
  return client
}

const APP_SECOND = 'crm-17162-second'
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

/** `winner` parks on the first client before COMMIT; `late` starts on the second and must wait. */
async function race(winner: () => Promise<unknown>, late: () => Promise<unknown>) {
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
  const started = late()
  const blocked = await blocksOnLock(started)
  release()
  const [w, l] = await Promise.allSettled([won, started])
  expect(w).toMatchObject({ status: 'fulfilled' })
  return { blocked, late: l }
}

const refused = (status: number, code: string) => ({
  blocked: true,
  late: { status: 'rejected', reason: { status, response: { code } } },
})

const service = (client: Client) =>
  buildProjectsService(client.svc, {
    notifications: new NotificationsService(client.svc, { record: () => undefined } as never),
    approvals: { getStatus: async () => 'NONE' } as never,
  })
const addMember = (client: Client, projectId: string, id: string, actor: SessionUser) =>
  service(client).addMember(projectId, id, actor)
const removeMember = (client: Client, id: string, actor: SessionUser) =>
  service(client).removeMember(PROJECT_ID, id, actor)
const changeDrop = (client: Client, dropId = DROP_ID, actor = MANAGER) =>
  service(client).update(PROJECT_ID, { dropId }, actor)

/** A foreign transaction on the first client: `write`, then COMMIT when the race releases it. */
const concurrently = (write: (tx: DrizzleTx) => Promise<unknown>) => () =>
  first.svc.db.transaction((tx) => write(tx))
const editProject = (patch: Partial<typeof projects.$inferInsert>) =>
  concurrently((tx) => tx.update(projects).set(patch).where(eq(projects.id, PROJECT_ID)))

async function wipe(): Promise<void> {
  const db = first.svc.db
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, [...USER_IDS, ...PROJECT_IDS]))
  await db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
  await db.delete(projectMembers).where(inArray(projectMembers.projectId, PROJECT_IDS))
  await db.delete(projects).where(inArray(projects.id, PROJECT_IDS))
  await db.delete(teamMembers).where(inArray(teamMembers.teamId, TEAM_IDS))
  await db.delete(teams).where(inArray(teams.id, TEAM_IDS))
  await db.delete(users).where(inArray(users.id, USER_IDS))
}

/** `project user` of every active membership of the spec's projects. */
async function active(): Promise<string[]> {
  const rows = await first.svc.db
    .select({ projectId: projectMembers.projectId, userId: projectMembers.userId })
    .from(projectMembers)
    .where(and(inArray(projectMembers.projectId, PROJECT_IDS), isNull(projectMembers.leftAt)))
  return rows.map((r) => `${r.projectId.slice(-1)} ${r.userId.slice(-1)}`).sort()
}

/** Who was told he joined a project. */
async function told(): Promise<string[]> {
  const rows = await first.svc.db
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(inArray(notifications.userId, USER_IDS))
  return rows.map((r) => r.userId.slice(-1)).sort()
}

async function dropOf(): Promise<string | null | undefined> {
  const [row] = await first.svc.db
    .select({ dropId: projects.dropId })
    .from(projects)
    .where(eq(projects.id, PROJECT_ID))
  return row?.dropId
}

describe.skipIf(!hasDatabaseUrl())('two project writes that race (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'project_members', column: 'left_at' }])
    first = makeClient('crm-17162-first')
    second = makeClient(APP_SECOND)
    observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
  })

  beforeEach(async () => {
    first.park = undefined
    second.deadlockOnce = undefined
    await wipe()
    const db = first.svc.db
    const user = (id: string, role: SessionUser['role'], createdById: string | null = null) => ({
      id,
      role,
      createdById,
      email: `i17162-${id}@test.spec`,
      displayName: `I17162 ${id.slice(-1)}`,
      googleId: `g-${id}`,
      technicalRoles: role === 'SENIOR' ? SENIOR_TECHNICAL_ROLES : [],
      monthlySalary: role === 'HR' || role === 'JUNIOR' ? '1000' : null,
    })
    await db
      .insert(users)
      .values([
        user(ADMIN_ID, 'ADMIN'),
        user(MANAGER_ID, 'MANAGER'),
        user(OTHER_MANAGER_ID, 'MANAGER'),
        user(SENIOR_ID, 'SENIOR'),
        user(FOREIGN_SENIOR_ID, 'SENIOR'),
        user(TEAM_HR_ID, 'HR'),
        user(TEAM_DROP_ID, 'DROP'),
        user(TEAM_DROP_2_ID, 'DROP'),
      ])
    // Created by the MANAGER and tied to nothing: exclusively his.
    await db
      .insert(users)
      .values([
        user(JUNIOR_ID, 'JUNIOR', MANAGER_ID),
        user(JUNIOR_2_ID, 'JUNIOR', MANAGER_ID),
        user(HR_ID, 'HR', MANAGER_ID),
        user(DROP_ID, 'DROP', MANAGER_ID),
      ])
    await db.insert(teams).values([
      { id: TEAM_ID, name: 'I17162 team' },
      { id: OTHER_TEAM_ID, name: 'I17162 other team', managerId: OTHER_MANAGER_ID },
    ])
    await db.insert(teamMembers).values([
      { teamId: TEAM_ID, userId: SENIOR_ID },
      { teamId: TEAM_ID, userId: TEAM_HR_ID },
      { teamId: TEAM_ID, userId: TEAM_DROP_ID },
      { teamId: TEAM_ID, userId: TEAM_DROP_2_ID },
    ])
    await db.insert(projects).values(
      PROJECT_IDS.map((id) => ({
        id,
        name: `I17162 project ${id.slice(-1)}`,
        companyName: 'I17162',
        domain: 'OTHER' as const,
        seniorId: SENIOR_ID,
        managerId: MANAGER_ID,
        status: 'ACTIVE' as const,
        startDate: new Date('2026-01-01'),
        rate: '1000',
      })),
    )
  })

  afterAll(async () => {
    await wipe()
    await Promise.all([first.pool.end(), second.pool.end(), observer.end()])
  })

  describe('addMember', () => {
    it('two adds of one member: one active row, told once, the other gets 400', async () => {
      const result = await race(
        () => addMember(first, PROJECT_ID, HR_ID, ADMIN),
        () => addMember(second, PROJECT_ID, HR_ID, ADMIN),
      )
      expect(result).toMatchObject(refused(400, 'ALREADY_ACTIVE_PROJECT_MEMBER'))
      expect(await active()).toEqual(['a 9'])
      expect(await told()).toEqual(['9'])
    })

    it('two JUNIORs on one project: the second gets 400', async () => {
      const result = await race(
        () => addMember(first, PROJECT_ID, JUNIOR_ID, ADMIN),
        () => addMember(second, PROJECT_ID, JUNIOR_2_ID, ADMIN),
      )
      expect(result).toMatchObject(refused(400, 'PROJECT_HAS_ACTIVE_JUNIOR'))
      expect(await active()).toEqual(['a 7'])
      expect(await told()).toEqual(['7'])
    })

    it('one JUNIOR on two projects: the second gets 400', async () => {
      const result = await race(
        () => addMember(first, PROJECT_ID, JUNIOR_ID, ADMIN),
        () => addMember(second, PROJECT_2_ID, JUNIOR_ID, ADMIN),
      )
      expect(result).toMatchObject(refused(400, 'JUNIOR_ALREADY_ON_ANOTHER_PROJECT'))
      expect(await active()).toEqual(['a 7'])
      expect(await told()).toEqual(['7'])
    })

    it('a JUNIOR and an HR on one project: both join', async () => {
      const result = await race(
        () => addMember(first, PROJECT_ID, JUNIOR_ID, ADMIN),
        () => addMember(second, PROJECT_ID, HR_ID, ADMIN),
      )
      expect(result).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await active()).toEqual(['a 7', 'a 9'])
      expect(await told()).toEqual(['7', '9'])
    })

    it.each([
      [
        'an HR whose team loses the project',
        TEAM_HR,
        editProject({ seniorId: FOREIGN_SENIOR_ID }),
        refused(403, 'PROJECT_NOT_IN_YOUR_TEAMS'),
      ],
      [
        'a MANAGER whose project goes to another',
        MANAGER,
        editProject({ managerId: OTHER_MANAGER_ID }),
        refused(403, 'MANAGER_PROJECT_OUT_OF_SCOPE'),
      ],
      [
        'a MANAGER whose project is archived',
        MANAGER,
        editProject({ archivedAt: new Date() }),
        refused(400, 'PROJECT_ALREADY_ARCHIVED'),
      ],
      [
        "a MANAGER whose member joins another MANAGER's team",
        MANAGER,
        concurrently((tx) =>
          tx.insert(teamMembers).values({ teamId: OTHER_TEAM_ID, userId: JUNIOR_ID }),
        ),
        refused(403, 'MANAGER_USER_NOT_EXCLUSIVE'),
      ],
      [
        'an ADMIN whose member is archived',
        ADMIN,
        concurrently((tx) =>
          tx.update(users).set({ archivedAt: new Date() }).where(eq(users.id, JUNIOR_ID)),
        ),
        refused(400, 'ARCHIVED_USER_CANNOT_JOIN_PROJECT'),
      ],
    ])(
      '%s while the add waits: refused, nothing written',
      async (_name, actor, change, outcome) => {
        const result = await race(change, () => addMember(second, PROJECT_ID, JUNIOR_ID, actor))
        expect(result).toMatchObject(outcome)
        expect(await active()).toEqual([])
        expect(await told()).toEqual([])
      },
    )

    it('a project archived while the add of an ADMIN waits: he still adds, as before', async () => {
      const result = await race(editProject({ archivedAt: new Date() }), () =>
        addMember(second, PROJECT_ID, JUNIOR_ID, ADMIN),
      )
      expect(result).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await active()).toEqual(['a 7'])
    })
  })

  describe('update with a new drop by a MANAGER', () => {
    it('the project goes to another MANAGER while it waits: 403, no write', async () => {
      const result = await race(editProject({ managerId: OTHER_MANAGER_ID }), () =>
        changeDrop(second),
      )
      expect(result).toMatchObject({
        blocked: true,
        late: { status: 'rejected', reason: { status: 403 } },
      })
      expect(await dropOf()).toBeNull()
    })

    it('the project is archived while it waits: 400, no write', async () => {
      const result = await race(editProject({ archivedAt: new Date() }), () => changeDrop(second))
      expect(result).toMatchObject(refused(400, 'PROJECT_ALREADY_ARCHIVED'))
      expect(await dropOf()).toBeNull()
    })

    it('the project goes to another MANAGER before the retry: 403, no write', async () => {
      second.deadlockOnce = editProject({ managerId: OTHER_MANAGER_ID })
      await expect(changeDrop(second)).rejects.toMatchObject({ status: 403 })
      expect(await dropOf()).toBeNull()
    })

    it('the project is still his after a deadlock: the retry writes', async () => {
      second.deadlockOnce = async () => expect(await dropOf()).toBeNull()
      await changeDrop(second)
      expect(second.deadlockOnce).toBeUndefined()
      expect(await dropOf()).toBe(DROP_ID)
    })
  })

  describe('update with a new drop by an HR', () => {
    beforeEach(() =>
      first.svc.db
        .update(projects)
        .set({ seniorId: FOREIGN_SENIOR_ID, dropId: TEAM_DROP_ID })
        .where(eq(projects.id, PROJECT_ID)),
    )

    it("an ADMIN moves the project out of his teams while it waits: 403, the ADMIN's drop stays", async () => {
      const result = await race(
        () => changeDrop(first, DROP_ID, ADMIN),
        () => changeDrop(second, TEAM_DROP_2_ID, TEAM_HR),
      )
      expect(result).toMatchObject({ blocked: true, late: { status: 'rejected' } })
      expect(await dropOf()).toBe(DROP_ID)
      // The same answer as the same call gets when nothing races it.
      const alone = await changeDrop(second, TEAM_DROP_2_ID, TEAM_HR).catch((e: unknown) => e)
      const raced = (result.late as PromiseRejectedResult).reason
      expect(raced).toMatchObject({ status: 403 })
      expect(raced.response).toEqual((alone as { response: unknown }).response)
    })

    it('the project stays in his teams while it waits: he changes the drop', async () => {
      const result = await race(editProject({ name: 'I17162 renamed' }), () =>
        changeDrop(second, TEAM_DROP_2_ID, TEAM_HR),
      )
      expect(result).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await dropOf()).toBe(TEAM_DROP_2_ID)
    })
  })

  describe('removeMember', () => {
    const onProject = (...ids: string[]) =>
      first.svc.db
        .insert(projectMembers)
        .values(ids.map((id) => ({ projectId: PROJECT_ID, userId: id })))

    it.each([
      ['an ADMIN', ADMIN],
      ['an HR', TEAM_HR],
      ['a MANAGER', MANAGER],
    ])('two removals of the last two HRs, the second by %s: one HR stays, 400', async (_l, by) => {
      await onProject(HR_ID, TEAM_HR_ID)
      const result = await race(
        () => removeMember(first, HR_ID, ADMIN),
        () => removeMember(second, TEAM_HR_ID, by),
      )
      expect(result).toMatchObject(refused(400, 'CANNOT_REMOVE_LAST_ROLE_MEMBER'))
      expect(await active()).toEqual(['a 6'])
    })

    it('two removals of one member: one ends the membership, the other gets 404', async () => {
      await onProject(JUNIOR_ID)
      const result = await race(
        () => removeMember(first, JUNIOR_ID, ADMIN),
        () => removeMember(second, JUNIOR_ID, ADMIN),
      )
      expect(result).toMatchObject(refused(404, 'ACTIVE_MEMBER_NOT_FOUND'))
      expect(await active()).toEqual([])
    })

    it.each([
      [
        'a MANAGER whose project goes to another',
        MANAGER,
        { managerId: OTHER_MANAGER_ID },
        refused(403, 'MANAGER_PROJECT_OUT_OF_SCOPE'),
      ],
      [
        'a MANAGER whose project is archived',
        MANAGER,
        { archivedAt: new Date() },
        refused(400, 'PROJECT_ALREADY_ARCHIVED'),
      ],
      [
        'an HR whose team loses the project',
        TEAM_HR,
        { seniorId: FOREIGN_SENIOR_ID },
        refused(403, 'PROJECT_NOT_IN_YOUR_TEAMS'),
      ],
    ])('%s while the removal waits: refused, he stays', async (_l, actor, patch, outcome) => {
      await onProject(JUNIOR_ID)
      const result = await race(editProject(patch), () => removeMember(second, JUNIOR_ID, actor))
      expect(result).toMatchObject(outcome)
      expect(await active()).toEqual(['a 7'])
    })
  })
})
