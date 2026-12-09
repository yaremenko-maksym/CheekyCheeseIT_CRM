/**
 * Former-partner migration — the command (manager-role plan PR 10, spec §6.3-6.7).
 *
 *   DATABASE_URL=... node dist/scripts/migrate-former-partner.js \
 *     --user <user-id> --project <project-id> (x4) --details-file /root/<name>.txt [--dry-run]
 *
 * Owner-run only (A3), never wired into deploy.yml or CI. stdout carries counts only; row ids go
 * to the owner-only details file, opened before any database work. Exit 0 = done (or dry-run),
 * 1 = aborted / failed with nothing written, 2 = the command line was refused.
 */
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as schema from '../database/schema'
import {
  MigrationAborted,
  MigrationArgsError,
  failureLine,
  formatCounts,
  openDetailsFile,
  parseMigrationArgs,
  writeDetails,
} from './migrate-former-partner.cli'
import { runMigration } from './migrate-former-partner.runner'

const print = (lines: readonly string[], stream: NodeJS.WriteStream): void => {
  stream.write(lines.map((line) => `${line}\n`).join(''))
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
    const result = await runMigration(drizzle(pool, { schema }), args)
    const file = fd
    fd = undefined // closed by writeDetails even when it throws
    writeDetails(file, result.details)
    print(
      formatCounts(args.dryRun ? 'dry-run (rolled back)' : 'applied', result.counts),
      process.stdout,
    )
    return 0
  } catch (error) {
    if (fd !== undefined) writeDetails(fd, error instanceof MigrationAborted ? error.details : [])
    if (error instanceof MigrationAborted) {
      print(formatCounts('aborted (rolled back)', error.counts), process.stdout)
    }
    print([failureLine(error)], process.stderr)
    return error instanceof MigrationArgsError ? 2 : 1
  } finally {
    await pool?.end()
  }
}

if (require.main === module) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
