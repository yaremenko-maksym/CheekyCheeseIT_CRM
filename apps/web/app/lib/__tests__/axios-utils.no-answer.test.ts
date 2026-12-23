import { describe, expect, it } from 'vitest'
import { hasNoAnswer } from '../axios-utils'

describe('hasNoAnswer', () => {
  it.each([
    [undefined, true],
    [500, true],
    [504, true],
    [499, false],
    [409, false],
  ])('status %s: %s', (status, unknown) => {
    expect(hasNoAnswer(status === undefined ? new Error('') : { response: { status } })).toBe(
      unknown,
    )
  })
})
