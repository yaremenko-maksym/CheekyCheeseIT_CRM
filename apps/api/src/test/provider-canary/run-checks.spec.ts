import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourceRateLimitedError,
} from '../../job-sourcing/http/source-errors'
import { NOT_CHECKED, failed, ok, type CheckResult } from './canary-result'
import { classifyThrow, runCheck, runChecks, type CanaryCheck } from './run-checks'

const check = (
  id: string,
  run: () => Promise<CheckResult>,
  secrets: readonly string[] = ['KEY'],
  timeoutMs = 1_000,
): CanaryCheck => ({ id, secrets, timeoutMs, run: vi.fn(run) })

describe('runCheck', () => {
  it('a missing or blank secret is not_checked, and the provider is never called', async () => {
    const c = check('a', async () => ok(1), ['KEY', 'COMPANION'])
    expect(await runCheck(c, { KEY: 'x' })).toEqual(NOT_CHECKED)
    expect(await runCheck(c, { KEY: 'x', COMPANION: '  ' })).toEqual(NOT_CHECKED)
    expect(c.run).not.toHaveBeenCalled()
  })

  it('a check that hangs past its own timeout is timeout', async () => {
    const c = check('a', () => new Promise(() => undefined), ['KEY'], 20)
    expect(await runCheck(c, { KEY: 'x' })).toEqual(failed('timeout'))
  })

  it('a throw is a class; its message (which may hold a key or a keyed URL) is never returned', async () => {
    const secret = 'sk-live-0123456789'
    const c = check('a', async () => {
      throw new Error(`GET https://api.example/v1?api_key=${secret} failed: ${secret}`)
    })
    const result = await runCheck(c, { KEY: secret })
    expect(result).toEqual(failed('unexpected'))
    expect(JSON.stringify(result)).not.toContain(secret)
  })
})

describe('runChecks', () => {
  it('isolation: the first provider throws, every other still runs and keeps its result', async () => {
    const results = await runChecks(
      [
        check('first', async () => {
          throw new Error('boom')
        }),
        check('second', async () => ok(2)),
        check('third', async () => failed('rejected')),
        check('fourth', async () => ok(1), ['ABSENT']),
      ],
      { KEY: 'x' },
    )
    expect(results).toEqual([
      ['first', failed('unexpected')],
      ['second', ok(2)],
      ['third', failed('rejected')],
      ['fourth', NOT_CHECKED],
    ])
  })
})

describe('classifyThrow', () => {
  it('maps production error types to classes', () => {
    expect(classifyThrow(new SourceRateLimitedError('h.example'))).toBe('rate_limited')
    expect(classifyThrow(new SourceBlockedError('h.example', 401))).toBe('rejected')
    expect(classifyThrow(new SourceHttpStatusError('h.example', 502))).toBe('provider_error')
    expect(classifyThrow(z.object({ a: z.string() }).safeParse({}).error)).toBe('schema_mismatch')
    expect(classifyThrow(new DOMException('x', 'TimeoutError'))).toBe('timeout')
    expect(classifyThrow(new TypeError('fetch failed'))).toBe('unreachable')
    expect(classifyThrow('a string')).toBe('unexpected')
  })
})
