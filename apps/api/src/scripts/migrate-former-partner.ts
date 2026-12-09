/**
 * Former-partner migration — the command (manager-role plan PR 10, spec §6.3-6.7).
 *
 *   DATABASE_URL=... node dist/scripts/migrate-former-partner.js \
 *     --user <user-id> --project <project-id> (x4) --details-file /root/<name>.txt [--dry-run]
 *
 * Owner-run only (A3), never wired into deploy.yml or CI. stdout carries the database name and
 * counts only; row ids go to the owner-only details file, opened before any database work.
 * Exit codes:
 *   0 = done (or dry-run)
 *   1 = aborted / failed with nothing written
 *   2 = the command line was refused
 *   3 = applied (committed) but the details file could not be written: the counts on stdout
 *       stand; rebuild the row list with the review query
 * A run that fails with `code=40P01` (deadlock), `55P03` (lock timeout) or `57014` (statement
 * timeout) wrote nothing: re-run it. Any other exit 1 that is not `aborted:` / `refused:` (e.g. the
 * connection dropped during COMMIT) may or may not have committed: run the dry-run; every write
 * count 0 means it committed (or there was nothing to do).
 */
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from '../database/schema'
import {
  MigrationArgsError,
  finishFailure,
  finishRun,
  openDetailsFile,
  parseMigrationArgs,
  type RunOutput,
} from './migrate-former-partner.cli'
import { runMigration } from './migrate-former-partner.runner'

const print = (lines: readonly string[], stream: NodeJS.WriteStream): void => {
  stream.write(lines.map((line) => `${line}\n`).join(''))
}

const io: RunOutput = {
  out: (lines) => print(lines, process.stdout),
  err: (lines) => print(lines, process.stderr),
}

export async function main(argv: readonly string[]): Promise<number> {
  let fd: number | undefined
  let pool: Pool | undefined
  try {
    const args = parseMigrationArgs(argv)
    const url = process.env['DATABASE_URL']
    if (!url) throw new MigrationArgsError('DATABASE_URL is required')
    fd = openDetailsFile(args.detailsFile)
    pool = new Pool({ connectionString: url })
    const db = drizzle(pool, { schema })
    // SPEC-L-2: the operator checks the database this connection writes to, not another one's.
    const [where] = (await db.execute<{ name: string }>(sql`SELECT current_database() AS name`))
      .rows
    io.out([`database=${where?.name ?? 'unknown'}`])
    const result = await runMigration(db, args)
    const file = fd
    fd = undefined // closed by writeDetails even when it throws
    const mode = args.dryRun ? 'dry-run (rolled back)' : 'applied'
    return finishRun(file, mode, result.counts, result.details, io)
  } catch (error) {
    const file = fd
    fd = undefined
    return finishFailure(file, error, io)
  } finally {
    await pool?.end()
  }
}

if (require.main === module) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
