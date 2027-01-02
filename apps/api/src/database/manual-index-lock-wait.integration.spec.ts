import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
 * ISOLATION: own schema with stub tables; the real files run there through `search_path`. A second
 * schema later in the path has an index with every name and the table the salary file creates, so a
 * file that looks a name up along the whole path finds the wrong one and builds nothing.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
const SCHEMA = 'ddl_manual_index_lock_wait'
const DECOY_SCHEMA = `${SCHEMA}_decoy`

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
  {
    file: '2026-12-23_manager_payout_idempotency.sql',
    table: 'transactions',
    singleTransaction: true,
    indexes: ['uq_transactions_manager_payout_idempotency_key'],
    setup: 'ALTER TABLE transactions ADD COLUMN idempotency_key uuid',
  },
  {
    file: '2026-12-25_finance_read_indexes.sql',
    table: 'transactions',
    singleTransaction: true,
    indexes: [
      'idx_payout_requests_senior_id',
      'idx_transactions_payout_request_id',
      'idx_transactions_recipient_id',
      'idx_transactions_project_id',
      'idx_transactions_manager_id',
    ],
    setup: `ALTER TABLE transactions ADD COLUMN recipient_id uuid, ADD COLUMN payout_request_id uuid,
        ADD COLUMN project_id uuid, ADD COLUMN manager_id uuid;
      CREATE TABLE payout_requests (senior_id uuid)`,
  },
]

let pool: Pool

/** Replaces every shipped `from`; a file without one would skip its case silently. */
function replaceShipped(sql: string, from: string, to: string): string {
  if (!sql.includes(from)) throw new Error(`expected ${from} in the file`)
  return sql.split(from).join(to)
}

/** Applies the file the way the deploy does, with shorter waits. */
async function applyFile(
  client: PoolClient,
  { file, singleTransaction }: ManualFile,
  wait = '500ms',
  pause = '1',
): Promise<void> {
  let sql = readFileSync(join(DIR, file), 'utf8').split('public.').join(`${SCHEMA}.`)
  sql = replaceShipped(sql, `'2s'`, `'${wait}'`)
  sql = replaceShipped(sql, 'pg_sleep(1)', `pg_sleep(${pause})`)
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
          AND mode IN ('ShareLock', 'ShareRowExclusiveLock', 'AccessExclusiveLock') AND NOT granted`,
      [`${SCHEMA}.${table}`],
    )
    if (rowCount) return
    await sleep(25)
  }
  throw new Error(`no session waits for a lock on ${table}`)
}

/** Takes the lock an open writer holds, on every stub table and every table a file created. */
async function writeToEveryTable(client: PoolClient): Promise<void> {
  const { rows } = await pool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = $1`,
    [SCHEMA],
  )
  expect(rows.length).toBeGreaterThan(0)
  for (const { tablename } of rows) {
    await client.query(`LOCK TABLE ${SCHEMA}.${tablename} IN ROW EXCLUSIVE MODE`)
  }
}

describe.skipIf(!hasDatabaseUrl())('manual index files: the lock wait is bounded', () => {
  beforeAll(async () => {
    pool = new Pool({
      connectionString: process.env['DATABASE_URL'],
      // The statement timeout ends an unbounded wait, so a regression fails its own case only.
      options: `-c search_path=${SCHEMA},${DECOY_SCHEMA} -c statement_timeout=10000`,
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
        'DROP_PENDING_PAYOUT', 'PAYOUT_DROP', 'EXPENSE', 'ADMIN_TRANSFER', 'COMPANY_DEPOSIT',
        'MANAGER_PAYOUT');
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
      DROP SCHEMA IF EXISTS ${DECOY_SCHEMA} CASCADE;
      CREATE SCHEMA ${DECOY_SCHEMA};
      CREATE TABLE ${DECOY_SCHEMA}.decoy (v int);
      CREATE TABLE ${DECOY_SCHEMA}.salary_month_initializations (v int);
      ${FILES.flatMap(({ indexes }) => indexes)
        .map((name) => `CREATE INDEX ${name} ON ${DECOY_SCHEMA}.decoy (v);`)
        .join('\n')}
    `)
  })

  afterAll(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA}, ${DECOY_SCHEMA} CASCADE`)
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
    '$file: a replay needs no lock, so open writers on every table do not hold it up',
    async (manual) => {
      if (manual.setup) await pool.query(manual.setup)
      const slow = await pool.connect()
      const deploy = await pool.connect()
      try {
        await applyFile(deploy, manual)
        await slow.query('BEGIN')
        await writeToEveryTable(slow)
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

  // The first lock of a file is covered above. These objects come later in the salary file.
  it.each([
    [
      'ck_transactions_manual_salary_idempotency_key',
      'ALTER TABLE transactions DROP CONSTRAINT ck_transactions_manual_salary_idempotency_key',
    ],
    [
      'ck_transactions_salary_origin_domain',
      'ALTER TABLE transactions DROP CONSTRAINT ck_transactions_salary_origin_domain',
    ],
    [
      'uq_salary_month_initializations_receiver_month',
      'DROP INDEX uq_salary_month_initializations_receiver_month',
    ],
  ])('the salary file waits in short attempts when only %s is missing', async (_name, drop) => {
    const manual = FILES.find(({ file }) => file.endsWith('_salary_transactions_prepare.sql'))!
    await pool.query(manual.setup!)
    const slow = await pool.connect()
    const deploy = await pool.connect()
    try {
      await applyFile(deploy, manual)
      await pool.query(drop)
      await slow.query('BEGIN')
      await writeToEveryTable(slow)
      await expect(applyFile(deploy, manual, '20ms', '0')).rejects.toMatchObject({ code: '55P03' })
      await slow.query('COMMIT')
      await applyFile(deploy, manual)
    } finally {
      await slow.query('ROLLBACK')
      slow.release()
      deploy.release()
    }
  })

  it('an old row outside the salary_origin domain leaves the constraint not validated, and the file says so', async () => {
    const manual = FILES.find(({ file }) => file.endsWith('_salary_transactions_prepare.sql'))!
    await pool.query(manual.setup!)
    await pool.query(`ALTER TABLE transactions ADD COLUMN salary_origin varchar(8)`)
    await pool.query(`INSERT INTO transactions (salary_origin) VALUES ('Manual')`)
    const deploy = await pool.connect()
    const notices: string[] = []
    const onNotice = (notice: { message?: string | undefined }): void => {
      if (notice.message?.includes('stays NOT VALID')) notices.push(notice.message)
    }
    deploy.on('notice', onNotice)
    const validated = async (): Promise<boolean | undefined> => {
      const { rows } = await pool.query<{ convalidated: boolean }>(
        `SELECT convalidated FROM pg_constraint
          WHERE conname = 'ck_transactions_salary_origin_domain'
            AND conrelid = 'transactions'::regclass`,
      )
      return rows[0]?.convalidated
    }
    try {
      await applyFile(deploy, manual)
      expect(await validated()).toBe(false)
      expect(notices).toHaveLength(1)

      await pool.query(`UPDATE transactions SET salary_origin = 'MANUAL'`)
      await applyFile(deploy, manual)
      expect(await validated()).toBe(true)
      expect(notices).toHaveLength(1)
    } finally {
      deploy.off('notice', onNotice)
      deploy.release()
    }
  })

  it('the closing check of the interviews file judges its own schema, not a right table later in the path', async () => {
    const manual = FILES.find(({ file }) => file.endsWith('_interviews_job_opportunity.sql'))!
    const [index] = manual.indexes
    await pool.query(`
      ALTER TABLE interviews ADD COLUMN job_opportunity_id uuid NOT NULL;
      CREATE INDEX ${index} ON interviews (senior_id);
      DROP INDEX ${DECOY_SCHEMA}.${index};
      CREATE TABLE ${DECOY_SCHEMA}.interviews (job_opportunity_id uuid, senior_id uuid);
      CREATE UNIQUE INDEX ${index} ON ${DECOY_SCHEMA}.interviews (job_opportunity_id, senior_id)
        WHERE job_opportunity_id IS NOT NULL;
    `)
    const deploy = await pool.connect()
    try {
      await expect(applyFile(deploy, manual)).rejects.toThrow(
        /column job_opportunity_id is missing or not nullable.*partial UNIQUE index .* is missing/,
      )
    } finally {
      deploy.release()
    }
  })

  it('a deadlock ends one attempt, and the next one applies the file', async () => {
    const manual = FILES.find(({ file }) => file.endsWith('_interviews_job_opportunity.sql'))!
    const writer = await pool.connect()
    const deploy = await pool.connect()
    const retries: string[] = []
    const onNotice = (notice: { message?: string | undefined }): void => {
      if (notice.message?.includes('trying again')) retries.push(notice.message)
    }
    deploy.on('notice', onNotice)
    try {
      // Postgres aborts the session that finds the cycle first: the deploy, after 3s.
      await writer.query(`SET deadlock_timeout = '60s'`)
      await deploy.query(`SET deadlock_timeout = '3s'`)
      await writer.query('BEGIN')
      await writer.query('INSERT INTO job_opportunities VALUES (gen_random_uuid())')
      // The file locks `interviews` for its column, then needs `job_opportunities` for the key.
      const applied = applyFile(deploy, manual, '8s')
      applied.catch(() => undefined)
      await untilLockWaits('job_opportunities')
      await writer.query('INSERT INTO interviews DEFAULT VALUES')
      await writer.query('COMMIT')

      await applied
      expect(retries).toHaveLength(1)
      expect(await indexNames()).toEqual(manual.indexes)
    } finally {
      deploy.off('notice', onNotice)
      await writer.query('ROLLBACK')
      await writer.query('RESET deadlock_timeout')
      await deploy.query('RESET deadlock_timeout')
      writer.release()
      deploy.release()
    }
  }, 40_000)

  // Every retry block of every file. The deploy session holds an advisory lock the writer waits for,
  // so the wait for the writer's table closes the cycle in any file, also one that locks one table.
  it.each([
    ...FILES.map((manual) => ({ manual, table: manual.table, drop: '' })),
    {
      manual: FILES.find(({ file }) => file.endsWith('_salary_transactions_prepare.sql'))!,
      table: 'salary_month_initializations',
      drop: 'DROP INDEX uq_salary_month_initializations_receiver_month',
    },
  ])(
    '$manual.file: a deadlock on $table does not fail the file',
    async ({ manual, table, drop }) => {
      if (manual.setup) await pool.query(manual.setup)
      const writer = await pool.connect()
      const deploy = await pool.connect()
      let onNotice = (_notice: { message?: string | undefined }): void => undefined
      const retried = new Promise<void>((resolve) => {
        onNotice = ({ message }) => {
          if (message?.includes('trying again')) resolve()
        }
      })
      deploy.on('notice', onNotice)
      try {
        if (drop) {
          await applyFile(deploy, manual)
          await pool.query(drop)
        }
        // Postgres aborts the session that finds the cycle first: the deploy.
        await writer.query(`SET deadlock_timeout = '60s'`)
        await deploy.query(`SET deadlock_timeout = '100ms'`)
        await deploy.query('SELECT pg_advisory_lock(535)')
        const { rows } = await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
        await writer.query('BEGIN')
        await writer.query(`LOCK TABLE ${table} IN ROW EXCLUSIVE MODE`)
        const blocked = writer.query('SELECT pg_advisory_lock(535)')
        blocked.catch(() => undefined)
        await vi.waitFor(async () => {
          const waits = await pool.query(
            `SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted`,
            [rows[0]?.pid],
          )
          expect(waits.rowCount).toBe(1)
        }, 10_000)

        // The lock wait is longer than the statement timeout: only the deadlock ends the attempt.
        const applied = applyFile(deploy, manual, '20s')
        applied.catch(() => undefined)
        await Promise.race([retried, applied])
        await pool.query('SELECT pg_cancel_backend($1)', [rows[0]?.pid])
        await expect(blocked).rejects.toMatchObject({ code: '57014' })
        await writer.query('ROLLBACK')

        await applied
        expect(await indexNames()).toEqual([...manual.indexes].sort())
      } finally {
        deploy.off('notice', onNotice)
        await deploy.query('SELECT pg_advisory_unlock_all()')
        await deploy.query('RESET deadlock_timeout')
        await writer.query('ROLLBACK')
        await writer.query('RESET deadlock_timeout')
        writer.release()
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
