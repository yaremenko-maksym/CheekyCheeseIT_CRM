import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * Manager-role plan PR 1d AC 2-5 — `manual/2026-11-28_role_type_drop_accountant.sql` against a REAL
 * Postgres, in a scratch schema holding stubs of the `role` type, both columns of that type (with the
 * `users.role` default) and the two contract_templates indexes on `target_role`. The schema is
 * rebuilt before every case because the file replaces the type. NEVER `crm_db`:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch> \
 *     pnpm --filter @crm/api exec vitest run role-type-drop-accountant-ddl.integration.spec
 */
const FILE = join(
  __dirname,
  '..',
  '..',
  'drizzle',
  'manual',
  '2026-11-28_role_type_drop_accountant.sql',
)
const SCHEMA = 'ddl_role_drop_accountant'
const USER_ID = '00000000-0000-4000-8000-0000000000c1'
const TPL_ID = '00000000-0000-4000-8000-0000000000b1'

let pool: Pool
let client: PoolClient

async function applyFile(): Promise<void> {
  await client.query('BEGIN')
  try {
    await client.query(readFileSync(FILE, 'utf8'))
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

async function typeOid(): Promise<number> {
  const { rows } = await client.query<{ o: number }>(
    `SELECT to_regtype('${SCHEMA}.role')::oid AS o`,
  )
  return Number(rows[0]?.o)
}

async function indexDefs(): Promise<string[]> {
  const { rows } = await client.query<{ d: string }>(
    `SELECT pg_get_indexdef(indexrelid) AS d FROM pg_index
      WHERE indrelid = '${SCHEMA}.contract_templates'::regclass ORDER BY 1`,
  )
  return rows.map((r) => r.d)
}

describe.skipIf(!hasDatabaseUrl())('DDL: role type drop ACCOUNTANT (PR 1d)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    client = await pool.connect()
    const { rows } = await client.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
  })

  beforeEach(async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await client.query(`CREATE SCHEMA ${SCHEMA}`)
    await client.query(`SET search_path = ${SCHEMA}, public`)
    await client.query(`
      CREATE TYPE ${SCHEMA}.role AS ENUM ('ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT', 'DROP');
      CREATE TABLE ${SCHEMA}.users (id uuid PRIMARY KEY, role ${SCHEMA}.role DEFAULT 'JUNIOR' NOT NULL);
      CREATE TABLE ${SCHEMA}.contract_templates (
        id uuid PRIMARY KEY, target_role ${SCHEMA}.role NOT NULL, version integer NOT NULL,
        is_active boolean NOT NULL,
        CONSTRAINT contract_templates_target_role_version_unique UNIQUE (target_role, version));
      CREATE UNIQUE INDEX uq_contract_templates_active_role
        ON ${SCHEMA}.contract_templates (target_role, is_active) WHERE is_active = true;
      INSERT INTO ${SCHEMA}.users VALUES ('${USER_ID}', 'SENIOR');
      INSERT INTO ${SCHEMA}.contract_templates VALUES ('${TPL_ID}', 'HR', 3, true);
    `)
  })

  afterAll(async () => {
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    client.release()
    await pool.end()
  })

  it('rebuilds the type without ACCOUNTANT and keeps rows, indexes and the default', async () => {
    const before = await indexDefs()
    expect(before).toHaveLength(3)
    const notices: string[] = []
    const onNotice = (n: { message: string | undefined }): void => {
      notices.push(n.message ?? '')
    }
    client.on('notice', onNotice)

    await applyFile()

    client.off('notice', onNotice)
    // Both indexes on target_role are captured (so the closing check compares them), the pkey is not.
    expect(notices).toContain(
      'role_type_drop_accountant: role rebuilt without ACCOUNTANT (2 indexes, 1 defaults carried)',
    )
    expect(await labels()).toEqual(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP'])
    expect(await indexDefs()).toEqual(before)
    const { rows: u } = await client.query(`SELECT id, role::text AS role FROM users`)
    expect(u).toEqual([{ id: USER_ID, role: 'SENIOR' }])
    const { rows: t } = await client.query(
      `SELECT target_role::text AS r, version, is_active FROM contract_templates`,
    )
    expect(t).toEqual([{ r: 'HR', version: 3, is_active: true }])
    await client.query(`INSERT INTO users (id) VALUES ('00000000-0000-4000-8000-0000000000c2')`)
    const { rows: d } = await client.query(
      `SELECT role::text AS role FROM users WHERE id = '00000000-0000-4000-8000-0000000000c2'`,
    )
    expect(d).toEqual([{ role: 'JUNIOR' }])
    // The rebuilt unique constraint still bites.
    await expect(
      client.query(
        `INSERT INTO contract_templates VALUES ('00000000-0000-4000-8000-0000000000b2', 'HR', 3, false)`,
      ),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('after the file an ACCOUNTANT insert fails with 22P02', async () => {
    await applyFile()
    await expect(
      client.query(
        `INSERT INTO users VALUES ('00000000-0000-4000-8000-0000000000c3', 'ACCOUNTANT')`,
      ),
    ).rejects.toMatchObject({ code: '22P02' })
  })

  it('a replay is a no-op: the type is not recreated again', async () => {
    await applyFile()
    const oid = await typeOid()
    await applyFile()
    expect(await typeOid()).toBe(oid)
    expect(await labels()).toEqual(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP'])
  })

  it('keeps a label a later PR adds (MANAGER), in its sort order', async () => {
    await client.query(`ALTER TYPE ${SCHEMA}.role ADD VALUE 'MANAGER'`)
    await applyFile()
    expect(await labels()).toEqual(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'DROP', 'MANAGER'])
  })

  it('raises with a count when a row still holds ACCOUNTANT and leaves the type unchanged', async () => {
    await client.query(
      `INSERT INTO contract_templates VALUES ('00000000-0000-4000-8000-0000000000b3', 'ACCOUNTANT', 1, false)`,
    )
    const oid = await typeOid()
    await expect(applyFile()).rejects.toThrow(
      /1 row\(s\) of contract_templates\.target_role still hold ACCOUNTANT/,
    )
    expect(await typeOid()).toBe(oid)
    expect(await labels()).toEqual(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT', 'DROP'])
  })

  it('raises on a dependent it cannot carry across (a view on users.role)', async () => {
    await client.query(`CREATE VIEW ${SCHEMA}.user_roles AS SELECT id, role FROM ${SCHEMA}.users`)
    await expect(applyFile()).rejects.toThrow(/unexpected dependent of role/)
    expect(await labels()).toContain('ACCOUNTANT')
  })

  // Each refusal below must leave the very same type in place, ACCOUNTANT included.
  async function expectRefusal(message: RegExp): Promise<void> {
    const oid = await typeOid()
    await expect(applyFile()).rejects.toThrow(message)
    expect(await typeOid()).toBe(oid)
    expect(await labels()).toEqual(['ADMIN', 'SENIOR', 'JUNIOR', 'HR', 'ACCOUNTANT', 'DROP'])
  }

  it('raises when the type carries explicit privileges (typacl not NULL)', async () => {
    await client.query(`REVOKE USAGE ON TYPE ${SCHEMA}.role FROM PUBLIC`)
    await expectRefusal(/role carries explicit privileges/)
  })

  it('raises when an index expression names the role type (::role)', async () => {
    await client.query(
      `CREATE INDEX idx_hr_templates ON ${SCHEMA}.contract_templates (target_role) WHERE target_role = 'HR'`,
    )
    await expectRefusal(/an index or default names ACCOUNTANT or the role type/)
  })

  it('raises when a column default names ACCOUNTANT', async () => {
    await client.query(`ALTER TABLE ${SCHEMA}.users ALTER COLUMN role SET DEFAULT 'ACCOUNTANT'`)
    await expectRefusal(/an index or default names ACCOUNTANT or the role type/)
  })

  it('raises on a role[] column', async () => {
    await client.query(`ALTER TABLE ${SCHEMA}.users ADD COLUMN past_roles ${SCHEMA}.role[]`)
    await expectRefusal(/a role\[\] column exists/)
  })
})
