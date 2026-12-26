/**
 * The provider canary's whole output vocabulary (task-audit-hardening F2).
 *
 * The repository and its Actions logs are public, so nothing a provider sends and nothing a check
 * throws is ever printed: a result is a provider id, one of three outcomes and either a count or a
 * class from the closed lists below. Every line is matched against `RESULT_LINE` before it is
 * written or read back, so a value outside the vocabulary cannot reach the log.
 */

/** Why a checked provider failed. A provider's own error text is never kept, only one of these. */
export const FAILURE_CLASSES = [
  'unreachable',
  'rejected',
  'rate_limited',
  'schema_mismatch',
  'empty',
  'timeout',
  'provider_error',
  'unexpected',
  'no_result',
] as const
export type FailureClass = (typeof FAILURE_CLASSES)[number]

/** One failed step (`catalog` or a model id): its last HTTP status (0 = no answer) and its class. */
export interface StepStatus {
  readonly step: string
  readonly status: number
  readonly failure: FailureClass
}

export type CheckResult =
  | {
      readonly outcome: 'ok'
      readonly count: number
      /** Log-only (`stepLines`): the steps that failed before this pass. */
      readonly steps?: readonly StepStatus[]
      /** Log-only: no model matched the schema, this many answered with a completion outside it. */
      readonly outsideSchema?: number
    }
  | {
      readonly outcome: 'failed'
      readonly failure: FailureClass
      /** Log-only detail (`stepLines`); never part of the result line or the result file. */
      readonly steps?: readonly StepStatus[]
      readonly outsideSchema?: undefined
    }
  // The two optional fields keep `stepLines` free of a guard for this variant.
  | {
      readonly outcome: 'not_checked'
      readonly steps?: undefined
      readonly outsideSchema?: undefined
    }

export const NOT_CHECKED: CheckResult = Object.freeze({ outcome: 'not_checked' })

export function failed(failure: FailureClass, steps: readonly StepStatus[] = []): CheckResult {
  return steps.length === 0 ? { outcome: 'failed', failure } : { outcome: 'failed', failure, steps }
}

/**
 * An answer with nothing in it is not a pass. A job source counts its records; a model check counts
 * the one schema-valid answer, whatever it extracted, or the models that answered outside it.
 */
export function ok(
  count: number,
  extra: { steps?: readonly StepStatus[]; outsideSchema?: number } = {},
): CheckResult {
  return Number.isSafeInteger(count) && count >= 1
    ? { outcome: 'ok', count, ...extra }
    : failed('empty')
}

const MAX_COUNT = 999_999

export const RESULT_LINE = new RegExp(
  `^provider=([a-z0-9-]{1,40}) outcome=(?:ok count=(\\d{1,6})|failed class=(${FAILURE_CLASSES.join('|')})|not_checked reason=secret_missing)$`,
)

function lineOf(provider: string, result: CheckResult): string {
  switch (result.outcome) {
    case 'ok':
      return `provider=${provider} outcome=ok count=${Math.min(result.count, MAX_COUNT)}`
    case 'failed':
      return `provider=${provider} outcome=failed class=${result.failure}`
    case 'not_checked':
      return `provider=${provider} outcome=not_checked reason=secret_missing`
  }
}

/** The line to print. Throws, without repeating the value, on anything outside `RESULT_LINE`. */
export function formatResult(provider: string, result: CheckResult): string {
  const line = lineOf(provider, result)
  if (!RESULT_LINE.test(line)) throw new RangeError('result line outside the canary vocabulary')
  return line
}

/**
 * A step label from a remote catalog is printed only in this shape: a `::` would start a workflow
 * command, and a `://` would print a URL.
 */
const STEP_LABEL = /^(?:[A-Za-z0-9._/-]|:(?!:|\/\/))+$/
const MAX_STEP_LABEL = 80
const STEP_LINE = new RegExp(
  `^provider=[a-z0-9-]{1,40} step=\\S{1,80} status=\\d{1,3} class=(?:${FAILURE_CLASSES.join('|')})$`,
)
const NOTE_LINE = /^provider=[a-z0-9-]{1,40} note=no_model_matched_schema answered=\d{1,6}$/

/**
 * The extra log lines of a check, one per failed step: the step, its last HTTP status (0: no HTTP
 * answer) and its failure class. Nothing else: a step outside `STEP_LABEL` is printed as `invalid`.
 * A pass adds the note line when no model matched the schema. A check without steps has none.
 */
export function stepLines(provider: string, result: CheckResult): string[] {
  const lines = (result.steps ?? []).map(({ step, status, failure }) => {
    const label = step.length <= MAX_STEP_LABEL && STEP_LABEL.test(step) ? step : 'invalid'
    const code = Number.isInteger(status) && status >= 0 && status <= 999 ? status : 0
    const line = `provider=${provider} step=${label} status=${code} class=${failure}`
    if (!STEP_LINE.test(line)) throw new RangeError('step line outside the canary vocabulary')
    return line
  })
  if (result.outsideSchema !== undefined) {
    const answered = Math.min(result.outsideSchema, MAX_COUNT)
    const note = `provider=${provider} note=no_model_matched_schema answered=${answered}`
    if (!NOTE_LINE.test(note)) throw new RangeError('note line outside the canary vocabulary')
    lines.push(note)
  }
  return lines
}

/** Reads one result line back. Anything that is not exactly a line for `provider` is `no_result`. */
export function parseResult(provider: string, text: string | null): CheckResult {
  if (text === null) return failed('no_result')
  const m = RESULT_LINE.exec(text.trim())
  if (m === null || m[1] !== provider) return failed('no_result')
  if (m[2] !== undefined) return ok(Number(m[2]))
  if (m[3] !== undefined) return failed(m[3] as FailureClass)
  return NOT_CHECKED
}

export interface Verdict {
  readonly lines: readonly string[]
  readonly ok: number
  readonly failed: number
  readonly notChecked: number
  /** True only when every expected provider was checked and is ok, and there is at least one. */
  readonly passed: boolean
}

/**
 * The job's verdict over every expected provider. A provider with no readable result counts as
 * failed (`no_result`). A missing secret is shown as NOT CHECKED: not a failure of the provider, but
 * it fails the verdict, as does zero providers checked.
 */
export function verdictOf(results: ReadonlyArray<readonly [string, CheckResult]>): Verdict {
  let okCount = 0
  let failedCount = 0
  let notChecked = 0
  const lines: string[] = []
  for (const [provider, result] of results) {
    if (result.outcome === 'ok') {
      okCount += 1
      lines.push(`OK           ${provider} (items: ${Math.min(result.count, MAX_COUNT)})`)
    } else if (result.outcome === 'failed') {
      failedCount += 1
      lines.push(`FAILED       ${provider}: ${result.failure}`)
    } else {
      notChecked += 1
      lines.push(`NOT CHECKED  ${provider}: secret missing (not a pass)`)
    }
  }
  const passed = failedCount === 0 && notChecked === 0 && okCount > 0
  lines.push(
    `checked=${okCount + failedCount} ok=${okCount} failed=${failedCount} not_checked=${notChecked} verdict=${passed ? 'pass' : 'fail'}`,
  )
  if (okCount + failedCount === 0) lines.push('FAILED       no provider was checked')
  return { lines, ok: okCount, failed: failedCount, notChecked, passed }
}
