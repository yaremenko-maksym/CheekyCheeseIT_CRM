import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type CrmAppSession,
  openCrmAppSession,
} from '../../database/__test-helpers__/crm-app-session'
import * as schema from '../../database/schema'
import {
  LedgerFixtures,
  LedgerKit,
  SpecCatalog,
  handleOf,
  specCheckpoint,
  specRegistry,
} from '../../test/ledger-fixtures'
import { cleanupStore, observation, untilBlocked } from '../../test/record-store-fixtures'
import { hasDatabaseUrl } from '../../test/require-real-db'
import {
  AVAILABILITY_REASON_PREFIX,
  type ClaimedDirtyWork,
  enqueueDirty,
} from '../ownership/dirty-work.store'
import { JobRunLedger } from '../ownership/job-run-ledger'
import type { RunHandle } from '../ownership/run-ownership'
import { saveObservationPage } from '../store/source-record.store'
import { RELEVANCE_GRADER_VERSION } from '../relevance/jev-relevance-grader'
import { MATCH_RULE_VERSION } from './recompute-inputs'
import { type RecomputeSteps, RecomputeWorker, createRecomputeSteps } from './recompute-worker'

/**
 * r5 Task 4.6 S4a — the recompute worker against a real Postgres, as `crm_app`.
 *
 * ISOLATION: the queue is shared. Before every run the spec's own PENDING rows are dated in the
 * year 2000 (they sort ahead of any real row) and the worker claims exactly that many; a wrapper
 * around `claim` asserts every claimed row is the spec's. Cleanup removes the spec's records,
 * opportunities (their matches cascade), dirty work, users and team.
 */
const TAG = randomUUID().slice(0, 8)
const PREFIX = `s4a-${TAG}`
const NAMESPACE = `${PREFIX}-ns`

let session: CrmAppSession
let fx: LedgerFixtures
let kit: LedgerKit
let db: ReturnType<typeof drizzle<typeof schema>>
let run: RunHandle
let senior: string
let team: string
let seq = 0

async function record(nativeId: string, version = 'v1', title?: string): Promise<string> {
  seq += 1
  const [saved] = await saveObservationPage(db, run, {
    observations: [
      observation({
        namespace: NAMESPACE,
        nativeId,
        version,
        tag: TAG,
        ...(title !== undefined && { title }),
      }),
    ],
    checkpoint: specCheckpoint(seq),
  })
  return saved?.recordId as string
}

/**
 * The spec's entities: its records and the opportunities they are linked to — match-partition
 * rows only (S-P2: every producer here also writes an `AVAILABILITY:*` row the match worker never
 * claims, so it would sit PENDING in every count and status list below).
 */
const MINE = `(entity_id IN (SELECT id FROM job_source_records WHERE namespace = $1)
  OR entity_id IN (SELECT s.opportunity_id FROM job_opportunity_sources s
                     JOIN job_source_records r ON r.id = s.source_record_id WHERE r.namespace = $1))
  AND NOT starts_with(reason, '${AVAILABILITY_REASON_PREFIX}')`

/** Date the spec's PENDING rows in 2000 (oldest first) and return how many there are. */
async function pin(): Promise<number> {
  const { rowCount } = await session.admin.query(
    `UPDATE job_dirty_work SET created_at = '2000-01-01T00:00:00Z'::timestamptz + seq * interval '1 ms'
       FROM (SELECT id AS pid, row_number() OVER (ORDER BY entity_kind DESC, created_at, id) AS seq
               FROM job_dirty_work WHERE status = 'PENDING' AND (${MINE})) p
      WHERE id = p.pid`,
    [NAMESPACE],
  )
  return rowCount ?? 0
}

async function work(kind?: string) {
  const { rows } = await session.admin.query(
    `SELECT id, entity_kind, entity_id, target_version, status, retry_count, last_error_code
       FROM job_dirty_work WHERE (${MINE}) ${kind ? `AND entity_kind = '${kind}'` : ''}
      ORDER BY created_at, id`,
    [NAMESPACE],
  )
  return rows as {
    id: string
    entity_kind: string
    entity_id: string
    target_version: number
    status: string
    retry_count: number
    last_error_code: string | null
  }[]
}

async function opportunityOf(recordId: string): Promise<string> {
  const { rows } = await session.admin.query(
    `SELECT opportunity_id FROM job_opportunity_sources WHERE source_record_id = $1 AND unlinked_at IS NULL`,
    [recordId],
  )
  return rows[0]?.opportunity_id as string
}

async function matchOf(opportunityId: string) {
  const { rows } = await session.admin.query(
    `SELECT outcome, opportunity_revision, rule_version, senior_profile_version, exclusion_version, evidence
       FROM job_opportunity_matches WHERE opportunity_id = $1 AND senior_id = $2`,
    [opportunityId, senior],
  )
  return rows[0] as
    | {
        outcome: string
        opportunity_revision: number
        rule_version: string
        senior_profile_version: string
        exclusion_version: string
        evidence: Record<string, unknown>
      }
    | undefined
}

/** The real steps, with `claim` checked to hand out the spec's rows only. */
function mySteps(
  wrap: (c: ClaimedDirtyWork[]) => Promise<void> = async () => {},
  real = createRecomputeSteps(db),
): RecomputeSteps {
  return {
    ...real,
    async claim(owner, batchSize, freshOnly) {
      const claimed = await real.claim(owner, batchSize, freshOnly)
      const ids = new Set((await work()).map((w) => w.id))
      for (const c of claimed) expect(ids.has(c.id)).toBe(true)
      await wrap(claimed)
      return claimed
    },
  }
}

/** One worker run over exactly the spec's pending rows. */
async function runMine(steps: RecomputeSteps = mySteps()) {
  const n = await pin()
  expect(n).toBeGreaterThan(0)
  return new RecomputeWorker(steps, { owner: `s4a-spec-${TAG}`, batchSize: n }).runOnce()
}

/** Finish whatever earlier tests left pending, so the next run claims only its own rows. */
async function settle(): Promise<void> {
  for (let round = 0; round < 3 && (await work()).some((w) => w.status === 'PENDING'); round += 1)
    await runMine()
}

/** Never return a pooled client with a transaction open. */
async function releaseRolledBack(client: PoolClient): Promise<void> {
  try {
    await client.query('ROLLBACK')
    client.release()
  } catch (err) {
    client.release(err instanceof Error ? err : new Error(String(err)))
  }
}

describe.skipIf(!hasDatabaseUrl())('recompute worker against Postgres (Task 4.6 S4a)', () => {
  beforeAll(async () => {
    session = await openCrmAppSession({ appPoolMax: 4 })
    const { rows } = await session.admin.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
    fx = new LedgerFixtures(session.admin, TAG)
    const catalog = new SpecCatalog()
    db = drizzle(session.pool, { schema })
    const ledger = new JobRunLedger(db, specRegistry(['REMOTIVE_API']), catalog)
    const { rows: admins } = await session.admin.query(
      `INSERT INTO users (email, display_name, role) VALUES ($1, 'S4a spec admin', 'ADMIN') RETURNING id`,
      [`s4a-admin-${TAG}@example.test`],
    )
    kit = new LedgerKit(ledger, fx, catalog, admins[0].id as string)
    run = handleOf(await kit.claimOne(await kit.reporting({ type: 'REMOTIVE_API' })))
    const { rows: seniors } = await session.admin.query(
      // Matching is role-based (senior roles PR 4): the observation title `Senior Go Engineer` is
      // read by the rule classifier as BACKEND_ENGINEER, so the senior carries that role. The stack
      // stays for display only.
      `INSERT INTO users (email, display_name, role, tech_stack, technical_roles)
       VALUES ($1, 'S4a spec senior', 'SENIOR', ARRAY['Go'], ARRAY['BACKEND_ENGINEER'])
       RETURNING id`,
      [`s4a-senior-${TAG}@example.test`],
    )
    senior = seniors[0].id as string
    const { rows: teams } = await session.admin.query(
      `INSERT INTO teams (name) VALUES ($1) RETURNING id`,
      [`s4a-team-${TAG}`],
    )
    team = teams[0].id as string
    await session.admin.query(`INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)`, [
      team,
      senior,
    ])
  })

  afterAll(async () => {
    if (session === undefined) return
    try {
      await session.admin.query(
        `DELETE FROM job_queue_assignments WHERE assignee_id = $1 OR assignee_id = $2`,
        [kit.actor, senior],
      )
      await session.admin.query(`DELETE FROM job_exclusion_filters WHERE senior_id = $1`, [senior])
      await cleanupStore(session.admin, PREFIX, TAG)
      await fx.cleanup()
      await session.admin.query(`DELETE FROM team_members WHERE team_id = $1`, [team])
      await session.admin.query(`DELETE FROM teams WHERE id = $1`, [team])
      await session.admin.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
        [kit.actor, senior],
      ])
    } finally {
      await session.close()
    }
  })

  it('AC 1 + 5: claim -> resolve (persisted, opportunity row pending) -> evaluate -> install', async () => {
    const r = await record('happy')
    const first = await runMine()
    expect(first).toMatchObject({ claimed: 1, done: 1, deferred: 0, retried: 0, failed: 0 })
    // Persisted before any evaluation: the link exists, the opportunity row waits, no match yet.
    const o = await opportunityOf(r)
    expect(o).toBeDefined()
    expect((await work('OPPORTUNITY')).map((w) => [w.entity_id, w.status])).toEqual([
      [o, 'PENDING'],
    ])
    expect(await matchOf(o)).toBeUndefined()

    const second = await runMine()
    expect(second).toMatchObject({ claimed: 1, done: 1, failed: 0 })
    const m = await matchOf(o)
    expect(m).toMatchObject({
      outcome: 'LEAD',
      opportunity_revision: 1,
      rule_version: MATCH_RULE_VERSION,
    })
    expect(m?.senior_profile_version).toMatch(/^[0-9a-f]{32}$/)
    expect(m?.exclusion_version).toMatch(/^[0-9a-f]{32}$/)
    expect((await work()).every((w) => w.status === 'DONE')).toBe(true)
  })

  describe('queue relevance PR2: recompute reads current-key Jev fits (eval.3)', () => {
    /** A GRADED row keyed exactly like the live opportunity, for `profileVersion`. */
    async function grade(opportunityId: string, fit: number, profileVersion: string) {
      await session.admin.query(
        `INSERT INTO job_opportunity_relevance
           (opportunity_id, senior_id, grader_version, title_key, description_sha256,
            opportunity_roles, senior_profile_version, status, fit)
         SELECT o.id, $2, $3, o.title_key, o.description_sha256, o.technical_roles, $4, 'GRADED', $5
           FROM job_opportunities o WHERE o.id = $1
         ON CONFLICT (opportunity_id, senior_id) DO UPDATE
            SET senior_profile_version = EXCLUDED.senior_profile_version, fit = EXCLUDED.fit`,
        [opportunityId, senior, RELEVANCE_GRADER_VERSION, profileVersion, fit],
      )
    }
    /** What the relevance pass enqueues with a grade: an OPPORTUNITY row with its own reason. */
    async function relevanceDirty(opportunityId: string, digest: string) {
      await enqueueDirty(db, 'OPPORTUNITY', opportunityId, 1, `RELEVANCE:rel.1:${digest}`)
    }

    it('a GRADED current-key row moves the senior evidence score and fit; a stale key is ignored', async () => {
      await settle()
      const r = await record('relevance')
      await runMine()
      const o = await opportunityOf(r)
      await runMine()
      const ungraded = await matchOf(o)
      expect(ungraded).toMatchObject({ outcome: 'LEAD', rule_version: MATCH_RULE_VERSION })
      expect(ungraded?.evidence['fit']).toBeNull()
      const neutral = Number(ungraded?.evidence['score'])
      const profile = ungraded?.senior_profile_version as string

      // A RELEVANCE dirty row triggers a recompute that installs the new score.
      await grade(o, 0.9, profile)
      await relevanceDirty(o, 'a1')
      expect(await runMine()).toMatchObject({ claimed: 1, done: 1, failed: 0 })
      const graded = await matchOf(o)
      expect(graded?.evidence['fit']).toBe(0.9)
      // 300 * (0.9 - 0.5) = 120 over neutral; freshness may round one point lower in between.
      expect(Number(graded?.evidence['score']) - neutral).toBeGreaterThanOrEqual(119)
      expect(Number(graded?.evidence['score']) - neutral).toBeLessThanOrEqual(120)

      // The senior's profile moved on (skills changed): the grade is stale, neutral and no fit.
      await grade(o, 0.9, 'a-stale-profile-version')
      await relevanceDirty(o, 'a2')
      expect(await runMine()).toMatchObject({ claimed: 1, done: 1, failed: 0 })
      const stale = await matchOf(o)
      expect(stale?.evidence['fit']).toBeNull()
      expect(Math.abs(Number(stale?.evidence['score']) - neutral)).toBeLessThanOrEqual(1)
    })
  })

  it('AC 2: a stale opportunity row installs nothing and is DEFERRED / VERSION_STALE', async () => {
    const r = await record('stale')
    await runMine()
    const o = await opportunityOf(r)
    // The opportunity moves on before its row is processed.
    await session.admin.query(
      `UPDATE job_opportunities SET revision = revision + 1 WHERE id = $1`,
      [o],
    )
    await runMine()
    expect(await matchOf(o)).toBeUndefined()
    const [row] = (await work('OPPORTUNITY')).filter((w) => w.entity_id === o)
    expect(row).toMatchObject({ status: 'DEFERRED', last_error_code: 'VERSION_STALE' })
  })

  it('AC 2: output of an older revision never overwrites a newer one', async () => {
    const r = await record('newer')
    await runMine()
    const o = await opportunityOf(r)
    await session.admin.query(
      `INSERT INTO job_opportunity_matches
         (opportunity_id, senior_id, opportunity_revision, senior_profile_version, exclusion_version, rule_version, outcome)
       VALUES ($1, $2, 99, 'p', 'e', 'r', 'EXCLUDED')`,
      [o, senior],
    )
    await runMine()
    expect(await matchOf(o)).toMatchObject({ opportunity_revision: 99, outcome: 'EXCLUDED' })
  })

  it('AC 3: an infrastructure failure is RETRY, does not stop the batch, and FAILED once spent', async () => {
    const blocked = await record('blocked')
    const fine = await record('fine')
    await session.admin.query(
      `UPDATE job_dirty_work SET retry_count = 4 WHERE entity_id = $1 AND status = 'PENDING'`,
      [blocked],
    )
    const holder = await session.admin.connect()
    try {
      await holder.query('BEGIN')
      await holder.query(`SELECT 1 FROM job_source_records WHERE id = $1 FOR UPDATE`, [blocked])
      // Three attempts of 300 ms each on the held row, not of the store's 5 s.
      const report = await runMine(
        mySteps(undefined, createRecomputeSteps(db, undefined, undefined, undefined, 300)),
      )
      expect(report).toMatchObject({ claimed: 2, done: 1, failed: 1 })
    } finally {
      await releaseRolledBack(holder)
    }
    const rows = await work('SOURCE_RECORD')
    expect(rows.find((w) => w.entity_id === fine)?.status).toBe('DONE')
    expect(rows.find((w) => w.entity_id === blocked)).toMatchObject({
      status: 'FAILED',
      retry_count: 5,
      last_error_code: 'LOCK_CONTENTION',
    })
    expect(await opportunityOf(blocked)).toBeUndefined()
  }, 60_000)

  it('AC 4: a handle whose lease expired writes nothing', async () => {
    await settle()
    const r = await record('fenced')
    const expire = async (claimed: ClaimedDirtyWork[]) => {
      await session.admin.query(
        `UPDATE job_dirty_work SET lease_expires_at = clock_timestamp() - interval '1 second'
          WHERE id = ANY($1::uuid[])`,
        [claimed.map((c) => c.id)],
      )
    }
    const report = await runMine(mySteps(expire))
    expect(report).toMatchObject({ claimed: 1, fenced: 1, done: 0, retried: 0, failed: 0 })
    // The resolution rolled back with the refused completion: no link, row still CLAIMED.
    expect(await opportunityOf(r)).toBeUndefined()
    const [row] = (await work('SOURCE_RECORD')).filter((w) => w.entity_id === r)
    expect(row?.status).toBe('CLAIMED')
  })

  it('SR-M-1: an install reads the roster after the opportunity lock — a stale roster cannot resurrect an excluded senior', async () => {
    await settle()
    const r = await record('roster')
    await runMine()
    const o = await opportunityOf(r)
    await runMine()
    expect(await matchOf(o)).toMatchObject({ outcome: 'LEAD', opportunity_revision: 1 })

    // A second row at the SAME revision (only the roster changes, not the opportunity).
    await enqueueDirty(db, 'OPPORTUNITY', o, 1, 'S4A_SPEC_ROSTER')
    // Another writer holds the opportunity and adds an exclusion for the senior, uncommitted. It
    // takes the worker's own lock mode (CR-M-4): two NO KEY UPDATE lockers must still serialise.
    const holder = await session.admin.connect()
    let run: Promise<unknown> | undefined
    try {
      await holder.query('BEGIN')
      await holder.query(`SELECT 1 FROM job_opportunities WHERE id = $1 FOR NO KEY UPDATE`, [o])
      await holder.query(
        `INSERT INTO job_exclusion_filters (senior_id, kind, value, normalized_value)
         VALUES ($1, 'KEYWORD', 'Go', 'go')`,
        [senior],
      )
      run = runMine()
      // The worker waits on the opportunity lock: it has read no roster yet.
      await untilBlocked(session.admin)
      await holder.query('COMMIT')
    } catch (err) {
      await holder.query('ROLLBACK')
      throw err
    } finally {
      holder.release()
    }
    expect(await run).toMatchObject({ claimed: 1, done: 1 })
    // Read before the lock, the roster would have no exclusion and LEAD would stay.
    expect(await matchOf(o)).toMatchObject({ outcome: 'EXCLUDED', opportunity_revision: 1 })
    await session.admin.query(`DELETE FROM job_exclusion_filters WHERE senior_id = $1`, [senior])
  })

  it('CR-M-4: the worker lock mode does not block an FK insert that references the opportunity', async () => {
    await settle()
    const r = await record('fk')
    await runMine()
    const o = await opportunityOf(r)
    const holder = await session.admin.connect()
    const inserter = await session.admin.connect()
    try {
      await holder.query('BEGIN')
      await holder.query(`SELECT 1 FROM job_opportunities WHERE id = $1 FOR NO KEY UPDATE`, [o])
      await inserter.query('BEGIN')
      await inserter.query(`SET LOCAL lock_timeout = '1000ms'`)
      // A triage grant references the opportunity (FK -> FOR KEY SHARE): it must not wait.
      const { rowCount } = await inserter.query(
        `INSERT INTO job_opportunity_team_triage
           (opportunity_id, team_id, assigned_by, policy_version, opportunity_revision, expires_at)
         VALUES ($1, $2, $3, 1, 1, now() + interval '1 day')`,
        [o, team, kit.actor],
      )
      expect(rowCount).toBe(1)
    } finally {
      await releaseRolledBack(inserter)
      await releaseRolledBack(holder)
    }
  })

  it('AC 7: an active, claimed opportunity first seen 60 days ago is recomputed', async () => {
    const r = await record('old')
    await runMine()
    const o = await opportunityOf(r)
    await runMine()
    await session.admin.query(
      `UPDATE job_opportunities
          SET first_seen_at = now() - interval '60 days', created_at = now() - interval '60 days',
              availability = 'OPEN', revision = revision + 1
        WHERE id = $1`,
      [o],
    )
    await session.admin.query(
      // senior_id: any user satisfies the FK; this case only needs a TAKEN row to exist.
      `INSERT INTO job_queue_assignments (opportunity_id, scope_kind, assignee_id, senior_id) VALUES ($1, 'STUDIO', $2, $2)`,
      [o, kit.actor],
    )
    await enqueueDirty(db, 'OPPORTUNITY', o, 2, 'S4A_SPEC')
    const report = await runMine()
    expect(report).toMatchObject({ claimed: 1, done: 1 })
    expect(await matchOf(o)).toMatchObject({ outcome: 'LEAD', opportunity_revision: 2 })
  })

  describe('role-scope gate (role-AI spend, spec 2026-11-19 §3)', () => {
    async function rolesOf(opportunityId: string) {
      const { rows } = await session.admin.query(
        `SELECT role_status, technical_roles, role_classifier_version, evaluated_revision, revision
           FROM job_opportunities WHERE id = $1`,
        [opportunityId],
      )
      return rows[0] as {
        role_status: string
        technical_roles: string[]
        role_classifier_version: string
        evaluated_revision: number | null
        revision: number
      }
    }

    async function evaluated(nativeId: string, title: string): Promise<string> {
      await settle()
      const r = await record(nativeId, 'v1', title)
      await runMine()
      await runMine()
      return opportunityOf(r)
    }

    // the detail-fetch side (flag on) is the unit spec's: these steps run with role-AI off
    it('a title with no signal for the roster is OUT_OF_SCOPE and evaluated at its revision', async () => {
      const o = await evaluated('gate-mech', 'Mechanical Design Engineer')
      expect(await rolesOf(o)).toMatchObject({
        role_status: 'OUT_OF_SCOPE',
        technical_roles: [],
        role_classifier_version: 'rc.2',
      })
      const row = await rolesOf(o)
      expect(row.evaluated_revision).toBe(row.revision)
    })

    it('a generic engineering title stays PENDING for a roster reaching SOFTWARE_ENGINEER', async () => {
      const o = await evaluated('gate-product', 'Product Engineer')
      expect(await rolesOf(o)).toMatchObject({ role_status: 'PENDING', technical_roles: [] })
    })

    it('a rule-classified title is untouched by the gate', async () => {
      const o = await evaluated('gate-rule', 'Senior Go Engineer')
      expect(await rolesOf(o)).toMatchObject({
        role_status: 'RULE',
        technical_roles: ['BACKEND_ENGINEER'],
      })
    })
  })
})
