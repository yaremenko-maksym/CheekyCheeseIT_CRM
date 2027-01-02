import type { Logger } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { sweepStalledVerifications } from './verification-sweep'

const databaseFailure = Object.assign(new Error('Failed query: update … params: SECRET-1'), {
  name: 'DrizzleQueryError',
  query: 'update "senior_resumes" set "content" = $1',
  params: ['SECRET-1'],
  cause: Object.assign(new Error('permission denied for SECRET-1'), {
    severity: 'ERROR',
    code: '42501',
  }),
})

describe('sweepStalledVerifications: a row that fails', () => {
  it.each([
    ['a database error by its SQLSTATE', databaseFailure, 'db_state=42501'],
    ['another error by its class', new TypeError('SECRET-1'), '(TypeError)'],
    ['a thrown value that is no error', 'SECRET-1', '(unknown error)'],
  ])('logs %s, never its text, and goes on', async (_what, failure, expected) => {
    const rows = ['r-1', 'r-2'].map((id) => ({ id, runId: `run-${id}`, status: 'CHECKING' }))
    const db = {
      select: () => ({ from: () => ({ where: async () => rows }) }),
      transaction: () => Promise.reject(failure),
    }
    const error = vi.fn()
    const swept = await sweepStalledVerifications(
      { db } as never,
      {} as never,
      { error } as unknown as Logger,
      { waitingRunIds: () => [] } as never,
      new Date(),
    )
    expect(swept).toBe(0)
    const lines = error.mock.calls.map(([line]) => String(line))
    expect(lines.map((line) => /resume (\S+) failed/.exec(line)?.[1])).toEqual(['r-1', 'r-2'])
    for (const line of lines) {
      expect(line).toContain(expected)
      expect(line).not.toContain('SECRET-1')
    }
  })
})
