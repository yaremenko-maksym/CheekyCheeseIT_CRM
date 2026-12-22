import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import { splitSqlStatements } from './manual-sql-statements'

/**
 * Backlog 535 — a manual index file must not stall writers for its whole wait.
 *
 * WHY: `CREATE INDEX` needs a SHARE lock and `ADD COLUMN` an ACCESS EXCLUSIVE one. While either
 * waits behind an open writer, every new writer queues behind IT. Without a short `lock_timeout` a
 * single slow transaction stopped all writes to `transactions` during a deploy. The files now wait
 * in short attempts, and a replay takes no lock that a writer holds up.
 *
 * The cases compare ORDER, not durations: the queued writer must finish while the slow
 * transaction is still open. With one long wait it finishes only after the file has failed.
 *
 * ISOLATION: own schema with stub tables; the real files run there through `search_path`.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
const SCHEMA = 'ddl_manual_index_lock_wait'

interface ManualFile {
  file: string
  /** The table the slow writer holds. */
  table: string
  indexes: string[]
  /** `false`: the deploy applies the file without `--single-transaction`. */
  singleTransaction: boolean
  /** Columns an earlier file adds in production. */
  setup?: string
  /** What the file raises itself when its index is not the one it wants. */
  ownCheck?: RegExp
}

const FILES: ManualFile[] = [
  {
    file: '2026-07-04_audit_hardening_constraints.sql',
    table: 'transactions',
    singleTransaction: false,
    indexes: [
      'uq_transactions_salary_receiver_month',
      'uq_pending_obligations_source_pending',
      'employee_contracts_one_per_user',
      'uq_contract_templates_active_role',
      'uq_tos_versions_active',
      'uq_interviews_created_project_id',
      'uq_transactions_dividend_idempotency_key',
    ],
  },
  {
    file: '2026-07-14_usdt_income_idempotency_index.sql',
    table: 'transactions',
    singleTransaction: false,
    indexes: ['uq_transactions_admin_income_idempotency_key'],
  },
  {
    file: '2026-08-01_transaction_soft_delete.sql',
    table: 'transactions',
    singleTransaction: false,
    indexes: ['idx_transactions_active_created_at'],
    ownCheck: /exists but is INVALID/,
  },
  {
    file: '2026-08-12_admin_income_drop_backfill_column.sql',
    table: 'transactions',
    singleTransaction: false,
    indexes: ['uq_transactions_source_income_drop_link'],
  },
  {
    file: '2026-08-19_senior_drop_income_idempotency_index.sql',
    table: 'transactions',
    singleTransaction: false,
    indexes: [
      'uq_transactions_senior_income_idempotency_key',
      'uq_transactions_drop_income_idempotency_key',
    ],
  },
  {
    file: '2026-10-04_multiple_salary_transactions_prepare.sql',
    table: 'transactions',
    singleTransaction: false,
    indexes: [
      'uq_transactions_salary_idempotency_key',
      'uq_salary_month_initializations_receiver_month',
    ],
    setup:
      'ALTER TABLE transactions ADD COLUMN deleted_at timestamptz, ADD COLUMN idempotency_key uuid',
    ownCheck: /unexpected definition/,
  },
  {
    file: '2026-10-04_multiple_salary_transactions_activate.sql',
    table: 'transactions',
    singleTransaction: false,
    indexes: ['idx_transactions_salary_receiver_month'],
  },
  {
    file: '2026-11-19_interviews_job_opportunity.sql',
    table: 'interviews',
    singleTransaction: true,
    indexes: ['uq_interviews_job_opportunity_senior'],
    ownCheck: /not in the intended state/,
  },
  {
    file: '2026-12-07_finance_create_idempotency.sql',
    table: 'transactions',
    singleTransaction: true,
    indexes: [
      'uq_transactions_expense_idempotency_key',
      'uq_transactions_admin_transfer_idempotency_key',
      'uq_transactions_company_deposit_idempotency_key',
    ],
    setup: 'ALTER TABLE transactions ADD COLUMN idempotency_key uuid',
  },
  {
    file: '2026-12-09_transactions_party_indexes.sql',
    table: 'transactions',
    singleTransaction: true,
    indexes: ['idx_transactions_sender_id', 'idx_transactions_receiver_id'],
  },
  {
    file: '2026-12-15_membership_indexes.sql',
    table: 'project_members',
    singleTransaction: true,
    indexes: [
      'team_members_team_user_active_uidx',
      'team_members_user_idx',
      'project_members_project_user_idx',
      'project_members_user_idx',
    ],
  },
]

let pool: Pool

/** Replaces the one shipped `from`; a file without exactly one would skip its case silently. */
function replaceOnce(sql: string, from: string, to: string): string {
  const parts = sql.split(from)
  if (parts.length !== 2) throw new Error(`expected exactly one ${from}, found ${parts.length - 1}`)
  return parts.join(to)
}

/** Applies the file the way the deploy does, with shorter waits. */
async function applyFile(
  client: PoolClient,
  { file, singleTransaction }: ManualFile,
  wait = '500ms',
  pause = '1',
): Promise<void> {
  let sql = readFileSync(join(DIR, file), 'utf8').split('public.').join(`${SCHEMA}.`)
  sql = replaceOnce(sql, `'2s'`, `'${wait}'`)
  sql = replaceOnce(sql, 'pg_sleep(1)', `pg_sleep(${pause})`)
  const statements = splitSqlStatements(sql)
  if (singleTransaction) await client.query('BEGIN')
  try {
    for (const statement of statements) await client.query(statement)
    if (singleTransaction) await client.query('COMMIT')
  } catch (error) {
    if (singleTransaction) await client.query('ROLLBACK')
    throw error
  }
}

async function indexNames(): Promise<string[]> {
  const { rows } = await pool.query<{ indexname: string }>(
    `SELECT indexname FROM pg_indexes
      WHERE schemaname = $1 AND indexname NOT LIKE '%\\_pkey' ORDER BY indexname`,
    [SCHEMA],
  )
  return rows.map((row) => row.indexname)
}

/** Resolves when some session waits for a lock on the stub table that a writer holds up. */
async function untilLockWaits(table: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM pg_locks
        WHERE relation = $1::regclass
          AND mode IN ('ShareLock', 'AccessExclusiveLock') AND NOT granted`,
      [`${SCHEMA}.${table}`],
    )
    if (rowCount) return
    await sleep(25)
  }
  throw new Error(`no session waits for a lock on ${table}`)
}

describe.skipIf(!hasDatabaseUrl())('manual index files: the lock wait is bounded', () => {
  beforeAll(async () => {
    pool = new Pool({
      connectionString: process.env['DATABASE_URL'],
      // The statement timeout ends an unbounded wait, so a regression fails its own case only.
      options: `-c search_path=${SCHEMA} -c statement_timeout=10000`,
    })
    const { rows } = await pool.query<{ db: string }>(`SELECT current_database() AS db`)
    if (rows[0]?.db === 'crm_db') throw new Error('refusing the live database')
  })

  beforeEach(async () => {
    await pool.query(`
      DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
      CREATE SCHEMA ${SCHEMA};
      CREATE TYPE transaction_type AS ENUM (
        'SALARY', 'DIVIDEND_TO_ADMIN', 'ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME',
        'DROP_PENDING_PAYOUT', 'PAYOUT_DROP', 'EXPENSE', 'ADMIN_TRANSFER', 'COMPANY_DEPOSIT');
      CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE projects (id uuid PRIMARY KEY);
      CREATE TABLE job_opportunities (id uuid PRIMARY KEY);
      CREATE TABLE transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), type transaction_type, sender_id uuid,
        receiver_id uuid, salary_month varchar(7), created_by uuid, created_at timestamptz);
      CREATE TABLE interviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), senior_id uuid);
      CREATE TABLE pending_obligations (source_transaction_id uuid, status text);
      CREATE TABLE employee_contracts (user_id uuid, status text);
      CREATE TABLE contract_templates (target_role text, is_active boolean);
      CREATE TABLE tos_versions (is_active boolean);
      CREATE TABLE team_members (team_id uuid, user_id uuid, left_at timestamptz);
      CREATE TABLE project_members (project_id uuid, user_id uuid, left_at timestamptz);
    `)
  })

  afterAll(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await pool?.end()
  })

  it.each(FILES)(
    '$file: a queued writer goes on before the slow transaction ends, and the file still applies',
    async (manual) => {
      const { table, indexes, setup } = manual
      if (setup) await pool.query(setup)
      const slow = await pool.connect()
      const deploy = await pool.connect()
      try {
        await slow.query('BEGIN')
        await slow.query(`INSERT INTO ${table} DEFAULT VALUES`)

        let deployEnded = false
        const applied = applyFile(deploy, manual).finally(() => {
          deployEnded = true
        })
        applied.catch(() => undefined)
        await untilLockWaits(table)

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
    async (manual) => {
      if (manual.setup) await pool.query(manual.setup)
      const slow = await pool.connect()
      const deploy = await pool.connect()
      try {
        await applyFile(deploy, manual)
        await slow.query('BEGIN')
        await slow.query(`INSERT INTO ${manual.table} DEFAULT VALUES`)
        await deploy.query(`SET statement_timeout = '1s'`)
        await deploy.query(`SET lock_timeout = '300ms'`)
        await expect(applyFile(deploy, manual, '300ms')).resolves.toBeUndefined()
      } finally {
        await deploy.query(`RESET statement_timeout`)
        await deploy.query(`RESET lock_timeout`)
        await slow.query('ROLLBACK')
        slow.release()
        deploy.release()
      }
    },
    40_000,
  )

  it.each(FILES)(
    '$file: the tenth timed-out attempt fails the file and leaves no index',
    async (manual) => {
      if (manual.setup) await pool.query(manual.setup)
      const slow = await pool.connect()
      const deploy = await pool.connect()
      const retries: string[] = []
      const onNotice = (notice: { message?: string | undefined }): void => {
        if (notice.message?.includes('trying again')) retries.push(notice.message)
      }
      deploy.on('notice', onNotice)
      try {
        await slow.query('BEGIN')
        await slow.query(`INSERT INTO ${manual.table} DEFAULT VALUES`)
        await expect(applyFile(deploy, manual, '20ms', '0')).rejects.toMatchObject({
          code: '55P03',
        })
        expect(retries).toHaveLength(9)
        expect(await indexNames()).toEqual([])
      } finally {
        deploy.off('notice', onNotice)
        await slow.query('ROLLBACK')
        slow.release()
        deploy.release()
      }
    },
    40_000,
  )

  it.each(FILES)('$file: an index that is not valid is reported', async (manual) => {
    // A failed CONCURRENTLY build is how Postgres leaves such an index behind. Only the name
    // matters to the files, so it sits on a table of its own.
    await pool.query(`CREATE TABLE duplicates AS SELECT 1 AS v FROM generate_series(1, 2)`)
    if (manual.setup) await pool.query(manual.setup)
    const names = manual.indexes.filter((name) => !name.includes('month_initializations'))
    for (const name of names) {
      await expect(
        pool.query(`CREATE UNIQUE INDEX CONCURRENTLY ${name} ON duplicates (v)`),
      ).rejects.toMatchObject({ code: '23505' })
    }

    const deploy = await pool.connect()
    const warnings: string[] = []
    const onNotice = (notice: {
      severity?: string | undefined
      message?: string | undefined
    }): void => {
      if (notice.severity === 'WARNING' && notice.message) warnings.push(notice.message)
    }
    deploy.on('notice', onNotice)
    try {
      const error = await applyFile(deploy, manual).then(
        () => '',
        (reason: Error) => reason.message,
      )
      expect(error).toMatch(manual.ownCheck ?? /^$/)
      // The soft-delete file reports it in its own error instead of a warning.
      const report = [...warnings, error].join('\n')
      for (const name of names) expect(report).toContain(name)
      expect(report).toMatch(/not valid|INVALID/)
    } finally {
      deploy.off('notice', onNotice)
      deploy.release()
    }
  })
})
