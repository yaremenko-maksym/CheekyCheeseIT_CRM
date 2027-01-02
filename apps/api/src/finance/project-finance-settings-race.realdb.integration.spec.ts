/**
 * `upsertProjectFinanceSettings` against another write of the same project. REAL DB, two clients.
 *
 * 1. The project was read without a lock and the share was checked on that read only: a project that
 *    became manager-owned while the save waited still took a senior share.
 * 2. The save wrote the settings row first and the project second; the approval of a senior share
 *    takes them the other way round. The two deadlocked and the save answered 500.
 * 3. Two first saves of one project both inserted the settings row: the second answered 500.
 * 4. Two forms opened on the same settings: the second save wrote over the first without a word.
 * 5. The save decided on the role of the session, not on the one the caller has now.
 * 6. The save left no audit row, so nobody could tell who changed the share, and from what.
 *
 * INTERLEAVING, no sleeps: the first client parks while it holds its locks. The save starts on the
 * second one, and the spec waits until its backend is blocked on a lock or the call has settled.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run project-finance-settings-race.realdb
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
  jobDirtyWork,
  notifications,
  projectAuditLog,
  projectFinanceSettings,
  projects,
  users,
} from '../database/schema'
import { NotificationsService } from '../notifications/notifications.service'
import { buildProjectsService } from '../projects/__test-helpers__/build-projects-service'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { ProjectReadService } from '../projects/project-read.service'
import { ProjectShareChangeService } from '../projects/project-share-change.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { ProjectFinanceSettingsService } from './project-finance-settings.service'

// Stable id namespace 17191- (S5, round 19)
const ADMIN_ID = '17191000-0000-4000-aa00-000000000001'
const SENIOR_ID = '17191000-0000-4000-aa00-000000000002'
const MANAGER_ID = '17191000-0000-4000-aa00-000000000003'
const OPERATOR_ID = '17191000-0000-4000-aa00-000000000004'
const USER_IDS = [ADMIN_ID, SENIOR_ID, MANAGER_ID, OPERATOR_ID]
const PROJECT_ID = '17191000-0000-4000-bb00-000000000001'

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as SessionUser
const IMPERSONATED = { ...ADMIN, impersonatorId: OPERATOR_ID } as SessionUser
/** The same two ADMINs the other way round: here the one behind the session has the lower id. */
const IMPERSONATED_BY_LOWER_ID = {
  id: OPERATOR_ID,
  role: 'ADMIN',
  impersonatorId: ADMIN_ID,
} as SessionUser
const SENIOR = { id: SENIOR_ID, role: 'SENIOR' } as SessionUser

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

/** `FOR ... NOWAIT` on a row another transaction holds. */
const PG_LOCK_NOT_AVAILABLE = '55P03'

const APP_SECOND = 'crm-17191-second'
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

/** `winner` calls `park` while it holds its locks; `late` starts on the second client meanwhile. */
async function race(
  winner: (park: () => Promise<void>) => Promise<unknown>,
  late: () => Promise<unknown>,
  whileBlocked: () => Promise<unknown> = async () => undefined,
) {
  let release!: () => void
  const open = new Promise<void>((r) => (release = r))
  let arrive!: () => void
  const reached = new Promise<void>((r) => (arrive = r))
  const won = winner(() => {
    arrive()
    return open
  })
  // A winner refused before it parks never gets there: surface its error, not a timeout.
  await Promise.race([reached, won])
  const started = late()
  const blocked = await blocksOnLock(started)
  const seen = await whileBlocked().catch((err: { code?: string }) => err.code)
  release()
  const [w, l] = await Promise.allSettled([won, started])
  expect(w).toMatchObject({ status: 'fulfilled' })
  return { blocked, late: l, seen }
}

type Settings = Parameters<ProjectFinanceSettingsService['upsertProjectFinanceSettings']>[1]
const save = (client: Client, data: Settings, actor = ADMIN, projectId = PROJECT_ID) =>
  new ProjectFinanceSettingsService(client.svc).upsertProjectFinanceSettings(projectId, data, actor)

const editProject = (patch: Partial<typeof projects.$inferInsert>) =>
  first.svc.db.transaction((tx) =>
    tx.update(projects).set(patch).where(eq(projects.id, PROJECT_ID)),
  )
const editUser = (client: Client, id: string, patch: Partial<typeof users.$inferInsert>) =>
  client.svc.db.transaction((tx) => tx.update(users).set(patch).where(eq(users.id, id)))
const parked = (write: () => Promise<unknown>) => (park: () => Promise<void>) => {
  first.park = park
  return write()
}
/** The first client holds this one row, whatever lock another transaction asks for. */
const holdRow = (table: string, id: string) =>
  parked(() =>
    first.svc.db.transaction((tx) =>
      tx.execute(sql`SELECT 1 FROM ${sql.identifier(table)} WHERE id = ${id} FOR UPDATE`),
    ),
  )
/** 1 when a role change could take the `users` row right now; it throws 55P03 when it would wait. */
const lockForRoleChange = async (id: string) =>
  (await observer.query(`SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE NOWAIT`, [id]))
    .rowCount

const projectsService = () => {
  const notify = new NotificationsService(first.svc, { record: () => undefined } as never)
  const approvalsSvc = buildApprovalsService(first.svc, { notifications: notify })
  const audit = new ProjectAuditLogService(first.svc)
  return { notify, approvalsSvc, audit }
}

/** The real approval, parked between its lock of the project and its write of the settings row. */
const approve = (park: () => Promise<void>) => {
  const { notify, approvalsSvc, audit } = projectsService()
  const facade = buildProjectsService(first.svc, {
    notifications: notify,
    approvals: approvalsSvc,
    projectAuditLogService: audit,
  })
  const shareChange = (facade as unknown as { shareChange: ProjectShareChangeService }).shareChange
  const sync = shareChange.syncFinanceSettingsOverride.bind(shareChange)
  shareChange.syncFinanceSettingsOverride = async (...args) => {
    await park()
    return sync(...args)
  }
  return facade.approveSeniorShareChange(PROJECT_ID, SENIOR)
}

/** The share of the project, its mirror and how many settings rows there are. */
async function stored() {
  const db = first.svc.db
  const [project] = await db.select().from(projects).where(eq(projects.id, PROJECT_ID))
  const rows = await db
    .select()
    .from(projectFinanceSettings)
    .where(eq(projectFinanceSettings.projectId, PROJECT_ID))
  return {
    share: project?.seniorSharePercentOverride,
    mirror: rows[0]?.seniorSharePercentOverride,
    rows: rows.length,
  }
}

/** The audit rows of the project, oldest first. */
const audited = () =>
  first.svc.db
    .select({
      actorId: projectAuditLog.actorId,
      action: projectAuditLog.action,
      changes: projectAuditLog.changes,
    })
    .from(projectAuditLog)
    .where(eq(projectAuditLog.targetId, PROJECT_ID))
    .orderBy(asc(projectAuditLog.createdAt))
const shareEdit = (before: number | null, after: number | null, actorId = ADMIN_ID) => ({
  actorId,
  action: 'project_edited',
  changes: { seniorSharePercentOverride: { before, after } },
})

async function wipe(): Promise<void> {
  const db = first.svc.db
  await db.delete(jobDirtyWork).where(inArray(jobDirtyWork.entityId, [...USER_IDS, PROJECT_ID]))
  await db.delete(notifications).where(inArray(notifications.userId, USER_IDS))
  await db.delete(approvals).where(eq(approvals.subjectId, PROJECT_ID))
  await db.delete(projects).where(eq(projects.id, PROJECT_ID))
  await db.delete(users).where(inArray(users.id, USER_IDS))
}

describe.skipIf(!hasDatabaseUrl())('finance settings that race another write (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'project_finance_settings', column: 'updated_by' }])
    first = makeClient('crm-17191-first')
    second = makeClient(APP_SECOND)
    observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
  })

  beforeEach(async () => {
    first.park = undefined
    second.deadlockOnce = undefined
    await wipe()
    const user = (id: string, role: SessionUser['role']) => ({
      id,
      role,
      email: `i17191-${id}@test.spec`,
      displayName: `I17191 ${id.slice(-1)}`,
      googleId: `g-${id}`,
      technicalRoles: role === 'SENIOR' ? SENIOR_TECHNICAL_ROLES : [],
    })
    await first.svc.db
      .insert(users)
      .values([
        user(ADMIN_ID, 'ADMIN'),
        user(SENIOR_ID, 'SENIOR'),
        user(MANAGER_ID, 'MANAGER'),
        user(OPERATOR_ID, 'ADMIN'),
      ])
    await first.svc.db.insert(projects).values({
      id: PROJECT_ID,
      name: 'I17191 project',
      companyName: 'I17191',
      domain: 'OTHER',
      seniorId: SENIOR_ID,
      status: 'ACTIVE',
      startDate: new Date('2026-01-01'),
      rate: 1000,
    })
  })

  afterAll(async () => {
    await wipe()
    await Promise.all([first.pool.end(), second.pool.end(), observer.end()])
  })

  const FORBIDDEN = {
    status: 'rejected',
    reason: {
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    },
  }
  /** `managerId` = `seniorId`: the project is manager-owned. */
  const becomesManagerOwned = () => editProject({ managerId: SENIOR_ID })

  it('the project became manager-owned while the save waited: 400, nothing written', async () => {
    const raced = await race(parked(becomesManagerOwned), () =>
      save(second, { seniorSharePercentOverride: 40 }),
    )
    expect(raced).toMatchObject({ blocked: true, late: FORBIDDEN })
    expect(await stored()).toMatchObject({ share: null, rows: 0 })
  })

  it('it got another manager instead (control): the save waits and is written', async () => {
    const raced = await race(
      parked(() => editProject({ managerId: MANAGER_ID })),
      () => save(second, { seniorSharePercentOverride: 40 }),
    )
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
    expect(await stored()).toEqual({ share: 40, mirror: 40, rows: 1 })
  })

  it('it became manager-owned before the retry after a deadlock: 400, nothing written', async () => {
    second.deadlockOnce = becomesManagerOwned
    const [late] = await Promise.allSettled([save(second, { seniorSharePercentOverride: 40 })])
    expect(late).toMatchObject(FORBIDDEN)
    expect(await stored()).toMatchObject({ share: null, rows: 0 })
  })

  describe('the caller changes while the save waits', () => {
    const archived = { archivedAt: new Date('2026-12-01') }
    const plain = { status: 403, response: { statusCode: 403, message: 'Forbidden' } }
    const noRights = { status: 403, response: { code: 'FORBIDDEN_INSUFFICIENT_ROLE' } }

    it.each([
      ['an ADMIN who is a MANAGER by now', ADMIN, ADMIN_ID, { role: 'MANAGER' }, plain],
      ['an ADMIN who is an HR by now', ADMIN, ADMIN_ID, { role: 'HR' }, plain],
      ['an archived ADMIN', ADMIN, ADMIN_ID, archived, noRights],
      ['an impersonated ADMIN archived by now', IMPERSONATED, ADMIN_ID, archived, noRights],
      ['an operator who is an HR by now', IMPERSONATED, OPERATOR_ID, { role: 'HR' }, noRights],
      ['an archived operator', IMPERSONATED, OPERATOR_ID, archived, noRights],
    ] as const)('%s: 403, nothing written', async (_l, actor, id, change, reason) => {
      const raced = await race(
        parked(() => editUser(first, id, change)),
        () => save(second, { seniorSharePercentOverride: 40 }, actor),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'rejected', reason } })
      expect(await stored()).toMatchObject({ share: null, rows: 0 })
      expect(await audited()).toEqual([])
    })

    it('a caller without the role gets one answer for a known and an unknown project', async () => {
      await editUser(first, ADMIN_ID, { role: 'HR' })
      const unknown = '17191000-0000-4000-bb00-0000000000ff'
      for (const projectId of [PROJECT_ID, unknown]) {
        const data = { seniorSharePercentOverride: 40 }
        await expect(save(second, data, ADMIN, projectId)).rejects.toMatchObject(plain)
      }
    })

    it.each([
      ['the caller', ADMIN, ADMIN_ID],
      ['the ADMIN behind him', IMPERSONATED, OPERATOR_ID],
    ] as const)('a role change of %s waits for the save', async (_l, actor, id) => {
      const raced = await race(
        parked(() => save(first, { seniorSharePercentOverride: 40 }, actor)),
        () => editUser(second, id, { role: 'HR' }),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
      expect(await stored()).toEqual({ share: 40, mirror: 40, rows: 1 })
    })
  })

  it('a save against the approval of a senior share: no deadlock, both succeed', async () => {
    await save(first, { seniorSharePercentOverride: 20 })
    const { notify, approvalsSvc, audit } = projectsService()
    const read = {} as ProjectReadService
    await new ProjectShareChangeService(
      first.svc,
      approvalsSvc,
      read,
      audit,
      notify,
    ).proposeSeniorShareChange(PROJECT_ID, SENIOR_ID, 35, ADMIN, 'I17191', undefined)
    const raced = await race(approve, () => save(second, { seniorSharePercentOverride: 25 }))
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
    // The save came second, so its values stay, in both tables.
    expect(await stored()).toEqual({ share: 25, mirror: 25, rows: 1 })
  })

  it('a save without the share against the approval of 35 %: both rows end at 35, both succeed', async () => {
    await save(first, { seniorSharePercentOverride: 20 })
    const { notify, approvalsSvc, audit } = projectsService()
    const read = {} as ProjectReadService
    await new ProjectShareChangeService(
      first.svc,
      approvalsSvc,
      read,
      audit,
      notify,
    ).proposeSeniorShareChange(PROJECT_ID, SENIOR_ID, 35, ADMIN, 'I17191', undefined)
    const raced = await race(approve, () => save(second, {}))
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
    // CR-L-1: the left-out share is read under the project lock, after the approval committed 35.
    expect(await stored()).toEqual({ share: 35, mirror: 35, rows: 1 })
  })

  it('two first saves at one time: one row, the second replaces the first', async () => {
    const raced = await race(
      parked(() => save(first, { seniorSharePercentOverride: 20 })),
      () => save(second, { seniorSharePercentOverride: 25 }),
    )
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' } })
    expect(await stored()).toEqual({ share: 25, mirror: 25, rows: 1 })
    // `before` of the second row is what the first save committed while the second one waited.
    expect(await audited()).toEqual([shareEdit(null, 20), shareEdit(20, 25)])
  })

  // A retry after a deadlock hides a wrong order, so the order itself is asked for: while the save
  // waits for the one row, it must not hold the next one yet.
  it.each([
    ['the user', 'users', ADMIN_ID, 'projects', 'id'],
    ['the project', 'projects', PROJECT_ID, 'project_finance_settings', 'project_id'],
  ])('a save that waits for %s holds no row of the next table', async (_, held, id, next, key) => {
    await save(first, { seniorSharePercentOverride: 20 })
    const raced = await race(
      holdRow(held, id),
      () => save(second, { seniorSharePercentOverride: 25 }),
      async () =>
        (
          await observer.query(`SELECT 1 FROM ${next} WHERE ${key} = $1 FOR UPDATE NOWAIT`, [
            PROJECT_ID,
          ])
        ).rowCount,
    )
    expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' }, seen: 1 })
  })

  it.each([
    ['the caller', ADMIN_ID],
    ['the ADMIN behind him', OPERATOR_ID],
  ])('a save that waits for the project holds the users row of %s', async (_, id) => {
    const raced = await race(
      holdRow('projects', PROJECT_ID),
      () => save(second, { seniorSharePercentOverride: 25 }, IMPERSONATED),
      () => lockForRoleChange(id),
    )
    expect(raced).toMatchObject({
      blocked: true,
      late: { status: 'fulfilled' },
      seen: PG_LOCK_NOT_AVAILABLE,
    })
  })

  // ADMIN_ID is the lower of the two ids, so it is the first lock whoever of them is the caller.
  it.each([
    ['after', IMPERSONATED],
    ['before', IMPERSONATED_BY_LOWER_ID],
  ])(
    'the id of the ADMIN behind the session sorts %s the one of the caller: the lower id is locked first',
    async (_, actor) => {
      const raced = await race(
        holdRow('users', ADMIN_ID),
        () => save(second, { seniorSharePercentOverride: 25 }, actor),
        () => lockForRoleChange(OPERATOR_ID),
      )
      expect(raced).toMatchObject({ blocked: true, late: { status: 'fulfilled' }, seen: 1 })
    },
  )

  describe('who saved the share, and what changed', () => {
    it.each([
      ['a plain session: the caller', ADMIN, ADMIN_ID],
      ['an impersonated one: the ADMIN behind it', IMPERSONATED, OPERATOR_ID],
      ['the same with the ids the other way round', IMPERSONATED_BY_LOWER_ID, ADMIN_ID],
    ])('%s is in updated_by and in the audit row', async (_, actor, author) => {
      await save(first, { seniorSharePercentOverride: 40 }, actor)
      const rows = await first.svc.db
        .select({ updatedBy: projectFinanceSettings.updatedBy })
        .from(projectFinanceSettings)
        .where(eq(projectFinanceSettings.projectId, PROJECT_ID))
      expect(rows).toEqual([{ updatedBy: author }])
      expect(await audited()).toEqual([shareEdit(null, 40, author)])
    })

    it('a save that leaves the share as it is writes no audit row; null that clears it does', async () => {
      await save(first, { seniorSharePercentOverride: 40 })
      await save(first, { seniorSharePercentOverride: 40 })
      await save(first, {})
      expect(await audited()).toEqual([shareEdit(null, 40)])
      await save(first, { seniorSharePercentOverride: null })
      expect(await audited()).toEqual([shareEdit(null, 40), shareEdit(40, null)])
    })

    it('a save that runs again after a deadlock leaves one audit row', async () => {
      second.deadlockOnce = async () => undefined
      await save(second, { seniorSharePercentOverride: 40 })
      expect(await audited()).toEqual([shareEdit(null, 40)])
    })
  })

  const STALE = {
    status: 'rejected',
    reason: { status: 409, response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' } },
  }

  it('two saves from the same updatedAt: the second answers 409 and writes nothing', async () => {
    const opened = await save(first, { seniorSharePercentOverride: 20 })
    // The column keeps microseconds, the form got whole milliseconds.
    await observer.query(
      `UPDATE project_finance_settings SET updated_at = updated_at + interval '7 microseconds'
        WHERE project_id = $1`,
      [PROJECT_ID],
    )
    const expectedUpdatedAt = opened!.updatedAt.toISOString()
    const raced = await race(
      parked(() => save(first, { seniorSharePercentOverride: 30, expectedUpdatedAt })),
      () => save(second, { seniorSharePercentOverride: 25, expectedUpdatedAt }),
    )
    expect(raced).toMatchObject({ blocked: true, late: STALE })
    expect(await stored()).toEqual({ share: 30, mirror: 30, rows: 1 })
  })

  it('a form opened before the first settings: null passes while there are none, then 409', async () => {
    const [stale] = await Promise.allSettled([
      save(first, { seniorSharePercentOverride: 1, expectedUpdatedAt: '2026-01-01T00:00:00.000Z' }),
    ])
    expect(stale).toMatchObject(STALE)
    await save(first, { seniorSharePercentOverride: 30, expectedUpdatedAt: null })
    const [late] = await Promise.allSettled([
      save(second, { seniorSharePercentOverride: 40, expectedUpdatedAt: null }),
    ])
    expect(late).toMatchObject(STALE)
    expect(await stored()).toEqual({ share: 30, mirror: 30, rows: 1 })
  })
})
