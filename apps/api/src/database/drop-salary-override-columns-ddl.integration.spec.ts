/**
 * `2026-12-28_drop_salary_override_columns.sql` on a database built like production: the Drizzle
 * schema, then every manual file in deploy order, applied the way the deploy applies it.
 *
 * Database: a scratch database `crm_scratch_dropovr_<random>` on the server `DATABASE_URL` points
 * at, dropped in `afterAll`. Refused if `DATABASE_URL` names `crm_db`.
 *
 * Run (never against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_test@127.0.0.1:5433/crm_test \
 *     pnpm --filter @crm/api exec vitest run src/database/drop-salary-override-columns-ddl.integration.spec.ts
 */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { outcomeOf, waitUntilBlockedBy } from '../finance/__test-helpers__/real-locks'
import { hasDatabaseUrl } from '../test/require-real-db'
import {
  applyDeployDdlFile,
  dropRolesCreatedReportingLeaks,
  installDeployRoles,
} from './__test-helpers__/deploy-ddl-preconditions'
import * as schema from './schema'

const REPO = resolve(__dirname, '../../../..')
const MANUAL_DIR = join(REPO, 'apps/api/drizzle/manual')
const DROP_FILE = '2026-12-28_drop_salary_override_columns.sql'
const DROP_SQL = readFileSync(join(MANUAL_DIR, DROP_FILE), 'utf8')
const GRANTS = join(MANUAL_DIR, '2026-10-18_db_grants.sql')
const SCRATCH_NAME = /^crm_scratch_dropovr_[0-9a-f]{12}$/
const ADMIN_ID = 'a0000000-0000-4000-8000-0000000000e3'
const VIEW_SQL = 'SELECT * FROM transactions WHERE deleted_at IS NULL'

const BOTH_COLUMNS = [
  'non_deleted_transactions.salary_override_conflict',
  'project_finance_settings.junior_salary_override',
  'transactions.salary_override_conflict',
]

describe.skipIf(!hasDatabaseUrl())(DROP_FILE, () => {
  let adminPool: Pool
  let pool: Pool
  let scratchName: string
  let createdRoles: readonly string[] = []

  const overrideColumns = async (): Promise<string[]> => {
    const { rows } = await pool.query<{ c: string }>(
      `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
       WHERE table_schema = 'public'
         AND column_name IN ('junior_salary_override', 'salary_override_conflict') ORDER BY 1`,
    )
    return rows.map((row) => row.c)
  }

  /** Owner, options and grants of the view; `oid` changes when the view is created again. */
  const viewState = async () => {
    const { rows } = await pool.query<{ oid: string; owner: string; grants: string[] }>(
      `SELECT c.oid::text AS oid, pg_get_userbyid(relowner) AS owner, reloptions AS options,
              ARRAY(SELECT concat_ws(' ', grantee::regrole, privilege_type, is_grantable)
                    FROM aclexplode(coalesce(relacl, acldefault('r', relowner))) ORDER BY 1) AS grants
       FROM pg_class c WHERE c.oid = 'non_deleted_transactions'::regclass`,
    )
    const { oid, ...access } = rows[0]!
    return { oid, access }
  }

  /** The two columns as production has them; the view is the one the old step of 2026-12-06 made. */
  const addOverrideColumns = async (): Promise<void> => {
    await pool.query(`
      ALTER TABLE project_finance_settings
        ADD COLUMN IF NOT EXISTS junior_salary_override numeric(10, 2);
      ALTER TABLE transactions ADD COLUMN IF NOT EXISTS salary_override_conflict boolean;
      DROP VIEW non_deleted_transactions;
      CREATE VIEW non_deleted_transactions AS ${VIEW_SQL};`)
    await applyDeployDdlFile(pool, GRANTS)
  }

  /** Every manual file in deploy order. Returns the view as the DROP left it, before the grants file. */
  const deployManualFiles = async () => {
    const plan = execFileSync(
      'python3',
      [join(REPO, 'scripts/devops/check-schema-ddl-parity.py'), 'plan', '--all'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    )
      .trim()
      .split('\n')
      .map((line) => line.split('\t') as [string, string])
    let afterDrop: Awaited<ReturnType<typeof viewState>> | undefined
    for (const [oneTransaction, name] of plan) {
      const file = join(MANUAL_DIR, name)
      // A multi-statement query is one transaction, like `psql --single-transaction`.
      if (oneTransaction === '1') await pool.query(readFileSync(file, 'utf8'))
      else await applyDeployDdlFile(pool, file)
      if (name === DROP_FILE) afterDrop = await viewState()
    }
    await applyDeployDdlFile(pool, GRANTS)
    return { files: plan.map(([, name]) => name), afterDrop: afterDrop! }
  }

  beforeAll(async () => {
    const base = new URL(process.env['DATABASE_URL']!)
    if (base.pathname === '/crm_db') throw new Error('refusing to run against crm_db')
    scratchName = `crm_scratch_dropovr_${randomBytes(6).toString('hex')}`
    if (!SCRATCH_NAME.test(scratchName)) throw new Error(`bad scratch name ${scratchName}`)
    adminPool = new Pool({ connectionString: base.toString(), max: 1 })
    adminPool.on('error', () => undefined)
    await adminPool.query(`CREATE DATABASE ${scratchName}`)

    const scratchUrl = new URL(base.toString())
    scratchUrl.pathname = `/${scratchName}`
    pool = new Pool({ connectionString: scratchUrl.toString(), max: 4 })
    pool.on('error', () => undefined)
    const { pushSchema } = await import('drizzle-kit/api')
    await (await pushSchema(schema, drizzle(pool, { schema }) as never)).apply()
    createdRoles = await installDeployRoles(pool)
    await pool.query(
      `INSERT INTO users (id, email, display_name, role, google_id) VALUES ($1, $2, $3, $4, $5)`,
      [ADMIN_ID, 'dropovr-admin@test.spec', 'DO ADMIN', 'ADMIN', `g-${ADMIN_ID}`],
    )
    await pool.query(
      `INSERT INTO transactions (type, status, amount, currency, tx_date, period_month, sender_id, receiver_label, created_by)
       VALUES ('EXPENSE', 'PAID', '10', 'USD', now(), '2026-11', $1, 'Bank fee', $1)`,
      [ADMIN_ID],
    )
    await pool.query(
      `INSERT INTO projects (name, company_name, domain, start_date, senior_id, rate) SELECT 'Drop override', 'Client', 'AI', now(), id, 1000 FROM users`,
    )
    await pool.query(`INSERT INTO project_finance_settings (project_id) SELECT id FROM projects`)
  }, 120_000)

  afterAll(async () => {
    try {
      const leaked = pool ? await dropRolesCreatedReportingLeaks(pool, createdRoles) : []
      if (leaked.length > 0) throw new Error(`roles left behind: ${leaked.join(', ')}`)
    } finally {
      await pool?.end()
      if (adminPool && SCRATCH_NAME.test(scratchName)) {
        await adminPool.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`)
      }
      await adminPool?.end()
    }
  })

  beforeEach(addOverrideColumns)

  it('drops both columns in a deploy, and the next deploy changes nothing', async () => {
    expect(await overrideColumns()).toEqual(BOTH_COLUMNS)
    const before = await viewState()
    expect(before.access.grants.some((grant) => grant.startsWith('crm_app '))).toBe(true)

    const first = await deployManualFiles()

    const step = first.files.indexOf(DROP_FILE)
    expect(first.files[step - 1]).toBe('2026-12-06_expense_attribution.sql')
    expect(await overrideColumns()).toEqual([])
    expect(first.afterDrop.oid).not.toBe(before.oid)
    expect(first.afterDrop.access).toEqual(before.access)

    const second = await deployManualFiles()

    expect(await overrideColumns()).toEqual([])
    expect(second.afterDrop).toEqual(first.afterDrop)
    // The whole-row reads of the API.
    const db = drizzle(pool, { schema })
    expect(await db.select().from(schema.transactions)).toHaveLength(1)
    expect(await db.select().from(schema.nonDeletedTransactions)).toHaveLength(1)
    expect(await db.select().from(schema.projectFinanceSettings)).toHaveLength(1)
  }, 120_000)

  it('a replay takes no ACCESS EXCLUSIVE lock', async () => {
    await pool.query(DROP_SQL)
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(DROP_SQL)
      // Locks live until the transaction ends, so pg_locks still shows what the replay took.
      const locks = await client.query(
        `SELECT relation::regclass::text FROM pg_locks
         WHERE pid = pg_backend_pid() AND mode = 'AccessExclusiveLock' AND relation IS NOT NULL`,
      )
      expect(locks.rows).toEqual([])
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release()
    }
  })

  it('a reader of the view that arrives while the file waits for a lock does not deadlock', async () => {
    const holder = await pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query('SELECT count(*) FROM transactions')
      const drop = outcomeOf(pool.query(DROP_SQL))
      await waitUntilBlockedBy(pool, holder)
      const read = outcomeOf(pool.query('SELECT count(*) FROM non_deleted_transactions'))
      await waitUntilBlockedBy(pool, holder, 2)
      await holder.query('COMMIT')

      expect(await Promise.all([drop, read])).toEqual([null, null])
      expect(await overrideColumns()).toEqual([])
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined)
      holder.release()
    }
  })

  it('stops and changes nothing when the view is missing', async () => {
    await pool.query('DROP VIEW non_deleted_transactions')
    try {
      await expect(pool.query(DROP_SQL)).rejects.toThrow(
        'relation "non_deleted_transactions" does not exist',
      )
      expect(await overrideColumns()).toEqual(BOTH_COLUMNS.slice(1))
    } finally {
      await pool.query(`CREATE VIEW non_deleted_transactions AS ${VIEW_SQL}`)
    }
  })

  it.each([
    ['project_finance_settings', 'junior_salary_override', '700'],
    ['transactions', 'salary_override_conflict', 'true'],
    ['transactions', 'salary_override_conflict', 'false'],
  ])('a value in %s.%s (%s) refuses the file and changes nothing', async (table, column, value) => {
    const before = await viewState()
    await pool.query(`UPDATE ${table} SET ${column} = ${value}`)
    try {
      await expect(pool.query(DROP_SQL)).rejects.toThrow(
        `${table}.${column} still holds values, nothing dropped`,
      )
      expect(await overrideColumns()).toEqual(BOTH_COLUMNS)
      expect(await viewState()).toEqual(before)
    } finally {
      await pool.query(`UPDATE ${table} SET ${column} = NULL`)
    }
  })

  it('gives the view back its own options and grants, not the default ones', async () => {
    // LOCK TABLE on a view needs the right to lock its table from the owner of the view.
    await pool.query(`
      GRANT UPDATE ON transactions TO crm_retention_owner;
      ALTER VIEW non_deleted_transactions SET (security_barrier = true);
      REVOKE ALL ON non_deleted_transactions FROM crm_app;
      GRANT SELECT ON non_deleted_transactions TO crm_app WITH GRANT OPTION;
      ALTER VIEW non_deleted_transactions OWNER TO crm_retention_owner;
      ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO crm_collector;`)
    try {
      const before = await viewState()

      await pool.query(DROP_SQL)

      expect((await viewState()).access).toEqual(before.access)
      expect(await overrideColumns()).toEqual([])
    } finally {
      await pool.query(`
        ALTER DEFAULT PRIVILEGES REVOKE SELECT ON TABLES FROM crm_collector;
        REVOKE UPDATE ON transactions FROM crm_retention_owner`)
    }
  })

  it('refuses while something else depends on the view, or a column of it has its own grant', async () => {
    await pool.query(`CREATE VIEW dropovr_reader AS SELECT id FROM non_deleted_transactions`)
    await expect(pool.query(DROP_SQL)).rejects.toThrow('other objects depend on it')
    await pool.query(`DROP VIEW dropovr_reader`)
    await pool.query(`GRANT SELECT (id) ON non_deleted_transactions TO crm_collector`)
    await expect(pool.query(DROP_SQL)).rejects.toThrow('has column grants')
    expect(await overrideColumns()).toEqual(BOTH_COLUMNS)
  })
})
