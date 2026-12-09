/**
 * Former-partner migration — command-line arguments and output redaction
 * (manager-role plan PR 10, spec §6.3-6.7).
 *
 * Everything this module prints may leave the server (an ssh session, a chat
 * transcript), so a message here NEVER echoes an argument value: no id, no
 * name, no email, no amount. Row-level details go only to the root-only file
 * named by `--details-file`.
 */
import { isAbsolute } from 'node:path'
import { z } from 'zod'

export const PROJECT_COUNT = 4

export interface MigrationArgs {
  userId: string
  projectIds: readonly string[]
  dryRun: boolean
  detailsFile: string
}

/** A refusal of the command line itself; its message is safe to print. */
export class MigrationArgsError extends Error {}

const uuid = z.uuid()

export function parseMigrationArgs(argv: readonly string[]): MigrationArgs {
  let userId: string | undefined
  let detailsFile: string | undefined
  const projectIds: string[] = []
  let dryRun = false

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--dry-run') {
      dryRun = true
      continue
    }
    if (flag !== '--user' && flag !== '--project' && flag !== '--details-file') {
      throw new MigrationArgsError('unknown argument')
    }
    const value = argv[++i]
    if (value === undefined || value.startsWith('--')) {
      throw new MigrationArgsError(`${flag} needs a value`)
    }
    if (flag === '--details-file') {
      if (detailsFile !== undefined) throw new MigrationArgsError(`${flag} given more than once`)
      if (!isAbsolute(value)) throw new MigrationArgsError(`${flag} must be an absolute path`)
      detailsFile = value
      continue
    }
    if (!uuid.safeParse(value).success) throw new MigrationArgsError(`${flag} must be a uuid`)
    if (flag === '--project') {
      projectIds.push(value)
      continue
    }
    if (userId !== undefined) throw new MigrationArgsError(`${flag} given more than once`)
    userId = value
  }

  if (userId === undefined) throw new MigrationArgsError('--user is required')
  if (detailsFile === undefined) throw new MigrationArgsError('--details-file is required')
  if (new Set(projectIds).size !== PROJECT_COUNT || projectIds.length !== PROJECT_COUNT) {
    throw new MigrationArgsError(`exactly ${PROJECT_COUNT} distinct --project ids are required`)
  }
  return { userId, projectIds, dryRun, detailsFile }
}
