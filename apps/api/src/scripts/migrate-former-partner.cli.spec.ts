import { describe, expect, it } from 'vitest'
import { MigrationArgsError, parseMigrationArgs } from './migrate-former-partner.cli'

const USER = '0f6c1a52-9a3e-4b8e-8f6e-2b7d7c1e0a01'
const P = [
  '1a2b3c4d-1111-4aaa-8bbb-000000000001',
  '1a2b3c4d-2222-4aaa-8bbb-000000000002',
  '1a2b3c4d-3333-4aaa-8bbb-000000000003',
  '1a2b3c4d-4444-4aaa-8bbb-000000000004',
]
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
