import { describe, expect, it } from 'vitest'
import { managerSharePercentBodySchema, managerSharePercentResponseSchema } from './manager-share'

describe('managerSharePercentBodySchema', () => {
  it.each([0, 1, 40, 100, null])('accepts %s', (value) => {
    expect(managerSharePercentBodySchema.parse({ managerSharePercent: value })).toEqual({
      managerSharePercent: value,
    })
  })

  it.each([-1, 101, 12.5, '20', undefined])('rejects %s', (value) => {
    expect(managerSharePercentBodySchema.safeParse({ managerSharePercent: value }).success).toBe(
      false,
    )
  })

  it('rejects an unknown key instead of stripping it', () => {
    expect(
      managerSharePercentBodySchema.safeParse({ managerSharePercent: 10, managerId: 'x' }).success,
    ).toBe(false)
  })
})

describe('managerSharePercentResponseSchema', () => {
  const id = 'b0000000-0000-4000-8000-000000000001'

  it('parses the id and the stored value', () => {
    expect(managerSharePercentResponseSchema.parse({ id, managerSharePercent: null })).toEqual({
      id,
      managerSharePercent: null,
    })
  })

  it.each([
    [{ id: 'not-a-uuid', managerSharePercent: 10 }],
    [{ id, managerSharePercent: 101 }],
    [{ id, managerSharePercent: -1 }],
    [{ id, managerSharePercent: 1.5 }],
  ])('rejects %j', (value) => {
    expect(managerSharePercentResponseSchema.safeParse(value).success).toBe(false)
  })
})
