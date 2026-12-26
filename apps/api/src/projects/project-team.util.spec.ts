/**
 * Unit tests — `buildEffectiveTeam` (leaf P-L3 of the projects.service decomposition).
 *
 * Pure util: project + viewer role + loaded team rows -> effective team with per-viewer
 * masking. Expected values are hand-written literals.
 */
import { describe, expect, it } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { ProjectWithRelations } from './project-map.util'
import { buildEffectiveTeam, type EffectiveTeamRow } from './project-team.util'

type Role = SessionUser['role']
const D = new Date('2026-01-02T03:04:05.000Z')

function project(over: Record<string, unknown> = {}): ProjectWithRelations {
  return {
    senior: {
      id: 'sen1',
      role: 'SENIOR',
      displayName: 'Sen',
      email: 'sen@x.test',
      avatarUrl: 'sen.png',
      avatarDocumentId: 'sen-doc',
    },
    drop: {
      id: 'drop1',
      displayName: 'Drp',
      email: 'drop@x.test',
      avatarUrl: 'drop.png',
      avatarDocumentId: 'drop-doc',
      dropSharePercent: 7,
    },
    members: [],
    ...over,
  } as unknown as ProjectWithRelations
}

function junior(id: string, over: Record<string, unknown> = {}) {
  return {
    id: `pm-${id}`,
    userId: `u-${id}`,
    joinedAt: D,
    leftAt: null,
    user: {
      role: 'JUNIOR',
      displayName: `Jun ${id}`,
      email: `${id}@x.test`,
      avatarUrl: 'j.png',
      avatarDocumentId: 'j-doc',
    },
    ...over,
  }
}

function row(id: string, role: string, over: Partial<EffectiveTeamRow> = {}): EffectiveTeamRow {
  return {
    id: `tm-${id}`,
    userId: `u-${id}`,
    displayName: `N ${id}`,
    email: `${id}@x.test`,
    avatarUrl: 'a.png',
    avatarDocumentId: 'a-doc',
    role,
    ...over,
  }
}

const as = (role: Role, id = 'viewer') => ({ id, role })

describe('buildEffectiveTeam — senior', () => {
  it('maps senior with literal SENIOR role and navigable profile', () => {
    const t = buildEffectiveTeam(project(), as('HR'), [])
    expect(t.senior).toEqual({
      id: 'sen1',
      displayName: 'Sen',
      email: 'sen@x.test',
      avatarUrl: 'sen.png',
      avatarDocumentId: 'sen-doc',
      role: 'SENIOR',
      profileNavigable: true,
    })
  })

  it('null senior -> null', () => {
    expect(buildEffectiveTeam(project({ senior: null }), as('ADMIN'), []).senior).toBeNull()
  })

  it('nullish avatar fields become null', () => {
    const p = project({
      senior: { id: 's', role: 'SENIOR', displayName: 'S', email: 'e' },
    })
    const t = buildEffectiveTeam(p, as('ADMIN'), [])
    expect(t.senior?.avatarUrl).toBeNull()
    expect(t.senior?.avatarDocumentId).toBeNull()
  })

  const adminSenior = () =>
    project({
      senior: {
        id: 'adm',
        role: 'ADMIN',
        displayName: 'Adm',
        email: 'adm@x.test',
        avatarUrl: null,
        avatarDocumentId: null,
      },
    })

  it.each<[Role, string, boolean]>([
    ['ADMIN', 'adm@x.test', true],
    ['SENIOR', '', false],
    ['HR', '', false],
    ['DROP', '', false],
  ])('ADMIN-senior seen by %s -> email %j, navigable %s', (role, email, nav) => {
    const t = buildEffectiveTeam(adminSenior(), as(role), [])
    expect(t.senior?.email).toBe(email)
    expect(t.senior?.profileNavigable).toBe(nav)
  })

  it('non-admin senior is never masked, even for SENIOR/HR viewers', () => {
    const t = buildEffectiveTeam(project(), as('SENIOR'), [])
    expect(t.senior?.email).toBe('sen@x.test')
    expect(t.senior?.profileNavigable).toBe(true)
  })
})

describe("buildEffectiveTeam — a DROP gets nobody else's e-mail (backlog 163)", () => {
  it('blanks senior, HR and junior e-mails and keeps the names and its own e-mail', () => {
    const t = buildEffectiveTeam(project({ members: [junior('1')] }), as('DROP', 'drop1'), [
      row('h1', 'HR'),
    ])
    expect([t.senior?.email, t.hrs[0]?.email, t.juniors[0]?.email]).toEqual(['', '', ''])
    expect(t.senior?.displayName).toBe('Sen')
    expect(t.senior?.profileNavigable).toBe(true)
    expect(t.hrs[0]?.displayName).toBe('N h1')
    expect(t.drop?.email).toBe('drop@x.test')
  })

  it.each<[Role, string]>([
    ['DROP', ''],
    ['HR', 'drop@x.test'],
    ['ADMIN', 'drop@x.test'],
  ])("%s viewer who is not the project's DROP reads drop.email=%j", (role, email) => {
    expect(buildEffectiveTeam(project(), as(role), []).drop?.email).toBe(email)
  })
})

describe('buildEffectiveTeam — hrs', () => {
  it('splits team rows by role, ignoring other roles', () => {
    const rows = [
      row('h1', 'HR'),
      row('s1', 'SENIOR'),
      row('h2', 'HR', { avatarUrl: null, avatarDocumentId: null }),
    ]
    const t = buildEffectiveTeam(project(), as('ADMIN'), rows)
    expect(t.hrs).toEqual([
      {
        id: 'tm-h1',
        userId: 'u-h1',
        displayName: 'N h1',
        email: 'h1@x.test',
        avatarUrl: 'a.png',
        avatarDocumentId: 'a-doc',
        role: 'HR',
      },
      {
        id: 'tm-h2',
        userId: 'u-h2',
        displayName: 'N h2',
        email: 'h2@x.test',
        avatarUrl: null,
        avatarDocumentId: null,
        role: 'HR',
      },
    ])
    expect(t).not.toHaveProperty('accountants')
  })

  it('no rows -> empty arrays', () => {
    const t = buildEffectiveTeam(project(), as('ADMIN'), [])
    expect(t.hrs).toEqual([])
    expect(t).not.toHaveProperty('accountants')
  })
})

describe('buildEffectiveTeam — juniors (RBAC #1)', () => {
  it('SENIOR viewer gets no juniors', () => {
    const p = project({ members: [junior('1')] })
    expect(buildEffectiveTeam(p, as('SENIOR'), []).juniors).toEqual([])
  })

  it.each<[Role, string]>([
    ['ADMIN', '1@x.test'],
    ['HR', '1@x.test'],
    ['DROP', ''],
  ])('%s viewer sees active juniors, e-mail %j', (role, email) => {
    const p = project({ members: [junior('1')] })
    expect(buildEffectiveTeam(p, as(role), []).juniors).toEqual([
      {
        id: 'pm-1',
        userId: 'u-1',
        displayName: 'Jun 1',
        email,
        avatarUrl: 'j.png',
        avatarDocumentId: 'j-doc',
        role: 'JUNIOR',
        joinedAt: '2026-01-02T03:04:05.000Z',
        leftAt: null,
      },
    ])
  })

  it('excludes left members and non-JUNIOR members', () => {
    const p = project({
      members: [
        junior('left', { leftAt: D }),
        { ...junior('sen'), user: { role: 'SENIOR', displayName: 'x', email: 'y' } },
        { ...junior('nouser'), user: null },
        junior('ok'),
      ],
    })
    const t = buildEffectiveTeam(p, as('ADMIN'), [])
    expect(t.juniors.map((j) => j.id)).toEqual(['pm-ok'])
  })

  it('nullish junior avatar fields become null, a missing email an empty string', () => {
    const j = junior('1', {
      user: { role: 'JUNIOR', displayName: 'J' },
    })
    const t = buildEffectiveTeam(project({ members: [j] }), as('ADMIN'), [])
    expect(t.juniors[0]!.email).toBe('')
    expect(t.juniors[0]!.avatarUrl).toBeNull()
    expect(t.juniors[0]!.avatarDocumentId).toBeNull()
  })
})

describe('buildEffectiveTeam — drop (RBAC #2)', () => {
  it('SENIOR viewer gets null drop', () => {
    expect(buildEffectiveTeam(project(), as('SENIOR'), []).drop).toBeNull()
  })

  it.each<Role>(['ADMIN', 'HR', 'DROP'])('%s viewer sees the drop', (role) => {
    expect(buildEffectiveTeam(project(), as(role, 'drop1'), []).drop).toEqual({
      id: 'drop1',
      displayName: 'Drp',
      email: 'drop@x.test',
      avatarUrl: 'drop.png',
      avatarDocumentId: 'drop-doc',
      role: 'DROP',
      dropSharePercent: 7,
    })
  })

  it('missing drop -> null; nullish share defaults to 5 and nullish avatars to null', () => {
    expect(buildEffectiveTeam(project({ drop: null }), as('ADMIN'), []).drop).toBeNull()
    expect(buildEffectiveTeam(project({ drop: undefined }), as('ADMIN'), []).drop).toBeNull()
    const p = project({ drop: { id: 'd', displayName: 'D', email: 'e' } })
    const d = buildEffectiveTeam(p, as('ADMIN'), []).drop
    expect(d?.dropSharePercent).toBe(5)
    expect(d?.avatarUrl).toBeNull()
    expect(d?.avatarDocumentId).toBeNull()
  })
})
