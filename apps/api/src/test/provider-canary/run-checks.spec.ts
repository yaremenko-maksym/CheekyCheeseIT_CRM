import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourceRateLimitedError,
} from '../../job-sourcing/http/source-errors'
import {
  FAILURE_CLASSES,
  NOT_CHECKED,
  failed,
  ok,
  type CheckResult,
  type FailureClass,
} from './canary-result'
import { RETRY_WAIT_MS, classifyThrow, runCheck, runChecks, type CanaryCheck } from './run-checks'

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
    expect(await runCheck(c, { KEY: 'x' }, async () => undefined)).toEqual(failed('timeout'))
    expect(c.run).toHaveBeenCalledTimes(2)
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

describe('runCheck: one retry, on a transient class only', () => {
  const TRANSIENT: readonly FailureClass[] = ['unreachable', 'timeout', 'provider_error']
  /** Answers with each result in turn, the last one again after that. */
  const inTurn = (...results: CheckResult[]) => {
    let call = 0
    return check('a', async () => results[Math.min(call++, results.length - 1)]!)
  }

  it.each(TRANSIENT)('%s, then ok: ok, in 2 calls, after the wait', async (cls) => {
    const c = inTurn(failed(cls), ok(3))
    const wait = vi.fn(async () => undefined)
    expect(await runCheck(c, { KEY: 'x' }, wait)).toEqual(ok(3))
    expect(c.run).toHaveBeenCalledTimes(2)
    expect(wait.mock.calls).toEqual([[RETRY_WAIT_MS]])
  })

  it.each(TRANSIENT)('%s twice: the second result is final, in exactly 2 calls', async (cls) => {
    const c = inTurn(failed('unreachable'), failed(cls), ok(1))
    expect(await runCheck(c, { KEY: 'x' }, async () => undefined)).toEqual(failed(cls))
    expect(c.run).toHaveBeenCalledTimes(2)
  })

  it('the steps of both failed attempts are kept, the first ones first', async () => {
    const c = inTurn(
      failed('provider_error', [{ step: 'catalog', status: 500, failure: 'provider_error' }]),
      failed('provider_error', [{ step: 'vendor/a:free', status: 404, failure: 'provider_error' }]),
    )
    expect(await runCheck(c, { KEY: 'x' }, async () => undefined)).toEqual(
      failed('provider_error', [
        { step: 'catalog', status: 500, failure: 'provider_error' },
        { step: 'vendor/a:free', status: 404, failure: 'provider_error' },
      ]),
    )
  })

  it('a thrown transient error is retried like a returned one', async () => {
    const c = check('a', async () => {
      throw new TypeError('fetch failed')
    })
    expect(await runCheck(c, { KEY: 'x' }, async () => undefined)).toEqual(failed('unreachable'))
    expect(c.run).toHaveBeenCalledTimes(2)
  })

  it.each(FAILURE_CLASSES.filter((cls) => !TRANSIENT.includes(cls)))(
    '%s is final: exactly 1 call, no wait',
    async (cls) => {
      const c = inTurn(failed(cls), ok(1))
      const wait = vi.fn(async () => undefined)
      expect(await runCheck(c, { KEY: 'x' }, wait)).toEqual(failed(cls))
      expect(c.run).toHaveBeenCalledTimes(1)
      expect(wait).not.toHaveBeenCalled()
    },
  )

  it('ok is final: exactly 1 call', async () => {
    const c = inTurn(ok(1), failed('unexpected'))
    expect(await runCheck(c, { KEY: 'x' }, async () => undefined)).toEqual(ok(1))
    expect(c.run).toHaveBeenCalledTimes(1)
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
