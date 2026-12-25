/**
 * Audit hardening §K: the response schemas of the user and team write endpoints.
 * The API answers exactly these keys (proved over HTTP by
 * `apps/api/src/users/user-write-responses.realdb.integration.spec.ts`); these cases pin the
 * schemas themselves.
 */
import { describe, expect, it } from 'vitest'
import { teamSchema, teamWriteResponseSchema } from './teams'
import { createDropResponseSchema, userProfileSchema } from './users'

const UUID = '123e4567-e89b-12d3-a456-426614174001'
const issuePaths = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  (r.error?.issues ?? []).map((i) => i.path.join('.'))

describe('createDropResponseSchema (POST /users/drops)', () => {
  it('is the profile user plus the new team id', () => {
    expect(Object.keys(createDropResponseSchema.shape).sort()).toEqual(['teamId', 'user'])
    expect(createDropResponseSchema.shape.user).toBe(userProfileSchema)
  })

  it('needs teamId as a uuid; a nested team object does not stand in for it', () => {
    expect(createDropResponseSchema.shape.teamId.safeParse(UUID).success).toBe(true)
    expect(createDropResponseSchema.shape.teamId.safeParse('team-9').success).toBe(false)
    const nested = createDropResponseSchema.safeParse({ user: {}, team: { id: UUID } })
    expect(issuePaths(nested)).toContain('teamId')
  })
})

describe('teamWriteResponseSchema (PATCH /teams/:id, POST /teams/:id/rotate-senior)', () => {
  const row = {
    id: UUID,
    name: 'Team',
    type: 'SENIOR',
    managerId: null,
    notes: null,
    seniorSharePercentOverride: null,
    archivedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  }

  it('is the team without members, plus managerId', () => {
    const expected = [
      ...Object.keys(teamSchema.shape).filter((k) => k !== 'members'),
      'managerId',
    ].sort()
    expect(Object.keys(teamWriteResponseSchema.shape).sort()).toEqual(expected)
    expect('members' in teamWriteResponseSchema.shape).toBe(false)
  })

  it('parses a team row with or without a manager', () => {
    expect(teamWriteResponseSchema.parse(row)).toEqual(row)
    expect(teamWriteResponseSchema.parse({ ...row, managerId: UUID }).managerId).toBe(UUID)
  })

  it('refuses a row without managerId and a managerId that is not a uuid', () => {
    const { managerId: _omit, ...withoutManager } = row
    expect(issuePaths(teamWriteResponseSchema.safeParse(withoutManager))).toEqual(['managerId'])
    expect(issuePaths(teamWriteResponseSchema.safeParse({ ...row, managerId: 'x' }))).toEqual([
      'managerId',
    ])
  })
})
