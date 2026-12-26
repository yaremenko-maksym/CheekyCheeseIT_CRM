import { HttpException, HttpStatus } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { apiError } from './api-error'
import { errorName } from './error-name'

describe('errorName', () => {
  it('names an error by its class, never by its text', () => {
    expect(errorName(new TypeError('text that may quote a row'))).toBe('TypeError')
  })

  it('adds the code of an API error, never its params', () => {
    const err = apiError(
      'FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE',
      HttpStatus.BAD_REQUEST,
      { settledCurrency: 'USD', currency: 'USDT' },
    )
    expect(errorName(err)).toBe('HttpException FINANCE_DERIVATIVE_ROW_CURRENCY_PAIR_UNRESOLVABLE')
  })

  it.each(['plain text', { code: 'text that may quote a row' }, {}])(
    'adds nothing from an HttpException without a known code: %j',
    (response) => {
      expect(errorName(new HttpException(response, 400))).toBe('HttpException')
    },
  )

  it('adds the SQLSTATE of a wrapped Postgres error, never its detail', () => {
    const cause = Object.assign(new Error('duplicate key'), {
      code: '23505',
      severity: 'ERROR',
      detail: 'Key (email)=(a@b.c) already exists.',
    })
    expect(errorName(new Error('Failed query: insert', { cause }))).toBe('Error 23505')
  })

  it.each([undefined, null, 'text', { name: 'Forged' }])('calls %j unknown', (thrown) => {
    expect(errorName(thrown)).toBe('unknown')
  })
})
