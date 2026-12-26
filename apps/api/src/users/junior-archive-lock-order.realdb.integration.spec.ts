/**
 * GitHub #1626 (deadlock bullet) — REAL DB, two interleaved clients.
 *
 * THE CYCLE THIS PINS
 * -------------------
 * Project archive (`ProjectArchiveService.archive`) locks the project FOR UPDATE, then closes its
 * JUNIOR `project_members` rows. JUNIOR user archive (`UserArchiveService.archive`) used to close
 * the junior's `project_members` rows first and only then insert a `project_audit_log` row, whose
 * FK check takes KEY SHARE on the same project. Interleaved, each waited for the other: 40P01.
 * The fix makes the user archive take KEY SHARE on the junior's projects (ascending id) before it
 * touches any `project_members` row, so it waits for the project archive instead.
 *
 * WHY THE DEADLOCK IS COUNTED, NOT JUST "BOTH FINISH"
 * --------------------------------------------------
 * Both methods run inside `withDeadlockRetry`: on the old lock order the victim retries and both
 * calls still resolve. So the spec wraps each client's `db.transaction` and counts rejections that
 * `isDeadlock` recognises; the assertion is that count is 0. Red on the pre-fix lock order: 1.
 *
 * DETERMINISTIC INTERLEAVING
 * --------------------------
 * 1. Client B (user archive) parks inside its `project_member_removed` audit write: by then it
 *    holds the junior's `project_members` row lock (and, with the fix, KEY SHARE on the project).
 * 2. Client A (project archive) starts and the spec waits, bounded, until A's backend is blocked on
 *    a lock (`pg_stat_activity.wait_event_type = 'Lock'`) — pre-fix on the member row, post-fix on
 *    the project row.
 * 3. B is released. Pre-fix: B's audit insert needs KEY SHARE on A's FOR UPDATE row — the cycle.
 *    Post-fix: B finishes, then A does.
 *
 * RUN (never against crm_db — the globalSetup guard blocks that name):
 *   DATABASE_URL=postgresql://crm_user:password@127.0.0.1:5432/crm_scratch_x \
 *     pnpm --filter @crm/api exec vitest run junior-archive-lock-order.realdb.integration
 */
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { DatabaseService } from '../database/database.service'
import { isDeadlock } from '../database/pg-errors'
import { AuditLogService } from './audit-log.service'
import { UserArchiveService } from './user-archive.service'
import { ProjectArchiveService } from '../projects/project-archive.service'
import { ProjectAuditLogService } from '../projects/project-audit-log.service'
import { TeamAuditLogService } from '../teams/team-audit-log.service'
import { projectAuditLog, projectMembers, projects, userAuditLog, users } from '../database/schema'
import * as schema from '../database/schema'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'

// ── Stable id namespace 16260- (#1626) ──────────────────────────────────────
const ADMIN_ID = '16260000-0000-4000-aa00-000000000001'
const SENIOR_ID = '16260000-0000-4000-aa00-000000000002'
const JUNIOR_ID = '16260000-0000-4000-aa00-000000000003'
const PROJECT_ID = '16260000-0000-4000-dd00-000000000001'
const ALL_USER_IDS = [ADMIN_ID, SENIOR_ID, JUNIOR_ID]

const APP_A = 'crm-1626-project-archive'
const APP_B = 'crm-1626-user-archive'

const ADMIN: SessionUser = {
  id: ADMIN_ID,
  email: 'i1626-admin@test.spec',
  displayName: 'I1626 Admin',
  avatarUrl: null,
  role: 'ADMIN',
  seniorSharePercent: 0,
  locale: 'uk',
  legalFullName: null,
}

type Client = { pool: Pool; svc: DatabaseService; deadlocks: number }

/** A client on its own pool, its `db.transaction` wrapped to count 40P01 rejections. */
function makeClient(applicationName: string): Client {
  const pool = new Pool({
    connectionString: process.env['DATABASE_URL'],
    application_name: applicationName,
  })
  const db = drizzle(pool, { schema })
  const client: Client = {
    pool,
    svc: Object.create(DatabaseService.prototype) as DatabaseService,
    deadlocks: 0,
  }
  const original = db.transaction.bind(db)
  db.transaction = (async (...args: Parameters<typeof original>) => {
    try {
      return await original(...args)
    } catch (err) {
      if (isDeadlock(err)) client.deadlocks += 1
      throw err
    }
  }) as typeof db.transaction
  Object.assign(client.svc, { pool, db })
  return client
}

let clientA: Client
let clientB: Client
let observer: Pool

async function wipe(): Promise<void> {
  const db = clientA.svc.db
  await db.delete(projectMembers).where(eq(projectMembers.projectId, PROJECT_ID))
  await db.delete(projectAuditLog).where(eq(projectAuditLog.targetId, PROJECT_ID))
  await db.delete(projects).where(eq(projects.id, PROJECT_ID))
  await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, ALL_USER_IDS))
  await db.delete(users).where(inArray(users.id, ALL_USER_IDS))
}

/** Bounded wait until client A's backend is blocked on a heavyweight lock. */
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

describe.skipIf(!hasDatabaseUrl())(
  '#1626 — project archive vs JUNIOR user archive (real DB)',
  () => {
    beforeAll(async () => {
      await assertRealDbSchema([
        { table: 'project_members', column: 'left_at' },
        { table: 'projects', column: 'archived_at' },
      ])
      clientA = makeClient(APP_A)
      clientB = makeClient(APP_B)
      observer = new Pool({ connectionString: process.env['DATABASE_URL'] })
    })

    beforeEach(async () => {
      await wipe()
      clientA.deadlocks = 0
      clientB.deadlocks = 0
      const db = clientA.svc.db
      await db.insert(users).values([
        {
          id: ADMIN_ID,
          email: 'i1626-admin@test.spec',
          displayName: 'I1626 Admin',
          role: 'ADMIN',
          googleId: `g-${ADMIN_ID}`,
        },
        {
          id: SENIOR_ID,
          email: 'i1626-senior@test.spec',
          displayName: 'I1626 Senior',
          role: 'SENIOR',
          googleId: `g-${SENIOR_ID}`,
        },
        {
          id: JUNIOR_ID,
          email: 'i1626-junior@test.spec',
          displayName: 'I1626 Junior',
          role: 'JUNIOR',
          monthlySalary: '1000.00',
          salaryCurrency: 'USDT',
          googleId: `g-${JUNIOR_ID}`,
        },
      ])
      await db.insert(projects).values({
        id: PROJECT_ID,
        name: 'I1626 Project',
        companyName: 'I1626 Corp',
        domain: 'ai',
        startDate: new Date('2025-01-01'),
        seniorId: SENIOR_ID,
        currency: 'USDT',
        rate: 1000,
      })
      await db.insert(projectMembers).values({ projectId: PROJECT_ID, userId: JUNIOR_ID })
    })

    afterAll(async () => {
      if (clientA) await wipe()
      await clientA?.pool.end()
      await clientB?.pool.end()
      await observer?.end()
    })

    it('both archives finish with no 40P01, and the member row is closed once', async () => {
      // Client B: the user archive, parked inside its first `project_member_removed` audit write.
      let releaseB!: () => void
      const gate = new Promise<void>((r) => (releaseB = r))
      let parkedB!: () => void
      const parked = new Promise<void>((r) => (parkedB = r))
      const realAuditB = new ProjectAuditLogService(clientB.svc)
      const gatedAuditB = Object.create(realAuditB) as ProjectAuditLogService
      gatedAuditB.record = async (...args: Parameters<ProjectAuditLogService['record']>) => {
        if (args[0].action === 'project_member_removed') {
          parkedB()
          await gate
        }
        return realAuditB.record(...args)
      }
      const userArchive = new UserArchiveService(
        clientB.svc,
        new TeamAuditLogService(clientB.svc),
        gatedAuditB,
        new AuditLogService(clientB.svc),
        {} as never, // TeamsService — only the DROP branch calls it
        { cancelShareProposalsInTx: async () => undefined } as never,
      )

      // Client A: the project archive. `findOne` (the response shape) is out of scope here.
      const projectArchive = new ProjectArchiveService(
        clientA.svc,
        new ProjectAuditLogService(clientA.svc),
        {} as never, // UsersService — only unarchive calls it
        { findOne: async () => null } as never,
        { cancelPendingOfProjectsInTx: async () => undefined } as never,
      )

      const b = userArchive.archive(JUNIOR_ID, ADMIN_ID, { id: ADMIN_ID, role: 'ADMIN' })
      await parked
      const a = projectArchive.archive(PROJECT_ID, ADMIN)
      const aBlocked = await waitForLockWait(APP_A)
      releaseB()
      const results = await Promise.allSettled([a, b])

      // The interleaving really happened: A was blocked behind B's locks.
      expect(aBlocked).toBe(true)
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled'])
      expect(clientA.deadlocks + clientB.deadlocks).toBe(0)

      const db = clientA.svc.db
      const project = await db.query.projects.findFirst({ where: eq(projects.id, PROJECT_ID) })
      const junior = await db.query.users.findFirst({ where: eq(users.id, JUNIOR_ID) })
      expect(project?.archivedAt).not.toBeNull()
      expect(junior?.archivedAt).not.toBeNull()
      const open = await db
        .select({ id: projectMembers.id })
        .from(projectMembers)
        .where(and(eq(projectMembers.projectId, PROJECT_ID), isNull(projectMembers.leftAt)))
      expect(open).toHaveLength(0)
      // B committed first; A re-read the member rows under its lock and found them closed.
      const removed = await db
        .select({ id: projectAuditLog.id })
        .from(projectAuditLog)
        .where(
          and(
            eq(projectAuditLog.targetId, PROJECT_ID),
            eq(projectAuditLog.action, 'project_member_removed'),
          ),
        )
      expect(removed).toHaveLength(1)
    }, 20_000)
  },
)
