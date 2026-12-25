import { describe, expect, it } from 'vitest'
import { errorName } from './error-name'

describe('errorName', () => {
  it('names an error by its class, never by its text', () => {
    expect(errorName(new TypeError('text that may quote a row'))).toBe('TypeError')
  })

  it.each([undefined, null, 'text', { name: 'Forged' }])('calls %j unknown', (thrown) => {
    expect(errorName(thrown)).toBe('unknown')
  })
})
