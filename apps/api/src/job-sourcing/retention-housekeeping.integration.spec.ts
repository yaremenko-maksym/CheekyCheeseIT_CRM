import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as schema from '../database/schema'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import {
  purgeClosedTickCycles,
  purgeFinishedWork,
  purgeUnclaimedAvailabilityWork,
} from './retention'

/**
 * Backlog 343(ii) and 347(b), owner decisions 2026-12-15 — the two housekeeping
 * DELETEs against the real constraints.
 *
 * 343(ii): closed `tick:` SCHEDULED cycles older than 30 days go; a referenced, open,
 * young, MANUAL or non-tick cycle stays. 347(b): PENDING `AVAILABILITY:*` rows of the
 * two producer kinds older than 14 days go while the reconcile flag is off; claimed,
 * terminal, young, non-availability and derived-version rows stay, and nothing goes
 * with the flag on.
 *
 * Every assertion is about this suite's own rows (tagged), never a table count, so a
 * row another suite left behind cannot make a case pass or fail.
 *
 * Run against a scratch DB (NEVER the live crm_db), after `db:push`.
 * DB-SKIP-GUARD: with no reachable DATABASE_URL every case returns early.
 */

const TAG = `it343-${randomUUID().slice(0, 8)}`

let pool: Pool
let db: ReturnType<typeof drizzle<typeof schema>>
let ready = false
let actorId = ''
const cycleIds: string[] = []
const workIds: string[] = []

const q = (text: string, params: unknown[] = []) => pool.query(text, params)

let seq = 0
const nextTag = () => {
  seq += 1
  return `${TAG}-${seq}`
}

interface CycleSeed {
  trigger?: 'SCHEDULED' | 'MANUAL'
  keyPrefix?: string
  closedAgo?: string | null
  startedAgo?: string
}

async function cycle(seed: CycleSeed = {}): Promise<string> {
  const closedAgo = seed.closedAgo === undefined ? '31 days' : seed.closedAgo
  const { rows } = await q(
    `INSERT INTO job_collection_cycles
       (trigger, trigger_key, requested_by, status, started_at, closed_at)
     VALUES ($1::text::job_collection_trigger, $2, CASE WHEN $1::text = 'MANUAL' THEN $6::uuid END, $3,
             now() - $4::interval,
             CASE WHEN $5::text IS NULL THEN NULL ELSE now() - $5::interval END)
     RETURNING id`,
    [
      seed.trigger ?? 'SCHEDULED',
      `${seed.keyPrefix ?? 'tick:'}${nextTag()}`,
      closedAgo === null ? 'OPEN' : 'CLOSED',
      seed.startedAgo ?? '40 days',
      closedAgo,
      actorId,
    ],
  )
  const id = rows[0].id as string
  cycleIds.push(id)
  return id
}

interface WorkSeed {
  kind?: string
  reason?: string
  status?: 'PENDING' | 'CLAIMED' | 'DONE' | 'DEFERRED' | 'FAILED'
  age?: string
  entityId?: string
  finishedAgo?: string
  cycleId?: string | null
}

async function work(seed: WorkSeed = {}): Promise<string> {
  const status = seed.status ?? 'PENDING'
  const { rows } = await q(
    `INSERT INTO job_dirty_work
       (entity_kind, entity_id, target_version, reason, status, claim_owner, lease_expires_at,
        completed_at, cycle_id, created_at)
     VALUES ($1, coalesce($7::uuid, gen_random_uuid()), 1, $2, $3::text::job_dirty_work_status,
             CASE WHEN $3::text = 'CLAIMED' THEN $4 END,
             CASE WHEN $3::text = 'CLAIMED' THEN now() + interval '5 minutes' END,
             CASE WHEN $3::text IN ('DONE', 'DEFERRED', 'FAILED') THEN now() - $8::interval END,
             $5, now() - $6::interval)
     RETURNING id`,
    [
      seed.kind ?? 'SOURCE_RECORD',
      seed.reason ?? `AVAILABILITY:RUN_ABSENT:${nextTag()}`,
      status,
      `${TAG}-worker`,
      seed.cycleId ?? null,
      seed.age ?? '15 days',
      seed.entityId ?? null,
      seed.finishedAgo ?? '0 days',
    ],
  )
  const id = rows[0].id as string
  workIds.push(id)
  return id
}

const exists = async (table: 'job_collection_cycles' | 'job_dirty_work', id: string) => {
  const { rows } = await q(`SELECT count(*)::int AS n FROM ${table} WHERE id = $1`, [id])
  return (rows[0].n as number) === 1
}

describe('job-sourcing housekeeping retention — against the real constraints', () => {
  beforeAll(async () => {
    if (!(await hasDatabaseUrl())) return
    await assertRealDbSchema([{ table: 'job_dirty_work', column: 'cycle_id' }])

    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const { rows } = await q('SELECT current_database() AS db, version() AS v')
    if (rows[0].db === 'crm_db') throw new Error('refusing to run against the live crm_db')
    console.log(`[343/347] database=${rows[0].db} ${String(rows[0].v).split(',')[0]}`)

    // A MANUAL cycle must name the ADMIN who pressed the button.
    const user = await q(
      `INSERT INTO users (email, display_name, role) VALUES ($1, $2, 'ADMIN') RETURNING id`,
      [`${TAG}@test.spec`, `${TAG} admin`],
    )
    actorId = user.rows[0].id as string

    db = drizzle(pool, { schema })
    ready = true
  }, 120_000)

  afterAll(async () => {
    if (!ready) {
      await pool?.end()
      return
    }
    try {
      await q(`DELETE FROM job_dirty_work WHERE id = ANY($1::uuid[])`, [workIds])
      await q(`DELETE FROM job_collection_cycles WHERE id = ANY($1::uuid[])`, [cycleIds])
      await q(`DELETE FROM users WHERE id = $1`, [actorId])
    } finally {
      await pool.end()
    }
  }, 120_000)

  describe('343(ii) closed tick cycles, 30 days', () => {
    it('the NOT EXISTS list names every table that references a cycle', async () => {
      if (!ready) return
      // A new FK would turn the purge into a 23503 instead of a skip. Read from the catalog.
      const fks = await q(
        `SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint
          WHERE confrelid = 'job_collection_cycles'::regclass AND contype = 'f' ORDER BY 1`,
      )
      expect(fks.rows.map((r) => r.t)).toEqual([
        'job_account_meter_reservations',
        'job_collection_runs',
        'job_dirty_work',
      ])
    })

    it('deletes an unreferenced closed tick cycle closed more than 30 days ago', async () => {
      if (!ready) return
      const old = await cycle()
      expect(await purgeClosedTickCycles(db)).toBeGreaterThanOrEqual(1)
      expect(await exists('job_collection_cycles', old)).toBe(false)
    })

    it('deletes a tick cycle a crash left open more than 30 days ago', async () => {
      if (!ready) return
      const left = await cycle({ closedAgo: null, startedAgo: '31 days' })
      await purgeClosedTickCycles(db)
      expect(await exists('job_collection_cycles', left)).toBe(false)
    })

    it('keeps young, open, MANUAL, non-tick and referenced cycles', async () => {
      if (!ready) return
      const young = await cycle({ closedAgo: '29 days' })
      const open = await cycle({ closedAgo: null, startedAgo: '29 days' })
      const manual = await cycle({ trigger: 'MANUAL' })
      const html = await cycle({ keyPrefix: 'daily-html:' })
      const sweep = await cycle({ keyPrefix: 'sweep:' })
      const referenced = await cycle()
      // A DONE row keeps the reference without being an availability candidate.
      await work({ status: 'DONE', reason: `RECORD_REOPENED`, cycleId: referenced })

      await purgeClosedTickCycles(db)

      for (const id of [young, open, manual, html, sweep, referenced]) {
        expect(await exists('job_collection_cycles', id)).toBe(true)
      }
    })
  })

  describe('347(b) unclaimed AVAILABILITY work, 14 days', () => {
    it('deletes PENDING availability rows of both producer kinds older than 14 days', async () => {
      if (!ready) return
      const record = await work({ kind: 'SOURCE_RECORD' })
      const opportunity = await work({ kind: 'OPPORTUNITY' })

      expect(await purgeUnclaimedAvailabilityWork(db, false)).toBeGreaterThanOrEqual(2)

      expect(await exists('job_dirty_work', record)).toBe(false)
      expect(await exists('job_dirty_work', opportunity)).toBe(false)
    })

    it('keeps young, claimed, terminal, non-availability and derived-version rows', async () => {
      if (!ready) return
      const kept = [
        await work({ age: '13 days' }),
        await work({ status: 'CLAIMED' }),
        await work({ status: 'DONE' }),
        await work({ reason: 'DETAIL_FETCH' }),
        await work({ kind: 'SENIOR' }),
        await work({ kind: 'EXCLUSION' }),
        await work({ kind: 'PROJECT_CLIENT' }),
      ]

      await purgeUnclaimedAvailabilityWork(db, false)

      for (const id of kept) expect(await exists('job_dirty_work', id)).toBe(true)
    })

    it('deletes nothing while the availability reconcile flag is on', async () => {
      if (!ready) return
      const old = await work()
      expect(await purgeUnclaimedAvailabilityWork(db, true)).toBe(0)
      expect(await exists('job_dirty_work', old)).toBe(true)
    })
  })

  describe('470 finished work of deleted records and vacancies, 30 days', () => {
    const finished = (seed: WorkSeed) => work({ status: 'DONE', finishedAgo: '31 days', ...seed })

    it('deletes every finished row whose record or vacancy is gone', async () => {
      if (!ready) return
      const gone = [
        await finished({ kind: 'SOURCE_RECORD', status: 'DEFERRED' }),
        await finished({ kind: 'SOURCE_RECORD' }),
        await finished({ kind: 'OPPORTUNITY', status: 'FAILED' }),
        await finished({ kind: 'OPPORTUNITY' }),
      ]

      expect(await purgeFinishedWork(db)).toBeGreaterThanOrEqual(gone.length)

      for (const id of gone) expect(await exists('job_dirty_work', id)).toBe(false)
    })

    it('keeps rows of live entities, young, unfinished and derived-version rows', async () => {
      if (!ready) return
      const record = await q(
        `INSERT INTO job_source_records (source_type, identity_kind, identity_key)
         VALUES ('REMOTIVE_API', 'NATIVE_ID', $1) RETURNING id`,
        [nextTag()],
      )
      const opportunity = await q(
        `INSERT INTO job_opportunities (title, title_key) VALUES ($1, $1) RETURNING id`,
        [nextTag()],
      )
      try {
        const kept = [
          await finished({ kind: 'SOURCE_RECORD', entityId: record.rows[0].id as string }),
          await finished({ kind: 'OPPORTUNITY', entityId: opportunity.rows[0].id as string }),
          await finished({ finishedAgo: '29 days' }),
          await work({ status: 'PENDING', age: '90 days', reason: 'DETAIL_FETCH' }),
          await work({ status: 'CLAIMED', age: '90 days' }),
          await finished({ kind: 'SENIOR' }),
          await finished({ kind: 'EXCLUSION' }),
          await finished({ kind: 'PROJECT_CLIENT' }),
        ]

        await purgeFinishedWork(db)

        for (const id of kept) expect(await exists('job_dirty_work', id)).toBe(true)
      } finally {
        await q(`DELETE FROM job_opportunities WHERE id = $1`, [opportunity.rows[0].id])
        await q(`DELETE FROM job_source_records WHERE id = $1`, [record.rows[0].id])
      }
    })
  })
})
