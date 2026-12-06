/**
 * manager-role plan PR 5c — the expense attribution DDL, run against REAL Postgres.
 *
 * Runs the ACTUAL file `drizzle/manual/2026-12-06_expense_attribution.sql`, not a paraphrase,
 * twice (the deploy replays it on every run).
 *
 * Database: a SCRATCH database `crm_scratch_expattr_<random>` is created on the server
 * `DATABASE_URL` points at, the Drizzle schema is pushed into it, then put back into the
 * pre-PR-5c shape (no columns, no types, the `SELECT *` view without them), and it is dropped in
 * `afterAll`. Refused if `DATABASE_URL` names `crm_db`.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm5c \
 *     pnpm --filter @crm/api test -- expense-attribution-ddl.integration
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
  '../../drizzle/manual/2026-12-06_expense_attribution.sql',
)
const SCRATCH_NAME = /^crm_scratch_expattr_[0-9a-f]{12}$/
const ADMIN_ID = 'a0000000-0000-4000-8000-0000000000e2'
const NEW_COLUMNS = ['expense_category', 'expense_scope', 'salary_override_conflict']

/** Every column the file adds, as `relation.column`, sorted. */
const ADDED = [
  'non_deleted_transactions.expense_category',
  'non_deleted_transactions.expense_scope',
  'non_deleted_transactions.salary_override_conflict',
  'transactions.expense_category',
  'transactions.expense_scope',
  'transactions.salary_override_conflict',
]
const VIEW = 'non_deleted_transactions'
const VIEW_DEF = `SELECT * FROM transactions WHERE deleted_at IS NULL`

describe.skipIf(!hasDatabaseUrl())(
  'expense attribution DDL (2026-12-06_expense_attribution.sql)',
  () => {
    let adminPool: Pool
    let pool: Pool
    let scratchName: string
    let migrationSql: string
    let txId: string

    async function addedColumns(): Promise<string[]> {
      const res = await pool.query<{ c: string }>(
        `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
         WHERE table_schema = current_schema() AND column_name = ANY($1)
         ORDER BY 1`,
        [NEW_COLUMNS],
      )
      return res.rows.map((r) => r.c)
    }

    async function enumLabels(): Promise<Record<string, string[]>> {
      const res = await pool.query<{ typname: string; labels: string[] }>(
        `SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels
         FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
         WHERE t.typname IN ('expense_category', 'expense_scope')
           AND t.typnamespace = current_schema()::regnamespace
         GROUP BY t.typname ORDER BY t.typname`,
      )
      return Object.fromEntries(res.rows.map((r) => [r.typname, r.labels]))
    }

    const viewSql = `SELECT c.relname, c.oid::text AS oid, pg_get_viewdef(c.oid) AS def
                     FROM pg_class c WHERE c.relname = $1`

    async function toPrePrShape(): Promise<void> {
      await pool.query(`DROP VIEW IF EXISTS ${VIEW}`)
      await pool.query(
        `ALTER TABLE transactions DROP COLUMN IF EXISTS expense_category,
           DROP COLUMN IF EXISTS expense_scope,
           DROP COLUMN IF EXISTS salary_override_conflict`,
      )
      await pool.query(`DROP TYPE IF EXISTS expense_category`)
      await pool.query(`DROP TYPE IF EXISTS expense_scope`)
      await pool.query(`CREATE VIEW ${VIEW} AS ${VIEW_DEF}`)
    }

    beforeAll(async () => {
      const base = new URL(process.env['DATABASE_URL']!)
      if (base.pathname.replace('/', '') === 'crm_db')
        throw new Error('refusing to run against crm_db')
      scratchName = `crm_scratch_expattr_${randomBytes(6).toString('hex')}`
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
        [ADMIN_ID, 'expattr-admin@test.spec', 'EA ADMIN', 'ADMIN', `g-${ADMIN_ID}`],
      )
      const tx = await pool.query<{ id: string }>(
        `INSERT INTO transactions (type, status, amount, currency, tx_date, period_month, sender_id, receiver_label, created_by)
         VALUES ('EXPENSE', 'PAID', '10', 'USD', now(), '2026-11', $1, 'Bank fee', $1) RETURNING id`,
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

    it('creates both types, adds every column, re-creates the view, backfills nothing', async () => {
      expect(await addedColumns()).toEqual([])
      expect(await enumLabels()).toEqual({})

      await pool.query(migrationSql)

      expect(await addedColumns()).toEqual(ADDED)
      expect(await enumLabels()).toEqual({
        expense_category: ['CURRENCY_CONVERSION', 'TRANSFER_FEE', 'TAX', 'OTHER'],
        expense_scope: ['PROJECT', 'GENERAL', 'MANAGER_SETTLEMENT'],
      })
      const row = await pool.query(
        `SELECT expense_category, expense_scope, salary_override_conflict, receiver_label
         FROM non_deleted_transactions WHERE id = $1`,
        [txId],
      )
      // AC 5: the legacy row keeps its free-text category; nothing is backfilled.
      expect(row.rows).toEqual([
        {
          expense_category: null,
          expense_scope: null,
          salary_override_conflict: null,
          receiver_label: 'Bank fee',
        },
      ])
    })

    it('a replay takes no ACCESS EXCLUSIVE lock and leaves the view untouched', async () => {
      expect(await addedColumns()).toEqual(ADDED)
      const before = await pool.query(viewSql, [VIEW])
      expect(before.rowCount).toBe(1)

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await client.query(migrationSql)
        // Locks live until the transaction ends, so pg_locks still shows what the replay took.
        const locks = await client.query<{ relname: string }>(
          `SELECT c.relname FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
           WHERE l.pid = pg_backend_pid() AND l.mode = 'AccessExclusiveLock'
             AND c.relname IN ('transactions', 'non_deleted_transactions')`,
        )
        expect(locks.rows).toEqual([])
        const after = await client.query(viewSql, [VIEW])
        expect(after.rows).toEqual(before.rows)
      } finally {
        // A failed expect must not hand a pooled client back inside an open transaction.
        await client.query('ROLLBACK').catch(() => undefined)
        client.release()
      }
    })

    it('a database with the columns but the old view (db:push) gets the view re-created', async () => {
      const cols = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'transactions' AND NOT (column_name = ANY($1))
         ORDER BY ordinal_position`,
        [NEW_COLUMNS],
      )
      const list = cols.rows.map((r) => `"${r.column_name}"`).join(', ')
      await pool.query(`DROP VIEW ${VIEW}`)
      await pool.query(`CREATE VIEW ${VIEW} AS ${VIEW_DEF.replace('SELECT *', `SELECT ${list}`)}`)
      expect((await addedColumns()).filter((c) => c.startsWith(`${VIEW}.`))).toEqual([])

      await pool.query(migrationSql)

      expect(await addedColumns()).toEqual(ADDED)
    })
  },
)
