/**
 * manager-role plan PR 4 (AC 4) — the `transactions.period_month` backfill, run against REAL
 * Postgres.
 *
 * Runs the ACTUAL file `drizzle/manual/2026-12-02_transactions_period_month.sql`, not a
 * paraphrase, twice (the deploy replays it on every run). Expected periods below are
 * hand-computed literals; Kyiv is UTC+2 in winter, so 2026-11-30T22:30Z is 2026-12-01 00:30 in
 * Kyiv while 2026-11-30T21:30Z is still 2026-11-30 23:30.
 *
 * Database: a SCRATCH database `crm_scratch_periodmonth_<random>` is created on the server
 * `DATABASE_URL` points at, the Drizzle schema is pushed into it, then put back into the
 * pre-PR-4 shape (no column, the view without it), and it is dropped in `afterAll`. Refused
 * if `DATABASE_URL` names `crm_db`.
 *
 * Run (NEVER against crm_db; DATABASE_URL inline):
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/crm_qa_pm4 \
 *     pnpm --filter @crm/api test -- transactions-period-month-backfill.integration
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
  '../../drizzle/manual/2026-12-02_transactions_period_month.sql',
)
const SCRATCH_NAME = /^crm_scratch_periodmonth_[0-9a-f]{12}$/

const ADMIN_ID = 'a0000000-0000-4000-8000-0000000000c1'
const SENIOR_ID = 'a0000000-0000-4000-8000-0000000000c2'
const REQUEST_WITH_INCOMES = 'a0000000-0000-4000-8000-0000000000d1'
const REQUEST_WITHOUT_INCOMES = 'a0000000-0000-4000-8000-0000000000d2'
const REQUEST_UNPAID = 'a0000000-0000-4000-8000-0000000000d3'

describe.skipIf(!hasDatabaseUrl())(
  'transactions.period_month backfill (2026-12-02_transactions_period_month.sql)',
  () => {
    let adminPool: Pool
    let pool: Pool
    let scratchName: string
    let migrationSql: string
    /** label -> [row id, the period the backfill must write] */
    const expected = new Map<string, [string, string]>()

    async function insertTx(row: {
      type: string
      txDate: string
      status?: string
      salaryMonth?: string | null
      payoutRequestId?: string | null
      sourceIncomeTransactionId?: string | null
      periodMonth?: string | null
    }): Promise<string> {
      const res = await pool.query<{ id: string }>(
        `INSERT INTO transactions
           (type, status, amount, currency, tx_date, receiver_id, created_by, salary_month,
            payout_request_id, source_income_transaction_id${row.periodMonth ? ', period_month' : ''})
         VALUES ($1, $2, '10', 'USD', $3, $4, $5, $6, $7, $8${row.periodMonth ? ', $9' : ''})
         RETURNING id`,
        [
          row.type,
          row.status ?? 'PAID',
          row.txDate,
          SENIOR_ID,
          ADMIN_ID,
          row.salaryMonth ?? null,
          row.payoutRequestId ?? null,
          row.sourceIncomeTransactionId ?? null,
          ...(row.periodMonth ? [row.periodMonth] : []),
        ],
      )
      return res.rows[0]!.id
    }

    async function insertObligation(row: {
      sourceId: string
      closingId?: string | null
      payoutRequestId?: string | null
      createdAt: string
    }): Promise<void> {
      await pool.query(
        `INSERT INTO pending_obligations
           (creditor_user_id, debtor_type, source_transaction_id, closing_transaction_id, amount,
            payout_request_id, created_at)
         VALUES ($1, 'COMPANY', $2, $3, '5', $4, $5)`,
        [
          SENIOR_ID,
          row.sourceId,
          row.closingId ?? null,
          row.payoutRequestId ?? null,
          row.createdAt,
        ],
      )
    }

    async function periods(): Promise<Map<string, string | null>> {
      const res = await pool.query<{ id: string; period_month: string | null }>(
        `SELECT id, period_month FROM transactions`,
      )
      return new Map(res.rows.map((r) => [r.id, r.period_month]))
    }

    async function expectRow(label: string, txRow: Parameters<typeof insertTx>[0], period: string) {
      const id = await insertTx(txRow)
      expected.set(label, [id, period])
      return id
    }

    beforeAll(async () => {
      const base = new URL(process.env['DATABASE_URL']!)
      if (base.pathname.replace('/', '') === 'crm_db')
        throw new Error('refusing to run against crm_db')
      scratchName = `crm_scratch_periodmonth_${randomBytes(6).toString('hex')}`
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
      // Back to the shape production has before this file: no column, and the `SELECT *` view
      // frozen without it.
      await pool.query(`DROP VIEW IF EXISTS non_deleted_transactions`)
      await pool.query(`ALTER TABLE transactions DROP COLUMN period_month`)
      await pool.query(
        `CREATE VIEW non_deleted_transactions AS SELECT * FROM transactions WHERE deleted_at IS NULL`,
      )

      for (const [id, role] of [
        [ADMIN_ID, 'ADMIN'],
        [SENIOR_ID, 'SENIOR'],
      ] as const) {
        await pool.query(
          `INSERT INTO users (id, email, display_name, role, google_id) VALUES ($1, $2, $3, $4, $5)`,
          [id, `pm-${role.toLowerCase()}@test.spec`, `PM ${role}`, role, `g-${id}`],
        )
      }
      for (const id of [REQUEST_WITH_INCOMES, REQUEST_WITHOUT_INCOMES, REQUEST_UNPAID]) {
        await pool.query(
          `INSERT INTO payout_requests (id, senior_id, income_amount, payable_amount, contract_address)
           VALUES ($1, $2, '20', '10', '0x0')`,
          [id, SENIOR_ID],
        )
      }

      // a/b. Plain rows and SALARY: the Kyiv month of tx_date, the salary month of a salary.
      await expectRow(
        'expense-nov-2330-kyiv',
        { type: 'EXPENSE', txDate: '2026-11-30T21:30:00Z' },
        '2026-11',
      )
      await expectRow(
        'expense-dec-0030-kyiv',
        { type: 'EXPENSE', txDate: '2026-11-30T22:30:00Z' },
        '2026-12',
      )
      await expectRow(
        'salary-november-paid-december',
        { type: 'SALARY', txDate: '2026-12-05T00:00:00Z', salaryMonth: '2026-11' },
        '2026-11',
      )
      await expectRow(
        'salary-without-month',
        { type: 'SALARY', txDate: '2026-10-31T22:30:00Z', salaryMonth: null },
        '2026-11',
      )

      // c. A payout batch: incomes in October and on the last November evening; the PAYOUT and
      // PAYOUT_CONFIRMED written in December take the batch's latest income period.
      await expectRow(
        'batch-income-october',
        {
          type: 'SENIOR_INCOME',
          txDate: '2026-10-15T00:00:00Z',
          payoutRequestId: REQUEST_WITH_INCOMES,
        },
        '2026-10',
      )
      await expectRow(
        'batch-income-november-evening',
        {
          type: 'DROP_INCOME',
          txDate: '2026-11-30T21:30:00Z',
          payoutRequestId: REQUEST_WITH_INCOMES,
        },
        '2026-11',
      )
      await expectRow(
        'batch-payout',
        { type: 'PAYOUT', txDate: '2026-12-03T00:00:00Z', payoutRequestId: REQUEST_WITH_INCOMES },
        '2026-11',
      )
      await expectRow(
        'batch-payout-confirmed',
        {
          type: 'PAYOUT_CONFIRMED',
          txDate: '2026-12-04T00:00:00Z',
          payoutRequestId: REQUEST_WITH_INCOMES,
        },
        '2026-11',
      )

      // d. Drop-batch IOUs settled in place in 2027: the batch period, never the settle date.
      // The flipped senior IOU is a SENIOR_INCOME still carrying the request id: it must not
      // count as a batch income (else the PAYOUT above would read 2027-01).
      const flippedDrop = await expectRow(
        'drop-iou-flipped-in-place',
        { type: 'PAYOUT_DROP', txDate: '2027-02-10T00:00:00Z' },
        '2026-11',
      )
      await insertObligation({
        sourceId: flippedDrop,
        closingId: flippedDrop,
        payoutRequestId: REQUEST_WITH_INCOMES,
        createdAt: '2026-12-03T09:00:00Z',
      })
      const flippedSenior = await expectRow(
        'senior-iou-flipped-in-place',
        {
          type: 'SENIOR_INCOME',
          txDate: '2027-01-05T00:00:00Z',
          payoutRequestId: REQUEST_WITH_INCOMES,
        },
        '2026-11',
      )
      await insertObligation({
        sourceId: flippedSenior,
        closingId: flippedSenior,
        payoutRequestId: REQUEST_WITH_INCOMES,
        createdAt: '2026-12-03T09:00:00Z',
      })

      // d. Admin USDT income IOU, still open: its source income's period, not the obligation's
      // December creation month.
      const adminIncome = await expectRow(
        'admin-usdt-income',
        { type: 'ADMIN_INCOME', txDate: '2026-11-30T21:30:00Z' },
        '2026-11',
      )
      const openIou = await expectRow(
        'admin-income-iou-open',
        {
          type: 'SENIOR_PENDING_PAYOUT',
          status: 'PENDING_PAYMENT',
          txDate: '2026-12-01T00:00:00Z',
          sourceIncomeTransactionId: adminIncome,
        },
        '2026-11',
      )
      await insertObligation({ sourceId: openIou, createdAt: '2026-12-01T08:00:00Z' })

      // d. An IOU with neither batch nor source income: the Kyiv month the obligation was made.
      const orphanIou = await expectRow(
        'orphan-iou-flipped',
        { type: 'PAYOUT_DROP', txDate: '2027-02-01T00:00:00Z' },
        '2026-12',
      )
      await insertObligation({
        sourceId: orphanIou,
        closingId: orphanIou,
        createdAt: '2026-11-30T22:30:00Z',
      })

      // e. Pre-ADR two-row settle: the closing row takes the period of the IOU it closes.
      const septemberIncome = await expectRow(
        'admin-income-september',
        { type: 'ADMIN_INCOME', txDate: '2026-09-10T00:00:00Z' },
        '2026-09',
      )
      const twoRowIou = await expectRow(
        'two-row-iou',
        {
          type: 'SENIOR_PENDING_PAYOUT',
          txDate: '2026-09-10T00:00:00Z',
          sourceIncomeTransactionId: septemberIncome,
        },
        '2026-09',
      )
      const closingRow = await expectRow(
        'two-row-closing',
        { type: 'SENIOR_PAID', txDate: '2026-12-20T00:00:00Z' },
        '2026-09',
      )
      await insertObligation({
        sourceId: twoRowIou,
        closingId: closingRow,
        createdAt: '2026-09-10T10:00:00Z',
      })

      // c (SO-5). An unpaid batch: the API's `latestIncomePeriodMonth` reads every linked income
      // whatever its status, so a PENDING_PAYMENT income counts here too. (A linked income
      // cannot be soft-deleted: the trash service refuses it.)
      await expectRow(
        'unpaid-batch-income-october',
        {
          type: 'SENIOR_INCOME',
          status: 'PENDING_PAYMENT',
          txDate: '2026-10-20T00:00:00Z',
          payoutRequestId: REQUEST_UNPAID,
        },
        '2026-10',
      )
      await expectRow(
        'unpaid-batch-income-november-evening',
        {
          type: 'SENIOR_INCOME',
          status: 'PENDING_PAYMENT',
          txDate: '2026-11-30T21:30:00Z',
          payoutRequestId: REQUEST_UNPAID,
        },
        '2026-11',
      )
      await expectRow(
        'unpaid-batch-payout',
        {
          type: 'PAYOUT',
          status: 'PENDING_PAYMENT',
          txDate: '2026-12-02T00:00:00Z',
          payoutRequestId: REQUEST_UNPAID,
        },
        '2026-11',
      )

      // f. A batch row whose request has no income: the Kyiv month of its tx_date.
      await expectRow(
        'payout-without-incomes',
        {
          type: 'PAYOUT',
          txDate: '2026-11-30T22:30:00Z',
          payoutRequestId: REQUEST_WITHOUT_INCOMES,
        },
        '2026-12',
      )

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

    it('adds the column, re-creates the view with it, and stamps every row as hand-computed', async () => {
      await pool.query(migrationSql)

      const view = await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_name = 'non_deleted_transactions' AND column_name = 'period_month'`,
      )
      expect(view.rowCount).toBe(1)

      const got = await periods()
      expect(got.size).toBe(expected.size)
      for (const [label, [id, period]] of expected) {
        expect(got.get(id), label).toBe(period)
      }
    })

    it('re-applies cleanly and moves no stamped row; only a NULL row written since is stamped', async () => {
      const before = await periods()
      const lateRow = await insertTx({ type: 'EXPENSE', txDate: '2026-11-30T22:30:00Z' })
      const presetRow = await insertTx({
        type: 'EXPENSE',
        txDate: '2026-11-10T00:00:00Z',
        periodMonth: '2026-07',
      })

      await pool.query(migrationSql)

      const after = await periods()
      for (const [id, period] of before) expect(after.get(id)).toBe(period)
      expect(after.get(lateRow)).toBe('2026-12')
      expect(after.get(presetRow)).toBe('2026-07')
    })

    it('S2-2: a replay on a migrated database takes no ACCESS EXCLUSIVE lock and keeps the view', async () => {
      const migrated = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
         WHERE table_name IN ('transactions', 'non_deleted_transactions')
           AND column_name = 'period_month'
         ORDER BY table_name`,
      )
      expect(migrated.rows.map((r) => r.table_name)).toEqual([
        'non_deleted_transactions',
        'transactions',
      ])
      const viewSql = `SELECT c.oid::text AS oid, pg_get_viewdef(c.oid) AS def
                       FROM pg_class c WHERE c.relname = 'non_deleted_transactions'`
      const viewBefore = await pool.query<{ oid: string; def: string }>(viewSql)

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
        const viewAfter = await client.query<{ oid: string; def: string }>(viewSql)
        expect(viewAfter.rows).toEqual(viewBefore.rows)
      } finally {
        // A failed expect must not hand a pooled client back inside an open transaction.
        await client.query('ROLLBACK').catch(() => undefined)
        client.release()
      }
    })

    it('S2-2: a database with the column but the old view (db:push) gets the view re-created', async () => {
      await pool.query(`DROP VIEW non_deleted_transactions`)
      const cols = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_name = 'transactions' AND column_name <> 'period_month'
         ORDER BY ordinal_position`,
      )
      const list = cols.rows.map((r) => `"${r.column_name}"`).join(', ')
      await pool.query(
        `CREATE VIEW non_deleted_transactions AS
         SELECT ${list} FROM transactions WHERE deleted_at IS NULL`,
      )

      await pool.query(migrationSql)

      const view = await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_name = 'non_deleted_transactions' AND column_name = 'period_month'`,
      )
      expect(view.rowCount).toBe(1)
    })

    it('SO-2: with no NULL row the steps do not run, so a renamed source column does not fail the replay', async () => {
      // Without the guard plpgsql would plan step b and fail on the missing column. (A pending
      // obligations column: renaming a transactions column would break the `SELECT *` view.)
      await pool.query(
        `ALTER TABLE pending_obligations RENAME COLUMN closing_transaction_id TO closing_moved`,
      )
      try {
        await expect(pool.query(migrationSql)).resolves.toBeDefined()
      } finally {
        await pool.query(
          `ALTER TABLE pending_obligations RENAME COLUMN closing_moved TO closing_transaction_id`,
        )
      }
    })

    it('fails loud with the count only when a row cannot be stamped', async () => {
      // Every row is stamped by step f unless tx_date is NULL, which the NOT NULL column
      // forbids; the guard is proven by disabling that constraint on the scratch database.
      await pool.query(`ALTER TABLE transactions ALTER COLUMN tx_date DROP NOT NULL`)
      const id = await insertTx({ type: 'EXPENSE', txDate: '2026-11-10T00:00:00Z' })
      await pool.query(
        `UPDATE transactions SET tx_date = NULL, period_month = NULL WHERE id = $1`,
        [id],
      )

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        await expect(client.query(migrationSql)).rejects.toThrow(
          /^transactions\.period_month backfill left 1 row\(s\) NULL$/,
        )
        await client.query('ROLLBACK')
      } finally {
        client.release()
      }
    })
  },
)
