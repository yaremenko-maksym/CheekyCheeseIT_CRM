import { describe, expect, it } from 'vitest'
import {
  FAILURE_CLASSES,
  NOT_CHECKED,
  failed,
  formatResult,
  ok,
  parseResult,
  verdictOf,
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

  it('every failure class is printable and parses back', () => {
    for (const cls of FAILURE_CLASSES) {
      expect(parseResult('x', formatResult('x', failed(cls)))).toEqual(failed(cls))
    }
  })
})

describe('verdictOf', () => {
  it('passes when every checked provider is ok, with missing secrets shown but not counted', () => {
    const v = verdictOf([
      ['reed', ok(2)],
      ['jooble', NOT_CHECKED],
    ])
    expect(v.passed).toBe(true)
    expect(v.lines).toContain('NOT CHECKED  jooble: secret missing (not a pass)')
    expect(v.lines).toContain('checked=1 ok=1 failed=0 not_checked=1 verdict=pass')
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
