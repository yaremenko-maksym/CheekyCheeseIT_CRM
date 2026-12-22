/**
 * Manager-role plan PR 4b — `transactions.period_month` becomes NOT NULL. Runs the ACTUAL file
 * `drizzle/manual/2026-12-03_transactions_period_month_not_null.sql` against REAL Postgres, the
 * way the deploy applies it (one connection, one transaction), after PR 4's
 * `2026-12-02_transactions_period_month.sql`.
 *
 * Database: a SCRATCH database `crm_scratch_pmnotnull_<random>` is created on the server
 * `DATABASE_URL` points at, the Drizzle schema is pushed into it, and it is dropped in
 * `afterAll`. Refused if `DATABASE_URL` names `crm_db`.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa \
 *     pnpm --filter @crm/api test -- transactions-period-month-not-null.integration
 */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from './schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { shortenLockTimeout } from '../test/shorten-lock-timeout'
import { withPeriodMonth } from '../finance/period-month.util'

const MANUAL_DIR = path.resolve(__dirname, '../../drizzle/manual')
const NOT_NULL_SQL = readFileSync(
  path.join(MANUAL_DIR, '2026-12-03_transactions_period_month_not_null.sql'),
  'utf8',
)
const PR4_SQL = readFileSync(
  path.join(MANUAL_DIR, '2026-12-02_transactions_period_month.sql'),
  'utf8',
)
const SCRATCH_NAME = /^crm_scratch_pmnotnull_[0-9a-f]{12}$/
const ADMIN_ID = 'a0000000-0000-4000-8000-0000000004b1'
const SENIOR_ID = 'a0000000-0000-4000-8000-0000000004b2'
const NOW_NOT_NULL = 'transactions.period_month is now NOT NULL (0 NULL rows checked)'
const ALREADY = 'transactions.period_month is already NOT NULL; nothing to do'

describe.skipIf(!hasDatabaseUrl())(
  'transactions.period_month NOT NULL (2026-12-03_transactions_period_month_not_null.sql)',
  () => {
    let adminPool: Pool
    let pool: Pool
    let scratchName: string

    /** Apply a file on one connection inside an explicit transaction (the deploy's
     * `--single-transaction`). Reports the NOTICE lines and whether this backend held an
     * ACCESS EXCLUSIVE lock on `transactions` before COMMIT. */
    async function apply(sql: string): Promise<{ notices: string[]; exclusiveLock: boolean }> {
      const client: PoolClient = await pool.connect()
      const notices: string[] = []
      const onNotice = (m: { message?: string | undefined }): void => {
        notices.push(m.message ?? '')
      }
      client.on('notice', onNotice)
      try {
        await client.query('BEGIN')
        await client.query(sql)
        const lock = await client.query<{ held: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_locks
              WHERE pid = pg_backend_pid()
                AND relation = 'transactions'::regclass
                AND mode = 'AccessExclusiveLock') AS held`,
        )
        await client.query('COMMIT')
        return { notices, exclusiveLock: lock.rows[0]!.held }
      } catch (err) {
        await client.query('ROLLBACK')
        throw err
      } finally {
        client.off('notice', onNotice)
        client.release()
      }
    }

    async function isNotNull(): Promise<boolean> {
      const res = await pool.query<{ is_nullable: string }>(
        `SELECT is_nullable FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'transactions'
            AND column_name = 'period_month'`,
      )
      return res.rows[0]!.is_nullable === 'NO'
    }

    async function rowCount(): Promise<number> {
      const res = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM transactions`)
      return Number(res.rows[0]!.n)
    }

    function insertTx(periodMonth: string | null) {
      return pool.query(
        `INSERT INTO transactions
           (type, status, amount, currency, tx_date, period_month, receiver_id,
            senior_share_percent, created_by)
         VALUES ('SENIOR_INCOME', 'PAID', '1', 'USD', '2026-12-05T10:00:00Z', $1, $2, 100, $3)`,
        [periodMonth, SENIOR_ID, ADMIN_ID],
      )
    }

    beforeAll(async () => {
      const base = new URL(process.env['DATABASE_URL']!)
      if (base.pathname.replace('/', '') === 'crm_db')
        throw new Error('refusing to run against crm_db')
      scratchName = `crm_scratch_pmnotnull_${randomBytes(6).toString('hex')}`
      if (!SCRATCH_NAME.test(scratchName)) throw new Error(`bad scratch name ${scratchName}`)

      adminPool = new Pool({ connectionString: base.toString(), max: 1 })
      adminPool.on('error', () => undefined)
      const who = await adminPool.query('SELECT current_database() AS db')
      if (who.rows[0].db === 'crm_db') throw new Error('connected to crm_db — refusing')
      await adminPool.query(`CREATE DATABASE ${scratchName}`)

      const scratchUrl = new URL(base.toString())
      scratchUrl.pathname = `/${scratchName}`
      pool = new Pool({ connectionString: scratchUrl.toString(), max: 2 })
      pool.on('error', () => undefined)

      const db = drizzle(pool, { schema })
      const { pushSchema } = await import('drizzle-kit/api')
      const pushed = await pushSchema(schema, db as never)
      await pushed.apply()

      for (const [id, role] of [
        [ADMIN_ID, 'ADMIN'],
        [SENIOR_ID, 'SENIOR'],
      ] as const) {
        await pool.query(
          `INSERT INTO users (id, email, display_name, role, google_id) VALUES ($1, $2, $3, $4, $5)`,
          [id, `pmnn-${role.toLowerCase()}@test.spec`, `PmNN ${role}`, role, `g-${id}`],
        )
      }
    }, 120_000)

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

    it('schema.ts already declares the end state: the pushed column is NOT NULL', async () => {
      expect(await isNotNull()).toBe(true)
      await expect(insertTx(null)).rejects.toMatchObject({ code: '23502', column: 'period_month' })
      expect(await rowCount()).toBe(0)
    })

    it('AC 2: a NULL row aborts the file with the count only and leaves the column nullable', async () => {
      // Production before this file: PR 4 added the column nullable.
      await pool.query('ALTER TABLE transactions ALTER COLUMN period_month DROP NOT NULL')
      await insertTx('2026-12')
      await insertTx(null)
      await insertTx(null)

      const err = await apply(NOT_NULL_SQL).then(
        () => null,
        (e: Error) => e,
      )
      expect(err?.message).toMatch(
        /^transactions\.period_month NOT NULL refused: 2 row\(s\) still have period_month IS NULL$/,
      )
      // The count only: no row id reaches the deploy log.
      expect(err?.message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/)
      expect(await isNotNull()).toBe(false)
      expect(await rowCount()).toBe(3)
    })

    it('fails fast (lock_timeout, 55P03) instead of queueing behind a lock the old API holds', async () => {
      // The 2 NULL rows from AC 2 are still there on purpose: the file must take ACCESS
      // EXCLUSIVE BEFORE it counts them (no lock upgrade), so it waits for the lock and fails
      // 55P03. A count under a lighter lock would not wait and would raise the count message.
      const holder = await pool.connect()
      try {
        await holder.query('BEGIN')
        await holder.query('SELECT count(*) FROM transactions')
        const started = Date.now()
        await expect(apply(shortenLockTimeout(NOT_NULL_SQL, '1s'))).rejects.toMatchObject({
          code: '55P03',
        })
        const waitedMs = Date.now() - started
        // The file's own bound (10s, shortened) ended the wait.
        expect(waitedMs).toBeGreaterThanOrEqual(900)
        expect(waitedMs).toBeLessThan(9_000)
      } finally {
        try {
          await holder.query('ROLLBACK')
          // Clean the 2 NULL rows even when an assertion failed, so later cases start clean.
          await holder.query(
            `UPDATE transactions SET period_month = '2026-12' WHERE period_month IS NULL`,
          )
        } finally {
          holder.release()
        }
      }
      expect(await isNotNull()).toBe(false)
    }, 40_000)

    it('with 0 NULL rows the first apply takes the lock and sets NOT NULL without rewriting data', async () => {
      const before = await pool.query(`SELECT id, period_month FROM transactions ORDER BY id`)

      const first = await apply(NOT_NULL_SQL)

      expect(first.notices).toEqual([NOW_NOT_NULL])
      // Positive control for the replay case below: the lock probe does see the ALTER's lock.
      expect(first.exclusiveLock).toBe(true)
      expect(await isNotNull()).toBe(true)
      const after = await pool.query(`SELECT id, period_month FROM transactions ORDER BY id`)
      expect(after.rows).toEqual(before.rows)
      await expect(insertTx(null)).rejects.toMatchObject({ code: '23502', column: 'period_month' })
    })

    it('AC 1: a second apply is a no-op with no ACCESS EXCLUSIVE lock (every deploy re-runs it)', async () => {
      const replay = await apply(NOT_NULL_SQL)
      expect(replay.notices).toEqual([ALREADY])
      expect(replay.exclusiveLock).toBe(false)
      expect(await isNotNull()).toBe(true)
      expect(await rowCount()).toBe(3)
    })

    it('AC 3: a writer insert (withPeriodMonth) succeeds once the column is NOT NULL', async () => {
      const db = drizzle(pool, { schema })
      const [row] = await db
        .insert(schema.transactions)
        .values(
          withPeriodMonth({
            type: 'SENIOR_INCOME',
            status: 'PAID',
            amount: '2',
            currency: 'USD',
            txDate: new Date('2026-12-31T22:30:00Z'),
            receiverId: SENIOR_ID,
            seniorSharePercent: 100,
            createdBy: ADMIN_ID,
          }),
        )
        .returning({ periodMonth: schema.transactions.periodMonth })
      // 22:30 UTC on 31 Dec is already January in Kyiv.
      expect(row!.periodMonth).toBe('2027-01')
    })

    it('raises when the column does not exist (the file never runs before PR 4)', async () => {
      await pool.query('ALTER TABLE transactions RENAME COLUMN period_month TO period_month_x')
      try {
        await expect(apply(NOT_NULL_SQL)).rejects.toThrow(
          /^transactions\.period_month does not exist$/,
        )
      } finally {
        await pool.query('ALTER TABLE transactions RENAME COLUMN period_month_x TO period_month')
      }
    })

    it('deploy order: PR 4 file then this file, then both replayed as no-ops', async () => {
      // Production before PR 4: no column, and the `SELECT *` view frozen without it.
      await pool.query(`DROP VIEW IF EXISTS non_deleted_transactions`)
      await pool.query(`ALTER TABLE transactions DROP COLUMN period_month`)
      await pool.query(
        `CREATE VIEW non_deleted_transactions AS SELECT * FROM transactions WHERE deleted_at IS NULL`,
      )

      await apply(PR4_SQL)
      expect(await isNotNull()).toBe(false)
      const first = await apply(NOT_NULL_SQL)
      expect(first.notices).toEqual([NOW_NOT_NULL])
      expect(await isNotNull()).toBe(true)

      await apply(PR4_SQL)
      const replay = await apply(NOT_NULL_SQL)
      expect(replay.notices).toEqual([ALREADY])
      expect(replay.exclusiveLock).toBe(false)
      expect(await isNotNull()).toBe(true)
      expect(await rowCount()).toBe(4)
    })
  },
)
