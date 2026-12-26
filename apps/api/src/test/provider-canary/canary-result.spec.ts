import { describe, expect, it } from 'vitest'
import {
  FAILURE_CLASSES,
  NOT_CHECKED,
  failed,
  formatResult,
  ok,
  parseResult,
  stepLines,
  verdictOf,
  type CheckResult,
} from './canary-result'

describe('result line', () => {
  it('round-trips each of the three outcomes', () => {
    for (const result of [ok(3), failed('rejected'), NOT_CHECKED]) {
      expect(parseResult('reed', formatResult('reed', result))).toEqual(result)
    }
  })

  it('prints the three outcomes apart', () => {
    expect(formatResult('reed', ok(3))).toBe('provider=reed outcome=ok count=3')
    expect(formatResult('reed', failed('rate_limited'))).toBe(
      'provider=reed outcome=failed class=rate_limited',
    )
    expect(formatResult('reed', NOT_CHECKED)).toBe(
      'provider=reed outcome=not_checked reason=secret_missing',
    )
  })

  it('ok with no items is empty, never ok', () => {
    expect(ok(0)).toEqual(failed('empty'))
    expect(ok(Number.NaN)).toEqual(failed('empty'))
  })

  it('a missing, garbled or foreign result file is no_result', () => {
    expect(parseResult('reed', null)).toEqual(failed('no_result'))
    expect(parseResult('reed', 'provider=jooble outcome=ok count=1')).toEqual(failed('no_result'))
    expect(parseResult('reed', 'provider=reed outcome=ok count=1 extra')).toEqual(
      failed('no_result'),
    )
    expect(parseResult('reed', 'provider=reed outcome=failed class=made_up')).toEqual(
      failed('no_result'),
    )
  })

  it('refuses a provider id outside the vocabulary', () => {
    expect(() => formatResult('Reed key=abc', ok(1))).toThrow(RangeError)
  })

  it('refuses a line outside the vocabulary, and the error does not repeat the value', () => {
    const leaked = { outcome: 'failed', failure: 'key=abc' } as unknown as CheckResult
    expect(() => formatResult('reed', leaked)).toThrow(
      new RangeError('result line outside the canary vocabulary'),
    )
    expect(() => formatResult('reed', { outcome: 'ok', count: Number.NaN })).toThrow(RangeError)
  })

  it('every failure class is printable and parses back', () => {
    for (const cls of FAILURE_CLASSES) {
      expect(parseResult('x', formatResult('x', failed(cls)))).toEqual(failed(cls))
    }
  })
})

describe('verdictOf', () => {
  it('passes when every provider was checked and is ok', () => {
    const v = verdictOf([
      ['reed', ok(2)],
      ['jooble', ok(1)],
    ])
    expect(v.passed).toBe(true)
    expect(v.lines).toContain('checked=2 ok=2 failed=0 not_checked=0 verdict=pass')
  })

  it('a missing secret fails the verdict, and is not counted as a failure of the provider', () => {
    const v = verdictOf([
      ['reed', ok(2)],
      ['jooble', NOT_CHECKED],
    ])
    expect(v.passed).toBe(false)
    expect(v.failed).toBe(0)
    expect(v.lines).toContain('NOT CHECKED  jooble: secret missing (not a pass)')
    expect(v.lines).toContain('checked=1 ok=1 failed=0 not_checked=1 verdict=fail')
  })

  it('fails when any provider failed, and still lists every provider', () => {
    const v = verdictOf([
      ['reed', failed('rejected')],
      ['jooble', ok(1)],
      ['adzuna', NOT_CHECKED],
    ])
    expect(v.passed).toBe(false)
    expect(v.lines.slice(0, 3)).toEqual([
      'FAILED       reed: rejected',
      'OK           jooble (items: 1)',
      'NOT CHECKED  adzuna: secret missing (not a pass)',
    ])
  })

  it('zero providers checked is a failure', () => {
    const v = verdictOf([
      ['reed', NOT_CHECKED],
      ['jooble', NOT_CHECKED],
    ])
    expect(v.passed).toBe(false)
    expect(v.lines).toContain('FAILED       no provider was checked')
    expect(verdictOf([]).passed).toBe(false)
  })
})

describe('stepLines', () => {
  it('a failed step prints its step, status and class', () => {
    const result = failed('rate_limited', [
      { step: 'vendor/a:free', status: 429, failure: 'rate_limited' },
      { step: 'vendor/b:free', status: 0, failure: 'provider_error' },
    ])
    expect(stepLines('openrouter', result)).toEqual([
      'provider=openrouter step=vendor/a:free status=429 class=rate_limited',
      'provider=openrouter step=vendor/b:free status=0 class=provider_error',
    ])
  })

  it('a class outside the vocabulary is refused, and the error does not repeat it', () => {
    const bad = failed('empty', [{ step: 'a', status: 1, failure: 'secret-value' as never }])
    expect(() => stepLines('p', bad)).toThrow(
      new RangeError('step line outside the canary vocabulary'),
    )
  })

  it('an ok prints the failed steps before it, and the note only when no model matched the schema', () => {
    const steps = [{ step: 'a/b:free', status: 429, failure: 'rate_limited' as const }]
    expect(stepLines('p', ok(1, { steps }))).toEqual([
      'provider=p step=a/b:free status=429 class=rate_limited',
    ])
    expect(stepLines('p', ok(3, { steps, outsideSchema: 3 }))).toEqual([
      'provider=p step=a/b:free status=429 class=rate_limited',
      'provider=p note=no_model_matched_schema answered=3',
    ])
  })

  it('the note count is capped like the result line', () => {
    expect(stepLines('p', ok(1_000_000, { outsideSchema: 1_000_000 }))).toEqual([
      'provider=p note=no_model_matched_schema answered=999999',
    ])
  })

  it('a provider id outside the vocabulary is refused, on the step line and on the note line', () => {
    const steps = [{ step: 'a', status: 1, failure: 'empty' as const }]
    expect(() => stepLines('Bad Id', failed('empty', steps))).toThrow(
      new RangeError('step line outside the canary vocabulary'),
    )
    expect(() => stepLines('Bad Id', ok(1, { outsideSchema: 1 }))).toThrow(
      new RangeError('note line outside the canary vocabulary'),
    )
  })

  it('an ok without steps and a not-checked provider print nothing', () => {
    expect(stepLines('p', ok(1))).toEqual([])
    expect(stepLines('p', NOT_CHECKED)).toEqual([])
  })
})
