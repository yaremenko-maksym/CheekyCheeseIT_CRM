/**
 * finish-after-test.ts — restores shared seed state after a test body.
 *
 * Every step runs, even when an earlier step fails. Outcomes:
 *   - body passed, all steps passed → nothing thrown.
 *   - body passed, a step failed → the test fails with "<label> failed after the test: …".
 *   - body failed, all steps passed → the caller rethrows the body error unchanged.
 *   - body failed, a step failed → one AggregateError carries the body error and every step error.
 *
 * Caller pattern:
 *   let testFailure: TestFailure | undefined
 *   try { … } catch (error) { testFailure = { error }; throw error } finally {
 *     await finishAfterTest(testFailure, [{ label: '…', run: () => … }])
 *   }
 */

import { expect } from '@playwright/test'

export interface TestFailure {
  error: unknown
}

export interface FinishStep {
  label: string
  run: () => Promise<void>
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function finishAfterTest(
  testFailure: TestFailure | undefined,
  steps: readonly FinishStep[],
): Promise<void> {
  const stepErrors: Error[] = []
  for (const step of steps) {
    try {
      await step.run()
    } catch (error) {
      stepErrors.push(
        new Error(`${step.label} failed after the test: ${messageOf(error)}`, { cause: error }),
      )
    }
  }
  if (stepErrors.length === 0) return

  const stepReport = stepErrors.map((error) => error.message).join('\n')
  if (testFailure) {
    throw new AggregateError(
      [testFailure.error, ...stepErrors],
      `${messageOf(testFailure.error)}\n\nAlso failed after the test:\n${stepReport}`,
    )
  }
  const [onlyError] = stepErrors
  if (stepErrors.length === 1 && onlyError) throw onlyError
  throw new AggregateError(stepErrors, stepReport)
}

/**
 * For a cleanup that a `finally` block calls: a throw there replaces the error of the test body.
 * This records the failure as a soft one, so the test reports both and the next cleanup still runs.
 */
export async function softCleanup(label: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run()
  } catch (error) {
    expect.soft(false, `${label} failed: ${messageOf(error)}`).toBe(true)
  }
}
