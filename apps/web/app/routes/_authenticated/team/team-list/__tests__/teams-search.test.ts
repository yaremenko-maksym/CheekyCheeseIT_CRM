import { describe, expect, it } from 'vitest'
import type { TeamDto } from '@crm/shared'
import {
  countActiveProjects,
  deriveTeams,
  parseTeamsSearch,
  patchTeamsSearch,
  teamColumns,
  teamLead,
  teamProjects,
  teamsStatuses,
  teamsStatusFor,
} from '../teams-search'

const member = (role: string, userId: string) => ({ id: `m-${userId}`, role, userId })
const team = (
  id: string,
  name: string,
  members: ReturnType<typeof member>[] = [],
  type = 'SENIOR',
) => ({ id, name, type, members }) as unknown as TeamDto

describe('the address of the team list', () => {
  it.each([
    [{}, {}],
    [{ status: 'active', sort: 'name', q: '' }, {}],
    [
      { status: 'all', sort: 'members', q: 'аль ' },
      { status: 'all', sort: 'members', q: 'аль ' },
    ],
    [
      { status: 'archived', sort: 'projects' },
      { status: 'archived', sort: 'projects' },
    ],
    // One bad value never takes the others with it.
    [{ status: 'nope', sort: 'nope', q: 'x' }, { q: 'x' }],
    [{ q: 'x'.repeat(200) }, { q: 'x'.repeat(200) }],
    [{ q: 'x'.repeat(201), sort: 'members' }, { sort: 'members' }],
    // The router reads digits as a number.
    [{ q: 42 }, { q: '42' }],
    // The link of the previous screen.
    [{ archived: true }, { status: 'archived' }],
    [{ archived: 'true' }, { status: 'archived' }],
    [{ archived: false }, {}],
    [{ archived: {}, q: 'x' }, { q: 'x' }],
    [{ archived: true, status: 'all' }, { status: 'all' }],
    [{ archived: true, status: 'active' }, {}],
  ])('%j is read as %j', (raw, parsed) => {
    // Strict: a key without a value is still a key.
    expect(parseTeamsSearch(raw)).toStrictEqual(parsed)
  })

  it('a change keeps the rest, and a default or nothing removes the parameter', () => {
    const now = { status: 'all', sort: 'members', q: 'x' } as const
    expect(patchTeamsSearch(now, { q: undefined })).toEqual({ status: 'all', sort: 'members' })
    expect(patchTeamsSearch(now, { status: 'active' })).toEqual({ sort: 'members', q: 'x' })
    expect(patchTeamsSearch(now, { sort: 'name' })).toEqual({ status: 'all', q: 'x' })
  })
})

describe('the status tabs by role', () => {
  it.each([
    ['ADMIN', ['active', 'all', 'archived']],
    ['MANAGER', ['active', 'archived']],
    ['HR', []],
    ['SENIOR', []],
    ['DROP', []],
    [undefined, []],
  ] as const)('%s has %j', (role, statuses) => {
    expect(teamsStatuses(role)).toEqual(statuses)
  })

  it('a status the viewer has no tab for is read as active', () => {
    expect(teamsStatusFor({ status: 'all' }, 'ADMIN')).toBe('all')
    expect(teamsStatusFor({ status: 'all' }, 'MANAGER')).toBe('active')
    expect(teamsStatusFor({ status: 'archived' }, 'MANAGER')).toBe('archived')
    expect(teamsStatusFor({ status: 'archived' }, 'HR')).toBe('active')
    expect(teamsStatusFor({}, 'ADMIN')).toBe('active')
  })
})

describe('what a row says', () => {
  it('a drop team is led by its drop, another one by its senior', () => {
    const both = [member('HR', 'h'), member('SENIOR', 's'), member('DROP', 'd')]
    expect(teamLead(team('1', 'A', both))?.userId).toBe('s')
    expect(teamLead(team('1', 'A', both, 'DROP'))?.userId).toBe('d')
    expect(teamLead(team('1', 'A'))).toBeUndefined()
  })

  it('counts the active projects of the senior', () => {
    const counts = countActiveProjects([
      { archivedAt: null, seniorId: 's' },
      { archivedAt: null, seniorId: 's' },
      { archivedAt: '2026-01-01', seniorId: 's' },
      { archivedAt: null, seniorId: null },
      { archivedAt: null },
    ])
    expect([...counts]).toEqual([['s', 2]])
    expect(teamProjects(team('1', 'A', [member('HR', 'h'), member('SENIOR', 's')]), counts)).toBe(2)
    expect(teamProjects(team('1', 'A', [member('SENIOR', 'x')]), counts)).toBe(0)
    expect(teamProjects(team('1', 'A'), counts)).toBe(0)
  })
})

describe('search and sort', () => {
  const teams = [
    team('3', 'Їжак', [member('SENIOR', 'a')]),
    team('2', 'Альфа', [member('SENIOR', 'b'), member('HR', 'h')]),
    team('1', 'Яблуко', [member('SENIOR', 'c'), member('HR', 'h')]),
    team('0', 'Альфа', [member('SENIOR', 'b')]),
  ]
  const ids = (search: Parameters<typeof deriveTeams>[1], counts = new Map<string, number>()) =>
    deriveTeams(teams, search, counts, 'uk').map(({ id }) => id)

  it('goes by name as the reader sorts letters, then by id', () => {
    expect(ids({})).toEqual(['0', '2', '3', '1'])
  })
  it('the most members first, equal ones by name', () => {
    expect(ids({ sort: 'members' })).toEqual(['2', '1', '0', '3'])
  })
  it('the most projects first, equal ones by name', () => {
    const counts = new Map([
      ['c', 3],
      ['a', 1],
    ])
    expect(ids({ sort: 'projects' }, counts)).toEqual(['1', '3', '0', '2'])
  })
  it('finds a part of the name in any case, spaces around it aside', () => {
    expect(ids({ q: ' АЛЬ ' })).toEqual(['0', '2'])
    expect(ids({ q: 'zzz' })).toEqual([])
  })
  it('leaves the loaded list as it is', () => {
    ids({ sort: 'members' })
    expect(teams.map(({ id }) => id)).toEqual(['3', '2', '1', '0'])
  })
})

describe('the desktop columns', () => {
  it.each([
    [null, ['lead', 'hr', 'members', 'projects', 'status']],
    [1024, ['lead', 'hr', 'members', 'projects', 'status']],
    [1023, ['lead', 'hr', 'members', 'status']],
    [912, ['lead', 'hr', 'members', 'status']],
    [911, ['lead', 'members', 'status']],
    // 1024 px with a sidebar and two classic scrollbars.
    [696, ['lead', 'members', 'status']],
    [695, ['lead', 'status']],
    [300, ['lead', 'status']],
  ])('at %s px: %j', (width, columns) => {
    expect(teamColumns(width)).toEqual(columns)
  })
})
