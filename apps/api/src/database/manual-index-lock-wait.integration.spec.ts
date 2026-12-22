import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * Backlog 535 — a manual index file must not stall writers for its whole wait.
 *
 * WHY: `CREATE INDEX` needs a SHARE lock. While it waits behind an open writer, every new writer
 * queues behind IT. With one long `lock_timeout` a single slow transaction stopped all writes to
 * `transactions` for that long during a deploy. The files now wait in short attempts, and a
 * replay takes no lock at all.
 *
 * The cases compare ORDER, not durations: the queued writer must finish while the slow
 * transaction is still open. With one long wait it finishes only after the file has failed.
 *
 * ISOLATION: own schema with stub tables; the real files run there through `search_path`.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
const SCHEMA = 'ddl_manual_index_lock_wait'

const FILES = [
  {
    file: '2026-12-07_finance_create_idempotency.sql',
    table: 'transactions',
    indexes: [
      'uq_transactions_expense_idempotency_key',
      'uq_transactions_admin_transfer_idempotency_key',
      'uq_transactions_company_deposit_idempotency_key',
    ],
  },
  {
    file: '2026-12-09_transactions_party_indexes.sql',
    table: 'transactions',
    indexes: ['idx_transactions_sender_id', 'idx_transactions_receiver_id'],
  },
  {
    file: '2026-12-15_membership_indexes.sql',
    table: 'project_members',
    indexes: [
      'team_members_team_user_active_uidx',
      'team_members_user_idx',
      'project_members_project_user_idx',
      'project_members_user_idx',
    ],
  },
] as const

let pool: Pool

/** Applies the file the way the deploy does (`psql --single-transaction`). */
async function applyFile(client: PoolClient, file: string): Promise<void> {
  const sql = readFileSync(join(DIR, file), 'utf8').split('public.').join(`${SCHEMA}.`)
  await client.query('BEGIN')
  try {
    await client.query(sql)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

async function indexNames(): Promise<string[]> {
  const { rows } = await pool.query<{ indexname: string }>(
    `SELECT indexname FROM pg_indexes WHERE schemaname = $1 ORDER BY indexname`,
    [SCHEMA],
  )
  return rows.map((row) => row.indexname)
}

/** Resolves when some session waits for a SHARE lock on the stub table. */
async function untilShareLockWaits(table: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM pg_locks
        WHERE relation = $1::regclass AND mode = 'ShareLock' AND NOT granted`,
      [`${SCHEMA}.${table}`],
    )
    if (rowCount) return
    await sleep(50)
  }
  throw new Error(`no session waits for a SHARE lock on ${table}`)
}

describe.skipIf(!hasDatabaseUrl())('manual index files: the lock wait is bounded', () => {
  beforeAll(async () => {
    pool = new Pool({
      connectionString: process.env['DATABASE_URL'],
      options: `-c search_path=${SCHEMA}`,
    })
    const { rows } = await pool.query<{ db: string }>(`SELECT current_database() AS db`)
    if (rows[0]?.db === 'crm_db') throw new Error('refusing the live database')
  })

  beforeEach(async () => {
    await pool.query(`
      DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
      CREATE SCHEMA ${SCHEMA};
      CREATE TABLE ${SCHEMA}.transactions
        (idempotency_key text, type text, sender_id uuid, receiver_id uuid);
      CREATE TABLE ${SCHEMA}.team_members (team_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE ${SCHEMA}.project_members (project_id uuid, user_id uuid, left_at timestamptz);
    `)
  })

  afterAll(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await pool?.end()
  })

  it.each(FILES)(
    '$file: a queued writer goes on before the slow transaction ends, and the file still applies',
    async ({ file, table, indexes }) => {
      const slow = await pool.connect()
      const deploy = await pool.connect()
      try {
        await slow.query('BEGIN')
        await slow.query(`INSERT INTO ${table} DEFAULT VALUES`)

        let deployEnded = false
        const applied = applyFile(deploy, file).finally(() => {
          deployEnded = true
        })
        applied.catch(() => undefined)
        await untilShareLockWaits(table)

        await pool.query(`INSERT INTO ${table} DEFAULT VALUES`)
        expect(deployEnded).toBe(false)

        await slow.query('COMMIT')
        await applied
        expect(await indexNames()).toEqual([...indexes].sort())
      } finally {
        await slow.query('ROLLBACK')
        slow.release()
        deploy.release()
      }
    },
    40_000,
  )

  it.each(FILES)(
    '$file: a replay needs no lock, so an open writer does not hold it up',
    async ({ file, table }) => {
      const slow = await pool.connect()
      const deploy = await pool.connect()
      try {
        await applyFile(deploy, file)
        await slow.query('BEGIN')
        await slow.query(`INSERT INTO ${table} DEFAULT VALUES`)
        await deploy.query(`SET statement_timeout = '1s'`)
        await expect(applyFile(deploy, file)).resolves.toBeUndefined()
      } finally {
        await deploy.query(`RESET statement_timeout`)
        await slow.query('ROLLBACK')
        slow.release()
        deploy.release()
      }
    },
    40_000,
  )
})
