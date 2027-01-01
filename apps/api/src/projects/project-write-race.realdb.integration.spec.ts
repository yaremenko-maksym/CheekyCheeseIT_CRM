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
 * 4. `update` without a new drop did not repeat the scope at all: a MANAGER or an HR who had just lost
 *    the project overwrote the money fields (drop share, rate) set after that.
 * 5. The senior-share proposal of `update` is a second transaction, and `cancelSeniorShareChange` read
 *    the project before its own: both still changed the proposal of the MANAGER who has it now.
 * 6. That proposal opened for a share that had become the active one in the meantime (X -> X).
 * 7. `create` wrote `project_finance_settings` after its COMMIT: a save of the finance settings in
 *    between got a stale copy over it, or the create answered 500 on the unique index.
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
import type { CreateProjectDto, SessionUser, UpdateProjectDto } from '@crm/shared'

import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'
import { DatabaseService } from '../database/database.service'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
import * as schema from '../database/schema'
import {
  approvals,
  documents,
  jobDirtyWork,
  notifications,
  projectAuditLog,
  projectFinanceSettings,
  projectMembers,
  projects,
  teamMembers,
  teams,
  users,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { captureRejection } from '../common/testing/capture-rejection'
import { DocumentsService } from '../documents/documents.service'
import { ProjectFinanceSettingsService } from '../finance/project-finance-settings.service'
import { NotificationsService } from '../notifications/notifications.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { buildProjectsService } from './__test-helpers__/build-projects-service'
import { ProjectAuditLogService } from './project-audit-log.service'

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
const OTHER_MANAGER = { id: OTHER_MANAGER_ID, role: 'MANAGER' } as SessionUser
const TEAM_HR = { id: TEAM_HR_ID, role: 'HR' } as SessionUser

type Client = {
  pool: Pool
  svc: DatabaseService
  /** Runs after the whole callback, before COMMIT. */
  park: (() => Promise<void>) | undefined
  /** Set: the next transaction dies of a deadlock after its callback; this runs before the retry. */
  deadlockOnce: (() => Promise<unknown>) | undefined
  /** Set: runs once, between the COMMIT of the next transaction and what its caller does after it. */
  afterCommitOnce: (() => Promise<unknown>) | undefined
}

function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = {
    pool,
    svc,
    park: undefined,
    deadlockOnce: undefined,
    afterCommitOnce: undefined,
  }
  const original = db.transaction.bind(db)
  db.transaction = (async (run: Parameters<typeof original>[0], config) => {
    const beforeRetry = client.deadlockOnce
    client.deadlockOnce = undefined
    try {
      const committed = await original(async (tx) => {
        const result = await run(tx)
        if (beforeRetry) {
          throw Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED })
        }
        await client.park?.()
        return result
      }, config)
      const next = client.afterCommitOnce
      client.afterCommitOnce = undefined
      await next?.()
      return committed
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

const service = (client: Client) => {
  const notify = new NotificationsService(client.svc, { record: () => undefined } as never)
  return buildProjectsService(client.svc, {
    notifications: notify,
    approvals: buildApprovalsService(client.svc, { notifications: notify }),
    projectAuditLogService: new ProjectAuditLogService(client.svc),
  })
}
const addMember = (client: Client, projectId: string, id: string, actor: SessionUser) =>
  service(client).addMember(projectId, id, actor)
const removeMember = (client: Client, id: string, actor: SessionUser) =>
  service(client).removeMember(PROJECT_ID, id, actor)
const changeDrop = (client: Client, dropId = DROP_ID, actor = MANAGER) =>
  service(client).update(PROJECT_ID, { dropId }, actor)
const edit = (client: Client, data: UpdateProjectDto, actor: SessionUser) =>
  service(client).update(PROJECT_ID, data, actor)

/** A foreign transaction on the first client: `write`, then COMMIT when the race releases it. */
const concurrently = (write: (tx: DrizzleTx) => Promise<unknown>) => () =>
  first.svc.db.transaction((tx) => write(tx))
const editProject = (patch: Partial<typeof projects.$inferInsert>) =>
  concurrently((tx) => tx.update(projects).set(patch).where(eq(projects.id, PROJECT_ID)))

async function wipe(): Promise<void> {
  const db = first.svc.db
  // A project made by `create` has an id of its own: found by its senior.
  const made = await db
    .select({ id: projects.id })
    .from(projects)
    .where(inArray(projects.seniorId, USER_IDS))
  const projectIds = [...new Set([...PROJECT_IDS, ...made.map((p) => p.id)])]
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, [...USER_IDS, ...projectIds]))
  await db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
  await db.delete(projectMembers).where(inArray(projectMembers.projectId, projectIds))
  await db.delete(approvals).where(inArray(approvals.subjectId, projectIds))
  await db.delete(projects).where(inArray(projects.id, projectIds))
  await db.delete(documents).where(inArray(documents.ownerId, USER_IDS))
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

async function projectRow() {
  const [row] = await first.svc.db.select().from(projects).where(eq(projects.id, PROJECT_ID))
  return row
}
const dropOf = async () => (await projectRow())?.dropId

/** The audit rows of the project, oldest first. */
const audited = () =>
  first.svc.db
    .select({ actorId: projectAuditLog.actorId, changes: projectAuditLog.changes })
    .from(projectAuditLog)
    .where(eq(projectAuditLog.targetId, PROJECT_ID))
    .orderBy(projectAuditLog.createdAt)

/** Every senior-share proposal of the project: who made it, its status, live or not. */
async function proposals() {
  const rows = await first.svc.db
    .select()
    .from(approvals)
    .where(eq(approvals.subjectId, PROJECT_ID))
  return rows.map((r) => ({ by: r.proposedByUserId, status: r.status, live: !r.supersededAt }))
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
    second.afterCommitOnce = undefined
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
        rate: 1000,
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

  // SR-H-2 of #1719: an edit that leaves the drop alone repeated nothing under the lock.
  describe('update of a money field', () => {
    const refusedPlain = { blocked: true, late: { status: 'rejected', reason: { status: 403 } } }

    it('a MANAGER whose project goes to another, with a new drop share: 403, that share stays', async () => {
      const result = await race(
        () =>
          edit(
            first,
            { managerId: OTHER_MANAGER_ID, dropId: TEAM_DROP_ID, dropSharePercentOverride: 20 },
            ADMIN,
          ),
        () => edit(second, { dropSharePercentOverride: 35 }, MANAGER),
      )
      expect(result).toMatchObject(refusedPlain)
      expect(await projectRow()).toMatchObject({
        managerId: OTHER_MANAGER_ID,
        dropId: TEAM_DROP_ID,
        dropSharePercentOverride: 20,
      })
      // Nothing of the refused edit is audited.
      expect((await audited()).map((r) => r.actorId)).toEqual([ADMIN_ID, ADMIN_ID])
    })

    it('an HR whose team loses the project, with a new rate: 403, that rate stays', async () => {
      await editProject({ dropId: TEAM_DROP_ID, seniorId: FOREIGN_SENIOR_ID })()
      const result = await race(
        () => edit(first, { dropId: DROP_ID, rate: 2000 }, ADMIN),
        () => edit(second, { rate: 500 }, TEAM_HR),
      )
      expect(result).toMatchObject(refusedPlain)
      expect(await projectRow()).toMatchObject({ dropId: DROP_ID, rate: 2000 })
    })

    it('a MANAGER whose project is archived while it waits: 400, no write', async () => {
      const result = await race(editProject({ archivedAt: new Date() }), () =>
        edit(second, { rate: 500 }, MANAGER),
      )
      expect(result).toMatchObject(refused(400, 'PROJECT_ALREADY_ARCHIVED'))
      expect(await projectRow()).toMatchObject({ rate: 1000 })
    })

    it.each([
      ['a MANAGER', MANAGER],
      ['an HR', TEAM_HR],
      ['an ADMIN', ADMIN],
    ])('%s still in scope after the wait: the edit is written', async (_name, actor) => {
      const result = await race(editProject({ name: 'I17162 renamed' }), () =>
        edit(second, { rate: 500 }, actor),
      )
      expect(result).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await projectRow()).toMatchObject({ name: 'I17162 renamed', rate: 500 })
    })

    it('the project goes to another MANAGER before the retry: 403, no write', async () => {
      second.deadlockOnce = editProject({ managerId: OTHER_MANAGER_ID })
      await expect(edit(second, { rate: 500 }, MANAGER)).rejects.toMatchObject({ status: 403 })
      expect(second.deadlockOnce).toBeUndefined()
      expect(await projectRow()).toMatchObject({ rate: 1000 })
    })

    it('the default share and the audit come from the locked row', async () => {
      await first.svc.db
        .update(users)
        .set({ dropSharePercent: 35 })
        .where(eq(users.id, TEAM_DROP_ID))
      const result = await race(
        editProject({ dropId: TEAM_DROP_ID, dropSharePercentOverride: 20 }),
        () => edit(second, { dropSharePercentOverride: 35 }, MANAGER),
      )
      expect(result).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      // 35 is the default of the drop the project has now, so it is a reset; 20 is what it replaced.
      expect(await projectRow()).toMatchObject({ dropSharePercentOverride: null })
      expect(await audited()).toEqual([
        { actorId: MANAGER_ID, changes: { dropSharePercentOverride: { before: 20, after: null } } },
      ])
    })
  })

  describe('the senior-share proposal of an update', () => {
    const propose = (percent: number | null, actor: SessionUser) =>
      edit(second, { rate: 500, seniorSharePercentOverride: percent }, actor)

    it('the project goes to another MANAGER who proposes first: 403, his proposal stays', async () => {
      second.afterCommitOnce = async () => {
        await editProject({ managerId: OTHER_MANAGER_ID })()
        await edit(first, { seniorSharePercentOverride: 20 }, OTHER_MANAGER)
      }
      await expect(propose(35, MANAGER)).rejects.toMatchObject({ status: 403 })
      expect(second.afterCommitOnce).toBeUndefined()
      expect(await proposals()).toEqual([{ by: OTHER_MANAGER_ID, status: 'PENDING', live: true }])
      expect(await told()).toEqual(['4'])
      // The rest of the PATCH was committed, in scope, before the project moved.
      expect(await projectRow()).toMatchObject({
        pendingSeniorSharePercentOverride: 20,
        rate: 500,
      })
    })

    it('the project goes to another MANAGER while the proposal waits: 403, no proposal', async () => {
      let raced: ReturnType<typeof race> | undefined
      second.afterCommitOnce = () =>
        new Promise<void>((proceed) => {
          raced = race(editProject({ managerId: OTHER_MANAGER_ID }), () => {
            proceed()
            return call
          })
        })
      const call = propose(35, MANAGER)
      await expect(call).rejects.toMatchObject({ status: 403 })
      expect(await raced).toMatchObject({ blocked: true })
      expect(await proposals()).toEqual([])
      expect(await told()).toEqual([])
      expect(await projectRow()).toMatchObject({ pendingSeniorSharePercentOverride: null })
    })

    it('the project becomes manager-owned: 400 for an ADMIN too, no proposal', async () => {
      second.afterCommitOnce = editProject({ managerId: SENIOR_ID })
      await expect(propose(35, ADMIN)).rejects.toMatchObject({
        status: 400,
        response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
      })
      expect(await proposals()).toEqual([])
      expect(await told()).toEqual([])
    })

    it('the project stays his: the proposal opens, against the share of the locked row', async () => {
      second.afterCommitOnce = editProject({ seniorSharePercentOverride: 33 })
      await propose(35, MANAGER)
      expect(await proposals()).toEqual([{ by: MANAGER_ID, status: 'PENDING', live: true }])
      expect(await told()).toEqual(['4'])
      expect(await projectRow()).toMatchObject({ pendingSeniorSharePercentOverride: 35 })
      const asked = await first.svc.db
        .select({ data: notifications.data })
        .from(notifications)
        .where(
          and(
            eq(notifications.type, 'SHARE_CONFIRM_REQUIRED'),
            inArray(notifications.userId, USER_IDS),
          ),
        )
      expect(asked).toEqual([
        { data: expect.objectContaining({ previousPercent: 33, proposedPercent: 35 }) },
      ])
    })

    it.each([
      ['a new share', null, 35],
      ['no override', 30, null],
    ])(
      '%s became the active one while the proposal waits: none opens, nobody is told',
      async (_l, active, requested) => {
        await editProject({ seniorSharePercentOverride: active })()
        let raced: ReturnType<typeof race> | undefined
        second.afterCommitOnce = () =>
          new Promise<void>((proceed) => {
            raced = race(editProject({ seniorSharePercentOverride: requested }), () => {
              proceed()
              return call
            })
          })
        const call = propose(requested, MANAGER)
        await call
        expect(await raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
        expect(await proposals()).toEqual([])
        expect(await told()).toEqual([])
        // The rest of the PATCH was committed before.
        expect(await projectRow()).toMatchObject({
          seniorSharePercentOverride: requested,
          pendingSeniorSharePercentOverride: null,
          rate: 500,
        })
      },
    )

    it('the share became the active one: an open proposal of another share stays', async () => {
      await edit(first, { seniorSharePercentOverride: 20 }, ADMIN)
      second.afterCommitOnce = editProject({ seniorSharePercentOverride: 35 })
      await propose(35, MANAGER)
      expect(await proposals()).toEqual([{ by: ADMIN_ID, status: 'PENDING', live: true }])
      expect(await told()).toEqual(['4'])
      expect(await projectRow()).toMatchObject({ pendingSeniorSharePercentOverride: 20 })
    })

    it('clearing an override that is still active is a proposal (control)', async () => {
      await editProject({ seniorSharePercentOverride: 30 })()
      await propose(null, ADMIN)
      expect(await proposals()).toEqual([{ by: ADMIN_ID, status: 'PENDING', live: true }])
      expect(await told()).toEqual(['4'])
    })
  })

  describe('two senior-share proposals at one time (CR-M-1)', () => {
    /** The winner's edit commits at once; his proposal is what parks before COMMIT. */
    const parkedProposal = (data: UpdateProjectDto) => () => {
      const { park } = first
      first.park = undefined
      first.afterCommitOnce = async () => {
        first.park = park
      }
      return edit(first, data, ADMIN)
    }
    /** The MANAGER's edit commits, then his proposal meets the parked one of the ADMIN. */
    async function collide(winner: UpdateProjectDto) {
      let raced: ReturnType<typeof race> | undefined
      second.afterCommitOnce = () =>
        new Promise<void>((proceed) => {
          raced = race(parkedProposal(winner), () => {
            proceed()
            return call
          })
        })
      const call = edit(second, { seniorSharePercentOverride: 35 }, MANAGER)
      await call.catch(() => undefined)
      return raced
    }
    const atOneTime = async () => {
      expect(await collide({ seniorSharePercentOverride: 20 })).toMatchObject({
        blocked: true,
        late: { status: 'fulfilled' },
      })
    }
    const inARow = async () => {
      await edit(first, { seniorSharePercentOverride: 20 }, ADMIN)
      await edit(second, { seniorSharePercentOverride: 35 }, MANAGER)
    }

    it.each([
      ['in a row (control)', inARow],
      ['at one time', atOneTime],
    ])('%s: the second replaces the first, the senior is asked twice', async (_l, run) => {
      await run()
      const made = await proposals()
      expect(made).toHaveLength(2)
      expect(made).toEqual(
        expect.arrayContaining([
          { by: ADMIN_ID, status: 'PENDING', live: false },
          { by: MANAGER_ID, status: 'PENDING', live: true },
        ]),
      )
      expect(await told()).toEqual(['4', '4'])
      expect(await projectRow()).toMatchObject({ pendingSeniorSharePercentOverride: 35 })
    })

    it('the second actor lost the project before his second attempt: 403, the first stays', async () => {
      const raced = await collide({
        managerId: OTHER_MANAGER_ID,
        seniorSharePercentOverride: 20,
      })
      expect(raced).toMatchObject({
        blocked: true,
        late: { status: 'rejected', reason: { status: 403 } },
      })
      expect(await proposals()).toEqual([{ by: ADMIN_ID, status: 'PENDING', live: true }])
      expect(await told()).toEqual(['4'])
      expect(await projectRow()).toMatchObject({ pendingSeniorSharePercentOverride: 20 })
    })
  })

  describe('create against a save of the finance settings (FS-1)', () => {
    const NEW_PROJECT: CreateProjectDto = {
      name: 'I17162 new',
      companyName: 'I17162 new',
      domain: 'Other',
      startDate: '2026-01-01',
      seniorId: FOREIGN_SENIOR_ID,
      rate: 1000,
      currency: 'USD',
      seniorSharePercentOverride: 35,
    }
    const create = () => service(second).create(NEW_PROJECT, ADMIN)
    /** The new project, the only one of its senior: its share and the copy of it. */
    const stored = () =>
      first.svc.db
        .select({
          id: projects.id,
          share: projects.seniorSharePercentOverride,
          mirror: projectFinanceSettings.seniorSharePercentOverride,
        })
        .from(projects)
        .leftJoin(projectFinanceSettings, eq(projectFinanceSettings.projectId, projects.id))
        .where(eq(projects.seniorId, FOREIGN_SENIOR_ID))
    const save = async () =>
      new ProjectFinanceSettingsService(first.svc).upsertProjectFinanceSettings(
        (await stored())[0]!.id,
        { seniorSharePercentOverride: 25 },
        ADMIN,
      )
    const SAVED = [expect.objectContaining({ share: 25, mirror: 25 })]

    it('a save right after the COMMIT stays: the settings are committed with the project', async () => {
      let committed: unknown
      second.afterCommitOnce = async () => {
        committed = await stored()
        await save()
      }
      await create()
      expect(await stored()).toEqual(SAVED)
      expect(committed).toEqual([expect.objectContaining({ share: 35, mirror: 35 })])
    })

    it('a save that inserts the settings row first: the create still answers', async () => {
      let raced: ReturnType<typeof race> | undefined
      second.afterCommitOnce = () =>
        new Promise<void>((proceed) => {
          raced = race(save, () => {
            proceed()
            return call
          })
        })
      const call = create()
      await expect(call).resolves.toMatchObject({ name: NEW_PROJECT.name })
      await raced
      expect(await stored()).toEqual(SAVED)
    })
  })

  describe('two projects with one uploaded logo (backlog 570, 585)', () => {
    const LOGO_ID = '17162000-0000-4000-dd00-000000000001'
    const create = (client: Client, name: string) =>
      service(client).create(
        {
          name,
          companyName: name,
          domain: 'Other',
          startDate: '2026-01-01',
          seniorId: FOREIGN_SENIOR_ID,
          rate: 1000,
          currency: 'USD',
          logoDocumentId: LOGO_ID,
        },
        ADMIN,
      )
    const made = () =>
      first.svc.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .where(eq(projects.seniorId, FOREIGN_SENIOR_ID))
    const logoProject = async () =>
      (await first.svc.db.select().from(documents).where(eq(documents.id, LOGO_ID)))[0]?.projectId

    beforeEach(() =>
      first.svc.db.insert(documents).values({
        id: LOGO_ID,
        ownerId: ADMIN_ID,
        uploadedBy: ADMIN_ID,
        category: 'LOGO',
        name: 'logo.png',
        s3Key: 'spec/17162-logo.png',
        sizeBytes: 1,
        mimeType: 'image/png',
      }),
    )

    it('one after the other: the logo belongs to the first project, the second is refused', async () => {
      const project = await create(first, 'I17162 logo one')
      expect(await logoProject()).toBe(project.id)
      await expect(create(second, 'I17162 logo two')).rejects.toMatchObject({
        status: 400,
        response: { code: 'LOGO_DOCUMENT_WRONG_PROJECT' },
      })
    })

    it('a logo in use from before the binding is not taken from its project', async () => {
      await create(first, 'I17162 logo one')
      await first.svc.db.update(documents).set({ projectId: null }).where(eq(documents.id, LOGO_ID))
      await expect(create(second, 'I17162 logo two')).rejects.toMatchObject({
        status: 400,
        response: { code: 'LOGO_DOCUMENT_WRONG_PROJECT' },
      })
      expect(await logoProject()).toBeNull()
      expect((await made()).map((r) => r.name)).toEqual(['I17162 logo one'])
    })

    it('at one time: the second waits, is refused and leaves no project', async () => {
      const outcome = await race(
        () => create(first, 'I17162 logo one'),
        () => create(second, 'I17162 logo two'),
      )
      expect(outcome).toMatchObject(refused(400, 'LOGO_DOCUMENT_WRONG_PROJECT'))
      const rows = await made()
      expect(rows.map((r) => r.name)).toEqual(['I17162 logo one'])
      expect(await logoProject()).toBe(rows[0]!.id)
    })

    it('an edit binds a file uploaded without a project; a create then cannot take it', async () => {
      await edit(first, { logoDocumentId: LOGO_ID }, ADMIN)
      expect(await logoProject()).toBe(PROJECT_ID)
      await expect(create(second, 'I17162 logo two')).rejects.toMatchObject({
        status: 400,
        response: { code: 'LOGO_DOCUMENT_WRONG_PROJECT' },
      })
      // Cleared and picked again: the file is the project's own.
      await edit(first, { logoDocumentId: null }, ADMIN)
      await edit(first, { logoDocumentId: LOGO_ID }, ADMIN)
      expect(await logoProject()).toBe(PROJECT_ID)
    })

    it('a free file is for the person who uploaded it and for an ADMIN', async () => {
      const taken = {
        status: 400,
        response: { code: 'LOGO_DOCUMENT_NOT_FOUND' },
      }
      await expect(edit(first, { logoDocumentId: LOGO_ID }, MANAGER)).rejects.toMatchObject(taken)
      expect(await logoProject()).toBeNull()
      const uploadedBy = (id: string) =>
        first.svc.db.update(documents).set({ uploadedBy: id }).where(eq(documents.id, LOGO_ID))
      await uploadedBy(MANAGER_ID)
      await edit(first, { logoDocumentId: LOGO_ID }, MANAGER)
      expect(await logoProject()).toBe(PROJECT_ID)
      // Bound, it is the project's: whoever may edit the project may pick it, also in upper case.
      await uploadedBy(ADMIN_ID)
      await edit(first, { logoDocumentId: null }, MANAGER)
      await edit(first, { logoDocumentId: LOGO_ID.toUpperCase() }, MANAGER)
      expect(await logoProject()).toBe(PROJECT_ID)
    })

    it('a re-sent old logo of someone else is no change, in any case of its id', async () => {
      await editProject({ logoDocumentId: LOGO_ID })()
      for (const logoDocumentId of [LOGO_ID, LOGO_ID.toUpperCase()]) {
        await edit(first, { name: 'I17162 renamed', logoDocumentId }, MANAGER)
      }
      expect(await logoProject()).toBeNull()
    })

    it('an edit that waited for a delete of the file is refused', async () => {
      const outcome = await race(
        concurrently((tx) =>
          tx.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, LOGO_ID)),
        ),
        () => edit(second, { logoDocumentId: LOGO_ID }, ADMIN),
      )
      expect(outcome).toMatchObject(refused(400, 'LOGO_DOCUMENT_DELETED'))
      expect(await logoProject()).toBeNull()
    })

    describe('the file is deleted for good', () => {
      const remove = (client: Client) =>
        new DocumentsService(
          client.svc,
          { deleteOrThrow: async () => undefined } as never,
          {} as never,
          {} as never,
        ).hardDelete(ADMIN, LOGO_ID)
      const archive = (deletedAt: Date | null) =>
        first.svc.db.update(documents).set({ deletedAt }).where(eq(documents.id, LOGO_ID))
      const shown = async () => {
        const db = first.svc.db
        const [project] = await db.select().from(projects).where(eq(projects.id, PROJECT_ID))
        const [user] = await db.select().from(users).where(eq(users.id, MANAGER_ID))
        const files = await db.select().from(documents).where(eq(documents.id, LOGO_ID))
        return {
          name: project!.name,
          logo: project!.logoDocumentId,
          avatar: user!.avatarDocumentId,
          files: files.length,
        }
      }
      const keepLogo = (client: Client) =>
        edit(client, { name: 'I17162 renamed', logoDocumentId: LOGO_ID }, ADMIN)

      beforeEach(async () => {
        await edit(first, { logoDocumentId: LOGO_ID }, ADMIN)
        // One file in both columns is enough here: the delete does not look at the category.
        await first.svc.db
          .update(users)
          .set({ avatarDocumentId: LOGO_ID })
          .where(eq(users.id, MANAGER_ID))
        await archive(new Date())
      })

      it('the project and the user that show it are cleared', async () => {
        await remove(second)
        expect(await shown()).toMatchObject({ logo: null, avatar: null, files: 0 })
      })

      it('a refused delete of a live file leaves both', async () => {
        await archive(null)
        await expect(remove(second)).rejects.toMatchObject({
          response: { code: 'DOCUMENT_HARD_DELETE_REQUIRES_SOFT_DELETE' },
        })
        expect(await shown()).toMatchObject({ logo: LOGO_ID, avatar: LOGO_ID, files: 1 })
      })

      it('a save that keeps the logo is first: the delete waits, then clears the project', async () => {
        const outcome = await race(
          () => keepLogo(first),
          () => remove(second),
        )
        expect(outcome).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
        expect(await shown()).toMatchObject({ name: 'I17162 renamed', logo: null, files: 0 })
      })

      it('the delete is first: a save that keeps the logo waits and is refused', async () => {
        const { name } = await shown()
        const outcome = await race(
          () => remove(first),
          () => keepLogo(second),
        )
        expect(outcome).toMatchObject(refused(400, 'LOGO_DOCUMENT_NOT_FOUND'))
        expect(await shown()).toMatchObject({ name, logo: null, files: 0 })
      })

      // A save that shows the file and an archive of it, both committed after the delete cleared the two
      // columns and before it had the lock of the file. One transaction stands for the two here.
      it.each<[string, (tx: DrizzleTx) => Promise<unknown>]>([
        [
          'logo',
          (tx) =>
            tx.update(projects).set({ logoDocumentId: LOGO_ID }).where(eq(projects.id, PROJECT_ID)),
        ],
        [
          'avatar',
          (tx) =>
            tx.update(users).set({ avatarDocumentId: LOGO_ID }).where(eq(users.id, MANAGER_ID)),
        ],
      ])(
        'shown again as the %s while the delete waits: it is cleared as well',
        async (_as, show) => {
          await archive(null)
          await edit(first, { logoDocumentId: null }, ADMIN)
          const db = first.svc.db
          await db.update(users).set({ avatarDocumentId: null }).where(eq(users.id, MANAGER_ID))
          const outcome = await race(
            concurrently(async (tx) => {
              await tx
                .update(documents)
                .set({ deletedAt: new Date() })
                .where(eq(documents.id, LOGO_ID))
              await show(tx)
            }),
            () => remove(second),
          )
          expect(outcome).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
          expect(await shown()).toMatchObject({ logo: null, avatar: null, files: 0 })
        },
      )
    })

    it('an edit while a create takes the file: the edit is refused and changes nothing', async () => {
      const outcome = await race(
        () => create(first, 'I17162 logo one'),
        () => edit(second, { name: 'I17162 renamed', logoDocumentId: LOGO_ID }, ADMIN),
      )
      expect(outcome).toMatchObject(refused(400, 'LOGO_DOCUMENT_WRONG_PROJECT'))
      const [row] = await first.svc.db.select().from(projects).where(eq(projects.id, PROJECT_ID))
      expect(row!.logoDocumentId).toBeNull()
      expect(row!.name).not.toBe('I17162 renamed')
    })
  })

  describe('cancelSeniorShareChange by a MANAGER', () => {
    const cancel = () => service(second).cancelSeniorShareChange(PROJECT_ID, MANAGER)
    beforeEach(async () => {
      await edit(first, { seniorSharePercentOverride: 35 }, ADMIN)
    })

    it.each([
      [
        'goes to another MANAGER',
        { managerId: OTHER_MANAGER_ID },
        refused(403, 'MANAGER_PROJECT_OUT_OF_SCOPE'),
      ],
      ['is archived', { archivedAt: new Date() }, refused(400, 'PROJECT_ALREADY_ARCHIVED')],
    ])('the project %s while it waits: refused, the proposal stays', async (_n, patch, outcome) => {
      const result = await race(editProject(patch), cancel)
      expect(result).toMatchObject(outcome)
      expect(await proposals()).toEqual([{ by: ADMIN_ID, status: 'PENDING', live: true }])
      expect(await projectRow()).toMatchObject({ pendingSeniorSharePercentOverride: 35 })
      expect(await audited()).toEqual([])
    })

    it('the project stays his: the proposal is withdrawn', async () => {
      const result = await race(editProject({ name: 'I17162 renamed' }), cancel)
      expect(result).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect((await proposals()).filter((p) => p.live && p.status === 'PENDING')).toEqual([])
      expect(await projectRow()).toMatchObject({ pendingSeniorSharePercentOverride: null })
      expect((await audited()).map((r) => r.actorId)).toEqual([MANAGER_ID])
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

  describe('the rate and the `updatedAt` its form was opened with', () => {
    const rateOf = async () => (await projectRow())?.rate
    const opened = async () => (await projectRow())!.updatedAt.toISOString()

    it('two saves from the same updatedAt: the second gets 409 and writes nothing', async () => {
      // The column keeps microseconds, the form got whole milliseconds.
      await observer.query(
        `UPDATE projects SET updated_at = updated_at + interval '7 microseconds' WHERE id = $1`,
        [PROJECT_ID],
      )
      const expectedUpdatedAt = await opened()
      const result = await race(
        () => edit(first, { rate: 2000, expectedUpdatedAt }, ADMIN),
        () => edit(second, { rate: 3000, expectedUpdatedAt }, ADMIN),
      )
      expect(result).toMatchObject(refused(409, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'))
      expect(await rateOf()).toBe(2000)
    })

    it('the answer of a save carries the updatedAt the next one needs', async () => {
      const saved = await edit(first, { rate: 2000, expectedUpdatedAt: await opened() }, ADMIN)
      await edit(first, { rate: 3000, expectedUpdatedAt: saved.updatedAt }, ADMIN)
      expect(await rateOf()).toBe(3000)
    })

    it('a save of the finance settings moves the updatedAt: a form opened before it gets 409', async () => {
      const expectedUpdatedAt = await opened()
      await new ProjectFinanceSettingsService(first.svc).upsertProjectFinanceSettings(
        PROJECT_ID,
        { seniorSharePercentOverride: 25 },
        ADMIN,
      )
      const refusal = await captureRejection(() =>
        edit(second, { rate: 3000, expectedUpdatedAt }, ADMIN),
      )
      expect(refusal).toMatchObject({
        status: 409,
        response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
      })
    })

    it('no `expectedUpdatedAt`: the rate is written', async () => {
      await edit(first, { rate: 2000 }, ADMIN)
      await edit(second, { rate: 3000 }, ADMIN)
      expect(await rateOf()).toBe(3000)
    })
  })
})
