import { describe, expect, it } from 'vitest'

import { cashPartiesResponseSchema, cashPartySchema } from './cash-parties'

const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'

describe('cashPartySchema', () => {
  it('parses a valid party to exactly { id, displayName }', () => {
    expect(cashPartySchema.parse({ id: U1, displayName: 'Admin One' })).toEqual({
      id: U1,
      displayName: 'Admin One',
    })
  })

  it('refuses a non-uuid id', () => {
    expect(cashPartySchema.safeParse({ id: 'not-a-uuid', displayName: 'Admin One' }).success).toBe(
      false,
    )
  })

  it('refuses a missing displayName', () => {
    expect(cashPartySchema.safeParse({ id: U1 }).success).toBe(false)
  })

  it('strips an extra key, so no other personal data passes through', () => {
    const parsed = cashPartySchema.parse({ id: U1, displayName: 'Admin One', email: 'a@b.c' })
    expect(parsed).toStrictEqual({ id: U1, displayName: 'Admin One' })
    expect(Object.keys(parsed)).toEqual(['id', 'displayName'])
  })
})

describe('cashPartiesResponseSchema', () => {
  it('parses an array of parties', () => {
    const parties = [
      { id: U1, displayName: 'Admin One' },
      { id: U2, displayName: 'Admin Two' },
    ]
    expect(cashPartiesResponseSchema.parse(parties)).toEqual(parties)
    expect(cashPartiesResponseSchema.parse([])).toEqual([])
  })

  it('refuses a non-array and an array with an invalid party', () => {
    expect(cashPartiesResponseSchema.safeParse({ id: U1, displayName: 'Admin One' }).success).toBe(
      false,
    )
    expect(cashPartiesResponseSchema.safeParse([{ id: U1 }]).success).toBe(false)
  })
})
