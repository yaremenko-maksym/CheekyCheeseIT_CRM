import { describe, expect, it, vi } from 'vitest'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { buildProjectsService } from './__test-helpers__/build-projects-service'

/**
 * The project list (`ProjectsService.findAll`): what it asks the database and the approvals
 * service, and which projects each role is given.
 */

type Row = {
  id: string
  status: 'ACTIVE' | 'DRAFT' | 'REJECTED'
  seniorId: string
  dropId: string | null
  managerId: string | null
  archivedAt: Date | null
  members: ReturnType<typeof member>[]
}

const LEFT = new Date('2026-02-01')

function project(id: string, over: Partial<Row> = {}) {
  const seniorId = over.seniorId ?? 'senior-x'
  const dropId = over.dropId ?? null
  return {
    name: id,
    companyName: 'Acme',
    domain: 'Other',
    startDate: new Date('2026-01-01'),
    rate: 3000,
    currency: 'USDT',
    status: 'ACTIVE' as const,
    managerId: null,
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    senior: { id: seniorId, displayName: 'Senior', role: 'SENIOR', seniorSharePercent: 26 },
    drop: dropId ? { id: dropId, displayName: 'Drop', role: 'DROP', dropSharePercent: 5 } : null,
    members: [],
    legend: null,
    ...over,
    id,
    seniorId,
    dropId,
  }
}

const member = (userId: string, leftAt: Date | null = null) => ({
  userId,
  joinedAt: new Date('2026-01-01'),
  leftAt,
  user: { id: userId, displayName: userId },
})

const viewer = (role: string, id = 'me'): SessionUser =>
  ({ id, role, displayName: id, email: `${id}@test.spec` }) as unknown as SessionUser

const text = (where: SQL) => {
  const { sql, params } = new PgDialect().sqlToQuery(where)
  return { sql, params }
}

type Setup = {
  rows?: ReturnType<typeof project>[]
  invited?: string[]
  /** The viewer's active team row. */
  team?: { teamId: string; team: { type: string } | null }
  /** The rows of the "who is the drop of this team" query. */
  dropMembers?: { userId: string }[]
  hrScope?: { seniorIds: string[]; dropIds: string[] }
  teamOverrides?: unknown[]
}

function build(s: Setup = {}) {
  const findMany = vi.fn(async (_arg: Record<string, unknown>) => s.rows ?? [])
  const findTeam = vi.fn(async (_arg: { where: SQL; with: unknown }) => s.team)
  const findOverrides = vi.fn(async (_arg: { where: SQL }) => s.teamOverrides ?? [])
  const dropWhere = vi.fn(async (_where: SQL) => s.dropMembers ?? [])
  const innerJoin = vi.fn((_table: unknown, _on: SQL) => ({ where: dropWhere }))
  const select = vi.fn((_fields: Record<string, unknown>) => ({ from: () => ({ innerJoin }) }))
  const db = {
    db: {
      query: {
        projects: { findMany },
        teamMembers: { findFirst: findTeam, findMany: findOverrides },
      },
      select,
    },
  }
  const approvals = {
    listSubjectIdsForApprover: vi.fn(async () => new Set(s.invited ?? [])),
    getRejectionReasons: vi.fn(async (_type: string, ids: string[]) => {
      return new Map(ids.map((id) => [id, `no to ${id}`]))
    }),
    getPendingApproverIds: vi.fn(async (_type: string, ids: string[]) => {
      return new Map(ids.map((id) => [id, new Set(['senior-x'])]))
    }),
  }
  const access = { getHrScope: vi.fn(async () => s.hrScope ?? { seniorIds: [], dropIds: [] }) }
  const service = buildProjectsService(db as never, {
    approvals: approvals as never,
    access: access as never,
  })
  const ids = async (user: SessionUser, filter?: { archived?: boolean | 'all' }) =>
    (await service.findAll(user, filter)).map((p) => p.id)
  const queries = { findMany, findTeam, findOverrides, select, innerJoin, dropWhere }
  return { service, ids, ...queries, approvals, access }
}

describe('project list: the query', () => {
  const RELATIONS = {
    senior: true,
    drop: true,
    members: { with: { user: true } },
    legend: true,
  }

  it.each([
    ['no filter', undefined, '"projects"."archived_at" is null'],
    ['archived: false', { archived: false }, '"projects"."archived_at" is null'],
    ['archived: true', { archived: true }, '"projects"."archived_at" is not null'],
  ])('%s', async (_name, filter, sql) => {
    const h = build()
    await h.ids(viewer('ADMIN'), filter)
    const arg = h.findMany.mock.calls[0]![0]
    expect(text(arg['where'] as SQL)).toEqual({ sql, params: [] })
    expect(arg['with']).toEqual(RELATIONS)
  })

  it("archived: 'all' asks without a condition", async () => {
    const h = build()
    await h.ids(viewer('ADMIN'), { archived: 'all' })
    expect(h.findMany.mock.calls).toStrictEqual([[{ with: RELATIONS }]])
  })
})

describe('project list: DRAFT and REJECTED projects', () => {
  const rows = [
    project('active', { seniorId: 'me', members: [member('me')] }),
    project('draft', { seniorId: 'me', status: 'DRAFT', members: [member('me')] }),
    project('rejected', { seniorId: 'me', status: 'REJECTED', members: [member('me')] }),
  ]

  it.each(['SENIOR', 'JUNIOR'])('a %s sees only those they were asked to approve', async (role) => {
    const none = build({ rows })
    expect(await none.ids(viewer(role))).toEqual(['active'])
    expect(none.approvals.listSubjectIdsForApprover.mock.calls).toEqual([['PROJECT', 'me']])

    const one = build({ rows, invited: ['rejected'] })
    expect(await one.ids(viewer(role))).toEqual(['active', 'rejected'])
  })

  it('an HR and a DROP do not see them inside their own scope', async () => {
    const own = [
      project('active', { dropId: 'me' }),
      project('d', { dropId: 'me', status: 'DRAFT' }),
    ]
    expect(await build({ rows: own }).ids(viewer('DROP'))).toEqual(['active'])
    const hr = build({ rows: own, hrScope: { seniorIds: ['senior-x'], dropIds: [] } })
    expect(await hr.ids(viewer('HR'))).toEqual(['active'])
  })

  it('an ADMIN sees all of them, and nobody is asked about invitations', async () => {
    const h = build({ rows })
    expect(await h.ids(viewer('ADMIN'))).toEqual(['active', 'draft', 'rejected'])
    expect(h.approvals.listSubjectIdsForApprover).not.toHaveBeenCalled()
  })

  it('a MANAGER sees his own DRAFT and REJECTED projects without an invitation', async () => {
    const h = build({
      rows: [
        project('draft', { managerId: 'me', status: 'DRAFT' }),
        project('foreign-draft', { managerId: 'other', status: 'DRAFT' }),
        project('foreign'),
        project('archived', { managerId: 'me', archivedAt: LEFT }),
      ],
    })
    expect(await h.ids(viewer('MANAGER'))).toEqual(['draft', 'archived'])
    expect(h.approvals.listSubjectIdsForApprover).not.toHaveBeenCalled()
  })
})

describe('project list: SENIOR', () => {
  const rows = [
    project('of-the-drop', { dropId: 'drop-1' }),
    project('own', { seniorId: 'me' }),
    project('both', { seniorId: 'me', dropId: 'drop-1' }),
    project('other-drop', { dropId: 'drop-2' }),
    project('foreign'),
  ]
  const DROP_TEAM = { teamId: 'team-1', team: { type: 'DROP' } }

  it('sees their own projects, then those of the drop of their team, each one once', async () => {
    const h = build({ rows, team: DROP_TEAM, dropMembers: [{ userId: 'drop-1' }] })
    expect(await h.ids(viewer('SENIOR'))).toEqual(['own', 'both', 'of-the-drop'])
  })

  it('asks for the active team of the viewer, then for its active DROP member', async () => {
    const h = build({ rows, team: DROP_TEAM, dropMembers: [{ userId: 'drop-1' }] })
    await h.ids(viewer('SENIOR'))
    const [arg] = h.findTeam.mock.calls[0]!
    expect(arg.with).toEqual({ team: true })
    expect(text(arg.where)).toEqual({
      sql: '("team_members"."user_id" = $1 and "team_members"."left_at" is null)',
      params: ['me'],
    })
    expect(Object.keys(h.select.mock.calls[0]![0])).toEqual(['userId'])
    expect(text(h.innerJoin.mock.calls[0]![1]).sql).toBe('"users"."id" = "team_members"."user_id"')
    expect(text(h.dropWhere.mock.calls[0]![0])).toEqual({
      sql: '("team_members"."team_id" = $1 and "users"."role" = $2 and "team_members"."left_at" is null)',
      params: ['team-1', 'DROP'],
    })
  })

  it.each([
    ['no team', undefined],
    ['a team row without its team', { teamId: 'team-1', team: null }],
    ['a team of another type', { teamId: 'team-1', team: { type: 'SENIOR' } }],
  ])('%s: only their own projects, and no second query', async (_name, team) => {
    const h = build({ rows, ...(team && { team }), dropMembers: [{ userId: 'drop-1' }] })
    expect(await h.ids(viewer('SENIOR'))).toEqual(['own', 'both'])
    expect(h.select).not.toHaveBeenCalled()
  })

  it('a drop team without an active drop adds nothing', async () => {
    const h = build({ rows, team: DROP_TEAM })
    expect(await h.ids(viewer('SENIOR'))).toEqual(['own', 'both'])
  })
})

describe('project list: the other roles', () => {
  it('an HR sees the projects whose senior or drop is in one of their teams', async () => {
    const h = build({
      rows: [
        project('by-senior', { seniorId: 's-1' }),
        project('by-drop', { dropId: 'd-1' }),
        project('foreign', { dropId: 'd-2' }),
      ],
      hrScope: { seniorIds: ['s-1'], dropIds: ['d-1'] },
    })
    expect(await h.ids(viewer('HR'))).toEqual(['by-senior', 'by-drop'])
    expect(h.access.getHrScope.mock.calls).toEqual([['me']])
  })

  it('a JUNIOR sees the projects they are on now, not those they left', async () => {
    const h = build({
      rows: [
        project('current', { members: [member('other'), member('me')] }),
        project('left', { members: [member('me', LEFT), member('other')] }),
        project('foreign', { members: [member('other')] }),
      ],
    })
    expect(await h.ids(viewer('JUNIOR'))).toEqual(['current'])
  })

  it('a DROP sees their own active projects only', async () => {
    const h = build({
      rows: [
        project('own', { dropId: 'me' }),
        project('closed', { dropId: 'me', archivedAt: LEFT }),
        project('foreign', { dropId: 'd-2' }),
      ],
    })
    expect(await h.ids(viewer('DROP'), { archived: 'all' })).toEqual(['own'])
  })

  it('a role outside the list sees nothing, even a project that names them', async () => {
    const mine = project('p', { seniorId: 'me', dropId: 'me', managerId: 'me' })
    expect(await build({ rows: [mine] }).ids(viewer('ACCOUNTANT'))).toEqual([])
  })
})

describe('project list: what each row carries', () => {
  it('asks once for the reasons of the REJECTED and the open approvals of the DRAFT rows', async () => {
    const h = build({
      rows: [
        project('a'),
        project('d1', { status: 'DRAFT' }),
        project('r1', { status: 'REJECTED' }),
        project('d2', { status: 'DRAFT' }),
        project('r2', { status: 'REJECTED' }),
      ],
    })
    const list = await h.service.findAll(viewer('ADMIN'))
    expect(h.approvals.getRejectionReasons.mock.calls).toEqual([['PROJECT', ['r1', 'r2']]])
    expect(h.approvals.getPendingApproverIds.mock.calls).toEqual([['PROJECT', ['d1', 'd2']]])
    const byId = new Map(list.map((p) => [p.id, p]))
    expect(byId.get('r1')!.rejectionReason).toBe('no to r1')
    expect(byId.get('a')!.rejectionReason).toBeNull()
    expect(byId.get('d1')!.seniorApprovalPending).toBe(true)
    expect(byId.get('a')!.seniorApprovalPending).toBe(false)
  })

  it('asks neither when no row on the list needs it, even if a hidden one does', async () => {
    const h = build({
      rows: [
        project('own', { managerId: 'me' }),
        project('d', { status: 'DRAFT' }),
        project('r', { status: 'REJECTED' }),
      ],
    })
    await h.ids(viewer('MANAGER'))
    expect(h.approvals.getRejectionReasons).not.toHaveBeenCalled()
    expect(h.approvals.getPendingApproverIds).not.toHaveBeenCalled()
  })

  it('loads the team overrides once, for the seniors of the rows the viewer sees only', async () => {
    const h = build({
      rows: [
        project('own', { managerId: 'me', seniorId: 's-own' }),
        project('foreign', { managerId: 'other', seniorId: 's-foreign' }),
      ],
    })
    expect(await h.ids(viewer('MANAGER'))).toEqual(['own'])
    expect(h.findOverrides.mock.calls.map(([arg]) => text(arg.where).params)).toEqual([['s-own']])
  })

  it('resolves the senior share through the team override, and masks by the role of the viewer', async () => {
    const setup: Setup = {
      rows: [project('p', { seniorId: 's-1', members: [member('me')] })],
      teamOverrides: [
        { userId: 's-1', team: { id: 't-1', seniorSharePercentOverride: 33, archivedAt: null } },
      ],
    }
    const [forAdmin] = await build(setup).service.findAll(viewer('ADMIN'))
    expect(forAdmin).toMatchObject({ seniorId: 's-1', effectiveSeniorSharePercent: 33 })
    const [forJunior] = await build(setup).service.findAll(viewer('JUNIOR'))
    expect(forJunior).toMatchObject({
      seniorId: null,
      rate: null,
      effectiveSeniorSharePercent: null,
    })
  })
})
