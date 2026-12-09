import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import * as schema from '../database/schema'
import { hasDatabaseUrl } from '../test/require-real-db'
import { finishFailure, openDetailsFile, type MigrationArgs } from './migrate-former-partner.cli'
import { runMigration } from './migrate-former-partner.runner'

/**
 * Manager-role plan PR 10, review round 2 (CR-R2-M-1) — real driver: a lock the run cannot take
 * within its `lock_timeout` fails it with 55P03, which drizzle wraps in a `DrizzleQueryError`
 * (the SQLSTATE sits on `.cause`). The run prints only `failed: code=55P03`, exits 1, and the
 * database is as it was.
 *
 * Run against a scratch DB (NEVER the live crm_db), DATABASE_URL inline. No seed: the table locks
 * are the run's first statements, so it fails before it reads a row.
 */

const NS = '0a10f0f0-1010-4a10-8a00-0000000000'
const ARGS: MigrationArgs = {
  userId: `${NS}02`,
  projectIds: [`${NS}11`, `${NS}12`, `${NS}13`, `${NS}14`],
  dryRun: false,
  detailsFile: '/unused-by-the-runner',
}

describe.skipIf(!hasDatabaseUrl())('former-partner migration: lock timeout (real DB)', () => {
  let pool: Pool
  let db: ReturnType<typeof drizzle<typeof schema>>

  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env['DATABASE_URL'] })
    db = drizzle(pool, { schema })
    const [{ name }] = (await db.execute<{ name: string }>(sql`SELECT current_database() AS name`))
      .rows as [{ name: string }]
    if (name === 'crm_db') throw new Error('refusing to run against the live database')
  })

  afterAll(async () => {
    await pool?.end()
  })

  /** What the run would change first: the user, the projects, the stamped rows. */
  const state = async () =>
    (
      await db.execute(sql`
        SELECT (SELECT count(*) FROM users WHERE role = 'MANAGER')::int AS managers,
               (SELECT max(updated_at) FROM users)::text AS users_at,
               (SELECT max(updated_at) FROM projects)::text AS projects_at,
               (SELECT count(*) FROM transactions WHERE manager_id IS NOT NULL)::int AS stamped`)
    ).rows[0]

  it('a conflicting lock fails the run with code=55P03 only, exit 1, nothing written', async () => {
    const holder = await pool.connect()
    const dir = mkdtempSync(join(tmpdir(), 'pm10-lock-'))
    try {
      await holder.query('BEGIN')
      // What every live INSERT holds; it conflicts with the run's EXCLUSIVE table lock.
      await holder.query('LOCK TABLE transactions IN ROW EXCLUSIVE MODE')
      const before = await state()

      const error = await runMigration(db, ARGS).catch((e: unknown) => e)
      // drizzle wraps it: the code is not on the error itself (the round-2 defect)
      expect((error as { code?: unknown }).code).toBeUndefined()

      const out: string[] = []
      const err: string[] = []
      const path = join(dir, 'details.txt')
      const exit = finishFailure(openDetailsFile(path), error, {
        out: (lines) => out.push(...lines),
        err: (lines) => err.push(...lines),
      })
      expect(exit).toBe(1)
      expect(out).toEqual([])
      expect(err).toEqual(['failed: code=55P03'])
      expect(readFileSync(path, 'utf8')).toBe('')
      expect(await state()).toEqual(before)
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)
})
