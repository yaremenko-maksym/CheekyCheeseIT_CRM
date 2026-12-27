import {
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MigrationAborted,
  MigrationArgsError,
  failureLine,
  finishFailure,
  finishRun,
  formatCounts,
  openDetailsFile,
  parseMigrationArgs,
  writeDetails,
  type MigrationCounts,
  type RunOutput,
} from './migrate-former-partner.cli'

const USER = '0f6c1a52-9a3e-4b8e-8f6e-2b7d7c1e0a01'
const P = [
  '1a2b3c4d-1111-4aaa-8bbb-000000000001',
  '1a2b3c4d-2222-4aaa-8bbb-000000000002',
  '1a2b3c4d-3333-4aaa-8bbb-000000000003',
  '1a2b3c4d-4444-4aaa-8bbb-000000000004',
] as const
const FILE = '/root/pm10-details.txt'

function argv(...extra: string[]): string[] {
  return ['--user', USER, ...P.flatMap((p) => ['--project', p]), '--details-file', FILE, ...extra]
}

function parseError(args: string[]): MigrationArgsError {
  try {
    parseMigrationArgs(args)
  } catch (error) {
    if (error instanceof MigrationArgsError) return error
    throw error
  }
  throw new Error('expected parseMigrationArgs to refuse')
}

describe('parseMigrationArgs', () => {
  it('parses a user, exactly four projects and the details file; dry-run is off by default', () => {
    expect(parseMigrationArgs(argv())).toEqual({
      userId: USER,
      projectIds: P,
      dryRun: false,
      detailsFile: FILE,
    })
  })

  it('turns dry-run on with --dry-run in any position', () => {
    expect(parseMigrationArgs(['--dry-run', ...argv()]).dryRun).toBe(true)
    expect(parseMigrationArgs(argv('--dry-run')).dryRun).toBe(true)
  })

  it('refuses without --user', () => {
    expect(parseError(argv().slice(2)).message).toBe('--user is required')
  })

  it('refuses a second --user', () => {
    expect(parseError(argv('--user', USER)).message).toBe('--user given more than once')
  })

  it('refuses without --details-file', () => {
    expect(parseError(argv().slice(0, -2)).message).toBe('--details-file is required')
  })

  it('refuses a second --details-file', () => {
    expect(parseError(argv('--details-file', FILE)).message).toBe(
      '--details-file given more than once',
    )
  })

  it('refuses a relative details file path', () => {
    const args = argv()
    args[args.length - 1] = 'details.txt'
    expect(parseError(args).message).toBe('--details-file must be an absolute path')
  })

  it.each([3, 5])('refuses %i projects', (n) => {
    const ids = [...P, '1a2b3c4d-5555-4aaa-8bbb-000000000005'].slice(0, n)
    const args = ['--user', USER, ...ids.flatMap((p) => ['--project', p]), '--details-file', FILE]
    expect(parseError(args).message).toBe('exactly 4 distinct --project ids are required')
  })

  it('refuses a repeated project id', () => {
    const ids = [P[0], P[1], P[2], P[0]]
    const args = ['--user', USER, ...ids.flatMap((p) => ['--project', p]), '--details-file', FILE]
    expect(parseError(args).message).toBe('exactly 4 distinct --project ids are required')
  })

  it('refuses four distinct project ids plus a repeat', () => {
    const ids = [...P, P[0]]
    const args = ['--user', USER, ...ids.flatMap((p) => ['--project', p]), '--details-file', FILE]
    expect(parseError(args).message).toBe('exactly 4 distinct --project ids are required')
  })

  it('refuses a malformed user id without echoing it', () => {
    const args = argv()
    args[1] = 'secret-name@example.com'
    const error = parseError(args)
    expect(error.message).toBe('--user must be a uuid')
    expect(error.message).not.toContain('secret')
  })

  it('refuses a malformed project id without echoing it', () => {
    const args = argv()
    args[3] = 'not-a-uuid'
    expect(parseError(args).message).toBe('--project must be a uuid')
  })

  it('refuses an unknown flag without echoing it', () => {
    const error = parseError(argv('--secret-flag'))
    expect(error.message).toBe('unknown argument')
  })

  it('refuses a flag whose value is missing at the end', () => {
    expect(parseError([...argv(), '--project']).message).toBe('--project needs a value')
  })

  it('refuses a flag whose value is another flag', () => {
    expect(parseError(['--user', '--dry-run', ...argv().slice(2)]).message).toBe(
      '--user needs a value',
    )
  })
})

const COUNTS: MigrationCounts = {
  userUpdated: 1,
  projectsUpdated: 4,
  managerSnapshots: 3,
  shareSnapshots: 2,
  cashViaIncome: 1,
  cashViaBatch: 0,
  cashBatchShareConflicts: 2,
  cashBatchManagerConflicts: 1,
  managerUnknownCut: 2,
  mixedPayoutRequests: 1,
  refusedRows: 0,
}

describe('formatCounts', () => {
  it('prints the mode and every count as key=value, nothing else', () => {
    expect(formatCounts('dry-run (rolled back)', COUNTS)).toEqual([
      'mode=dry-run (rolled back)',
      'userUpdated=1',
      'projectsUpdated=4',
      'managerSnapshots=3',
      'shareSnapshots=2',
      'cashViaIncome=1',
      'cashViaBatch=0',
      'cashBatchShareConflicts=2',
      'cashBatchManagerConflicts=1',
      'managerUnknownCut=2',
      'mixedPayoutRequests=1',
      'refusedRows=0',
    ])
    expect(formatCounts('applied', COUNTS)[0]).toBe('mode=applied')
  })
})

describe('failureLine', () => {
  const SECRET = USER

  it('prints an argument refusal as is (its message never holds a value)', () => {
    expect(failureLine(new MigrationArgsError('--user must be a uuid'))).toBe(
      'refused: --user must be a uuid',
    )
  })

  it('prints an abort by reason and summary, never its row details', () => {
    const error = new MigrationAborted('REFUSED', '2 row(s) refused', COUNTS, [
      `refused NO_PROJECT transaction=${SECRET}`,
    ])
    const line = failureLine(error)
    expect(line).toBe(
      'aborted: REFUSED 2 row(s) refused (nothing written; details in the details file)',
    )
    expect(line).not.toContain(SECRET)
  })

  it('names only the reason in the abort error message itself', () => {
    expect(new MigrationAborted('CASH_MISMATCH', 'x', COUNTS, [SECRET]).message).toBe(
      'migration aborted: CASH_MISMATCH',
    )
  })

  it('prints a database or file error by its code only, never its message', () => {
    const pgError = Object.assign(new Error(`Key (id)=(${SECRET}) already exists`), {
      code: '23505',
    })
    expect(failureLine(pgError)).toBe('failed: code=23505')
    const fsError = Object.assign(
      new Error(`EEXIST: file already exists, open '/root/${SECRET}'`),
      {
        code: 'EEXIST',
      },
    )
    expect(failureLine(fsError)).toBe('failed: code=EEXIST')
  })

  it('finds the code on .cause: drizzle wraps every query error (CR-R2-M-1)', () => {
    const wrapped = Object.assign(
      new Error(`Failed query: LOCK TABLE transactions params: ${SECRET}`),
      {
        cause: { code: '55P03' },
      },
    )
    expect(failureLine(wrapped)).toBe('failed: code=55P03')
  })

  it('prints anything else as a generic failure', () => {
    expect(failureLine(new Error(`boom ${SECRET}`))).toBe('failed: unexpected error')
    expect(failureLine(Object.assign(new Error('x'), { code: `id ${SECRET}` }))).toBe(
      'failed: unexpected error',
    )
    expect(failureLine('a string')).toBe('failed: unexpected error')
    expect(failureLine(null)).toBe('failed: unexpected error')
    expect(failureLine(Object.assign(new Error('x'), { code: 23505 }))).toBe(
      'failed: unexpected error',
    )
    expect(failureLine(Object.assign(new Error('x'), { code: `23505 Key (id)=(${SECRET})` }))).toBe(
      'failed: unexpected error',
    )
  })
})

describe('details file', () => {
  // Windows has no owner and group bits: Node reports every writable file there as 0o666.
  const OWNER_ONLY = process.platform === 'win32' ? 0o666 : 0o600
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pm10-details-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('is created owner-only (0600) and holds one detail per line', () => {
    const path = join(dir, 'details.txt')
    const fd = openDetailsFile(path)
    writeDetails(fd, ['refused NO_PROJECT transaction=a', 'mixed-payout-request id=b'])
    expect(() => fstatSync(fd)).toThrow(expect.objectContaining({ code: 'EBADF' }))
    expect(statSync(path).mode & 0o777).toBe(OWNER_ONLY)
    expect(readFileSync(path, 'utf8')).toBe(
      'refused NO_PROJECT transaction=a\nmixed-payout-request id=b\n',
    )
  })

  it('writes an empty file when there is nothing to list', () => {
    const path = join(dir, 'empty.txt')
    writeDetails(openDetailsFile(path), [])
    expect(readFileSync(path, 'utf8')).toBe('')
    expect(statSync(path).mode & 0o777).toBe(OWNER_ONLY)
  })

  it('refuses an existing file instead of overwriting it', () => {
    const path = join(dir, 'details.txt')
    writeDetails(openDetailsFile(path), ['first'])
    expect(() => openDetailsFile(path)).toThrow(expect.objectContaining({ code: 'EEXIST' }))
    expect(readFileSync(path, 'utf8')).toBe('first\n')
  })
})

describe('finishing a run', () => {
  const SECRET = USER
  let dir: string
  let out: string[]
  let err: string[]
  let io: RunOutput
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'pm10-finish-'))
    out = []
    err = []
    io = { out: (lines) => out.push(...lines), err: (lines) => err.push(...lines) }
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  /** A descriptor whose write fails with EBADF: the file is open read-only. */
  function unwritableFd(): number {
    const path = join(dir, 'read-only.txt')
    writeFileSync(path, '')
    return openSync(path, 'r')
  }

  it('prints the mode and counts before it writes the details file, then exits 0', () => {
    const path = join(dir, 'details.txt')
    const fileWhenPrinted: string[] = []
    io.out = (lines) => {
      fileWhenPrinted.push(readFileSync(path, 'utf8'))
      out.push(...lines)
    }
    const fd = openDetailsFile(path)
    expect(finishRun(fd, 'applied', COUNTS, ['mixed-payout-request id=a'], io)).toBe(0)
    expect(fileWhenPrinted).toEqual([''])
    expect(out).toEqual(formatCounts('applied', COUNTS))
    expect(err).toEqual([])
    expect(readFileSync(path, 'utf8')).toBe('mixed-payout-request id=a\n')
  })

  it('a details-write failure after the commit says so and exits 3', () => {
    expect(finishRun(unwritableFd(), 'applied', COUNTS, ['x'], io)).toBe(3)
    expect(out).toEqual(formatCounts('applied', COUNTS))
    expect(err).toEqual(['applied; details write failed: code=EBADF'])
  })

  it('a details-write failure after a dry run exits 1: nothing was written', () => {
    expect(finishRun(unwritableFd(), 'dry-run (rolled back)', COUNTS, ['x'], io)).toBe(1)
    expect(out).toEqual(formatCounts('dry-run (rolled back)', COUNTS))
    expect(err).toEqual(['failed: details write failed: code=EBADF (nothing written)'])
  })

  it('an abort prints its counts, then lists its rows in the file only, and exits 1', () => {
    const path = join(dir, 'abort.txt')
    const abort = new MigrationAborted('REFUSED', '1 row(s) refused', COUNTS, [
      `refused NO_PROJECT transaction=${SECRET}`,
    ])
    expect(finishFailure(openDetailsFile(path), abort, io)).toBe(1)
    expect(out).toEqual(formatCounts('aborted (rolled back)', COUNTS))
    expect(err).toEqual([failureLine(abort)])
    expect(readFileSync(path, 'utf8')).toBe(`refused NO_PROJECT transaction=${SECRET}\n`)
    expect([...out, ...err].join('\n')).not.toContain(SECRET)
  })

  it('an error without a code: name, message and stack go to the details file only', () => {
    const path = join(dir, 'unexpected.txt')
    const error = new TypeError(`boom ${SECRET}`)
    expect(finishFailure(openDetailsFile(path), error, io)).toBe(1)
    expect(out).toEqual([])
    expect(err).toEqual(['failed: unexpected error'])
    const file = readFileSync(path, 'utf8').split('\n')
    expect(file.slice(0, 2)).toEqual(['unexpected-error name=TypeError', `message=boom ${SECRET}`])
    expect(file).toContain(`TypeError: boom ${SECRET}`)
    expect(file.some((line) => line.trimStart().startsWith('at '))).toBe(true)
  })

  it('an error without a stack still records its name and message', () => {
    const path = join(dir, 'no-stack.txt')
    const error = Object.assign(new Error('boom'), { stack: undefined })
    expect(finishFailure(openDetailsFile(path), error, io)).toBe(1)
    expect(err).toEqual(['failed: unexpected error'])
    expect(readFileSync(path, 'utf8')).toBe('unexpected-error name=Error\nmessage=boom\n')
  })

  it('a thrown non-error value is still recorded in the details file', () => {
    const path = join(dir, 'value.txt')
    expect(finishFailure(openDetailsFile(path), 'a string', io)).toBe(1)
    expect(readFileSync(path, 'utf8')).toBe('unexpected-error value=a string\n')
  })

  it('a coded error leaves the details file empty and prints only its code', () => {
    const path = join(dir, 'coded.txt')
    const error = Object.assign(new Error(`Key (id)=(${SECRET})`), { code: '23505' })
    expect(finishFailure(openDetailsFile(path), error, io)).toBe(1)
    expect(err).toEqual(['failed: code=23505'])
    expect(readFileSync(path, 'utf8')).toBe('')
  })

  it('a wrapped driver error prints the code from its cause, nothing of its message', () => {
    const path = join(dir, 'wrapped.txt')
    const error = Object.assign(new Error(`Failed query: LOCK TABLE … params: ${SECRET}`), {
      cause: { code: '55P03' },
    })
    expect(finishFailure(openDetailsFile(path), error, io)).toBe(1)
    expect(out).toEqual([])
    expect(err).toEqual(['failed: code=55P03'])
    expect(readFileSync(path, 'utf8')).toBe('')
  })

  /** Details whose write throws an error without a code (the file is still closed). */
  const UNCODED_DETAILS = {
    map: () => {
      throw new Error('no code')
    },
  } as unknown as readonly string[]

  it('a details-write failure without a code is reported as code=unknown', () => {
    expect(
      finishRun(openDetailsFile(join(dir, 'a.txt')), 'applied', COUNTS, UNCODED_DETAILS, io),
    ).toBe(3)
    expect(err).toEqual(['applied; details write failed: code=unknown'])
    const abort = new MigrationAborted('REFUSED', '1 row(s) refused', COUNTS, UNCODED_DETAILS)
    err.length = 0
    expect(finishFailure(openDetailsFile(join(dir, 'b.txt')), abort, io)).toBe(1)
    expect(err).toEqual(['details write failed: code=unknown', failureLine(abort)])
  })

  it('an argument refusal exits 2 without a details file', () => {
    expect(finishFailure(undefined, new MigrationArgsError('--user is required'), io)).toBe(2)
    expect(err).toEqual(['refused: --user is required'])
  })

  it('a details-write failure on the failure path is reported and keeps the exit code', () => {
    const abort = new MigrationAborted('REFUSED', '1 row(s) refused', COUNTS, ['x'])
    expect(finishFailure(unwritableFd(), abort, io)).toBe(1)
    expect(err).toEqual(['details write failed: code=EBADF', failureLine(abort)])
  })
})
