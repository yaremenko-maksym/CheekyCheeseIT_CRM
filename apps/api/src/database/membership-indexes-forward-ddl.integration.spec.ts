import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Pool, type PoolClient } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertRealDbSchema, hasDatabaseUrl } from '../test/require-real-db'
import { withNotices } from './__test-helpers__/concurrent-index-build'
import { splitSqlStatements } from './manual-sql-statements'

/**
 * Backlog 16 (index half) + 369b — the forward DDL `manual/2026-12-15_membership_indexes.sql`
 * and the deploy's post-apply check of it, executed against a REAL Postgres (PR #1691 CR-M-1).
 *
 * WHY: every CI database is built by `db:push`, so it always HAS
 * `team_members_team_user_active_uidx`. Production gets the index only through this file, and
 * the file decides at deploy time: no duplicate active (team_id, user_id) pair -> it creates the
 * index; a duplicate -> RAISE WARNING, no index, exit 0. Both branches are green, so this spec
 * runs both, plus the deploy-stack check that turns the skip into an `::error::` annotation
 * (owner decision 2026-12-18: "skip, but loudly").
 *
 * ISOLATION: an isolated schema with stub `team_members` / `project_members` (only the columns
 * the indexes touch), rebuilt per case. `public` is the db:push reference side and is only read.
 * The file's DO block (and the deploy check) name the index as `public.<name>` in
 * `to_regclass`; against `public`, which already has it, the block would return early and prove
 * nothing. So the ONE qualifier in the file (two in the check) is rewritten to the isolated
 * schema, and the rewrite count is asserted, so it cannot silently no-op or miss a new one.
 *
 * Applied the way the deploy applies it (`psql -v ON_ERROR_STOP=1 --single-transaction`):
 * one BEGIN/COMMIT, each statement from `splitSqlStatements` sent as its own command.
 *
 * NEVER `crm_db`:
 *   DATABASE_URL=postgresql://crm_user:password@localhost:5432/<scratch> \
 *     pnpm --filter @crm/api exec vitest run membership-indexes-forward-ddl.integration.spec
 */
const FILE = join(__dirname, '..', '..', 'drizzle', 'manual', '2026-12-15_membership_indexes.sql')
const DEPLOY_SCRIPT = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'scripts',
  'devops',
  'deploy-stack-on-vps.sh',
)
const SCHEMA = 'ddl_membership_indexes'
const UNIQUE = 'team_members_team_user_active_uidx'
const PLAIN = [
  'project_members_project_user_idx',
  'project_members_user_idx',
  'team_members_user_idx',
] as const

const TEAM_A = '00000000-0000-4000-8000-00000000000a'
const TEAM_B = '00000000-0000-4000-8000-00000000000b'
const USER_1 = '00000000-0000-4000-8000-000000000001'
const USER_2 = '00000000-0000-4000-8000-000000000002'

let pool: Pool
let client: PoolClient

/** Replaces every `public.` in `text` with the isolated schema, asserting how many there were. */
function requalify(text: string, expected: number, what: string): string {
  const count = text.split('public.').length - 1
  if (count !== expected)
    throw new Error(`${what}: expected ${expected} 'public.' qualifier(s), found ${count}`)
  return text.split('public.').join(`${SCHEMA}.`)
}

function fileStatements(): string[] {
  return splitSqlStatements(requalify(readFileSync(FILE, 'utf8'), 1, FILE))
}

/** The check's SQL exactly as deploy-stack-on-vps.sh ships it (the `<<'SQL'` heredoc body). */
function deployCheckSql(): string {
  const script = readFileSync(DEPLOY_SCRIPT, 'utf8')
  const block = /# --- BEGIN MEMBERSHIP_UIDX_CHECK\n([\s\S]*?)# --- END MEMBERSHIP_UIDX_CHECK/.exec(
    script,
  )?.[1]
  const sql = block === undefined ? undefined : /<<'SQL'\n([\s\S]*?)\nSQL\n/.exec(block)?.[1]
  if (sql === undefined) throw new Error(`MEMBERSHIP_UIDX_CHECK SQL not found in ${DEPLOY_SCRIPT}`)
  return requalify(sql, 2, 'MEMBERSHIP_UIDX_CHECK')
}

async function applyFile(): Promise<void> {
  await client.query('BEGIN')
  try {
    for (const statement of fileStatements()) await client.query(statement)
    await client.query('COMMIT')
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  }
}

async function rebuildStub(): Promise<void> {
  await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`)
  await client.query(`CREATE SCHEMA ${SCHEMA}`)
  await client.query(`SET search_path = ${SCHEMA}`)
  await client.query(
    `CREATE TABLE team_members (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       team_id uuid NOT NULL, user_id uuid NOT NULL, left_at timestamptz)`,
  )
  await client.query(
    `CREATE TABLE project_members (
       id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
       project_id uuid NOT NULL, user_id uuid NOT NULL, left_at timestamptz)`,
  )
}

async function addMember(team: string, user: string, left = false): Promise<void> {
  await client.query(
    `INSERT INTO team_members (team_id, user_id, left_at)
     VALUES ($1, $2, CASE WHEN $3::boolean THEN now() END)`,
    [team, user, left],
  )
}

/** Membership indexes (name -> schema-normalised def) of `schema`, primary keys excluded. */
async function indexes(schema: string): Promise<Record<string, string>> {
  const { rows } = await client.query<{ name: string; def: string }>(
    `SELECT indexname AS name, indexdef AS def FROM pg_indexes
      WHERE schemaname = $1 AND tablename IN ('team_members', 'project_members')
        AND indexname NOT LIKE '%_pkey'
      ORDER BY indexname`,
    [schema],
  )
  return Object.fromEntries(rows.map((r) => [r.name, r.def.split(`${schema}.`).join('public.')]))
}

async function deployCheck(): Promise<string> {
  const { rows } = await client.query<{ line: string }>(
    `SELECT line FROM (${deployCheckSql().replace(/;\s*$/, '')}) AS c(line)`,
  )
  expect(rows).toHaveLength(1)
  return rows[0]?.line ?? ''
}

describe.skipIf(!hasDatabaseUrl())('membership indexes forward DDL + deploy check', () => {
  beforeAll(async () => {
    await assertRealDbSchema([
      { table: 'team_members', column: 'left_at' },
      { table: 'project_members', column: 'user_id' },
    ])
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    client = await pool.connect()
    const { rows } = await client.query(`SELECT current_database() AS db`)
    if (rows[0].db === 'crm_db') throw new Error('refusing the live database')
  }, 60_000)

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

  it('(a) no duplicate active pair: all four indexes, equal to db:push, and 23505 on a second active row', async () => {
    await rebuildStub()
    await addMember(TEAM_A, USER_1)
    await addMember(TEAM_A, USER_1, true) // a LEFT row of the same pair is not a duplicate
    await addMember(TEAM_B, USER_1)
    await applyFile()

    const ours = await indexes(SCHEMA)
    expect(Object.keys(ours).sort()).toEqual([...PLAIN, UNIQUE].sort())
    // Same name, columns and `WHERE left_at IS NULL` as the Drizzle declaration (users.ts /
    // projects.ts), read from `public`, which db:push built.
    const reference = await indexes('public')
    for (const name of [UNIQUE, ...PLAIN]) {
      expect(reference[name], `${name} missing from public — run db:push`).toBeDefined()
      expect(ours[name], name).toBe(reference[name])
    }
    expect(ours[UNIQUE]).toContain('CREATE UNIQUE INDEX')
    expect(ours[UNIQUE]).toContain('WHERE (left_at IS NULL)')

    // The index is what backlog 16's 409 relies on: a second ACTIVE row of a pair is refused.
    await expect(addMember(TEAM_A, USER_1)).rejects.toMatchObject({ code: '23505' })

    expect(await deployCheck()).toBe('MEMBERSHIP_UIDX_OK')
  })

  it('(b) duplicate active pairs: WARNING, no throw, no unique index, plain indexes present, deploy check lists the pairs', async () => {
    await rebuildStub()
    await addMember(TEAM_A, USER_1)
    await addMember(TEAM_A, USER_1)
    await addMember(TEAM_B, USER_2)
    await addMember(TEAM_B, USER_2)
    await addMember(TEAM_B, USER_2)
    await addMember(TEAM_B, USER_1) // a single active row: not listed

    const { notices } = await withNotices(client, applyFile)
    expect(notices).toContainEqual(expect.stringContaining(`${UNIQUE} NOT created: 2 duplicate`))

    const ours = await indexes(SCHEMA)
    expect(ours[UNIQUE]).toBeUndefined()
    expect(Object.keys(ours).sort()).toEqual([...PLAIN].sort())

    expect(await deployCheck()).toBe(
      'MEMBERSHIP_UIDX_MISSING 2 duplicate active (team_id, user_id) pair(s): ' +
        `team_id=${TEAM_A} user_id=${USER_1} active_rows=2; ` +
        `team_id=${TEAM_B} user_id=${USER_2} active_rows=3`,
    )
  })

  it('(c) applying the file again leaves the catalog unchanged, with and without duplicates', async () => {
    await rebuildStub()
    await addMember(TEAM_A, USER_1)
    await applyFile()
    const clean = await indexes(SCHEMA)
    await applyFile()
    expect(await indexes(SCHEMA)).toEqual(clean)
    expect(clean[UNIQUE]).toBeDefined()

    await rebuildStub()
    await addMember(TEAM_A, USER_1)
    await addMember(TEAM_A, USER_1)
    await withNotices(client, applyFile)
    const skipped = await indexes(SCHEMA)
    await withNotices(client, applyFile)
    expect(await indexes(SCHEMA)).toEqual(skipped)
    expect(skipped[UNIQUE]).toBeUndefined()
  })
})
