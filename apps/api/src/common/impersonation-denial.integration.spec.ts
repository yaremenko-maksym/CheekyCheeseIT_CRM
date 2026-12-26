/**
 * Backlog 215 on a real Postgres: a consent decision refused under "log in as"
 * leaves exactly one `user_audit_log` row (actor = real operator, target =
 * impersonated employee, code + route), and that row persists although the
 * request fails with 403. Covers the two transaction-based paths (project and
 * share decisions open `db.transaction` after the guard); the denial is written
 * before that transaction, on the base handle, so no rollback can take it.
 * Per-site unit doubles: `impersonation-denial.spec.ts`.
 */
import { HttpException } from '@nestjs/common'
import { drizzle } from 'drizzle-orm/node-postgres'
import { and, eq, inArray } from 'drizzle-orm'
import { Pool } from 'pg'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'

import type { DatabaseService } from '../database/database.service'
import * as schema from '../database/schema'
import { userAuditLog, users } from '../database/schema'
import { ProjectDraftService } from '../projects/project-draft.service'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SeniorShareChangeService } from '../users/senior-share-change.service'

// Id space: a2150000-**-4215-b**-**
const ADMIN_ID = 'a2150000-0000-4215-b000-000000000001'
const SENIOR_ID = 'a2150000-0000-4215-b000-000000000002'
const ALL_IDS = [ADMIN_ID, SENIOR_ID]
const PROJECT_ID = 'a2150000-0000-4215-b000-0000000000ff'

const impersonatedSenior: SessionUser = {
  id: SENIOR_ID,
  email: 'd215-senior@test.spec',
  displayName: 'SENIOR',
  avatarUrl: null,
  role: 'SENIOR',
  seniorSharePercent: 26,
  impersonatorId: ADMIN_ID,
  locale: 'uk',
}

describe.skipIf(!hasDatabaseUrl())('impersonation denial audit row persists (backlog 215)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>
  let drafts: ProjectDraftService
  let shares: SeniorShareChangeService

  const deniedRows = () =>
    db
      .select()
      .from(userAuditLog)
      .where(
        and(eq(userAuditLog.targetId, SENIOR_ID), eq(userAuditLog.action, 'impersonation_denied')),
      )

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'user_audit_log', column: 'action' }])
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema })
    const dbService = { db } as unknown as DatabaseService
    // The guard is the first statement: the other collaborators are never reached.
    drafts = new ProjectDraftService(dbService, {} as never, {} as never, {} as never)
    shares = new SeniorShareChangeService(
      dbService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )

    await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, ALL_IDS))
    await db.delete(users).where(inArray(users.id, ALL_IDS))
    await db.insert(users).values([
      { id: ADMIN_ID, email: 'd215-admin@test.spec', displayName: 'ADMIN', role: 'ADMIN' },
      { id: SENIOR_ID, email: 'd215-senior@test.spec', displayName: 'SENIOR', role: 'SENIOR' },
    ])
  }, 30_000)

  afterEach(async () => {
    await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, ALL_IDS))
  })

  afterAll(async () => {
    await db.delete(userAuditLog).where(inArray(userAuditLog.targetId, ALL_IDS))
    await db.delete(users).where(inArray(users.id, ALL_IDS))
    await pool.end()
  })

  async function expect403(p: Promise<unknown>, code: string): Promise<void> {
    const err = await p.then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(403)
    expect((err as HttpException).getResponse()).toMatchObject({ code })
  }

  it('POST /projects/:id/approve — 403 and one persisted row with actor, target, code, path', async () => {
    await expect403(
      drafts.approveDraft(PROJECT_ID, impersonatedSenior),
      'PROJECT_DECISION_IMPERSONATION',
    )

    const rows = await deniedRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      actorId: ADMIN_ID,
      targetId: SENIOR_ID,
      action: 'impersonation_denied',
      changes: {
        code: { before: null, after: 'PROJECT_DECISION_IMPERSONATION' },
        path: { before: null, after: 'POST /projects/:id/approve' },
      },
    })
  })

  it('POST /users/:id/senior-share/reject — 403 and one persisted row', async () => {
    await expect403(
      shares.rejectSeniorShareChange(SENIOR_ID, 'reason', impersonatedSenior),
      'SHARE_DECISION_IMPERSONATION',
    )

    const rows = await deniedRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      actorId: ADMIN_ID,
      targetId: SENIOR_ID,
      changes: {
        code: { before: null, after: 'SHARE_DECISION_IMPERSONATION' },
        path: { before: null, after: 'POST /users/:id/senior-share/reject' },
      },
    })
  })
})
