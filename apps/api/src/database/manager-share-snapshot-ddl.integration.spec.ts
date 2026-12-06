/**
 * manager-role plan PR 5a — the manager share DDL, run against REAL Postgres.
 *
 * Runs the ACTUAL file `drizzle/manual/2026-12-03_manager_share_snapshot.sql`, not a paraphrase,
 * twice (the deploy replays it on every run).
 *
 * Database: a SCRATCH database `crm_scratch_mgrshare_<random>` is created on the server
 * `DATABASE_URL` points at, the Drizzle schema is pushed into it, then put back into the
 * pre-PR-5a shape (no columns, the `SELECT *` views without them), and it is dropped in
 * `afterAll`. Refused if `DATABASE_URL` names `crm_db`.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm5a \
 *     pnpm --filter @crm/api test -- manager-share-snapshot-ddl.integration
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from './schema'
import { hasDatabaseUrl } from '../test/require-real-db'

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../drizzle/manual/2026-12-03_manager_share_snapshot.sql',
)
const SCRATCH_NAME = /^crm_scratch_mgrshare_[0-9a-f]{12}$/
const ADMIN_ID = 'a0000000-0000-4000-8000-0000000000e1'

/** Every column the file adds, as `relation.column`, sorted. */
const ADDED = [
  'confirmed_projects.manager_share_percent_override',
  'non_deleted_transactions.manager_id',
  'non_deleted_transactions.manager_share_percent',
  'non_deleted_transactions.manager_share_percent_source',
  'projects.manager_share_percent_override',
  'teams.manager_share_percent_override',
  'transactions.manager_id',
  'transactions.manager_share_percent',
  'transactions.manager_share_percent_source',
  'users.manager_share_percent',
  'visible_projects.manager_share_percent_override',
]
const VIEWS = ['confirmed_projects', 'non_deleted_transactions', 'visible_projects']

const VIEW_DEFS: Record<string, string> = {
  visible_projects: `SELECT * FROM projects WHERE status = 'ACTIVE' AND archived_at IS NULL`,
  confirmed_projects: `SELECT * FROM projects WHERE status = 'ACTIVE'`,
  non_deleted_transactions: `SELECT * FROM transactions WHERE deleted_at IS NULL`,
}

describe.skipIf(!hasDatabaseUrl())(
  'manager share DDL (2026-12-03_manager_share_snapshot.sql)',
  () => {
    let adminPool: Pool
    let pool: Pool
    let scratchName: string
    let migrationSql: string
    let txId: string

    async function addedColumns(): Promise<string[]> {
      const res = await pool.query<{ c: string }>(
        `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND (column_name LIKE 'manager_share_percent%'
             OR (table_name IN ('transactions', 'non_deleted_transactions')
                 AND column_name = 'manager_id'))
         ORDER BY 1`,
      )
      return res.rows.map((r) => r.c)
    }

    const viewSql = `SELECT c.relname, c.oid::text AS oid, pg_get_viewdef(c.oid) AS def
                     FROM pg_class c WHERE c.relname = ANY($1) ORDER BY c.relname`

    async function toPrePrShape(): Promise<void> {
      for (const v of VIEWS) await pool.query(`DROP VIEW IF EXISTS ${v}`)
      await pool.query(`ALTER TABLE users DROP COLUMN IF EXISTS manager_share_percent`)
      await pool.query(`ALTER TABLE teams DROP COLUMN IF EXISTS manager_share_percent_override`)
      await pool.query(`ALTER TABLE projects DROP COLUMN IF EXISTS manager_share_percent_override`)
      await pool.query(
        `ALTER TABLE transactions DROP COLUMN IF EXISTS manager_id,
           DROP COLUMN IF EXISTS manager_share_percent,
           DROP COLUMN IF EXISTS manager_share_percent_source`,
      )
      for (const v of VIEWS) await pool.query(`CREATE VIEW ${v} AS ${VIEW_DEFS[v]}`)
    }

    beforeAll(async () => {
      const base = new URL(process.env['DATABASE_URL']!)
      if (base.pathname.replace('/', '') === 'crm_db')
        throw new Error('refusing to run against crm_db')
      scratchName = `crm_scratch_mgrshare_${randomBytes(6).toString('hex')}`
      if (!SCRATCH_NAME.test(scratchName)) throw new Error(`bad scratch name ${scratchName}`)

      adminPool = new Pool({ connectionString: base.toString(), max: 1 })
      adminPool.on('error', () => undefined)
      const who = await adminPool.query('SELECT current_database() AS db')
      if (who.rows[0].db === 'crm_db') throw new Error('connected to crm_db — refusing')
      await adminPool.query(`CREATE DATABASE ${scratchName}`)

      const scratchUrl = new URL(base.toString())
      scratchUrl.pathname = `/${scratchName}`
      pool = new Pool({ connectionString: scratchUrl.toString(), max: 4 })
      pool.on('error', () => undefined)

      const db = drizzle(pool, { schema })
      const { pushSchema } = await import('drizzle-kit/api')
      const pushed = await pushSchema(schema, db as never)
      await pushed.apply()
      await toPrePrShape()

      await pool.query(
        `INSERT INTO users (id, email, display_name, role, google_id) VALUES ($1, $2, $3, $4, $5)`,
        [ADMIN_ID, 'mgrshare-admin@test.spec', 'MS ADMIN', 'ADMIN', `g-${ADMIN_ID}`],
      )
      const tx = await pool.query<{ id: string }>(
        `INSERT INTO transactions (type, status, amount, currency, tx_date, period_month, receiver_id, created_by)
         VALUES ('SENIOR_INCOME', 'PAID', '10', 'USD', now(), '2026-12', $1, $1) RETURNING id`,
        [ADMIN_ID],
      )
      txId = tx.rows[0]!.id

      migrationSql = readFileSync(MIGRATION_PATH, 'utf-8')
    }, 60_000)

    afterAll(async () => {
      try {
        await pool?.end()
      } finally {
        if (adminPool && scratchName && SCRATCH_NAME.test(scratchName)) {
          await adminPool.query(`DROP DATABASE IF EXISTS ${scratchName} WITH (FORCE)`)
        }
        await adminPool?.end()
      }
    })

    it('adds every column and the FK, re-creates the views with them, and backfills nothing', async () => {
      expect(await addedColumns()).toEqual([])

      await pool.query(migrationSql)

      expect(await addedColumns()).toEqual(ADDED)
      const fk = await pool.query(
        `SELECT confdeltype FROM pg_constraint WHERE conname = 'transactions_manager_id_users_id_fk'`,
      )
      expect(fk.rows).toEqual([{ confdeltype: 'n' }])
      const row = await pool.query(
        `SELECT manager_id, manager_share_percent, manager_share_percent_source
         FROM non_deleted_transactions WHERE id = $1`,
        [txId],
      )
      expect(row.rows).toEqual([
        { manager_id: null, manager_share_percent: null, manager_share_percent_source: null },
      ])
      const admin = await pool.query(`SELECT manager_share_percent FROM users WHERE id = $1`, [
        ADMIN_ID,
      ])
      expect(admin.rows).toEqual([{ manager_share_percent: null }])
    })

    it('a replay takes no ACCESS EXCLUSIVE lock and leaves the views untouched', async () => {
      expect(await addedColumns()).toEqual(ADDED)
      const before = await pool.query(viewSql, [VIEWS])
      expect(before.rowCount).toBe(3)

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query(migrationSql)
        // Locks live until the transaction ends, so pg_locks still shows what the replay took.
        const locks = await client.query<{ relname: string }>(
          `SELECT c.relname FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
           WHERE l.pid = pg_backend_pid() AND l.mode = 'AccessExclusiveLock'
             AND c.relname IN ('users', 'teams', 'projects', 'transactions',
                               'visible_projects', 'confirmed_projects', 'non_deleted_transactions')`,
        )
        expect(locks.rows).toEqual([])
        const after = await client.query(viewSql, [VIEWS])
        expect(after.rows).toEqual(before.rows)
      } finally {
        // A failed expect must not hand a pooled client back inside an open transaction.
        await client.query('ROLLBACK').catch(() => undefined)
        client.release()
      }
    })

    it('a database with the columns but the old views (db:push) gets each view re-created', async () => {
      for (const v of VIEWS) {
        const base = v === 'non_deleted_transactions' ? 'transactions' : 'projects'
        const cols = await pool.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_name = $1 AND column_name NOT LIKE 'manager_share_percent%'
             AND NOT ($1 = 'transactions' AND column_name = 'manager_id')
           ORDER BY ordinal_position`,
          [base],
        )
        const list = cols.rows.map((r) => `"${r.column_name}"`).join(', ')
        await pool.query(`DROP VIEW ${v}`)
        await pool.query(
          `CREATE VIEW ${v} AS ${VIEW_DEFS[v]!.replace('SELECT *', `SELECT ${list}`)}`,
        )
      }
      expect((await addedColumns()).filter((c) => VIEWS.includes(c.split('.')[0]!))).toEqual([])

      await pool.query(migrationSql)

      expect(await addedColumns()).toEqual(ADDED)
    })
  },
)
