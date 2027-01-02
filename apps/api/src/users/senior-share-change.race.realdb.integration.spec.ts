/**
 * Backlog 568: `proposeSeniorShareChangeInTx` locks the person's `users` row before it opens the
 * approval. Its callers lock the same row earlier, so a race through them cannot show that this
 * lock works. These races call the method itself, with an `existing` read before the wait.
 *
 * Without the lock the second of two proposals breaks the unique index on live approvals, and a
 * proposal opens on a person archived meanwhile.
 *
 * DB-SKIP-GUARD: `describe.skipIf(!hasDatabaseUrl())`; a set-but-unusable DATABASE_URL fails
 * `beforeAll` loudly.
 */
import { eq, inArray } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { buildApprovalsService } from '../approvals/__test-helpers__/build-approvals-service'
import type { DatabaseService } from '../database/database.service'
import { approvals, users } from '../database/schema'
import * as schema from '../database/schema'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { lockRace } from '../test/lock-race'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { SeniorShareChangeService } from './senior-share-change.service'

const APP_NAME = 'senior-share-change-race'
const ADMIN_ID = '5c5b0000-0000-4000-aa00-000000000001'
const SENIOR_ID = '5c5b0000-0000-4000-aa00-000000000002'
const IDS = [ADMIN_ID, SENIOR_ID]
const ACTIVE = 40

describe.skipIf(!hasDatabaseUrl())('proposeSeniorShareChangeInTx under its own lock', () => {
  let pool: Pool
  let raw: Pool
  let db: DatabaseService['db']
  let service: SeniorShareChangeService

  const existing = { id: SENIOR_ID, archivedAt: null, seniorSharePercent: ACTIVE }
  const propose = (percent: number) =>
    db.transaction((tx) => service.proposeSeniorShareChangeInTx(tx, existing, percent, ADMIN_ID))
  // The live proposal comes last (nulls sort last). Two `created_at` can share a millisecond.
  const proposals = () =>
    db
      .select({ status: approvals.status, superseded: approvals.supersededAt })
      .from(approvals)
      .where(eq(approvals.subjectId, SENIOR_ID))
      .orderBy(approvals.supersededAt)
  const pendingPercent = async () =>
    (await db.query.users.findFirst({ where: eq(users.id, SENIOR_ID) }))!.pendingSeniorSharePercent

  /** `first` queues for the senior's row before `second`. */
  async function race(first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const { untilQueued, whileHolding } = lockRace(raw, APP_NAME)
    const started: Promise<unknown>[] = []
    const start = (operation: () => Promise<unknown>) => {
      const running = operation()
      // It can reject before `allSettled` listens.
      running.catch(() => undefined)
      started.push(running)
    }
    try {
      await whileHolding(
        'SELECT id FROM users WHERE id = $1 FOR UPDATE',
        [SENIOR_ID],
        async (release) => {
          start(first)
          await untilQueued(1)
          start(second)
          await untilQueued(2)
          await release()
        },
      )
    } finally {
      // After a queue timeout too: `clean()` must not meet a proposal that still runs.
      await Promise.allSettled(started)
    }
    return Promise.allSettled(started)
  }

  async function clean(): Promise<void> {
    await db.delete(approvals).where(eq(approvals.subjectId, SENIOR_ID))
    await db.delete(users).where(inArray(users.id, IDS))
  }

  beforeAll(async () => {
    await assertRealDbSchema([{ table: 'users', column: 'pending_senior_share_percent' }])
    const connectionString = process.env['DATABASE_URL']
    raw = new Pool({ connectionString })
    pool = new Pool({ connectionString, application_name: APP_NAME })
    db = drizzle(pool, { schema })
    const database = { db } as DatabaseService
    service = new SeniorShareChangeService(
      database,
      buildApprovalsService(database),
      {} as never,
      makeNotificationsStub(),
      {} as never,
    )
  })

  beforeEach(async () => {
    await clean()
    await db.insert(users).values([
      { id: ADMIN_ID, email: 'sscr-01@test.spec', displayName: 'SSCR Admin', role: 'ADMIN' },
      {
        id: SENIOR_ID,
        email: 'sscr-02@test.spec',
        displayName: 'SSCR Senior',
        role: 'SENIOR',
        seniorSharePercent: ACTIVE,
      },
    ])
  })

  afterAll(async () => {
    try {
      if (db) await clean()
    } finally {
      await Promise.all([pool?.end(), raw?.end()])
    }
  })

  it('two proposals at once: both succeed and the later one is the only live one', async () => {
    const [first, second] = await race(
      () => propose(35),
      () => propose(30),
    )

    expect(first).toEqual({ status: 'fulfilled', value: { pendingSeniorSharePercent: 35 } })
    expect(second).toEqual({ status: 'fulfilled', value: { pendingSeniorSharePercent: 30 } })
    expect(await proposals()).toEqual([
      { status: 'PENDING', superseded: expect.any(Date) },
      { status: 'PENDING', superseded: null },
    ])
    expect(await pendingPercent()).toBe(30)
  })

  it('an archive that commits first: the proposal is refused and writes nothing', async () => {
    const [archived, proposed] = await race(
      async () => {
        await db.update(users).set({ archivedAt: new Date() }).where(eq(users.id, SENIOR_ID))
      },
      () => propose(35),
    )

    expect(archived!.status).toBe('fulfilled')
    expect(proposed).toMatchObject({
      status: 'rejected',
      reason: { response: { code: 'ENTITLEMENT_TARGET_ARCHIVED' } },
    })
    expect(await proposals()).toEqual([])
    expect(await pendingPercent()).toBeNull()
  })
})
