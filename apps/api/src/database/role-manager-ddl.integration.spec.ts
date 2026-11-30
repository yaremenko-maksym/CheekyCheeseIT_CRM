import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * Manager-role plan PR 2 — `manual/2026-11-29_role_manager.sql` against a REAL Postgres, in a
 * scratch schema holding a stub `role` type and `users.role` (with its default). Each case
 * rebuilds the schema. NEVER `crm_db`:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch> \
 *     pnpm --filter @crm/api exec vitest run role-manager-ddl.integration.spec
 *
 * Deploy applies every manual file in its own `--single-transaction`; each `apply` below is one
 * transaction for the same reason.
 */
const MANUAL = join(__dirname, '..', '..', 'drizzle', 'manual')
const MANAGER_FILE = join(MANUAL, '2026-11-29_role_manager.sql')
const DROP_ACCOUNTANT_FILE = join(MANUAL, '2026-11-28_role_type_drop_accountant.sql')
const SCHEMA = 'ddl_role_manager'
const AFTER_1D = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP']
const BEFORE_1D = ['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT', 'DROP']
const MANAGER_ID = '00000000-0000-4000-8000-0000000000d1'

let pool: Pool
let client: PoolClient

async function apply(file: string): Promise<void> {
  await client.query('BEGIN')
  try {
    await client.query(readFileSync(file, 'utf8'))
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  }
}

async function labels(): Promise<string[]> {
  const { rows } = await client.query<{ l: string }>(
    `SELECT enumlabel AS l FROM pg_enum WHERE enumtypid = to_regtype('${SCHEMA}.role') ORDER BY enumsortorder`,
  )
  return rows.map((r) => r.l)
}

async function rebuild(values: string[]): Promise<void> {
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
  await client.query(`CREATE SCHEMA ${SCHEMA}`)
  await client.query(`SET search_path = ${SCHEMA}, public`)
  await client.query(`
    CREATE TYPE ${SCHEMA}.role AS ENUM (${values.map((v) => `'${v}'`).join(', ')});
    CREATE TABLE ${SCHEMA}.users (id uuid PRIMARY KEY, role ${SCHEMA}.role DEFAULT 'JUNIOR' NOT NULL);
  `)
}

describe.skipIf(!hasDatabaseUrl())('DDL: role MANAGER (PR 2)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    client = await pool.connect()
    const { rows } = await client.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
  })

  beforeEach(async () => {
    await rebuild(AFTER_1D)
  })

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    client.release()
    await pool.end()
  })

  it('adds MANAGER after DROP, and a MANAGER row can be written in the next transaction', async () => {
    await apply(MANAGER_FILE)
    expect(await labels()).toEqual([...AFTER_1D, 'MANAGER'])
    await client.query(`INSERT INTO users VALUES ('${MANAGER_ID}', 'MANAGER')`)
    const { rows } = await client.query(`SELECT role::text AS role FROM users`)
    expect(rows).toEqual([{ role: 'MANAGER' }])
  })

  it('a replay is a no-op: no error, the label is present once', async () => {
    await apply(MANAGER_FILE)
    await apply(MANAGER_FILE)
    expect(await labels()).toEqual([...AFTER_1D, 'MANAGER'])
  })

  it('then PR 1d on a type that still has ACCOUNTANT: the rebuild keeps MANAGER, in order', async () => {
    await rebuild(BEFORE_1D)
    await apply(MANAGER_FILE)
    expect(await labels()).toEqual([...BEFORE_1D, 'MANAGER'])
    await client.query(`INSERT INTO users VALUES ('${MANAGER_ID}', 'MANAGER')`)

    const notices: string[] = []
    const onNotice = (n: { message: string | undefined }): void => {
      notices.push(n.message ?? '')
    }
    client.on('notice', onNotice)
    await apply(DROP_ACCOUNTANT_FILE)
    client.off('notice', onNotice)

    // the rebuild branch ran, not the no-op path
    expect(notices.some((n) => n.startsWith('role_type_drop_accountant: role rebuilt'))).toBe(true)
    expect(await labels()).toEqual([...AFTER_1D, 'MANAGER'])
    const { rows } = await client.query(`SELECT id, role::text AS role FROM users`)
    expect(rows).toEqual([{ id: MANAGER_ID, role: 'MANAGER' }])
    // and the MANAGER file after the rebuild is still a no-op
    await apply(MANAGER_FILE)
    expect(await labels()).toEqual([...AFTER_1D, 'MANAGER'])
  })
})
