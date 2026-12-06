/** Review round 1 on PR #1559 (CR-M-4): every `hrIds` list a request can send is capped at 50. */
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { createTeamSchema } from './teams'
import {
  MAX_HR_IDS,
  adminUpdateUserSchema,
  createDropSchema,
  createUserSchema,
  rejoinTeamSchema,
} from './users'

const ids = (n: number) =>
  Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)

const hrIdsIssue = (schema: z.ZodType, n: number) =>
  schema.safeParse({ hrIds: ids(n) }).error?.issues.find((i) => i.path.join('.') === 'hrIds')?.code

describe('hrIds cap', () => {
  it('is 50', () => {
    expect(MAX_HR_IDS).toBe(50)
  })

  for (const [name, schema] of [
    ['createTeamSchema', createTeamSchema],
    ['createUserSchema', createUserSchema],
    ['createDropSchema', createDropSchema],
    ['rejoinTeamSchema', rejoinTeamSchema],
    ['adminUpdateUserSchema', adminUpdateUserSchema],
  ] as const) {
    it(`${name}: 50 ids pass the field, 51 are too_big`, () => {
      expect(hrIdsIssue(schema, 50)).toBeUndefined()
      expect(hrIdsIssue(schema, 51)).toBe('too_big')
    })
  }
})
