import { describe, expect, it } from 'vitest'
import {
  addTeamMemberSchema,
  createTeamSchema,
  teamHrOptionSchema,
  teamRejoinOptionSchema,
  teamMemberSchema,
  teamSchema,
  updateTeamSchema,
} from './teams'

const uuid = '123e4567-e89b-12d3-a456-426614174000'
const datetime = '2026-01-01T00:00:00.000Z'

describe('createTeamSchema', () => {
  const validCreate = {
    name: 'My Team',
    seniorId: uuid,
    hrIds: [uuid],
    accountantId: null,
  }

  it('accepts a valid payload', () => {
    expect(() => createTeamSchema.parse(validCreate)).not.toThrow()
  })

  it('accepts multiple hrIds', () => {
    const second = '223e4567-e89b-12d3-a456-426614174000'
    expect(() => createTeamSchema.parse({ ...validCreate, hrIds: [uuid, second] })).not.toThrow()
  })

  it('accepts a valid accountantId UUID', () => {
    expect(() => createTeamSchema.parse({ ...validCreate, accountantId: uuid })).not.toThrow()
  })

  it('rejects empty name', () => {
    expect(() => createTeamSchema.parse({ ...validCreate, name: '' })).toThrow()
  })

  it('rejects name > 255 chars', () => {
    expect(() => createTeamSchema.parse({ ...validCreate, name: 'a'.repeat(256) })).toThrow()
  })

  it('rejects missing seniorId', () => {
    const { seniorId: _, ...without } = validCreate
    expect(() => createTeamSchema.parse(without)).toThrow()
  })

  it('rejects empty hrIds array', () => {
    expect(() => createTeamSchema.parse({ ...validCreate, hrIds: [] })).toThrow()
  })

  it('rejects non-UUID seniorId', () => {
    expect(() => createTeamSchema.parse({ ...validCreate, seniorId: 'not-a-uuid' })).toThrow()
  })
})

// Owner decision 2026-12-18: the team's Telegram fields are gone. An old web bundle still sends them,
// so a write body strips them, whatever the value, and is never refused for them.
describe('removed team telegram fields', () => {
  const values = ['@valid_channel', 'https://t.me/team_chat', 'bad channel', '', null, 42]

  it.each(values)('updateTeamSchema strips telegram / telegramChannel %j', (value) => {
    expect(
      updateTeamSchema.parse({ name: 'Test', telegram: value, telegramChannel: value }),
    ).toEqual({ name: 'Test' })
  })

  it.each(values)('createTeamSchema strips telegramChannel %j', (value) => {
    const body = { name: 'Test', seniorId: uuid, hrIds: [uuid], accountantId: null }
    expect(createTeamSchema.parse({ ...body, telegramChannel: value })).toEqual(body)
  })

  it('teamSchema does not carry them', () => {
    expect(Object.keys(teamSchema.shape)).not.toContain('telegram')
    expect(Object.keys(teamSchema.shape)).not.toContain('telegramChannel')
  })
})

describe('updateTeamSchema', () => {
  it('accepts a valid name', () => {
    expect(() => updateTeamSchema.parse({ name: 'Updated' })).not.toThrow()
  })

  it('rejects empty string', () => {
    expect(() => updateTeamSchema.parse({ name: '' })).toThrow()
  })
})

describe('addTeamMemberSchema', () => {
  it('accepts a valid UUID', () => {
    expect(() => addTeamMemberSchema.parse({ userId: uuid })).not.toThrow()
  })

  it('rejects non-UUID string', () => {
    expect(() => addTeamMemberSchema.parse({ userId: 'not-a-uuid' })).toThrow()
  })
})

describe('teamMemberSchema', () => {
  const valid = {
    id: uuid,
    userId: uuid,
    displayName: 'Alice',
    email: 'alice@example.com',
    avatarUrl: null,
    avatarDocumentId: null,
    role: 'SENIOR' as const,
    techStack: null,
    joinedAt: datetime,
  }

  it('accepts valid member', () => {
    expect(() => teamMemberSchema.parse(valid)).not.toThrow()
  })

  it('rejects invalid role', () => {
    expect(() => teamMemberSchema.parse({ ...valid, role: 'GHOST' })).toThrow()
  })

  it('a member without technicalRoles parses to no roles', () => {
    expect(teamMemberSchema.parse(valid).technicalRoles).toEqual([])
  })

  it('keeps the technicalRoles it is given', () => {
    expect(
      teamMemberSchema.parse({ ...valid, technicalRoles: ['QA_ENGINEER'] }).technicalRoles,
    ).toEqual(['QA_ENGINEER'])
  })
})

describe('teamSchema', () => {
  const valid = {
    id: uuid,
    name: 'Alpha',
    createdAt: datetime,
    updatedAt: datetime,
    archivedAt: null,
    members: [],
  }

  it('accepts team with no members', () => {
    expect(() => teamSchema.parse(valid)).not.toThrow()
  })

  it('rejects missing id', () => {
    const { id: _, ...without } = valid
    expect(() => teamSchema.parse(without)).toThrow()
  })
})

describe('teamHrOptionSchema', () => {
  const row = { id: '11111111-1111-4111-8111-111111111111', displayName: 'Olena HR' }

  it('accepts an id and a name', () => {
    expect(teamHrOptionSchema.parse(row)).toEqual(row)
  })

  it.each(['id', 'displayName'] as const)('rejects a row without %s', (field) => {
    const { [field]: _, ...without } = row
    expect(teamHrOptionSchema.safeParse(without).success).toBe(false)
  })

  it.each([{ email: 'hr@example.com' }, { role: 'HR' }])('rejects one more field: %o', (extra) => {
    expect(teamHrOptionSchema.safeParse({ ...row, ...extra }).success).toBe(false)
  })
})

describe('teamRejoinOptionSchema', () => {
  const row = { id: '22222222-2222-4222-8222-222222222222', name: 'Team Beta' }

  it('accepts an id and a name', () => {
    expect(teamRejoinOptionSchema.parse(row)).toEqual(row)
  })

  it.each(['id', 'name'] as const)('rejects a row without %s', (field) => {
    const { [field]: _, ...without } = row
    expect(teamRejoinOptionSchema.safeParse(without).success).toBe(false)
  })

  it('rejects one more field', () => {
    expect(teamRejoinOptionSchema.safeParse({ ...row, dropId: row.id }).success).toBe(false)
  })
})
