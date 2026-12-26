import { describe, expect, it } from 'vitest'
import { acceptTosSchema, createTosVersionSchema } from './tos'

// task-i18n-stage4-task5: no test existed for createTosVersionSchema before
// this task. Reuses `zod.DOCUMENT_BODY_REQUIRED` — same code as
// contracts.ts's two bodyMarkdown fields and employee-contracts.ts's (same
// "must not be empty" rule, previously three near-identical Russian literals
// differing only in "контракта"/"ToS").
describe('createTosVersionSchema.bodyMarkdown', () => {
  it('accepts a non-empty body', () => {
    expect(() => createTosVersionSchema.parse({ bodyMarkdown: '# Terms of Service' })).not.toThrow()
  })

  it('rejects an empty body, with the DOCUMENT_BODY_REQUIRED code', () => {
    const result = createTosVersionSchema.safeParse({ bodyMarkdown: '' })
    expect(result.success).toBe(false)
    expect(result.success ? undefined : result.error.issues[0]?.message).toBe(
      'zod.DOCUMENT_BODY_REQUIRED',
    )
  })
})

describe('acceptTosSchema', () => {
  const body = {
    userId: '7d9f3c1e-5b2a-4c8d-9e6f-0a1b2c3d4e5f',
    tosVersionId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  }

  it('keeps the account the wizard was opened for and the version it showed', () => {
    expect(acceptTosSchema.parse(body)).toEqual(body)
  })

  it.each(['userId', 'tosVersionId'])(
    'refuses a body with no %s, or one that is not a uuid',
    (key) => {
      expect(acceptTosSchema.safeParse({ ...body, [key]: undefined }).success).toBe(false)
      expect(acceptTosSchema.safeParse({ ...body, [key]: null }).success).toBe(false)
      expect(acceptTosSchema.safeParse({ ...body, [key]: '1' }).success).toBe(false)
    },
  )
})
