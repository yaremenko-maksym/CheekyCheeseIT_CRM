/**
 * Former-partner migration — command-line arguments and output redaction
 * (manager-role plan PR 10, spec §6.3-6.7).
 *
 * Everything this module prints may leave the server (an ssh session, a chat
 * transcript), so a message here NEVER echoes an argument value: no id, no
 * name, no email, no amount. Row-level details go only to the root-only file
 * named by `--details-file`.
 */
import { closeSync, fchmodSync, openSync, writeSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

export const PROJECT_COUNT = 4

export interface MigrationArgs {
  userId: string
  projectIds: readonly string[]
  dryRun: boolean
  detailsFile: string
}

export interface MigrationCounts {
  userUpdated: number
  projectsUpdated: number
  managerSnapshots: number
  shareSnapshots: number
  cashViaIncome: number
  cashViaBatch: number
  mixedPayoutRequests: number
  refusedRows: number
}

export type AbortReason = 'PREFLIGHT' | 'REFUSED' | 'CASH_MISMATCH' | 'BALANCE_CHANGED'

/** The transaction was rolled back; `details` (row ids) go only to the root-only file. */
export class MigrationAborted extends Error {
  constructor(
    readonly reason: AbortReason,
    readonly summary: string,
    readonly counts: MigrationCounts,
    readonly details: readonly string[],
  ) {
    super(`migration aborted: ${reason}`)
  }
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

export type RunMode = 'applied' | 'dry-run (rolled back)' | 'aborted (rolled back)'

/** The only lines printed besides the failure line: the mode and the counts. */
export function formatCounts(mode: RunMode, counts: MigrationCounts): string[] {
  return [`mode=${mode}`, ...Object.entries(counts).map(([key, value]) => `${key}=${value}`)]
}

// A Postgres SQLSTATE or a Node error code: never holds a value of the data.
const ERROR_CODE = /^[A-Z0-9]{2,16}$/

/** The one line printed on failure. A driver's message can quote row values, so only its code is. */
export function failureLine(error: unknown): string {
  if (error instanceof MigrationArgsError) return `refused: ${error.message}`
  if (error instanceof MigrationAborted) {
    return `aborted: ${error.reason} ${error.summary} (nothing written; details in the details file)`
  }
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string' && ERROR_CODE.test(code)) return `failed: code=${code}`
  return 'failed: unexpected error'
}

/**
 * Opens the details file before any database work: owner-only (0600), and an existing file is
 * refused rather than overwritten, so a failure here costs nothing.
 */
export function openDetailsFile(path: string): number {
  const fd = openSync(path, 'wx', 0o600)
  fchmodSync(fd, 0o600)
  return fd
}

/** Writes one detail per line and closes the file. */
export function writeDetails(fd: number, lines: readonly string[]): void {
  try {
    writeSync(fd, lines.map((line) => `${line}\n`).join(''))
  } finally {
    closeSync(fd)
  }
}
