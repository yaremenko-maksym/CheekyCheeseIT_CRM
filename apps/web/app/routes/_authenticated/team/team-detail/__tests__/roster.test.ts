/** Who can be removed, added or made the senior, and whose projects a team shows. */
import { describe, expect, it, vi } from 'vitest'
import type { ProjectDto, Role, TeamDto } from '@crm/shared'
import {
  activeMember,
  addMemberCandidates,
  canRemoveMember,
  isProfileClosed,
  teamActiveProjects,
  vacantSeniors,
} from '../roster'

const member = (userId: string, role: Role, leftAt: string | null = null) =>
  ({ id: `m-${userId}`, userId, role, displayName: userId, leftAt }) as TeamDto['members'][number]
const team = (members: TeamDto['members'], more: Partial<TeamDto> = {}) =>
  ({ id: 't', type: 'SENIOR', archivedAt: null, members, ...more }) as TeamDto
const LEFT = '2026-01-01T00:00:00.000Z'

describe('activeMember', () => {
  it('skips whoever has left', () => {
    const found = activeMember(
      team([member('old', 'SENIOR', LEFT), member('new', 'SENIOR')]),
      'SENIOR',
    )
    expect(found?.userId).toBe('new')
    expect(activeMember(team([member('old', 'SENIOR', LEFT)]), 'SENIOR')).toBeNull()
    expect(activeMember(team([member('hr', 'HR')]), 'SENIOR')).toBeNull()
  })
})

describe('canRemoveMember', () => {
  const two = [
    member('s', 'SENIOR'),
    member('j', 'JUNIOR'),
    member('d', 'DROP'),
    member('h1', 'HR'),
    member('h2', 'HR'),
  ]
  it.each<[Role, string, string, boolean]>([
    ['ADMIN', 'admin', 's', false],
    ['ADMIN', 'admin', 'j', false],
    ['ADMIN', 'admin', 'd', true],
    ['ADMIN', 'admin', 'h1', true],
    ['HR', 'h1', 'h1', true],
    ['HR', 'h1', 'h2', false],
    ['HR', 'h1', 'd', false],
    ['SENIOR', 's', 's', false],
  ])('%s %s and the row of %s: %s', (role, id, target, answer) => {
    const row = two.find((m) => m.userId === target)!
    expect(canRemoveMember(row, two, { role, id })).toBe(answer)
  })

  it('the last HR stays, for ADMIN and for themselves', () => {
    const one = [member('h1', 'HR'), member('d', 'DROP')]
    expect(canRemoveMember(one[0]!, one, { role: 'ADMIN', id: 'admin' })).toBe(false)
    expect(canRemoveMember(one[0]!, one, { role: 'HR', id: 'h1' })).toBe(false)
    expect(canRemoveMember(one[1]!, one, { role: 'ADMIN', id: 'admin' })).toBe(true)
  })

  it('a viewer who is not known yet removes nobody', () => {
    expect(canRemoveMember(two[2]!, two, { role: undefined, id: undefined })).toBe(false)
  })
})

describe('isProfileClosed', () => {
  it.each<[Role | undefined, string, Role, boolean]>([
    ['ADMIN', 'v', 'MANAGER', false],
    ['HR', 'v', 'MANAGER', true],
    ['MANAGER', 'v', 'MANAGER', true],
    ['MANAGER', 'm', 'MANAGER', false],
    ['HR', 'v', 'JUNIOR', false],
    ['MANAGER', 'v', 'HR', false],
    ['SENIOR', 'v', 'HR', true],
    ['DROP', 'v', 'SENIOR', true],
  ])('%s %s and a %s: %s', (role, id, of, closed) => {
    expect(isProfileClosed(member('m', of), { role, id })).toBe(closed)
  })
})

describe('teamActiveProjects', () => {
  const project = (id: string, more: Partial<ProjectDto>) =>
    ({ id, archivedAt: null, seniorId: null, dropId: null, ...more }) as ProjectDto
  const all = [
    project('by-senior', { seniorId: 's' }),
    project('by-drop', { dropId: 'd', seniorId: 'x' }),
    project('archived', { seniorId: 's', dropId: 'd', archivedAt: LEFT }),
    project('nobody', {}),
    project('by-hr', { seniorId: 'h' }),
  ]
  const ids = (t: TeamDto) => teamActiveProjects(t, all).map((p) => p.id)

  it('a senior team: the projects of its senior', () => {
    expect(ids(team([member('s', 'SENIOR'), member('d', 'DROP'), member('h', 'HR')]))).toEqual([
      'by-senior',
    ])
    expect(ids(team([]))).toEqual([])
  })

  it('a drop team: the projects of its drop, whoever the senior is', () => {
    const drop = { type: 'DROP' as const }
    expect(ids(team([member('s', 'SENIOR'), member('d', 'DROP')], drop))).toEqual(['by-drop'])
    expect(ids(team([member('s', 'SENIOR')], drop))).toEqual([])
    expect(ids(team([member('d', 'DROP', LEFT)], drop))).toEqual([])
  })
})

const user = (id: string, role: string, displayName = id) => ({
  id,
  role,
  displayName,
  email: `${id}@example.com`,
  avatarUrl: null,
  avatarDocumentId: null,
})

describe('addMemberCandidates', () => {
  const projects = [
    {
      archivedAt: null,
      members: [
        { userId: 'busy', leftAt: null },
        { userId: 'left', leftAt: LEFT },
        // On a project too, but only a junior is held by one.
        { userId: 'hr', leftAt: null },
      ],
    },
    { archivedAt: LEFT, members: [{ userId: 'free', leftAt: null }] },
    { archivedAt: null },
  ] as unknown as ProjectDto[]
  const list = (t: TeamDto, role: Role = 'ADMIN') =>
    addMemberCandidates(
      [
        user('busy', 'JUNIOR', 'Аліна'),
        user('hr', 'HR', 'Яна'),
        user('free', 'JUNIOR', 'Борис'),
        user('left', 'JUNIOR', 'Віра'),
        user('senior', 'SENIOR', 'Ганна'),
        user('drop', 'DROP', 'Дана'),
        user('boss', 'ADMIN'),
        user('manager', 'MANAGER', 'Зоя'),
        user('in', 'HR', 'Євген'),
      ],
      t,
      projects,
      role,
      'uk',
    ).map((u) => [u.id, u.disabledReason?.message ?? null])

  it('those who can be added come first, each group by name; the others say why not', () => {
    expect(list(team([member('in', 'HR'), member('s', 'SENIOR')]))).toEqual([
      ['free', null],
      ['left', null],
      ['drop', null],
      ['manager', null],
      ['hr', null],
      ['busy', 'Уже має активний проєкт'],
      ['senior', 'У команді вже є сеньйор'],
      ['in', 'Уже в команді'],
    ])
  })

  it('the projects are gone through once, however many people are offered', () => {
    const members = vi.fn(() => [{ userId: 'busy', leftAt: null }])
    const project = Object.defineProperty({ archivedAt: null }, 'members', { get: members })
    const people = ['busy', 'a', 'b', 'c'].map((id) => user(id, 'JUNIOR', id))
    const offered = addMemberCandidates(people, team([]), [project as ProjectDto], 'ADMIN', 'uk')
    expect(offered.map((u) => u.id)).toEqual(['a', 'b', 'c', 'busy'])
    expect(members).toHaveBeenCalledTimes(1)
  })

  it('a team without a senior takes one', () => {
    expect(list(team([]))).toContainEqual(['senior', null])
    expect(list(team([member('in', 'HR')]))).toContainEqual(['senior', null])
  })

  it('a senior and a drop are added by ADMIN alone, and an HR is told so', () => {
    expect(list(team([]), 'HR')).toContainEqual(['senior', 'Додає лише адміністратор'])
    expect(list(team([]), 'HR')).toContainEqual(['drop', 'Додає лише адміністратор'])
    expect(list(team([]))).toContainEqual(['drop', null])
    expect(list(team([]), 'HR')).toContainEqual(['free', null])
    // The nearer reason first: ADMIN could not add them either.
    expect(list(team([member('s', 'SENIOR')]), 'HR')).toContainEqual([
      'senior',
      'У команді вже є сеньйор',
    ])
  })

  it('a MANAGER is offered to ADMIN alone', () => {
    expect(list(team([]), 'HR').map(([id]) => id)).not.toContain('manager')
  })
})

describe('vacantSeniors', () => {
  it('those in no active team, by name', () => {
    const teams = [
      team([member('taken', 'SENIOR'), member('left', 'SENIOR', LEFT), member('hr', 'HR')]),
      team([member('archived', 'SENIOR')], { archivedAt: LEFT }),
    ]
    const users = [
      user('taken', 'SENIOR'),
      user('left', 'SENIOR', 'Яна'),
      user('archived', 'SENIOR', 'Борис'),
      user('hr', 'HR'),
      user('junior', 'JUNIOR'),
    ]
    expect(vacantSeniors(users, teams, 'uk').map((u) => u.id)).toEqual(['archived', 'left'])
  })
})
