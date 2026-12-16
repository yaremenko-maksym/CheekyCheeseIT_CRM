import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { insertBackdatedJobQueueActionAsTableOwner } from '../database/__test-helpers__/backdated-job-queue-action'
import {
  applyDeployDdlFile,
  APPEND_ONLY_TRIGGERS_DDL,
  dropRolesCreatedReportingLeaks,
  installDeployRoles,
} from '../database/__test-helpers__/deploy-ddl-preconditions'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'

/**
 * Backlog 353 — the STAGED `2026-12-15_job_queue_purge_keep_suppressed.sql`.
 *
 * The file replaces `crm_retention_purge_job_queue_actions()` with a body that keeps
 * SUPPRESSED rows (owner decision 2026-12-15). This suite applies it on top of the
 * triggers file, the way a promotion would, and pins three things:
 *   - behaviour: an expired SUPPRESSED row survives the purge, an expired DISMISSED row
 *     does not, and the call still works as `crm_app`;
 *   - the ADR §3 conditions survive the replace: SECURITY DEFINER, the pinned
 *     search_path, owner `crm_retention_owner`, EXECUTE for `crm_app` and not PUBLIC;
 *   - the md5 the catalog check pins changes — measured, not asserted from memory —
 *     which is exactly why the file is staged and not wired (see its header).
 *
 * afterAll re-applies the triggers file, so the function is back to the body the
 * other suites and the catalog check expect.
 *
 * Run against a scratch DB (NEVER the live crm_db), after `db:push`.
 * DB-SKIP-GUARD: with no reachable DATABASE_URL every case returns early.
 */

const KEEP_SUPPRESSED_DDL = join(
  __dirname,
  '../../drizzle/manual/2026-12-15_job_queue_purge_keep_suppressed.sql',
)
/** The md5 `2026-10-18_job_queue_append_only_check.sql` pins for the current body. */
const PINNED_PURGE_MD5 = '5e5e897925c16d6bd1ca2881f5a25f99'

const TAG = `it353-${randomUUID().slice(0, 8)}`

let pool: Pool
let rolesCreatedHere: readonly string[] = []
let actorId = ''
let opportunityId = ''
let ready = false

const q = (text: string, params: unknown[] = []) => pool.query(text, params)

let seq = 0
const nextTag = () => {
  seq += 1
  return `${TAG}-${seq}`
}

const backdated = (kind: 'DISMISSED' | 'SUPPRESSED', age: string): Promise<string> =>
  insertBackdatedJobQueueActionAsTableOwner(pool, {
    actorId,
    opportunityId,
    age,
    kind,
    idempotencyKey: nextTag(),
    reason: `${TAG} reason`,
  })

const countOf = async (id: string): Promise<number> => {
  const { rows } = await q(`SELECT count(*)::int AS n FROM job_queue_actions WHERE id=$1`, [id])
  return rows[0].n as number
}

const purgeMd5 = async (): Promise<string> => {
  const { rows } = await q(
    `SELECT md5(pg_get_functiondef('public.crm_retention_purge_job_queue_actions()'::regprocedure)) AS m`,
  )
  return rows[0].m as string
}

/** Call the purge on a connection that has become `crm_app`, as production does. */
async function purgeAsCrmApp(): Promise<number> {
  const appPool = new Pool({ connectionString: process.env['DATABASE_URL'], max: 1 })
  try {
    await appPool.query(`SET ROLE crm_app`)
    const { rows } = await appPool.query(
      `SELECT public.crm_retention_purge_job_queue_actions()::int AS n`,
    )
    return rows[0].n as number
  } finally {
    await appPool.end()
  }
}

describe('crm_retention_purge_job_queue_actions keeps SUPPRESSED rows (backlog 353)', () => {
  beforeAll(async () => {
    if (!(await hasDatabaseUrl())) return
    await assertRealDbSchema([{ table: 'job_queue_actions', column: 'idempotency_key' }])

    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    const { rows } = await q('SELECT current_database() AS db, version() AS v')
    if (rows[0].db === 'crm_db') throw new Error('refusing to run against the live crm_db')
    console.log(`[353] database=${rows[0].db} ${String(rows[0].v).split(',')[0]}`)

    rolesCreatedHere = await installDeployRoles(pool)
    await applyDeployDdlFile(pool, APPEND_ONLY_TRIGGERS_DDL)

    const user = await q(
      `INSERT INTO users (email, display_name, role) VALUES ($1, $2, 'HR') RETURNING id`,
      [`${TAG}@test.spec`, `${TAG} actor`],
    )
    actorId = user.rows[0].id as string
    const opp = await q(
      `INSERT INTO job_opportunities (title, title_key) VALUES ($1, $1) RETURNING id`,
      [nextTag()],
    )
    opportunityId = opp.rows[0].id as string

    // Same scratch grants as the 1.4a suite: crm_app reaches the table, the definer owner
    // may read and delete it.
    await q(`GRANT USAGE ON SCHEMA public TO crm_app`)
    await q(`GRANT SELECT, INSERT ON job_queue_actions TO crm_app`)
    await q(`GRANT SELECT, DELETE ON job_queue_actions TO crm_retention_owner`)
    ready = true
  }, 120_000)

  afterAll(async () => {
    if (!ready) {
      await pool?.end()
      return
    }
    try {
      // Back to the body every other suite and the catalog check expect.
      await applyDeployDdlFile(pool, APPEND_ONLY_TRIGGERS_DDL)
      await q(`ALTER TABLE job_queue_actions DISABLE TRIGGER trg_job_queue_actions_append_only`)
      await q(`DELETE FROM job_queue_actions WHERE idempotency_key LIKE $1`, [`${TAG}%`])
      await q(
        `ALTER TABLE job_queue_actions ENABLE ALWAYS TRIGGER trg_job_queue_actions_append_only`,
      )
      await q(`DELETE FROM job_opportunities WHERE id = $1`, [opportunityId])
      await q(`DELETE FROM users WHERE id = $1`, [actorId])
      await q(`REVOKE SELECT, INSERT ON job_queue_actions FROM crm_app`)
      const leaked = await dropRolesCreatedReportingLeaks(pool, rolesCreatedHere)
      if (leaked.length > 0) {
        throw new Error(`teardown left role(s) behind in the cluster: ${leaked.join(', ')}`)
      }
    } finally {
      await pool.end()
    }
  }, 120_000)

  it('the current body is the one the catalog check pins, and the staged file changes it', async () => {
    if (!ready) return
    // Measured before and after, so the staging reason in the file header is a fact.
    expect(await purgeMd5()).toBe(PINNED_PURGE_MD5)
    await applyDeployDdlFile(pool, KEEP_SUPPRESSED_DDL)
    const staged = await purgeMd5()
    console.log(`[353] purge md5 pinned=${PINNED_PURGE_MD5} staged=${staged}`)
    expect(staged).not.toBe(PINNED_PURGE_MD5)
  })

  it('is idempotent: a second apply leaves the same function', async () => {
    if (!ready) return
    await applyDeployDdlFile(pool, KEEP_SUPPRESSED_DDL)
    const first = await purgeMd5()
    await applyDeployDdlFile(pool, KEEP_SUPPRESSED_DDL)
    expect(await purgeMd5()).toBe(first)
  })

  it('keeps the ADR §3 conditions: definer, pinned search_path, owner, EXECUTE grants', async () => {
    if (!ready) return
    await applyDeployDdlFile(pool, KEEP_SUPPRESSED_DDL)
    const { rows } = await q(
      `SELECT p.prosecdef,
              p.proconfig,
              pg_get_userbyid(p.proowner) AS owner,
              has_function_privilege('crm_app', p.oid, 'EXECUTE') AS app_exec,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
         FROM pg_proc p
        WHERE p.oid = 'public.crm_retention_purge_job_queue_actions()'::regprocedure`,
    )
    expect(rows[0]).toEqual({
      prosecdef: true,
      proconfig: ['search_path=pg_catalog, public, pg_temp'],
      owner: 'crm_retention_owner',
      app_exec: true,
      public_exec: false,
    })
  })

  it('an expired SUPPRESSED row survives the purge; an expired DISMISSED row does not', async () => {
    if (!ready) return
    await applyDeployDdlFile(pool, KEEP_SUPPRESSED_DDL)
    const suppressed = await backdated('SUPPRESSED', '3 years')
    const dismissed = await backdated('DISMISSED', '3 years')

    const purged = await purgeAsCrmApp()

    expect(purged).toBeGreaterThanOrEqual(1)
    expect(await countOf(suppressed)).toBe(1)
    expect(await countOf(dismissed)).toBe(0)
  })

  it('a young DISMISSED row is still kept (the two-year horizon is unchanged)', async () => {
    if (!ready) return
    await applyDeployDdlFile(pool, KEEP_SUPPRESSED_DDL)
    const young = await backdated('DISMISSED', '729 days')
    await purgeAsCrmApp()
    expect(await countOf(young)).toBe(1)
  })
})
