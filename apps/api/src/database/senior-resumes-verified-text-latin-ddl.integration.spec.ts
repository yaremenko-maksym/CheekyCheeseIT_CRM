import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { seniorResumes } from './schema'
import { hasDatabaseUrl } from '../test/require-real-db'

/**
 * Backlog 489 — the forward DDL `manual/2026-12-22_senior_resumes_verified_text_latin.sql` against
 * a REAL Postgres, applied twice into a scratch schema holding a stub of `senior_resumes` with one
 * existing row. The columns are compared with the DRIZZLE declaration. NEVER `crm_db`:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch> \
 *     pnpm --filter @crm/api exec vitest run senior-resumes-verified-text-latin-ddl.integration.spec
 */
const FILE = join(
  __dirname,
  '..',
  '..',
  'drizzle',
  'manual',
  '2026-12-22_senior_resumes_verified_text_latin.sql',
)
const SCHEMA = 'ddl_senior_resumes_text_latin'
const TABLE = 'senior_resumes'
const NAMES = ['verified_text_latin', 'verified_text_latin_at']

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

async function addedColumns() {
  const { rows } = await client.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
            a.attnotnull AS not_null, pg_get_expr(d.adbin, d.adrelid) AS default_expr
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 1 AND NOT a.attisdropped
      ORDER BY a.attname`,
    [SCHEMA, TABLE],
  )
  return rows
}

describe.skipIf(!hasDatabaseUrl())('DDL: senior_resumes.verified_text_latin(_at)', () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    client = await pool.connect()
    const { rows } = await client.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
    await client.query(`CREATE SCHEMA ${SCHEMA}`)
    await client.query(`SET search_path = ${SCHEMA}, public`)
    await client.query(
      `CREATE TABLE ${SCHEMA}.${TABLE} (id uuid PRIMARY KEY DEFAULT gen_random_uuid())`,
    )
    await client.query(`INSERT INTO ${SCHEMA}.${TABLE} DEFAULT VALUES`)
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

  it('adds the two nullable columns Drizzle declares, no default, existing rows NULL', async () => {
    const declared = getTableConfig(seniorResumes)
      .columns.filter((c) => NAMES.includes(c.name))
      .map((c) => ({
        name: c.name,
        type: c.getSQLType(),
        not_null: c.notNull,
        default_expr: null,
      }))
    expect(declared).toHaveLength(2)
    expect(await addedColumns()).toEqual(declared)
    expect(declared.every((c) => !c.not_null)).toBe(true)
    const { rows } = await client.query(`SELECT ${NAMES.join(', ')} FROM ${SCHEMA}.${TABLE}`)
    expect(rows).toEqual([{ verified_text_latin: null, verified_text_latin_at: null }])
  })

  it('the second apply changes nothing, and a half-applied table gets the missing column', async () => {
    const before = await addedColumns()
    await applyFile()
    expect(await addedColumns()).toEqual(before)
    await client.query(`ALTER TABLE ${SCHEMA}.${TABLE} DROP COLUMN verified_text_latin_at`)
    await applyFile()
    expect(await addedColumns()).toEqual(before)
  })

  it('a busy table is tried again, and a table that has both columns is not locked', async () => {
    const before = await addedColumns()
    await client.query(`ALTER TABLE ${SCHEMA}.${TABLE} DROP COLUMN verified_text_latin`)
    const notices: string[] = []
    // Postgres adds its own notice for the column that is already there.
    client.on('notice', (n) => {
      if (n.message?.includes('lock attempt')) notices.push(n.message)
    })
    const writer = await pool.connect()
    const hold = async () => {
      await writer.query('BEGIN')
      await writer.query(`LOCK TABLE ${SCHEMA}.${TABLE} IN ROW EXCLUSIVE MODE`)
    }
    try {
      await hold()
      const applied = applyFile()
      await vi.waitFor(() => expect(notices).toHaveLength(1), { timeout: 10_000 })
      await writer.query('ROLLBACK')
      await applied
      expect(notices).toEqual(['verified_text_latin: lock attempt 1 timed out, trying again'])
      expect(await addedColumns()).toEqual(before)

      await hold()
      await applyFile()
      expect(notices).toHaveLength(1)
    } finally {
      await writer.query('ROLLBACK')
      writer.release()
    }
  }, 30_000)
})
