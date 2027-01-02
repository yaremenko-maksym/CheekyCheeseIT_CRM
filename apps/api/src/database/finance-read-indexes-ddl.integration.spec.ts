import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'
import { splitSqlStatements } from './manual-sql-statements'

/**
 * Backlog 562 and 369. A replay of the older finance files looks at names only, so it kept a disabled
 * trigger, an edited view and a broken index. The lock waits of the new file are covered by
 * `manual-index-lock-wait.integration.spec.ts`. The real files run in an own schema with stub tables.
 */
const DIR = join(__dirname, '..', '..', 'drizzle', 'manual')
const SCHEMA = 'ddl_finance_read_indexes'
const TRIGGER = 'trg_transactions_salary_creation_intent_immutable'
const SALARY_CHECKS = [
  'ck_transactions_manual_salary_idempotency_key',
  'ck_transactions_salary_origin_domain',
]

let pool: Pool
let deploy: PoolClient
let warnings: string[]

async function applyFile(file: string, wait = '2s'): Promise<void> {
  const sql = readFileSync(join(DIR, file), 'utf8').split(`'2s'`).join(`'${wait}'`)
  warnings = []
  await deploy.query('BEGIN')
  try {
    for (const statement of splitSqlStatements(sql)) await deploy.query(statement)
    await deploy.query('COMMIT')
  } catch (error) {
    await deploy.query('ROLLBACK')
    throw error
  }
}
const applyIndexes = () => applyFile('2026-12-25_finance_read_indexes.sql')
const applySalaryPrepare = (wait?: string) =>
  applyFile('2026-10-04_multiple_salary_transactions_prepare.sql', wait)

const viewDefinition = async () =>
  (
    await pool.query<{ def: string }>(
      `SELECT pg_get_viewdef('non_deleted_transactions'::regclass) AS def`,
    )
  ).rows[0]!.def

describe.skipIf(!hasDatabaseUrl())('finance read indexes file', () => {
  beforeAll(async () => {
    pool = new Pool({
      connectionString: process.env['DATABASE_URL'],
      // The statement timeout ends an unbounded wait, so a regression fails its own case only.
      options: `-c search_path=${SCHEMA} -c statement_timeout=10000`,
    })
    const { rows } = await pool.query<{ db: string }>(`SELECT current_database() AS db`)
    if (rows[0]?.db === 'crm_db') throw new Error('refusing the live database')
    deploy = await pool.connect()
    deploy.on('notice', (notice) => {
      if (notice.severity === 'WARNING') warnings.push(notice.message ?? '')
    })
  })

  beforeEach(async () => {
    await pool.query(`
      DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
      CREATE SCHEMA ${SCHEMA};
      CREATE TYPE transaction_type AS ENUM (
        'SALARY', 'DIVIDEND_TO_ADMIN', 'ADMIN_INCOME', 'SENIOR_INCOME', 'DROP_INCOME', 'EXPENSE',
        'ADMIN_TRANSFER', 'COMPANY_DEPOSIT', 'MANAGER_PAYOUT');
      CREATE TABLE users (id uuid PRIMARY KEY);
      CREATE TABLE payout_requests (id uuid PRIMARY KEY, senior_id uuid);
      CREATE TABLE transactions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), type transaction_type, sender_id uuid,
        receiver_id uuid, recipient_id uuid, payout_request_id uuid, project_id uuid,
        manager_id uuid, salary_month varchar(7), created_by uuid, created_at timestamptz, deleted_at timestamptz, idempotency_key uuid);
      CREATE VIEW non_deleted_transactions AS
        SELECT * FROM transactions WHERE deleted_at IS NULL;
      CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER ${TRIGGER} BEFORE UPDATE ON transactions
        FOR EACH ROW EXECUTE FUNCTION refuse();
    `)
  })

  afterAll(async () => {
    deploy?.release()
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await pool?.end()
  })

  it('warns about nothing when nothing was changed by hand', async () => {
    const before = await viewDefinition()
    await applyIndexes()
    expect(warnings).toEqual([])
    expect(await viewDefinition()).toBe(before)
  })

  it('builds the project and manager indexes over their non-null rows only, and a replay keeps them', async () => {
    const indexes = async () =>
      (
        await pool.query<{ oid: number; def: string }>(
          `SELECT c.oid, split_part(pg_get_indexdef(c.oid), ' USING ', 2) AS def
             FROM pg_class c
            WHERE c.oid IN (to_regclass('idx_transactions_project_id'),
                            to_regclass('idx_transactions_manager_id'))
            ORDER BY c.relname`,
        )
      ).rows
    await applyIndexes()
    const built = await indexes()
    expect(built.map(({ def }) => def)).toEqual([
      'btree (manager_id) WHERE (manager_id IS NOT NULL)',
      'btree (project_id) WHERE (project_id IS NOT NULL)',
    ])
    await applyIndexes()
    expect(warnings).toEqual([])
    expect(await indexes()).toEqual(built)
  })

  it('adds the two newer indexes where a deploy already built the three older ones', async () => {
    await pool.query(`
      CREATE INDEX idx_payout_requests_senior_id ON payout_requests (senior_id);
      CREATE INDEX idx_transactions_payout_request_id ON transactions (payout_request_id);
      CREATE INDEX idx_transactions_recipient_id ON transactions (recipient_id);
    `)
    await applyIndexes()
    expect(warnings).toEqual([])
    const { rows } = await pool.query<{ name: string; def: string }>(
      `SELECT indexname AS name, split_part(indexdef, ' USING ', 2) AS def
         FROM pg_indexes WHERE schemaname = $1 AND indexname LIKE 'idx\\_%' ORDER BY indexname`,
      [SCHEMA],
    )
    expect(rows).toEqual([
      { name: 'idx_payout_requests_senior_id', def: 'btree (senior_id)' },
      {
        name: 'idx_transactions_manager_id',
        def: 'btree (manager_id) WHERE (manager_id IS NOT NULL)',
      },
      { name: 'idx_transactions_payout_request_id', def: 'btree (payout_request_id)' },
      {
        name: 'idx_transactions_project_id',
        def: 'btree (project_id) WHERE (project_id IS NOT NULL)',
      },
      { name: 'idx_transactions_recipient_id', def: 'btree (recipient_id)' },
    ])
  })

  it('enables a disabled salary trigger again', async () => {
    await pool.query(`ALTER TABLE transactions DISABLE TRIGGER ${TRIGGER}`)
    await applyIndexes()
    expect(warnings).toEqual([expect.stringContaining(`${TRIGGER} was disabled`)])
    await pool.query('INSERT INTO transactions DEFAULT VALUES')
    await expect(pool.query('UPDATE transactions SET salary_month = NULL')).rejects.toThrow(
      'refused',
    )
  })

  it('puts an edited view back, so a deleted row is hidden again', async () => {
    const shipped = await viewDefinition()
    await pool.query(
      'CREATE OR REPLACE VIEW non_deleted_transactions AS SELECT * FROM transactions',
    )
    await applyIndexes()
    expect(warnings).toEqual([expect.stringContaining('non_deleted_transactions had another')])
    expect(await viewDefinition()).toBe(shipped)
    await applyIndexes()
    expect(warnings).toEqual([])
  })

  it('adds a newer column to the view without calling it an edit, unless it was edited too', async () => {
    await pool.query('ALTER TABLE transactions ADD COLUMN newer integer')
    await applyIndexes()
    expect(warnings).toEqual([])
    expect(await viewDefinition()).toContain('newer')

    await pool.query(`
      CREATE OR REPLACE VIEW non_deleted_transactions AS SELECT * FROM transactions;
      ALTER TABLE transactions ADD COLUMN newest integer`)
    await applyIndexes()
    expect(warnings).toEqual([expect.stringContaining('non_deleted_transactions had another')])
    expect(await viewDefinition()).toMatch(/newest[\s\S]*deleted_at IS NULL/)
  })

  it('leaves a view with other columns to a person, and the deploy goes on', async () => {
    await pool.query(`
      DROP VIEW non_deleted_transactions;
      CREATE VIEW non_deleted_transactions AS
        SELECT 1 AS extra, t.* FROM transactions t WHERE deleted_at IS NULL`)
    await applyIndexes()
    expect(warnings).toEqual([expect.stringContaining('rebuild it by hand')])
  })

  it('names each finance index that is not valid or has another definition', async () => {
    await pool.query(`
      CREATE UNIQUE INDEX uq_transactions_salary_idempotency_key ON transactions (idempotency_key)
        WHERE type = 'SALARY' AND idempotency_key IS NOT NULL;
      CREATE INDEX uq_transactions_expense_idempotency_key ON transactions (idempotency_key)
        WHERE type = 'EXPENSE' AND idempotency_key IS NOT NULL;
      CREATE UNIQUE INDEX uq_transactions_dividend_idempotency_key ON transactions (idempotency_key)
        WHERE type = 'EXPENSE' AND idempotency_key IS NOT NULL;
      CREATE INDEX idx_transactions_sender_id ON transactions (receiver_id);
      CREATE INDEX idx_transactions_receiver_id ON transactions (receiver_id);
      CREATE INDEX idx_transactions_project_id ON transactions (project_id);
      CREATE INDEX idx_transactions_manager_id ON transactions (manager_id);
      INSERT INTO transactions (type, idempotency_key)
        SELECT 'MANAGER_PAYOUT', '00000000-0000-4000-8000-000000000001' FROM generate_series(1, 2);
    `)
    // Two equal keys fail this build, which leaves the index not valid.
    await expect(
      pool.query(`CREATE UNIQUE INDEX CONCURRENTLY uq_transactions_manager_payout_idempotency_key
        ON transactions (idempotency_key)
        WHERE type = 'MANAGER_PAYOUT' AND idempotency_key IS NOT NULL`),
    ).rejects.toMatchObject({ code: '23505' })

    await applyIndexes()
    expect(warnings).toEqual([
      'index is not valid or has another definition, rebuild it by hand: ' +
        'idx_transactions_manager_id, idx_transactions_project_id, idx_transactions_sender_id, ' +
        'uq_transactions_dividend_idempotency_key, uq_transactions_expense_idempotency_key, ' +
        'uq_transactions_manager_payout_idempotency_key',
    ])
  })

  it('the salary checks stay NOT VALID behind a vacuum, and the next deploy validates them', async () => {
    const checks = async () =>
      (
        await pool.query<{ name: string; valid: boolean; def: string }>(
          `SELECT conname AS name, convalidated AS valid, pg_get_constraintdef(oid) AS def
             FROM pg_constraint WHERE conname = ANY ($1) AND conrelid = 'transactions'::regclass
            ORDER BY conname`,
          [SALARY_CHECKS],
        )
      ).rows
    await applySalaryPrepare()
    const shipped = await checks()
    expect(shipped.map(({ name, valid }) => [name, valid])).toEqual(
      SALARY_CHECKS.map((name) => [name, true]),
    )
    for (const { name, def } of shipped) {
      await pool.query(`ALTER TABLE transactions DROP CONSTRAINT ${name};
        ALTER TABLE transactions ADD CONSTRAINT ${name} ${def} NOT VALID`)
    }

    const vacuum = await pool.connect()
    try {
      await vacuum.query('BEGIN')
      await vacuum.query('LOCK TABLE transactions IN SHARE UPDATE EXCLUSIVE MODE')
      await applySalaryPrepare('100ms')
    } finally {
      await vacuum.query('ROLLBACK')
      vacuum.release()
    }
    expect(warnings).toEqual(
      SALARY_CHECKS.map((name) => expect.stringContaining(`${name} stays NOT VALID`)),
    )
    expect((await checks()).map(({ valid }) => valid)).toEqual([false, false])

    await applySalaryPrepare()
    expect((await checks()).map(({ valid }) => valid)).toEqual([true, true])
  })
})
