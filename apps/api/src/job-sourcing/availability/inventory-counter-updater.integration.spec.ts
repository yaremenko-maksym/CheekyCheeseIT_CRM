import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Logger } from '@nestjs/common'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as schema from '../../database/schema'
import { VACANCY_RETENTION_FAILURE_MARKER } from '../store/opportunity-purge'
import {
  type CrmAppSession,
  openCrmAppSession,
} from '../../database/__test-helpers__/crm-app-session'
import { hasDatabaseUrl } from '../../test/require-real-db'
import {
  INVENTORY_CLOSE_REASON,
  lockAndVerifyRecord,
  updateInventoryMissCounter,
} from './inventory-counter-updater'
import { reopenObservedRecord } from './record-reopen-updater'

/**
 * r5 Task 4.6 S8c — the missing-inventory counter DB adapter against a real Postgres, as `crm_app`.
 * Fixtures are written through the migration role; the updater runs as the API's role. The staged
 * counter table is applied idempotently in setup (it is also created by `db:push`, but the apply
 * keeps the spec self-sufficient and documents the staged DDL, mirroring S8a).
 *
 * ISOLATION: every test creates its own source, record and opportunity and removes them in
 * `afterEach`, so a shared crm_qa is safe.
 */
const STAGED_SQL = join(
  __dirname,
  '..',
  '..',
  '..',
  'drizzle',
  'manual',
  '2026-11-01_job_source_record_inventory_misses.sql',
)
const DAY = 24 * 60 * 60 * 1000
const CONFIG = 1

let session: CrmAppSession
let db: ReturnType<typeof drizzle<typeof schema>>

const sources: string[] = []
const records: string[] = []
const opps: string[] = []
const cycles: string[] = []

const q = (text: string, params: unknown[] = []) => session.admin.query(text, params)
const tag = () => randomUUID().slice(0, 12)

async function newCycle(): Promise<string> {
  const { rows } = await q(
    `INSERT INTO job_collection_cycles (trigger, trigger_key) VALUES ('SCHEDULED', $1) RETURNING id`,
    [`s8c-${tag()}`],
  )
  cycles.push(String(rows[0].id))
  return String(rows[0].id)
}

async function newSource(ns: string): Promise<string> {
  const { rows } = await q(
    `INSERT INTO job_sources (type, namespace, config, config_version)
     VALUES ('GREENHOUSE_ATS', $1, jsonb_build_object('tag', $1::text), ${CONFIG}) RETURNING id`,
    [ns],
  )
  sources.push(String(rows[0].id))
  return String(rows[0].id)
}

async function newRecord(ns: string, sourceId: string | null = null): Promise<string> {
  // SR-H-2: the record↔source tie is the explicit source_id FK; lockAndVerifyRecord now matches on it,
  // so a record that belongs to a source must carry that source's id (the worker path stamps it).
  const { rows } = await q(
    `INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key, source_id)
     VALUES ('GREENHOUSE_ATS', $1, 'NATIVE_ID', $2, $3::uuid) RETURNING id, availability`,
    [ns, `key-${tag()}`, sourceId],
  )
  records.push(String(rows[0].id))
  return String(rows[0].id)
}

/** A source and a record that belong together (same provider + namespace + source_id), and their board key. */
async function seedPair(): Promise<{ sourceId: string; recordId: string; board: string }> {
  const ns = `ns-${tag()}`
  const sourceId = await newSource(ns)
  const recordId = await newRecord(ns, sourceId)
  return { sourceId, recordId, board: `GREENHOUSE_ATS:${ns}` }
}

async function newRevision(recordId: string): Promise<string> {
  const { rows } = await q(
    `INSERT INTO job_source_record_revisions
       (source_record_id, adapter_version, normalizer_version, content_hash, normalized, original_identity)
     VALUES ($1, 'v1', 'v1', $2, '{}'::jsonb, '{}'::jsonb) RETURNING id`,
    [recordId, createHash('sha256').update(tag()).digest('hex')],
  )
  return String(rows[0].id)
}

interface RunSpec {
  readonly sourceId: string
  readonly cycleId: string
  readonly coverage?: string
  readonly outcome?: string
  readonly received: number
  readonly observedMs: number
  readonly configVersion?: number
}

async function addRun(spec: RunSpec): Promise<string> {
  const started = new Date(spec.observedMs - 60_000).toISOString()
  const ended = new Date(spec.observedMs).toISOString()
  const { rows } = await q(
    `INSERT INTO job_collection_runs
       (source_id, cycle_id, attempt_id, config_version, adapter_version, trigger, coverage, outcome,
        received, created, started_at, ended_at, account_key)
     VALUES ($1, $2, $3, $4, 'v1', 'SCHEDULED', $5::job_collection_coverage, $6::job_collection_outcome,
             $7, $7, $8::timestamptz, $9::timestamptz, $10) RETURNING id`,
    [
      spec.sourceId,
      spec.cycleId,
      `attempt-${tag()}`,
      spec.configVersion ?? CONFIG,
      spec.coverage ?? 'FULL_INVENTORY',
      spec.outcome ?? 'SUCCEEDED',
      spec.received,
      started,
      ended,
      `acct-${tag()}`,
    ],
  )
  return String(rows[0].id)
}

async function addMembership(runId: string, recordId: string, revisionId: string): Promise<void> {
  await q(
    `INSERT INTO job_run_records (run_id, source_record_id, revision_id) VALUES ($1, $2, $3)`,
    [runId, recordId, revisionId],
  )
}

async function newOpportunity(): Promise<string> {
  const { rows } = await q(
    `INSERT INTO job_opportunities (title, title_key) VALUES ($1, $1) RETURNING id`,
    [`s8c-${tag()}`],
  )
  opps.push(String(rows[0].id))
  return String(rows[0].id)
}

async function linkRecord(recordId: string, oppId: string): Promise<void> {
  await q(
    `INSERT INTO job_opportunity_sources (source_record_id, opportunity_id, rule_version) VALUES ($1, $2, 1)`,
    [recordId, oppId],
  )
}

/**
 * Vacancy retention (owner 2026-11-25): a close that leaves an opportunity with no open member
 * removes it at detection. A second, OPEN member keeps the opportunity (and so the closed record and
 * its owner enqueue) alive, which is what the close-machinery cases below assert on.
 */
async function keepAlive(oppId: string): Promise<void> {
  const { rows } = await q(
    `INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key, availability)
     VALUES ('GREENHOUSE_ATS', $1, 'NATIVE_ID', $2, 'OPEN') RETURNING id`,
    [`ns-${tag()}`, `key-${tag()}`],
  )
  records.push(String(rows[0].id))
  await linkRecord(String(rows[0].id), oppId)
}

async function exists(table: string, id: string): Promise<boolean> {
  const { rows } = await q(`SELECT 1 FROM ${table} WHERE id = $1`, [id])
  return rows.length > 0
}

async function insertCounter(
  recordId: string,
  board: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const base: Record<string, unknown> = {
    source_record_id: recordId,
    board,
    config_version: CONFIG,
    consecutive_misses: 2,
    first_miss_run_id: randomUUID(),
    first_miss_at: new Date(0).toISOString(),
    last_miss_run_id: randomUUID(),
    last_miss_at: new Date(DAY).toISOString(),
    last_inventory_size: 100,
    ...patch,
  }
  const cols = Object.keys(base)
  await q(
    `INSERT INTO job_source_record_inventory_misses (${cols.join(', ')})
     VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`,
    cols.map((c) => base[c]),
  )
}

async function counterRow(
  recordId: string,
  board: string,
): Promise<Record<string, unknown> | undefined> {
  const { rows } = await q(
    `SELECT * FROM job_source_record_inventory_misses
      WHERE source_record_id = $1 AND board = $2 AND config_version = ${CONFIG}`,
    [recordId, board],
  )
  return rows[0]
}

async function recordState(
  recordId: string,
): Promise<{ availability: string; evidence: Record<string, unknown> }> {
  const { rows } = await q(
    `SELECT availability, availability_evidence FROM job_source_records WHERE id = $1`,
    [recordId],
  )
  return { availability: String(rows[0].availability), evidence: rows[0].availability_evidence }
}

async function dirtyForOpp(oppId: string): Promise<Record<string, unknown>[]> {
  const { rows } = await q(
    `SELECT target_version, reason, status FROM job_dirty_work
      WHERE entity_kind = 'OPPORTUNITY' AND entity_id = $1 AND reason = $2`,
    [oppId, INVENTORY_CLOSE_REASON],
  )
  return rows
}

describe.skipIf(!hasDatabaseUrl())('inventory-miss counter updater (r5 Task 4.6 S8c)', () => {
  beforeAll(async () => {
    session = await openCrmAppSession()
    const { rows } = await session.admin.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
    db = drizzle(session.pool, { schema })
    // Idempotent: db:push already creates the table; the staged apply keeps the spec self-sufficient.
    await session.admin.query('BEGIN')
    try {
      await session.admin.query(readFileSync(STAGED_SQL, 'utf8'))
      await session.admin.query('COMMIT')
    } catch (e) {
      await session.admin.query('ROLLBACK')
      throw e
    }
    await session.admin.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON job_source_record_inventory_misses TO crm_app`,
    )
  }, 120_000)

  afterEach(async () => {
    const o = opps.splice(0)
    const r = records.splice(0)
    const s = sources.splice(0)
    const c = cycles.splice(0)
    if (o.length > 0) await q(`DELETE FROM job_dirty_work WHERE entity_id = ANY($1::uuid[])`, [o])
    if (r.length > 0)
      await q(`DELETE FROM job_opportunity_sources WHERE source_record_id = ANY($1::uuid[])`, [r])
    if (r.length > 0) await q(`DELETE FROM job_source_records WHERE id = ANY($1::uuid[])`, [r])
    if (s.length > 0)
      await q(`DELETE FROM job_collection_runs WHERE source_id = ANY($1::uuid[])`, [s])
    if (s.length > 0) await q(`DELETE FROM job_sources WHERE id = ANY($1::uuid[])`, [s])
    if (o.length > 0) await q(`DELETE FROM job_opportunities WHERE id = ANY($1::uuid[])`, [o])
    if (c.length > 0) await q(`DELETE FROM job_collection_cycles WHERE id = ANY($1::uuid[])`, [c])
  })

  afterAll(async () => {
    await session?.close()
  })

  it('advance: a single absent FULL_INVENTORY run writes a fresh counter row', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY })

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: CONFIG,
    })

    expect(res).toMatchObject({ net: 'advance', persisted: true, closed: false, reviewed: false })
    const row = await counterRow(recordId, board)
    expect(row).toBeDefined()
    expect(Number(row?.['consecutive_misses'])).toBe(1)
    expect((await recordState(recordId)).availability).not.toBe('CLOSED')
  })

  it('close: three absent runs >=24h apart mark the record CLOSED and enqueue its opportunity, atomically', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const oppId = await newOpportunity()
    await linkRecord(recordId, oppId)
    await keepAlive(oppId)
    await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 1 })

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: CONFIG,
    })

    expect(res).toMatchObject({ net: 'close', persisted: true, closed: true })
    expect(Number((await counterRow(recordId, board))?.['consecutive_misses'])).toBe(3)
    const state = await recordState(recordId)
    expect(state.availability).toBe('CLOSED')
    expect(state.evidence['kind']).toBe('INVENTORY_MISSING')
    const dirty = await dirtyForOpp(oppId)
    expect(dirty).toHaveLength(1)
    expect(Number(dirty[0]!['target_version'])).toBe(1)
  })

  it('close atomicity: a failed record write rolls back the counter and the enqueue', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const oppId = await newOpportunity()
    await linkRecord(recordId, oppId)
    await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 1 })

    await expect(
      session.withPrivilegeWithdrawn('UPDATE', 'job_source_records', () =>
        updateInventoryMissCounter(db, {
          sourceRecordId: recordId,
          sourceId,
          board,
          configVersion: CONFIG,
        }),
      ),
    ).rejects.toThrow()

    expect(await counterRow(recordId, board)).toBeUndefined()
    expect((await recordState(recordId)).availability).not.toBe('CLOSED')
    expect(await dirtyForOpp(oppId)).toHaveLength(0)
  })

  it('reset: a present run UPDATEs the row in place, keeping the baseline and advancing the watermark, never deleting', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    await insertCounter(recordId, board, { consecutive_misses: 2, last_inventory_size: 100 })
    const revisionId = await newRevision(recordId)
    const presentRunId = await addRun({ sourceId, cycleId, received: 90, observedMs: 2 * DAY })
    await addMembership(presentRunId, recordId, revisionId)

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: CONFIG,
    })

    expect(res.net).toBe('reset')
    const row = await counterRow(recordId, board)
    expect(row).toBeDefined() // never deleted
    expect(Number(row?.['consecutive_misses'])).toBe(0)
    expect(Number(row?.['last_inventory_size'])).toBe(100) // baseline kept
    expect(String(row?.['last_miss_run_id'])).toBe(presentRunId) // watermark advanced
  })

  it('review: a >50% inventory drop reviews without writing a counter row', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    // Prior healthy inventory sizes seed the drop-guard baseline (100); the record is present there.
    const revisionId = await newRevision(recordId)
    const healthy = await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addMembership(healthy, recordId, revisionId)
    await addRun({ sourceId, cycleId, received: 40, observedMs: DAY }) // collapsed, record absent

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: CONFIG,
    })

    expect(res).toMatchObject({ net: 'review', persisted: false, reviewed: true, closed: false })
    expect(await counterRow(recordId, board)).toBeUndefined()
    expect((await recordState(recordId)).availability).not.toBe('CLOSED')
  })

  it('unchanged: a present-only run writes nothing', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const revisionId = await newRevision(recordId)
    const runId = await addRun({ sourceId, cycleId, received: 100, observedMs: DAY })
    await addMembership(runId, recordId, revisionId)

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: CONFIG,
    })

    expect(res).toMatchObject({ net: 'unchanged', persisted: false, closed: false })
    expect(await counterRow(recordId, board)).toBeUndefined()
  })

  it('idempotent: re-running the close over the same runs does not double-advance or double-enqueue', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const oppId = await newOpportunity()
    await linkRecord(recordId, oppId)
    await keepAlive(oppId)
    await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 1 })
    const input = { sourceRecordId: recordId, sourceId, board, configVersion: CONFIG }

    const first = await updateInventoryMissCounter(db, input)
    const second = await updateInventoryMissCounter(db, input)

    expect(first.net).toBe('close')
    expect(second.net).toBe('unchanged')
    expect(second.persisted).toBe(false)
    expect(Number((await counterRow(recordId, board))?.['consecutive_misses'])).toBe(3)
    expect(await dirtyForOpp(oppId)).toHaveLength(1)
    expect((await recordState(recordId)).availability).toBe('CLOSED')
  })

  it('config change: a run under a new configVersion opens a new row and leaves the old chain untouched', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    // An existing chain under configVersion 1.
    await insertCounter(recordId, board, { config_version: 1, consecutive_misses: 2 })
    // A run under configVersion 2 (a different observation regime).
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY, configVersion: 2 })

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: 2,
    })

    expect(res.net).toBe('advance')
    const { rows } = await q(
      `SELECT config_version, consecutive_misses FROM job_source_record_inventory_misses
        WHERE source_record_id = $1 AND board = $2 ORDER BY config_version`,
      [recordId, board],
    )
    expect(rows).toHaveLength(2)
    expect(Number(rows[0].consecutive_misses)).toBe(2) // config 1 untouched
    expect(Number(rows[1].consecutive_misses)).toBe(1) // config 2 fresh chain
  })

  it('trimmed read ignores pre-watermark and non-FULL_INVENTORY runs (CR-H-1)', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    // A stored chain at 1 miss, watermark at DAY.
    await insertCounter(recordId, board, {
      consecutive_misses: 1,
      first_miss_run_id: '00000000-0000-4000-8000-0000000000e1',
      first_miss_at: new Date(DAY).toISOString(),
      last_miss_run_id: '00000000-0000-4000-8000-0000000000e2',
      last_miss_at: new Date(DAY).toISOString(),
      last_inventory_size: 100,
    })
    // Pre-watermark valid miss — must be dropped by the watermark filter.
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    // A WINDOW run after the watermark — must be dropped by the coverage filter.
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 10, coverage: 'WINDOW' })
    // The only run the fold should count: one valid absent miss after the watermark.
    await addRun({ sourceId, cycleId, received: 100, observedMs: 2 * DAY })

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: CONFIG,
    })

    expect(res.net).toBe('advance')
    expect(Number((await counterRow(recordId, board))?.['consecutive_misses'])).toBe(2)
  })

  it('a second close over a new later miss is a no-op: record stays CLOSED, no duplicate enqueue (CR-M-1)', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const oppId = await newOpportunity()
    await linkRecord(recordId, oppId)
    await keepAlive(oppId)
    await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 1 })
    const input = { sourceRecordId: recordId, sourceId, board, configVersion: CONFIG }

    const first = await updateInventoryMissCounter(db, input)
    expect(first).toMatchObject({ net: 'close', closed: true })
    // A new absent miss after the watermark re-derives a close, but the record is already CLOSED.
    await addRun({ sourceId, cycleId, received: 100, observedMs: 3 * DAY })
    const second = await updateInventoryMissCounter(db, input)

    expect(second.net).toBe('close')
    expect(second.closed).toBe(false) // guarded: not re-closed
    expect(await dirtyForOpp(oppId)).toHaveLength(1) // not re-enqueued
    expect((await recordState(recordId)).availability).toBe('CLOSED')
    expect(Number((await counterRow(recordId, board))?.['consecutive_misses'])).toBe(4)
  })

  it('refuses a mismatched (sourceId, sourceRecordId) pair — never closes an arbitrary record (SR-M-2)', async () => {
    const a = await seedPair()
    const b = await seedPair() // a different source + namespace
    const cycleId = await newCycle()
    await addRun({ sourceId: a.sourceId, cycleId, received: 100, observedMs: 0 })

    await expect(
      updateInventoryMissCounter(db, {
        sourceRecordId: a.recordId,
        sourceId: b.sourceId,
        board: a.board,
        configVersion: CONFIG,
      }),
    ).rejects.toThrow(/does not belong/)
    expect((await recordState(a.recordId)).availability).not.toBe('CLOSED')
    expect(await counterRow(a.recordId, a.board)).toBeUndefined()
  })

  it('refuses a sibling source sharing (source_type, namespace) but a different source_id — closes the SR-H-2 ambiguity (SPEC-M-1)', async () => {
    // Two sources with the SAME (type, namespace); the record belongs to `owner`. The old verify joined
    // on (source_type, namespace), so the `sibling` would have matched and wrongly closed the record —
    // this asserts the FK (source_id) tie refuses it. JSEARCH_API (non-inventory) is used because
    // GREENHOUSE_ATS allows one source per (type, namespace) (uq_job_sources_inventory_type_namespace,
    // SR-M-4); the two sources differ by config (uq_job_sources_type_config).
    const ns = `ns-${tag()}`
    const jsearch = async (query: string): Promise<string> => {
      const { rows } = await q(
        `INSERT INTO job_sources (type, namespace, config, config_version)
         VALUES ('JSEARCH_API', $1, jsonb_build_object('q', $2::text), ${CONFIG}) RETURNING id`,
        [ns, query],
      )
      sources.push(String(rows[0].id))
      return String(rows[0].id)
    }
    const owner = await jsearch('one')
    const sibling = await jsearch('two') // same (type, namespace), different id
    const { rows: rec } = await q(
      `INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key, source_id)
       VALUES ('JSEARCH_API', $1, 'NATIVE_ID', $2, $3::uuid) RETURNING id`,
      [ns, `key-${tag()}`, owner],
    )
    const recordId = String(rec[0].id)
    records.push(recordId)
    const board = `JSEARCH_API:${ns}`
    const cycleId = await newCycle()
    await addRun({ sourceId: sibling, cycleId, received: 100, observedMs: 0 })

    await expect(
      updateInventoryMissCounter(db, {
        sourceRecordId: recordId,
        sourceId: sibling,
        board,
        configVersion: CONFIG,
      }),
    ).rejects.toThrow(/does not belong/)
    expect((await recordState(recordId)).availability).not.toBe('CLOSED')
    expect(await counterRow(recordId, board)).toBeUndefined()
  })

  it('lockAndVerifyRecord refuses a record whose source_id is NULL (fail-closed on SQL NULL semantics)', async () => {
    const ns = `ns-${tag()}`
    const sourceId = await newSource(ns)
    const recordId = await newRecord(ns, null) // NULL source_id: belongs to no source
    await expect(
      db.transaction((tx) =>
        lockAndVerifyRecord(tx, {
          sourceRecordId: recordId,
          sourceId,
          board: `GREENHOUSE_ATS:${ns}`,
          configVersion: CONFIG,
        }),
      ),
    ).rejects.toThrow(/does not belong/)
  })

  it('backlog 346 v (owner decision 2026-12-27): a sibling JSEARCH_API source that lists the record reopens it', async () => {
    // The owner is the source that created the record (job_source_records.source_id): its runs judge
    // absence. A sibling (same type and namespace) that lists the record afterwards proves it live.
    const ns = `ns-${tag()}`
    const jsearch = async (query: string): Promise<string> => {
      const { rows } = await q(
        `INSERT INTO job_sources (type, namespace, config, config_version)
         VALUES ('JSEARCH_API', $1, jsonb_build_object('q', $2::text), ${CONFIG}) RETURNING id`,
        [ns, query],
      )
      sources.push(String(rows[0].id))
      return String(rows[0].id)
    }
    const owner = await jsearch('one')
    const sibling = await jsearch('two')
    const { rows: rec } = await q(
      `INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key, source_id)
       VALUES ('JSEARCH_API', $1, 'NATIVE_ID', $2, $3::uuid) RETURNING id`,
      [ns, `key-${tag()}`, owner],
    )
    const recordId = String(rec[0].id)
    records.push(recordId)
    const board = `JSEARCH_API:${ns}`
    const cycleId = await newCycle()
    // The owner's three runs do not list the record (absent)...
    await addRun({ sourceId: owner, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId: owner, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId: owner, cycleId, received: 100, observedMs: DAY + 1 })
    const input = { sourceRecordId: recordId, sourceId: owner, board, configVersion: CONFIG }
    expect(await updateInventoryMissCounter(db, input)).toMatchObject({
      net: 'close',
      closed: true,
    })

    // ...while the sibling lists it in a run that started AFTER the close.
    const siblingRun = await addRun({
      sourceId: sibling,
      cycleId,
      received: 100,
      observedMs: Date.now() + DAY / 24,
    })
    await addMembership(siblingRun, recordId, await newRevision(recordId))

    // A run under the sibling's former config is no evidence of what it lists now.
    await q(`UPDATE job_sources SET config_version = config_version + 1 WHERE id = $1`, [sibling])
    expect(await reopenObservedRecord(db, input)).toEqual({ reopened: false })
    await q(`UPDATE job_sources SET config_version = config_version - 1 WHERE id = $1`, [sibling])
    expect(await reopenObservedRecord(db, input)).toEqual({ reopened: true })
    expect((await recordState(recordId)).availability).toBe('OPEN')
    // The owner is still collected, so it keeps the record.
    const { rows: after } = await q(`SELECT source_id FROM job_source_records WHERE id = $1`, [
      recordId,
    ])
    expect(after[0].source_id).toBe(owner)
  })

  it('enqueue atomicity: a failed opportunity enqueue rolls back the counter and the close', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const oppId = await newOpportunity()
    await linkRecord(recordId, oppId)
    await keepAlive(oppId)
    await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 1 })

    await expect(
      session.withPrivilegeWithdrawn('INSERT', 'job_dirty_work', () =>
        updateInventoryMissCounter(db, {
          sourceRecordId: recordId,
          sourceId,
          board,
          configVersion: CONFIG,
        }),
      ),
    ).rejects.toThrow()

    expect(await counterRow(recordId, board)).toBeUndefined()
    expect((await recordState(recordId)).availability).not.toBe('CLOSED')
    expect(await dirtyForOpp(oppId)).toHaveLength(0)
  })

  it('detection: a close that leaves its opportunity no open member removes both in the same transaction (owner 2026-11-25)', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const oppId = await newOpportunity()
    await linkRecord(recordId, oppId)
    await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 1 })

    const res = await updateInventoryMissCounter(db, {
      sourceRecordId: recordId,
      sourceId,
      board,
      configVersion: CONFIG,
    })

    expect(res).toMatchObject({ net: 'close', persisted: true, closed: true })
    expect(await exists('job_opportunities', oppId)).toBe(false)
    expect(await exists('job_source_records', recordId)).toBe(false)
    // Nothing left to re-derive: no owner row is enqueued for a removed opportunity.
    expect(await dirtyForOpp(oppId)).toHaveLength(0)
    expect(await counterRow(recordId, board)).toBeUndefined()
  })

  it('CR-M-2: a failed opportunity delete rolls back only its savepoint; the close, the counter and the owner enqueue commit', async () => {
    const { sourceId, recordId, board } = await seedPair()
    const cycleId = await newCycle()
    const oppId = await newOpportunity()
    await linkRecord(recordId, oppId)
    await addRun({ sourceId, cycleId, received: 100, observedMs: 0 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY / 2 })
    await addRun({ sourceId, cycleId, received: 100, observedMs: DAY + 1 })

    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    try {
      await session.withPrivilegeWithdrawn('DELETE', 'job_opportunities', () =>
        updateInventoryMissCounter(db, {
          sourceRecordId: recordId,
          sourceId,
          board,
          configVersion: CONFIG,
        }),
      )
      expect(
        logged.mock.calls.some((c) =>
          String(c[0]).startsWith(`${VACANCY_RETENTION_FAILURE_MARKER} `),
        ),
      ).toBe(true)
    } finally {
      logged.mockRestore()
    }

    // The opportunity stays (the sweep retries it); the closure is not hostage to the removal.
    expect(await exists('job_opportunities', oppId)).toBe(true)
    expect((await recordState(recordId)).availability).toBe('CLOSED')
    expect(await counterRow(recordId, board)).toBeDefined()
    expect(await dirtyForOpp(oppId)).toHaveLength(1)
  })
})
