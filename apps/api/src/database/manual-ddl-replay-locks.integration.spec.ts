import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * Every deploy replays these files. `ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE VIEW` and
 * `CREATE TRIGGER` take their table lock even when nothing changes, so a replay stopped all
 * payments traffic for as long as one open transaction made it wait. A replay must take no lock
 * that an open writer or reader holds up.
 *
 * ISOLATION: own schema with copies of the real tables, minus what the files add. `public` stays
 * later in the path and has every object already, so a file that looks a name up without its
 * schema skips the work here and fails the first case.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
const SCHEMA = 'ddl_manual_replay_locks'

/** In deploy order. */
const FILES = [
  '2026-07-13_payment_type_and_drop_pending_payout.sql',
  '2026-07-27_consumed_tx_hashes.sql',
  '2026-07-27_drop_cascade_origin_marker.sql',
  '2026-08-03_non_deleted_transactions_view.sql',
  '2026-08-05_salary_paid_amount.sql',
  '2026-08-12_drop_obligation_company_name_snapshot.sql',
  '2026-08-18_sender_receiver_invariant.sql',
  '2026-08-22_settled_amount_snapshot.sql',
  '2026-10-04_multiple_salary_transactions_prepare.sql',
  '2026-10-10_salary_creation_intent.sql',
  '2026-12-15_interviews_senior_index_archived_by.sql',
]

const ADDED: Record<string, string[]> = {
  projects: ['drop_share_percent_override'],
  project_finance_settings: ['drop_share_percent_override'],
  payout_requests: ['tx_from_address'],
  interviews: ['archived_by'],
  transactions: [
    'drop_share_percent',
    'drop_share_percent_source',
    'tx_from_address',
    'drop_cascade_origin',
    'original_amount',
    'original_currency',
    'exchange_rate',
    'company_name_snapshot',
    'settled_amount',
    'settled_currency',
    'settled_share_percent',
    'salary_creation_intent',
  ],
}

describe.skipIf(!hasDatabaseUrl())('manual DDL replay takes no blocking lock', () => {
  let pool: Pool

  const rows = async <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
    (await pool.query(sql, params)).rows as T[]

  const columnsOf = async (table: string): Promise<string[]> =>
    (
      await rows<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = $2 ORDER BY column_name`,
        [SCHEMA, table],
      )
    ).map((r) => r.column_name)

  /** Runs the file in one transaction; the timeouts bound a version of it that sets none. */
  async function applyFile(client: PoolClient, file: string): Promise<void> {
    const sql = readFileSync(join(DIR, file), 'utf8').replace(/'(10|2)s'/g, `'300ms'`)
    await client.query(`SET lock_timeout = '300ms'; SET statement_timeout = '5s'`)
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    }
  }

  beforeAll(async () => {
    pool = new Pool({
      connectionString: process.env['DATABASE_URL'],
      options: `-c search_path=${SCHEMA},public`,
    })
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}`)
    for (const table of ['users', ...Object.keys(ADDED)]) {
      await pool.query(
        `CREATE TABLE ${SCHEMA}.${table}
           (LIKE public.${table} INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`,
      )
    }
    await pool.query(`ALTER TABLE ${SCHEMA}.users ADD PRIMARY KEY (id)`)
    for (const [table, columns] of Object.entries(ADDED)) {
      const drops = columns.map((c) => `DROP COLUMN ${c} CASCADE`).join(', ')
      await pool.query(`ALTER TABLE ${SCHEMA}.${table} ${drops}`)
    }
    await pool.query(
      `ALTER TABLE ${SCHEMA}.projects
         ALTER COLUMN payment_type DROP NOT NULL, ALTER COLUMN payment_type DROP DEFAULT`,
    )
    const client = await pool.connect()
    try {
      for (const file of FILES) {
        // The interviews file looks its index up by the bare name, and `public` already has it.
        const path = file.includes('_interviews_') ? SCHEMA : `${SCHEMA},public`
        await client.query(`SET search_path = ${path}`)
        await applyFile(client, file)
      }
    } finally {
      client.release(true)
    }
  }, 60_000)

  afterAll(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await pool?.end()
  })

  it('the first application still creates everything the files add', async () => {
    for (const [table, columns] of Object.entries(ADDED)) {
      expect(await columnsOf(table)).toEqual(expect.arrayContaining(columns))
    }
    expect(await columnsOf('non_deleted_transactions')).toEqual(await columnsOf('transactions'))
    expect(await columnsOf('consumed_tx_hashes')).toEqual(
      expect.arrayContaining(['released_at', 'released_by', 'released_reason']),
    )
    expect(
      await rows(
        `SELECT is_nullable, column_default IS NOT NULL AS has_default
           FROM information_schema.columns
          WHERE table_schema = $1 AND table_name = 'projects' AND column_name = 'payment_type'`,
        [SCHEMA],
      ),
    ).toEqual([{ is_nullable: 'NO', has_default: true }])
    expect(
      await rows(
        `SELECT tgname FROM pg_trigger
          WHERE tgrelid = $1::regclass AND NOT tgisinternal`,
        [`${SCHEMA}.transactions`],
      ),
    ).toEqual([{ tgname: 'trg_transactions_salary_creation_intent_immutable' }])
    expect(
      await rows(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = $1 AND indexname LIKE 'uq_consumed%'`,
        [SCHEMA],
      ),
    ).toEqual([{ indexname: 'uq_consumed_tx_hashes_active_tx_hash' }])
  })

  it('the interviews file adds the senior index and an archiver that a deleted user clears', async () => {
    expect(
      await rows(
        `SELECT indexdef FROM pg_indexes
          WHERE schemaname = $1 AND indexname = 'idx_interviews_senior_id'`,
        [SCHEMA],
      ),
    ).toEqual([{ indexdef: expect.stringMatching(/ON \S*interviews USING btree \(senior_id\)$/) }])
    expect(
      await rows(
        `SELECT pg_get_constraintdef(oid) AS def, confrelid = $2::regclass AS own_users
           FROM pg_constraint
          WHERE conrelid = $1::regclass AND conname = 'interviews_archived_by_users_id_fk'`,
        [`${SCHEMA}.interviews`, `${SCHEMA}.users`],
      ),
    ).toEqual([
      {
        def: expect.stringMatching(/^FOREIGN KEY \(archived_by\) .* ON DELETE SET NULL$/),
        own_users: true,
      },
    ])
  })

  it.each(FILES)('%s: a replay goes on beside open writers and readers', async (file) => {
    const busy = await pool.connect()
    const deploy = await pool.connect()
    try {
      await busy.query('BEGIN')
      const tables = await rows<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = $1`,
        [SCHEMA],
      )
      expect(tables.length).toBeGreaterThan(7)
      for (const { tablename } of tables) {
        await busy.query(`LOCK TABLE ${SCHEMA}.${tablename} IN ROW EXCLUSIVE MODE`)
      }
      await busy.query('SELECT 1 FROM non_deleted_transactions LIMIT 1')

      await expect(applyFile(deploy, file)).resolves.toBeUndefined()
    } finally {
      await busy.query('ROLLBACK')
      busy.release()
      deploy.release(true)
    }
  })

  it('the view file picks up a column that a later file added', async () => {
    const client = await pool.connect()
    try {
      await client.query(`ALTER TABLE ${SCHEMA}.transactions ADD COLUMN later_column integer`)
      await applyFile(client, '2026-08-03_non_deleted_transactions_view.sql')
      expect(await columnsOf('non_deleted_transactions')).toContain('later_column')
    } finally {
      client.release(true)
    }
  })
})
