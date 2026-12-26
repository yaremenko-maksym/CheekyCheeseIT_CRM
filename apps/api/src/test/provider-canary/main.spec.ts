import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { failed, ok, type CheckResult } from './canary-result'
import { main, type CanaryIo } from './main'
import type { CanaryCheck } from './run-checks'

const SECRET = 'sk-live-should-never-print'

function harness(checks: readonly CanaryCheck[], env: Record<string, string> = {}) {
  const files = new Map<string, string>()
  const out: string[] = []
  const io: CanaryIo = {
    env,
    checks,
    write: (line) => out.push(line),
    readFile: (p) => files.get(p) ?? null,
    writeFile: (p, t) => void files.set(p, t),
  }
  return { io, files, out }
}

const fixed = (id: string, result: CheckResult | Error): CanaryCheck => ({
  id,
  secrets: ['KEY'],
  timeoutMs: 1_000,
  run: async () => {
    if (result instanceof Error) throw result
    return result
  },
})

describe('main', () => {
  const checks = [
    fixed('alpha', new Error(`rejected key ${SECRET}`)),
    fixed('beta', ok(4)),
    fixed('gamma', failed('rate_limited')),
  ]

  it('check writes one result per provider and exits 0 even when one failed', async () => {
    const h = harness(checks, { KEY: SECRET })
    expect(await main(['check', '/r', 'alpha', 'beta'], h.io)).toBe(0)
    expect(h.out).toEqual([
      'provider=alpha outcome=failed class=unexpected',
      'provider=beta outcome=ok count=4',
    ])
    expect(h.files.get(join('/r', 'beta.result'))).toBe('provider=beta outcome=ok count=4\n')
    expect([...h.out, ...h.files.values()].join('\n')).not.toContain(SECRET)
  })

  it('check logs the step lines after the result line, and the result file keeps only the result line', async () => {
    // `rejected` is not retried, so the retry wait does not slow this spec.
    const withSteps = fixed(
      'delta',
      failed('rejected', [{ step: 'catalog', status: 401, failure: 'rejected' }]),
    )
    const h = harness([withSteps], { KEY: SECRET })
    await main(['check', '/r', 'delta'], h.io)
    expect(h.out).toEqual([
      'provider=delta outcome=failed class=rejected',
      'provider=delta step=catalog status=401 class=rejected',
    ])
    expect(h.files.get(join('/r', 'delta.result'))).toBe(
      'provider=delta outcome=failed class=rejected\n',
    )
    h.out.length = 0
    expect(await main(['verdict', '/r', 'delta'], h.io)).toBe(1)
    expect(h.out).toContain('FAILED       delta: rejected')
  })

  it('an ok with a note logs the step lines and the note after the result line, and the file keeps only the result line', async () => {
    const passed = fixed(
      'epsilon',
      ok(2, {
        steps: [{ step: 'vendor/a:free', status: 429, failure: 'rate_limited' }],
        outsideSchema: 2,
      }),
    )
    const h = harness([passed], { KEY: SECRET })
    await main(['check', '/r', 'epsilon'], h.io)
    expect(h.out).toEqual([
      'provider=epsilon outcome=ok count=2',
      'provider=epsilon step=vendor/a:free status=429 class=rate_limited',
      'provider=epsilon note=no_model_matched_schema answered=2',
    ])
    expect(h.files.get(join('/r', 'epsilon.result'))).toBe('provider=epsilon outcome=ok count=2\n')
    h.out.length = 0
    expect(await main(['verdict', '/r', 'epsilon'], h.io)).toBe(0)
  })

  it('verdict fails on any failure and on a provider whose step left no result', async () => {
    const h = harness(checks, { KEY: SECRET })
    await main(['check', '/r', 'beta'], h.io)
    h.out.length = 0
    expect(await main(['verdict', '/r', 'beta', 'gamma'], h.io)).toBe(1)
    expect(h.out).toContain('FAILED       gamma: no_result')
  })

  it('verdict passes when every provider is ok', async () => {
    const h = harness(checks, { KEY: SECRET })
    await main(['check', '/r', 'beta'], h.io)
    expect(await main(['verdict', '/r', 'beta'], h.io)).toBe(0)
  })

  it('verdict fails when one provider is ok and another has no secret', async () => {
    const h = harness([fixed('beta', ok(4)), { ...fixed('gamma', ok(1)), secrets: ['ABSENT'] }], {
      KEY: SECRET,
    })
    await main(['check', '/r', 'beta', 'gamma'], h.io)
    expect(await main(['verdict', '/r', 'beta', 'gamma'], h.io)).toBe(1)
    expect(h.out).toContain('NOT CHECKED  gamma: secret missing (not a pass)')
  })

  it('verdict fails when no provider was checked (every secret missing)', async () => {
    const h = harness(checks, {})
    await main(['check', '/r', 'alpha', 'beta'], h.io)
    expect(h.out).toEqual([
      'provider=alpha outcome=not_checked reason=secret_missing',
      'provider=beta outcome=not_checked reason=secret_missing',
    ])
    h.out.length = 0
    expect(await main(['verdict', '/r', 'alpha', 'beta'], h.io)).toBe(1)
    expect(h.out).toContain('FAILED       no provider was checked')
  })

  it('refuses bad usage and unknown provider ids', async () => {
    const h = harness(checks)
    expect(await main(['check', '/r'], h.io)).toBe(2)
    expect(await main(['nope', '/r', 'beta'], h.io)).toBe(2)
    expect(await main(['check', '/r', 'delta'], h.io)).toBe(2)
  })
})
