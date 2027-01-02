import { describe, expect, it } from 'vitest'
import type { EffectiveTeam, ProjectDetailDto } from '@crm/shared'
import { projectTeam } from '../project-team'
import { detail, member } from './project-fixture'

const hr = (name: string): EffectiveTeam['hrs'][number] => ({
  id: `tm-${name}`,
  userId: `user-${name}`,
  displayName: name,
  email: 'hr@x.io',
  avatarUrl: null,
  avatarDocumentId: null,
  role: 'HR',
})

function withTeam(team: Partial<EffectiveTeam>, over: Partial<ProjectDetailDto> = {}) {
  const base = detail(over)
  return { ...base, effectiveTeam: { ...base.effectiveTeam!, ...team } }
}

const FULL = withTeam(
  { hrs: [hr('Hanna'), hr('Halyna')] },
  {
    dropId: 'drop-1',
    dropName: 'Denys',
    members: [
      member('June'),
      member('Hanna', { role: 'HR' }),
      member('Gone', { leftAt: '2026-02-01T00:00:00.000Z' }),
      member('Past HR', { role: 'HR', leftAt: '2026-02-01T00:00:00.000Z' }),
    ],
  },
)
const names = (project: ProjectDetailDto, role: Parameters<typeof projectTeam>[1]) =>
  projectTeam(project, role).current.map((p) => `${p.role} ${p.displayName}`)

describe('projectTeam', () => {
  it('is senior, drop, HR of the project, HR of the team, juniors; one row a person', () => {
    expect(names(FULL, 'ADMIN')).toEqual([
      'SENIOR Anna Kit',
      'DROP Denys',
      'HR Hanna',
      'HR Halyna',
      'JUNIOR June',
    ])
    const keys = (project: ProjectDetailDto) =>
      projectTeam(project, 'ADMIN').current.map((p) => p.key)
    expect(new Set(keys(FULL)).size).toBe(5)
    expect(keys(FULL)).toEqual(
      expect.arrayContaining([
        `senior-${FULL.effectiveTeam!.senior!.id}`,
        `drop-${FULL.effectiveTeam!.drop!.id}`,
        'team-hr-tm-Halyna',
      ]),
    )
    expect(keys({ ...FULL, effectiveTeam: undefined })).toContain('senior')
  })

  it('only the members of this project can be taken off it', () => {
    const members = projectTeam(FULL, 'ADMIN').current.map((p) => p.member?.id)
    expect(members).toEqual([undefined, undefined, 'member-Hanna', undefined, 'member-June'])
  })

  it.each([
    ['ADMIN', true, true],
    ['HR', true, true],
    ['MANAGER', true, true],
    ['DROP', true, true],
    ['SENIOR', false, false],
    ['JUNIOR', false, true],
  ] as const)('%s: drop %s, juniors %s', (role, drop, junior) => {
    const team = projectTeam(FULL, role)
    expect(team.current.some((p) => p.role === 'DROP')).toBe(drop)
    expect(team.current.some((p) => p.role === 'JUNIOR')).toBe(junior)
    expect(team.hasJunior).toBe(junior)
    expect(team.left.map((m) => m.displayName)).toEqual(junior ? ['Gone', 'Past HR'] : ['Past HR'])
  })

  it('says when an HR comes from the team only', () => {
    expect(projectTeam(FULL, 'ADMIN').hasTeamHr).toBe(true)
    const own = withTeam({ hrs: [hr('Hanna')] }, { members: [member('Hanna', { role: 'HR' })] })
    expect(projectTeam(own, 'ADMIN').hasTeamHr).toBe(false)
  })

  it('gives no profile for an admin who leads, when the API says so', () => {
    const senior = FULL.effectiveTeam.senior!
    expect(projectTeam(FULL, 'HR').current[0]).toMatchObject({ userId: 'senior-anna' })
    const hidden = withTeam({ senior: { ...senior, profileNavigable: false } })
    expect(projectTeam(hidden, 'HR').current[0]).toMatchObject({
      userId: undefined,
      displayName: 'Anna Kit',
    })
  })

  it('gives the profile of the senior when the API says nothing about it', () => {
    const { profileNavigable: _flag, ...senior } = FULL.effectiveTeam.senior!
    const project = withTeam({ senior: senior as typeof FULL.effectiveTeam.senior })
    expect(projectTeam(project, 'HR').current[0]!.userId).toBe('senior-anna')
  })

  it('an answer without the worked out team still names the senior and the members', () => {
    const { effectiveTeam: _team, ...old } = detail({ members: [member('June')] })
    expect(names(old, 'ADMIN')).toEqual(['SENIOR Anna Kit', 'JUNIOR June'])
    expect(projectTeam(old, 'ADMIN').current[0]).toMatchObject({ userId: 'senior-anna' })
    // Masked id: the name is shown, the profile is not offered.
    expect(projectTeam({ ...old, seniorId: null }, 'HR').current[0]!.userId).toBeUndefined()
    const nobody = projectTeam({ ...old, seniorId: null, seniorName: null }, 'ADMIN')
    expect(nobody.hasSenior).toBe(false)
    expect(nobody.current.map((p) => p.role)).toEqual(['JUNIOR'])
  })
})
