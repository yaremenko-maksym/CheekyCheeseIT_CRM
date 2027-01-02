import { ROLES } from '@crm/shared'
import type { Role, SessionUser } from '@crm/shared'
import { describe, expect, it } from 'vitest'
import { indexTeamProjects, mapTeam, teamMemberNameFor } from './team-mapping.util'
import type { ProjectWithMembers, TeamWithMembers } from './team-mapping.util'

const D = new Date('2026-01-02T03:04:05.000Z')
const D2 = new Date('2026-02-03T04:05:06.000Z')

function user(id: string, role: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    role,
    displayName: `name-${id}`,
    email: `${id}@x.test`,
    avatarUrl: `av-${id}`,
    avatarDocumentId: `doc-${id}`,
    techStack: ['ts'],
    // A SENIOR's technical roles; '{}' for every other role (users.technical_roles).
    technicalRoles: role === 'SENIOR' ? ['BACKEND_ENGINEER'] : [],
    phone: `+1${id}`,
    telegram: `@${id}`,
    ...extra,
  }
}

function member(id: string, u: ReturnType<typeof user> | null, leftAt: Date | null = null) {
  return { id: `tm-${id}`, userId: id, joinedAt: D, leftAt, user: u }
}

function team(type: 'SENIOR' | 'DROP', members: unknown[], extra: Record<string, unknown> = {}) {
  return {
    id: 't1',
    name: 'Team',
    type,
    // Stored columns (owner decision 2026-12-18: kept, never returned).
    telegram: 'https://t.me/stored',
    telegramChannel: '@stored',
    notes: null,
    seniorSharePercentOverride: null,
    archivedAt: null,
    createdAt: D,
    updatedAt: D2,
    members,
    ...extra,
  } as unknown as TeamWithMembers
}

function project(seniorId: string, members: unknown[]) {
  return { id: 'p1', seniorId, members } as unknown as ProjectWithMembers
}

function pm(id: string, u: ReturnType<typeof user> | null, leftAt: Date | null = null) {
  return { id: `pm-${id}`, userId: id, joinedAt: D2, leftAt, user: u }
}

const viewer = (id: string, role: string) => ({ id, role }) as unknown as SessionUser

describe('mapTeam: the fields of the edit form', () => {
  const members = [
    member('h', user('h', 'HR')),
    member('left', user('left', 'HR'), D2),
    member('s', user('s', 'SENIOR')),
    member('d', user('d', 'DROP')),
    member('m', user('m', 'MANAGER')),
  ]
  const values = { notes: 'n', seniorSharePercentOverride: 40 }
  // `Record<Role, …>`: a new role fails typecheck until its row is written.
  const GETS: Record<Role, [string, boolean][]> = {
    ADMIN: [['a', true]],
    HR: [
      ['h', true],
      ['left', false],
      ['other', false],
    ],
    SENIOR: [['s', false]],
    DROP: [['d', false]],
    JUNIOR: [['j', false]],
    MANAGER: [['m', false]],
  }
  const cases = Object.entries(GETS).flatMap(([role, viewers]) =>
    viewers.map(([id, gets]) => [role, id, gets] as const),
  )

  describe.each(['SENIOR', 'DROP'] as const)('%s team', (type) => {
    it.each(cases)('%s %s: present is %s', (role, id, gets) => {
      const out = mapTeam(team(type, members, values), [], viewer(id, role))
      const sent = Object.fromEntries(Object.entries(out).filter(([key]) => key in values))
      expect(sent).toEqual(gets ? values : {})
    })
  })
})

describe('mapTeam — senior-team envelope', () => {
  it('copies scalar fields, nulls optional ones and stringifies archivedAt', () => {
    const t = team('SENIOR', [], {
      notes: 'n',
      seniorSharePercentOverride: '40',
      archivedAt: D2,
    })
    expect(mapTeam(t, [], viewer('a', 'ADMIN'))).toEqual({
      id: 't1',
      name: 'Team',
      type: 'SENIOR',
      notes: 'n',
      seniorSharePercentOverride: '40',
      archivedAt: '2026-02-03T04:05:06.000Z',
      createdAt: D,
      updatedAt: D2,
      members: [],
    })
    const bare = mapTeam(team('SENIOR', []), [], viewer('a', 'ADMIN'))
    expect(bare.notes).toBeNull()
    expect(bare.seniorSharePercentOverride).toBeNull()
    expect(bare.archivedAt).toBeNull()
  })

  it('lists active non-ADMIN/non-JUNIOR members, drops left/ADMIN/JUNIOR/dangling rows', () => {
    const t = team('SENIOR', [
      member('s', user('s', 'SENIOR')),
      member('h', user('h', 'HR'), null),
      member('gone', user('gone', 'HR'), D2),
      member('adm', user('adm', 'ADMIN')),
      member('jun', user('jun', 'JUNIOR')),
      member('dangling', null),
    ])
    const out = mapTeam(t, [], viewer('a', 'ADMIN'))
    expect(out.members.map((m) => m.userId)).toEqual(['s', 'h'])
    expect(out.members[0]).toEqual({
      id: 'tm-s',
      userId: 's',
      displayName: 'name-s',
      email: 's@x.test',
      avatarUrl: 'av-s',
      avatarDocumentId: 'doc-s',
      techStack: ['ts'],
      technicalRoles: ['BACKEND_ENGINEER'],
      phone: '+1s',
      telegram: '@s',
      role: 'SENIOR',
      joinedAt: D,
      leftAt: null,
    })
  })

  it('nulls missing profile fields', () => {
    const t = team('SENIOR', [
      member(
        's',
        user('s', 'SENIOR', {
          avatarUrl: null,
          avatarDocumentId: null,
          techStack: null,
          phone: null,
          telegram: null,
        }),
      ),
    ])
    const m = mapTeam(t, [], viewer('a', 'ADMIN')).members[0]
    expect(m).toMatchObject({
      avatarUrl: null,
      avatarDocumentId: null,
      techStack: null,
      phone: null,
      telegram: null,
    })
  })

  it('appends active juniors of the CURRENT senior, deduplicated, with ISO joinedAt', () => {
    const j1 = user('j1', 'JUNIOR', { avatarUrl: null, techStack: null, phone: null })
    const t = team('SENIOR', [
      member('old', user('old', 'SENIOR'), D2),
      member('s', user('s', 'SENIOR')),
    ])
    const projects = [
      project('s', [pm('j1', j1), pm('j2', user('j2', 'JUNIOR'), D2), pm('x', user('x', 'HR'))]),
      project('s', [pm('j1', j1)]),
      project('other', [pm('j9', user('j9', 'JUNIOR'))]),
      project('old', [pm('j8', user('j8', 'JUNIOR'))]),
    ]
    const out = mapTeam(t, projects, viewer('a', 'ADMIN'))
    expect(out.members.map((m) => m.userId)).toEqual(['s', 'j1'])
    expect(out.members[1]).toEqual({
      id: 'pm-j1',
      userId: 'j1',
      displayName: 'name-j1',
      email: 'j1@x.test',
      avatarUrl: null,
      avatarDocumentId: 'doc-j1',
      techStack: null,
      technicalRoles: [],
      phone: null,
      telegram: '@j1',
      role: 'JUNIOR',
      joinedAt: '2026-02-03T04:05:06.000Z',
    })
  })

  it('ignores a team with no active senior when listing juniors', () => {
    const t = team('SENIOR', [member('old', user('old', 'SENIOR'), D2)])
    const out = mapTeam(t, [project('old', [pm('j', user('j', 'JUNIOR'))])], viewer('a', 'ADMIN'))
    expect(out.members).toEqual([])
  })

  it('JUNIOR viewer sees only themself among juniors and has SENIOR contacts masked', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR')), member('h', user('h', 'HR'))])
    const projects = [
      project('s', [pm('me', user('me', 'JUNIOR')), pm('other', user('other', 'JUNIOR'))]),
    ]
    const out = mapTeam(t, projects, viewer('me', 'JUNIOR'))
    expect(out.members.map((m) => m.userId)).toEqual(['s', 'h', 'me'])
    const [senior, hr, me] = out.members
    expect(senior).toMatchObject({
      email: null,
      phone: null,
      telegram: null,
      displayName: 'name-s',
    })
    expect(senior!.avatarUrl).toBe('av-s')
    expect(hr).toMatchObject({ email: 'h@x.test', phone: '+1h', telegram: '@h' })
    expect(me).toMatchObject({ email: 'me@x.test', phone: '+1me', telegram: '@me' })
  })

  it('SENIOR viewer sees no juniors and unmasked contacts', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR'))])
    const projects = [project('s', [pm('j', user('j', 'JUNIOR'))])]
    const out = mapTeam(t, projects, viewer('s', 'SENIOR'))
    expect(out.members.map((m) => m.userId)).toEqual(['s'])
    expect(out.members[0]!.email).toBe('s@x.test')
  })

  // A drop may sit on a regular team too (`findAll` lists every team he is an active member of).
  it('a DROP viewer of a senior team gets no junior row at all', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR')), member('d', user('d', 'DROP'))])
    const out = mapTeam(t, [project('s', [pm('j', user('j', 'JUNIOR'))])], viewer('d', 'DROP'))
    expect(out.members.map((m) => m.userId)).toEqual(['s', 'd'])
  })

  it('non-JUNIOR viewers never mask contacts (ADMIN, HR)', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR'))])
    for (const role of ['ADMIN', 'HR']) {
      expect(mapTeam(t, [], viewer('v', role)).members[0]!.email).toBe('s@x.test')
    }
  })

  it('serialises leftAt of an active-filter-passing row as null', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR'))])
    const row = mapTeam(t, [], viewer('a', 'ADMIN')).members[0] as { leftAt?: unknown }
    expect(row.leftAt).toBeNull()
  })
})

describe('mapTeam — senior-team edge cases', () => {
  it('picks the SENIOR even when other members (incl. a dangling-user row) precede it', () => {
    const t = team('SENIOR', [
      member('dangling', null),
      member('h', user('h', 'HR')),
      member('s', user('s', 'SENIOR')),
    ])
    const out = mapTeam(t, [project('s', [pm('j', user('j', 'JUNIOR'))])], viewer('a', 'ADMIN'))
    expect(out.members.map((m) => m.userId)).toEqual(['h', 's', 'j'])
  })

  it('skips a project member whose user relation is dangling', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR'))])
    const out = mapTeam(
      t,
      [project('s', [pm('ghost', null), pm('j', user('j', 'JUNIOR'))])],
      viewer('a', 'ADMIN'),
    )
    expect(out.members.map((m) => m.userId)).toEqual(['s', 'j'])
  })

  it('passes populated junior profile fields through verbatim', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR'))])
    const out = mapTeam(t, [project('s', [pm('j', user('j', 'JUNIOR'))])], viewer('a', 'ADMIN'))
    expect(out.members[1]).toMatchObject({
      avatarUrl: 'av-j',
      avatarDocumentId: 'doc-j',
      techStack: ['ts'],
      phone: '+1j',
      telegram: '@j',
    })
  })

  it('masks a DROP member (not only SENIOR) from a JUNIOR viewer', () => {
    const t = team('SENIOR', [member('d', user('d', 'DROP')), member('s', user('s', 'SENIOR'))])
    const [d] = mapTeam(t, [], viewer('me', 'JUNIOR')).members
    expect(d).toMatchObject({ userId: 'd', email: null, phone: null, telegram: null })
  })

  // Round-3 invariant: the roster allow-list and the JUNIOR mask set are kept by hand. Every role
  // a JUNIOR sees on a roster must be masked, except HR (the only unmasked contact for a JUNIOR).
  // Iterates ROLES, so a role added to the roster (or to the enum) without masking fails here.
  it.each(['SENIOR', 'DROP'] as const)(
    'every roster role a JUNIOR sees on a %s team is masked, except HR',
    (type) => {
      const t = team(
        type,
        ROLES.map((r) => member(`m-${r}`, user(`m-${r}`, r))),
      )
      const listed = mapTeam(t, [], viewer('me', 'JUNIOR')).members.filter((m) =>
        m.userId.startsWith('m-'),
      )
      expect(listed.map((m) => m.userId).sort()).toEqual([
        'm-DROP',
        'm-HR',
        'm-MANAGER',
        'm-SENIOR',
      ])
      const contacts = Object.fromEntries(
        listed.map((m) => [m.userId, [m.email, m.phone, m.telegram]]),
      )
      expect(contacts).toEqual({
        'm-DROP': [null, null, null],
        'm-HR': ['m-HR@x.test', '+1m-HR', '@m-HR'],
        'm-MANAGER': [null, null, null],
        'm-SENIOR': [null, null, null],
      })
    },
  )
})

describe('mapTeam — DROP branch', () => {
  const dropTeam = () =>
    team(
      'DROP',
      [
        member('d', user('d', 'DROP')),
        member('s', user('s', 'SENIOR')),
        member('h', user('h', 'HR')),
        member('adm', user('adm', 'ADMIN')),
        member('jun', user('jun', 'JUNIOR')),
        member('gone', user('gone', 'HR'), D2),
        member('dangling', null),
      ],
      { archivedAt: D2, seniorSharePercentOverride: '30' },
    )

  it('returns envelope + active non-ADMIN/non-JUNIOR members and ignores allProjects', () => {
    const out = mapTeam(
      dropTeam(),
      [project('s', [pm('j', user('j', 'JUNIOR'))])],
      viewer('a', 'ADMIN'),
    )
    expect(out).toMatchObject({
      id: 't1',
      name: 'Team',
      type: 'DROP',
      notes: null,
      seniorSharePercentOverride: '30',
      archivedAt: '2026-02-03T04:05:06.000Z',
      createdAt: D,
      updatedAt: D2,
    })
    expect(out.members.map((m) => m.userId)).toEqual(['d', 's', 'h'])
    // The drop team's SENIOR carries its technical roles too.
    expect(out.members[1]?.technicalRoles).toEqual(['BACKEND_ENGINEER'])
    expect(out.members[0]).toEqual({
      id: 'tm-d',
      userId: 'd',
      displayName: 'name-d',
      email: 'd@x.test',
      avatarUrl: 'av-d',
      avatarDocumentId: 'doc-d',
      techStack: ['ts'],
      technicalRoles: [],
      phone: '+1d',
      telegram: '@d',
      role: 'DROP',
      joinedAt: D,
      leftAt: null,
    })
  })

  it('passes populated notes through, the stored telegram columns never', () => {
    const out = mapTeam(team('DROP', [], { notes: 'n' }), [], viewer('a', 'ADMIN'))
    expect(out.notes).toBe('n')
    expect(out).not.toHaveProperty('telegram')
    expect(out).not.toHaveProperty('telegramChannel')
  })

  it('nulls missing optional scalars', () => {
    const out = mapTeam(team('DROP', []), [], viewer('a', 'ADMIN'))
    expect(out.notes).toBeNull()
    expect(out.seniorSharePercentOverride).toBeNull()
    expect(out.archivedAt).toBeNull()
  })

  it('nulls missing profile fields on members', () => {
    const t = team('DROP', [
      member(
        'd',
        user('d', 'DROP', {
          avatarUrl: null,
          avatarDocumentId: null,
          techStack: null,
          phone: null,
          telegram: null,
        }),
      ),
    ])
    expect(mapTeam(t, [], viewer('a', 'ADMIN')).members[0]).toMatchObject({
      avatarUrl: null,
      avatarDocumentId: null,
      techStack: null,
      phone: null,
      telegram: null,
    })
  })

  it('JUNIOR viewer: DROP and SENIOR contacts masked, HR not', () => {
    const out = mapTeam(dropTeam(), [], viewer('me', 'JUNIOR'))
    const byId = Object.fromEntries(out.members.map((m) => [m.userId, m]))
    for (const id of ['d', 's']) {
      expect(byId[id]).toMatchObject({ email: null, phone: null, telegram: null })
      expect(byId[id]!.displayName).toBe(`name-${id}`)
    }
    for (const id of ['h']) {
      expect(byId[id]).toMatchObject({ email: `${id}@x.test`, phone: `+1${id}` })
    }
  })

  // Owner decision 2026-12-18: a SENIOR sees the DROP of his team, like everyone but a JUNIOR.
  it.each(['DROP', 'SENIOR'] as const)(
    '%s team: every viewer but a JUNIOR gets the whole DROP row',
    (type) => {
      const t = team(type, [member('d', user('d', 'DROP')), member('s', user('s', 'SENIOR'))], {
        name: 'Team of name-d',
        notes: 'n',
      })
      for (const role of ['ADMIN', 'HR', 'MANAGER', 'DROP', 'SENIOR']) {
        const out = mapTeam(t, [], viewer('s', role))
        expect(out.name).toBe('Team of name-d')
        expect(out.members[0]).toEqual({
          id: 'tm-d',
          userId: 'd',
          displayName: 'name-d',
          email: 'd@x.test',
          avatarUrl: 'av-d',
          avatarDocumentId: 'doc-d',
          techStack: ['ts'],
          technicalRoles: [],
          phone: '+1d',
          telegram: '@d',
          role: 'DROP',
          joinedAt: D,
          leftAt: null,
        })
      }
    },
  )
})

describe('teamMemberNameFor — the teams who-sees-whom contour (backlog 177)', () => {
  const target = (role: string | null) => ({ userId: 't', role, displayName: 'Target' })
  const cases: Array<[string, string | null, string | null]> = [
    ['SENIOR', 'DROP', 'Target'],
    ['SENIOR', 'JUNIOR', null],
    ['SENIOR', null, null],
    ['SENIOR', 'HR', 'Target'],
    ['DROP', 'JUNIOR', null],
    ['DROP', 'SENIOR', 'Target'],
    ['JUNIOR', 'JUNIOR', null],
    ['JUNIOR', 'SENIOR', 'Target'],
    ['JUNIOR', 'DROP', 'Target'],
  ]
  it.each(cases)('%s viewer -> %s target: %s', (viewerRole, targetRole, expected) => {
    expect(teamMemberNameFor({ id: 'v', role: viewerRole }, target(targetRole))).toBe(expected)
  })

  it('ADMIN / HR / MANAGER see every name', () => {
    for (const v of ['ADMIN', 'HR', 'MANAGER']) {
      for (const t of ['SENIOR', 'JUNIOR', 'DROP', 'HR', 'MANAGER', null]) {
        expect(teamMemberNameFor({ id: 'v', role: v }, target(t))).toBe('Target')
      }
    }
  })

  it('never hides the viewer himself', () => {
    expect(teamMemberNameFor({ id: 't', role: 'JUNIOR' }, target('JUNIOR'))).toBe('Target')
    expect(teamMemberNameFor({ id: 't', role: 'SENIOR' }, target(null))).toBe('Target')
  })
})

describe('indexTeamProjects / findAll grouping (backlog 370)', () => {
  const multi = () => {
    const teams = [
      team('SENIOR', [member('s1', user('s1', 'SENIOR')), member('h', user('h', 'HR'))], {
        id: 'tA',
      }),
      team('SENIOR', [member('s2', user('s2', 'SENIOR'))], { id: 'tB' }),
      team('SENIOR', [], { id: 'tC' }),
      team('DROP', [member('d', user('d', 'DROP'))], { id: 'tD' }),
    ]
    const projects = [
      {
        ...project('s1', [pm('j1', user('j1', 'JUNIOR'))]),
        id: 'p1',
        managerId: 'm',
        archivedAt: null,
      },
      {
        ...project('s2', [pm('j2', user('j2', 'JUNIOR'))]),
        id: 'p2',
        managerId: 'm2',
        archivedAt: null,
      },
      {
        ...project('s1', [pm('j3', user('j3', 'JUNIOR')), pm('j1', user('j1', 'JUNIOR'))]),
        id: 'p3',
        managerId: 'm',
        archivedAt: null,
      },
      {
        ...project('s2', [pm('j4', user('j4', 'JUNIOR'))]),
        id: 'p4',
        managerId: 'm',
        archivedAt: null,
      },
    ] as unknown as ProjectWithMembers[]
    return { teams, projects }
  }

  it.each(['ADMIN', 'HR', 'MANAGER', 'SENIOR', 'JUNIOR'])(
    '%s viewer: one shared index maps every team exactly as the per-team scan',
    (role) => {
      const { teams, projects } = multi()
      const v = viewer(role === 'MANAGER' ? 'm' : role === 'JUNIOR' ? 'j1' : 'v', role)
      const index = indexTeamProjects(projects, v)
      for (const t of teams) {
        expect(mapTeam(t, projects, v, index)).toEqual(mapTeam(t, projects, v))
      }
    },
  )

  it('groups projects by senior and keeps a MANAGER set only for a MANAGER', () => {
    const { projects } = multi()
    const idx = indexTeamProjects(projects, viewer('m', 'MANAGER'))
    expect(idx.bySenior.get('s1')?.map((p) => p.id)).toEqual(['p1', 'p3'])
    expect(idx.bySenior.get('s2')?.map((p) => p.id)).toEqual(['p2', 'p4'])
    expect([...(idx.managerMemberIds ?? [])].sort()).toEqual(['j1', 'j3', 'j4'])
    expect(indexTeamProjects(projects, viewer('a', 'ADMIN')).managerMemberIds).toBeNull()
  })

  it('MANAGER viewer of a senior team sees only juniors of his own live projects', () => {
    const { teams, projects } = multi()
    const out = mapTeam(teams[1]!, projects, viewer('m', 'MANAGER'))
    expect(out.members.filter((x) => x.role === 'JUNIOR').map((x) => x.userId)).toEqual(['j4'])
  })
})

/**
 * Review SR-L-1: `technical_roles` is a SENIOR attribute, so the team mappers emit it only for a
 * SENIOR member — defence-in-depth against a stale list surviving a demotion, the same gate
 * `profile-view.util.ts` already applies.
 */
describe('mapTeam — technical roles are emitted for SENIOR members only', () => {
  const stale = { technicalRoles: ['BACKEND_ENGINEER'] }
  const rolesById = (members: { userId: string; technicalRoles: string[] }[]) =>
    new Map(members.map((m) => [m.userId, m.technicalRoles]))

  it('drops a non-SENIOR member’s stored roles on a senior team', () => {
    const t = team('SENIOR', [
      member('s', user('s', 'SENIOR')),
      member('h', user('h', 'HR', stale)),
    ])
    const roles = rolesById(mapTeam(t, [], viewer('a', 'ADMIN')).members)
    expect(roles.get('h')).toEqual([])
    expect(roles.get('s')).toEqual(['BACKEND_ENGINEER'])
  })

  it('drops a junior’s stored roles when the junior is appended from a project', () => {
    const t = team('SENIOR', [member('s', user('s', 'SENIOR'))])
    const projects = [project('s', [pm('j1', user('j1', 'JUNIOR', stale))])]
    const roles = rolesById(mapTeam(t, projects, viewer('a', 'ADMIN')).members)
    expect(roles.get('j1')).toEqual([])
  })

  it('drops a DROP member’s stored roles on a drop team', () => {
    const t = team('DROP', [
      member('d', user('d', 'DROP', stale)),
      member('s', user('s', 'SENIOR')),
    ])
    const roles = rolesById(mapTeam(t, [], viewer('a', 'ADMIN')).members)
    expect(roles.get('d')).toEqual([])
    expect(roles.get('s')).toEqual(['BACKEND_ENGINEER'])
  })
})

// manager-role plan PR 2 (review round 1, SPEC-H-2 / SR-L-2): the roster is an allow-list. Every
// role, on both team types, as a direct member row; `Record<Role, …>` makes a new role fail
// typecheck until its row is written. Juniors reach a senior team's roster through projects only.
const LISTED_AS_MEMBER_ROW: Record<Role, boolean> = {
  SENIOR: true,
  HR: true,
  DROP: true,
  ADMIN: false,
  JUNIOR: false,
  // Owner decision 2026-11-29 (review round 2, SPEC-H-5): ADMIN may add a MANAGER as a member.
  MANAGER: true,
}

describe('mapTeam — roster allow-list, every role', () => {
  for (const type of ['SENIOR', 'DROP'] as const) {
    it.each(Object.entries(LISTED_AS_MEMBER_ROW))(
      `${type} team: a %s member row is listed = %s`,
      (role, listed) => {
        const t = team(type, [member('x', user('x', role))])
        const ids = mapTeam(t, [], viewer('h', 'HR')).members.map((m) => m.userId)
        expect(ids.includes('x')).toBe(listed)
      },
    )

    it(`${type} team: a JUNIOR viewer gets a MANAGER member row without his contacts`, () => {
      const t = team(type, [member('x', user('x', 'MANAGER'))])
      const row = mapTeam(t, [], viewer('j', 'JUNIOR')).members.find((m) => m.userId === 'x')
      expect(row).toMatchObject({ email: null, phone: null, telegram: null })
      const hrRow = mapTeam(t, [], viewer('h', 'HR')).members.find((m) => m.userId === 'x')
      expect(hrRow?.email).toBe('x@x.test')
    })

    it(`${type} team: a role no branch names is not listed, nor are his contacts`, () => {
      const t = team(type, [member('x', user('x', 'ACCOUNTANT'))])
      const out = mapTeam(t, [], viewer('h', 'HR'))
      expect(out.members).toEqual([])
      expect(JSON.stringify(out)).not.toContain('x@x.test')
    })
  }
})
