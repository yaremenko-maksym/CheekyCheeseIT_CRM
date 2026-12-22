import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
// CONTRACT_COMPANY is gone: the old values live in LEGACY_COMPANY_DETAILS only.
import { LEGACY_COMPANY_DETAILS } from '../contracts/company-details.store'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * The forward DDL `manual/2026-12-21_company_details.sql` against a REAL Postgres, applied twice
 * into a scratch schema, and compared with what `db:push` built from the Drizzle declarations in
 * `public`. NEVER `crm_db`:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch> \
 *     pnpm --filter @crm/api exec vitest run company-details-ddl.integration.spec
 */
const FILE = join(__dirname, '..', '..', 'drizzle', 'manual', '2026-12-21_company_details.sql')
const SCHEMA = 'ddl_company_details'
const TABLE = 'company_details'
const CONTRACTS = 'employee_contracts'
const SNAPSHOT = 'company_details_snapshot'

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

async function columns(schema: string, table: string) {
  const { rows } = await client.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_expr
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum`,
    [schema, table],
  )
  return rows
}

async function snapshotColumn(schema: string) {
  return (await columns(schema, CONTRACTS)).filter((c) => c.name === SNAPSHOT)
}

async function constraints(schema: string) {
  const { rows } = await client.query(
    `SELECT con.conname AS name, con.contype AS type, con.convalidated AS validated,
            pg_get_constraintdef(con.oid) AS def
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relname = $2 AND con.contype IN ('p', 'f', 'c', 'u')
      ORDER BY con.conname`,
    [schema, TABLE],
  )
  return rows
}

async function detailRows() {
  const { rows } = await client.query(`SELECT * FROM ${SCHEMA}.${TABLE} ORDER BY id`)
  return rows
}

describe.skipIf(!hasDatabaseUrl())('DDL: company_details and the contract snapshot', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    client = await pool.connect()
    const { rows } = await client.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await client.query(`CREATE SCHEMA ${SCHEMA}`)
    await client.query(`SET search_path = ${SCHEMA}, public`)
    // db:push already added the column to public, so the file needs a contracts table without it.
    await client.query(
      `CREATE TABLE ${SCHEMA}.${CONTRACTS} (LIKE public.${CONTRACTS} INCLUDING DEFAULTS)`,
    )
    await client.query(`ALTER TABLE ${SCHEMA}.${CONTRACTS} DROP COLUMN ${SNAPSHOT}`)
    await applyFile()
  }, 120_000)

  afterAll(async () => {
    if (pool === undefined) return
    try {
      await client?.query(`SET search_path = public`)
      await client?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
      client?.release()
    } finally {
      await pool.end()
    }
  })

  it('creates the same columns and constraints db:push builds from the Drizzle declaration', async () => {
    const fromFile = await columns(SCHEMA, TABLE)
    expect(fromFile.map((c) => c.name)).toEqual([
      'id',
      'company_name',
      'company_legal_name',
      'company_address',
      'company_country',
      'company_contact_email',
      'company_reg_number',
      'company_vat',
      'company_bank',
      'company_authority_basis',
      'version',
      'updated_at',
      'updated_by',
    ])
    expect(fromFile).toEqual(await columns('public', TABLE))
    const fileConstraints = await constraints(SCHEMA)
    expect(fileConstraints.map((c) => c.name)).toEqual([
      'ck_company_details_single_row',
      'company_details_pkey',
      'company_details_updated_by_users_id_fk',
    ])
    expect(fileConstraints.every((c) => c.validated === true)).toBe(true)
    expect(fileConstraints).toEqual(await constraints('public'))
  })

  it('adds the nullable snapshot column exactly as the Drizzle declaration does', async () => {
    const fromFile = await snapshotColumn(SCHEMA)
    expect(fromFile).toEqual([
      { name: SNAPSHOT, type: 'jsonb', not_null: false, default_expr: null },
    ])
    expect(fromFile).toEqual(await snapshotColumn('public'))
  })

  it('seeds one row with the values the code holds as constants', async () => {
    const rows = await detailRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 1,
      company_name: 'Cheeky Cheese IT',
      company_legal_name: LEGACY_COMPANY_DETAILS.companyLegalName,
      company_address: LEGACY_COMPANY_DETAILS.companyAddress,
      company_country: LEGACY_COMPANY_DETAILS.companyCountry,
      company_contact_email: '',
      company_reg_number: LEGACY_COMPANY_DETAILS.companyRegNumber,
      company_vat: LEGACY_COMPANY_DETAILS.companyVat,
      company_bank: LEGACY_COMPANY_DETAILS.companyBank,
      company_authority_basis: LEGACY_COMPANY_DETAILS.companyAuthorityBasis,
      version: 1,
      updated_by: null,
    })
  })

  it('refuses a second row', async () => {
    await expect(
      client.query(
        `INSERT INTO ${SCHEMA}.${TABLE}
           (id, company_name, company_legal_name, company_address, company_country)
         VALUES (2, 'Test Co', 'Test Co Ltd', 'Test Street 1', 'Testland')`,
      ),
    ).rejects.toThrow(/ck_company_details_single_row/)
  })

  it('a replay changes no DDL and does not overwrite an edited row', async () => {
    await client.query(
      `UPDATE ${SCHEMA}.${TABLE}
          SET company_name = 'Test Co', company_reg_number = 'TEST-REG-000',
              company_bank = 'Test Bank', company_contact_email = 'contracts@example.com',
              version = 2`,
    )
    const state = async () => [
      await columns(SCHEMA, TABLE),
      await constraints(SCHEMA),
      await columns(SCHEMA, CONTRACTS),
      await detailRows(),
    ]
    const before = await state()
    await applyFile()
    expect(await state()).toEqual(before)
    expect((await detailRows())[0]).toMatchObject({
      company_name: 'Test Co',
      company_reg_number: 'TEST-REG-000',
      version: 2,
    })
  })
})
