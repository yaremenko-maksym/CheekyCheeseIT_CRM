import { ZodError } from 'zod'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourceRateLimitedError,
} from '../../job-sourcing/http/source-errors'
import { NOT_CHECKED, failed, type CheckResult, type FailureClass } from './canary-result'

export type CanaryEnv = Readonly<Record<string, string | undefined>>

export interface CanaryCheck {
  readonly id: string
  /** Every Actions secret the check needs. One missing means NOT CHECKED, never a request. */
  readonly secrets: readonly string[]
  /** The limit of one attempt; `runCheck` makes at most two. */
  readonly timeoutMs: number
  run(env: CanaryEnv): Promise<CheckResult>
}

/** A throw out of a production client, as a class. Its message is never read: it may hold a key. */
export function classifyThrow(error: unknown): FailureClass {
  if (error instanceof SourceRateLimitedError) return 'rate_limited'
  if (error instanceof SourceBlockedError) return 'rejected'
  if (error instanceof SourceHttpStatusError) return 'provider_error'
  if (error instanceof ZodError) return 'schema_mismatch'
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return 'timeout'
  }
  if (error instanceof TypeError && error.message === 'fetch failed') return 'unreachable'
  return 'unexpected'
}

export const RETRY_WAIT_MS = 20_000
/** The classes a short outage produces. Any other one would only repeat, or spend quota. */
const TRANSIENT: ReadonlySet<FailureClass> = new Set(['unreachable', 'timeout', 'provider_error'])

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * One provider, alone: the secret gate, then the check, tried once more after a wait when the first
 * attempt ended in a transient class. The second result is final.
 */
export async function runCheck(
  check: CanaryCheck,
  env: CanaryEnv,
  wait: (ms: number) => Promise<void> = sleep,
): Promise<CheckResult> {
  if (check.secrets.some((name) => (env[name] ?? '').trim() === '')) return NOT_CHECKED
  const first = await attempt(check, env)
  if (first.outcome !== 'failed' || !TRANSIENT.has(first.failure)) return first
  await wait(RETRY_WAIT_MS)
  const second = await attempt(check, env)
  // The log shows every failed step of both attempts, not only the last.
  return second.outcome === 'failed' && first.steps
    ? failed(second.failure, [...first.steps, ...(second.steps ?? [])])
    : second
}

/** A throw or a hang becomes this provider's failure and never reaches the next provider. */
async function attempt(check: CanaryCheck, env: CanaryEnv): Promise<CheckResult> {
  let timer: NodeJS.Timeout | undefined
  const timedOut = new Promise<CheckResult>((resolve) => {
    timer = setTimeout(() => resolve(failed('timeout')), check.timeoutMs)
  })
  try {
    return await Promise.race([check.run(env), timedOut])
  } catch (error) {
    return failed(classifyThrow(error))
  } finally {
    clearTimeout(timer)
  }
}

/** Every provider in turn; each result is kept whatever the others did. */
export async function runChecks(
  checks: readonly CanaryCheck[],
  env: CanaryEnv,
): Promise<Array<readonly [string, CheckResult]>> {
  const results: Array<readonly [string, CheckResult]> = []
  for (const check of checks) results.push([check.id, await runCheck(check, env)])
  return results
}
