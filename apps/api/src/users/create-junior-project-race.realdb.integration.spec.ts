/**
 * A JUNIOR created on a project vs the other writes of that project. REAL DB, two clients.
 *
 * His `project_members` row was inserted after the creation had committed, with no lock and, for an
 * ADMIN, no check: two creations at once, or a creation and a project add, left two active JUNIORs on
 * one project, each accruing a salary. A MANAGER could also staff a project that was archived or given
 * to another manager while his creation ran. Now the row is written in the creating transaction, under
 * a lock on the project, and a refusal leaves nothing behind.
 *
 * INTERLEAVING, no sleeps: the first transaction parks after its whole callback, before COMMIT. The
 * second write starts, and the spec waits until its backend is blocked on a lock or the call has
 * settled.
 *
 * RUN (never against crm_db, the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run create-junior-project-race.realdb.integration.spec
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull, like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import {
  projectMembers,
  projects,
  teamMembers,
  teams,
  userAuditLog,
  userEmails,
  users,
} from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SENIOR_TECHNICAL_ROLES } from '../test/senior-technical-roles'
import { AuditLogService } from './audit-log.service'
import { UsersService } from './users.service'

// Stable id namespace 17190- (S5, fix round 16, CR-H-2)
const userId = (n: number) => `17190000-0000-4000-aa00-00000000000${n}`
const ADMIN_ID = userId(1)
const MANAGER_ID = userId(2)
const OTHER_MANAGER_ID = userId(3)
const SENIOR_ID = userId(4)
const FOREIGN_SENIOR_ID = userId(5)
const HR_ID = userId(6)
const SEEDED_JUNIOR_ID = userId(7)
const TEAM_ID = '17190000-0000-4000-cc00-000000000001'
const PROJECT_ID = '17190000-0000-4000-bb00-00000000000a'
const MISSING_PROJECT_ID = '17190000-0000-4000-bb00-00000000000f'
const EMAIL_PREFIX = 'i17190-'

const ADMIN = { id: ADMIN_ID, role: 'ADMIN' } as const
const MANAGER = { id: MANAGER_ID, role: 'MANAGER' } as const
const HR = { id: HR_ID, role: 'HR' } as const

type Client = {
  pool: Pool
  svc: DatabaseService
  /** Runs after the whole callback, before COMMIT. */
  park: (() => Promise<void>) | undefined
}

function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const svc = Object.create(DatabaseService.prototype) as DatabaseService
  const client: Client = { pool, svc, park: undefined }
  const original = db.transaction.bind(db)
  db.transaction = ((run: Parameters<typeof original>[0], config) =>
    original(async (tx) => {
      const result = await run(tx)
      await client.park?.()
      return result
    }, config)) as typeof db.transaction
  Object.assign(svc, { pool, db })
  return client
}

const APP_SECOND = 'crm-17190-second'
let first: Client
let second: Client
let observer: Pool
/** Who an invite mail went to. */
let invited: string[] = []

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

const work = (name: string) => `${EMAIL_PREFIX}${name}@test.spec`
const personal = (name: string) => `${EMAIL_PREFIX}${name}-home@test.spec`

function createJunior(
  client: Client,
  name: string,
  actor: { id: string; role: SessionUser['role'] },
  projectId = PROJECT_ID,
) {
  const inviteMailer = { sendInvite: async ({ to }: { to: string }) => void invited.push(to) }
  const unused = {} as never
  const service = new UsersService(
    client.svc,
    unused,
    new AuditLogService(client.svc),
    unused,
    unused,
    unused,
    unused,
    inviteMailer as never,
    unused,
    unused,
    {} as never,
  )
  return service.createUser({
    email: work(name),
    personalEmail: personal(name),
    displayName: name,
    role: 'JUNIOR',
    monthlySalary: 1000,
    projectId,
    actorId: actor.id,
    actorRole: actor.role,
    impersonatorId: undefined,
  })
}

/** A foreign transaction on the first client: `write`, then COMMIT when the race releases it. */
const concurrently = (write: (tx: DrizzleTx) => Promise<unknown>) => () =>
  first.svc.db.transaction((tx) => write(tx))
const editProject = (patch: Partial<typeof projects.$inferInsert>) =>
  concurrently((tx) => tx.update(projects).set(patch).where(eq(projects.id, PROJECT_ID)))
const seatSeeded = { projectId: PROJECT_ID, userId: SEEDED_JUNIOR_ID }

/** A project add as `addMember` does it: the project lock, the active members, the row. */
async function projectAdd(tx: DrizzleTx): Promise<number> {
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, PROJECT_ID))
    .for('no key update')
  const seated = await tx
    .select({ id: projectMembers.id })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, PROJECT_ID), isNull(projectMembers.leftAt)))
  if (!seated.length) await tx.insert(projectMembers).values(seatSeeded)
  return seated.length
}

/** The names of the active members of the project. */
async function active(): Promise<string[]> {
  const rows = await first.svc.db
    .select({ name: users.displayName })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, PROJECT_ID), isNull(projectMembers.leftAt)))
  return rows.map((r) => r.name).sort()
}

/**
 * Every trace of the created users. Audit rows, notifications and invites hang on these by foreign
 * key, so the audit rows are read too only to prove the winner's one is there.
 */
async function traces() {
  const db = first.svc.db
  const created = like(users.email, `${EMAIL_PREFIX}%`)
  const userRows = await db.select({ name: users.displayName }).from(users).where(created)
  const emails = await db
    .select({ email: userEmails.email })
    .from(userEmails)
    .where(like(userEmails.email, `${EMAIL_PREFIX}%`))
  const audit = await db
    .select({ name: users.displayName })
    .from(userAuditLog)
    .innerJoin(users, eq(users.id, userAuditLog.targetId))
    .where(created)
  return {
    users: userRows.map((r) => r.name).sort(),
    emails: emails.map((r) => r.email).sort(),
    audit: audit.map((r) => r.name).sort(),
    invited: [...invited].sort(),
  }
}
const only = (...names: string[]) => ({
  users: names,
  emails: names.flatMap((n) => [personal(n), work(n)]).sort(),
  audit: names,
  invited: names.map(personal),
})

async function wipe(): Promise<void> {
  const db = first.svc.db
  await db.delete(projectMembers).where(eq(projectMembers.projectId, PROJECT_ID))
  await db.delete(projects).where(eq(projects.id, PROJECT_ID))
  await db.delete(teamMembers).where(eq(teamMembers.teamId, TEAM_ID))
  await db.delete(teams).where(eq(teams.id, TEAM_ID))
  await db.delete(users).where(like(users.email, `${EMAIL_PREFIX}%`))
  await db.delete(users).where(
    inArray(
      users.id,
      [1, 2, 3, 4, 5, 6, 7].map((n) => userId(n)),
    ),
  )
}

describe.skipIf(!hasDatabaseUrl())('creating a JUNIOR on a project (real DB)', () => {
  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'project_members', column: 'left_at' }])
    first = makeClient('crm-17190-first')
    second = makeClient(APP_SECOND)
    observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
  })

  beforeEach(async () => {
    first.park = undefined
    invited = []
    await wipe()
    const db = first.svc.db
    const user = (id: string, role: SessionUser['role']) => ({
      id,
      role,
      email: `s17190-${id}@test.spec`,
      displayName: `seeded ${role}`,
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
        user(HR_ID, 'HR'),
        user(SEEDED_JUNIOR_ID, 'JUNIOR'),
      ])
    await db.insert(teams).values({ id: TEAM_ID, name: 'I17190 team' })
    await db.insert(teamMembers).values([
      { teamId: TEAM_ID, userId: SENIOR_ID },
      { teamId: TEAM_ID, userId: HR_ID },
    ])
    await db.insert(projects).values({
      id: PROJECT_ID,
      name: 'I17190 project',
      companyName: 'I17190',
      domain: 'OTHER',
      seniorId: SENIOR_ID,
      managerId: MANAGER_ID,
      status: 'ACTIVE',
      startDate: new Date('2026-01-01'),
      rate: 1000,
    })
  })

  afterAll(async () => {
    await wipe()
    await Promise.all([first.pool.end(), second.pool.end(), observer.end()])
  })

  it.each([
    ['ADMIN', ADMIN],
    ['MANAGER', MANAGER],
  ])(
    'two creations at once by the %s: the second gets 400 and leaves nothing',
    async (_l, actor) => {
      const result = await race(
        () => createJunior(first, 'one', actor),
        () => createJunior(second, 'two', actor),
      )
      expect(result).toMatchObject(refused(400, 'PROJECT_HAS_ACTIVE_JUNIOR'))
      expect(await active()).toEqual(['one'])
      expect(await traces()).toEqual(only('one'))
    },
  )

  it.each([
    ['ADMIN', ADMIN],
    ['MANAGER', MANAGER],
  ])('a project add commits first: the creation by the %s gets 400', async (_l, actor) => {
    const result = await race(concurrently(projectAdd), () => createJunior(second, 'late', actor))
    expect(result).toMatchObject(refused(400, 'PROJECT_HAS_ACTIVE_JUNIOR'))
    expect(await active()).toEqual(['seeded JUNIOR'])
    expect(await traces()).toEqual(only())
  })

  it('a creation commits first: the project add waits and sees the new JUNIOR', async () => {
    const result = await race(
      () => createJunior(first, 'one', ADMIN),
      () => second.svc.db.transaction(projectAdd),
    )
    expect(result).toEqual({ blocked: true, late: { status: 'fulfilled', value: 1 } })
    expect(await active()).toEqual(['one'])
  })

  it.each([
    [
      'a MANAGER, the project is archived',
      MANAGER,
      { archivedAt: new Date('2026-12-01') },
      refused(400, 'PROJECT_ALREADY_ARCHIVED'),
    ],
    [
      'a MANAGER, the project goes to another manager',
      MANAGER,
      { managerId: OTHER_MANAGER_ID },
      refused(403, 'MANAGER_PROJECT_OUT_OF_SCOPE'),
    ],
    [
      'an HR, his team loses the project',
      HR,
      { seniorId: FOREIGN_SENIOR_ID },
      refused(403, 'PROJECT_NOT_IN_YOUR_TEAMS'),
    ],
  ])('%s while the creation waits: refused, nothing left', async (_l, actor, patch, outcome) => {
    const result = await race(editProject(patch), () => createJunior(second, 'late', actor))
    expect(result).toMatchObject(outcome)
    expect(await active()).toEqual([])
    expect(await traces()).toEqual(only())
  })

  it('an ADMIN creates on a project with an active JUNIOR: 400, nothing left', async () => {
    await first.svc.db.insert(projectMembers).values(seatSeeded)
    await expect(createJunior(first, 'late', ADMIN)).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_HAS_ACTIVE_JUNIOR' },
    })
    expect(await active()).toEqual(['seeded JUNIOR'])
    expect(await traces()).toEqual(only())
  })

  it('an ADMIN creates on a project that does not exist: 404, nothing left', async () => {
    await expect(createJunior(first, 'late', ADMIN, MISSING_PROJECT_ID)).rejects.toMatchObject({
      status: 404,
      response: { code: 'PROJECT_NOT_FOUND' },
    })
    expect(await traces()).toEqual(only())
  })

  it('the last JUNIOR left and an HR is on the project: the new JUNIOR joins', async () => {
    await first.svc.db.insert(projectMembers).values([
      { ...seatSeeded, leftAt: new Date('2026-11-01') },
      { projectId: PROJECT_ID, userId: HR_ID },
    ])
    await createJunior(first, 'one', MANAGER)
    expect(await active()).toEqual(['one', 'seeded HR'])
    expect(await traces()).toEqual(only('one'))
  })
})
