import { describe, expect, it } from 'vitest'
import { hasNoAnswer } from '../axios-utils'

const answered = (status: number) =>
  Object.assign(new Error('failed'), { isAxiosError: true, response: { status } })

describe('hasNoAnswer', () => {
  it.each([500, 502])('a %d may have come after the write', (status) => {
    expect(hasNoAnswer(answered(status))).toBe(true)
  })

  it.each([400, 409, 499])('a %d is an answer: nothing was written', (status) => {
    expect(hasNoAnswer(answered(status))).toBe(false)
  })

  it('a lost connection has no answer', () => {
    expect(hasNoAnswer(Object.assign(new Error('down'), { isAxiosError: true }))).toBe(true)
  })
})
