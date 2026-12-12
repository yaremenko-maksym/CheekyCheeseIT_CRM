/**
 * CR-H-1 (PR #1551 review round 1): the unit seam of the MANAGER scope helper.
 *
 * Two layers:
 * - the pure decisions (`isLive`, `isPlaceableTarget`, `buildReadableUserIds`, `decideExclusive`,
 *   `singleManager`) against hand-built rows;
 * - the query wrappers against a recording fake of the Drizzle select chain: the predicates each
 *   query sends are pinned on their compiled SQL (`compileWhere`), so a dropped `leftAt` /
 *   `archivedAt` / `managerId` term fails here, not only on Postgres.
 * The real round trip stays in `manager-scope.integration.spec.ts`.
 */
import { describe, expect, it } from 'vitest'
import { getTableName, type Table } from 'drizzle-orm'
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'
import {
  buildReadableUserIds,
  decideExclusive,
  exclusivelyMineIds,
  getManagerProjectIds,
  getManagerScope,
  groupTies,
  isExclusivelyMine,
  isLive,
  isPlaceableTarget,
  resolveTeamManagerId,
  singleManager,
} from './manager-scope'

const MGR = 'mgr-1'
const D = new Date('2026-11-01T00:00:00.000Z')

type Call = {
  kind: 'select' | 'selectDistinct'
  fields: string[]
  from?: string
  join?: { table: string; on: string }
  where?: { sql: string; params: unknown[] }
  limit?: number
}

/** A recording fake of `db.select(...).from(...).innerJoin(...).where(...).limit(...)`. */
function fakeDb(answer: (c: Call) => unknown[]) {
  const calls: Call[] = []
  const start = (kind: Call['kind']) => (fields?: Record<string, unknown>) => {
    const c: Call = { kind, fields: Object.keys(fields ?? {}) }
    calls.push(c)
    const b = {
      from(t: Table) {
        c.from = getTableName(t)
        return b
      },
      innerJoin(t: Table, on: unknown) {
        c.join = { table: getTableName(t), on: compileWhere(on).sql }
        return b
      },
      where(w: unknown) {
        c.where = compileWhere(w)
        return b
      },
      limit(n: number) {
        c.limit = n
        return b
      },
      then(res: (v: unknown[]) => unknown, rej: (e: unknown) => unknown) {
        return Promise.resolve(answer(c)).then(res, rej)
      },
    }
    return b
  }
  const conn = { select: start('select'), selectDistinct: start('selectDistinct') }
  return { db: { db: conn } as never, conn: conn as never, calls }
}

const byFrom = (calls: Call[], from: string, join?: string) =>
  calls.filter((c) => c.from === from && c.join?.table === join)

describe('pure decisions', () => {
  it('isLive: only a null archivedAt is live', () => {
    expect(isLive({ archivedAt: null })).toBe(true)
    expect(isLive({ archivedAt: D })).toBe(false)
  })

  it('isPlaceableTarget: ADMIN and MANAGER never, the four people roles yes', () => {
    expect(['ADMIN', 'MANAGER', 'SENIOR', 'JUNIOR', 'HR', 'DROP'].map(isPlaceableTarget)).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
    ])
  })

  it('buildReadableUserIds: members, seniors, drops; himself and a null drop left out', () => {
    const ids = buildReadableUserIds(
      MGR,
      [
        { seniorId: 'sen-1', dropId: 'drop-1' },
        { seniorId: 'sen-2', dropId: null },
      ],
      [{ userId: 'hr-1' }, { userId: MGR }, { userId: 'jun-1' }, { userId: 'hr-1' }],
    )
    expect([...ids].sort()).toEqual(['drop-1', 'hr-1', 'jun-1', 'sen-1', 'sen-2'])
  })

  it('buildReadableUserIds: a project he seniors does not make himself readable', () => {
    expect([...buildReadableUserIds(MGR, [{ seniorId: MGR, dropId: null }], [])]).toEqual([])
  })

  it('decideExclusive: no tie → only a user he created', () => {
    expect(decideExclusive(MGR, { createdById: MGR }, [])).toBe(true)
    expect(decideExclusive(MGR, { createdById: 'mgr-2' }, [])).toBe(false)
    expect(decideExclusive(MGR, { createdById: null }, [])).toBe(false)
  })

  it('decideExclusive: every tie his → yes; one foreign or unmanaged tie → no, whoever created him', () => {
    expect(
      decideExclusive(MGR, { createdById: null }, [{ managerId: MGR }, { managerId: MGR }]),
    ).toBe(true)
    expect(
      decideExclusive(MGR, { createdById: MGR }, [{ managerId: MGR }, { managerId: 'mgr-2' }]),
    ).toBe(false)
    expect(decideExclusive(MGR, { createdById: MGR }, [{ managerId: null }])).toBe(false)
  })

  it('singleManager: exactly one row answers, none or two give null', () => {
    expect(singleManager([{ managerId: MGR }])).toBe(MGR)
    expect(singleManager([])).toBeNull()
    expect(singleManager([{ managerId: MGR }, { managerId: 'mgr-2' }])).toBeNull()
  })
})

describe('getManagerScope — queries and assembly', () => {
  function run(opts: { projects: unknown[]; teams: unknown[] }) {
    const h = fakeDb((c) => {
      if (c.from === 'projects') return opts.projects
      if (c.from === 'teams') return opts.teams
      if (c.from === 'team_members') return [{ userId: 'hr-1' }, { userId: MGR }]
      if (c.from === 'project_members') return [{ userId: 'jun-1' }]
      return []
    })
    return { h, out: getManagerScope(h.db, MGR) }
  }

  it('reads his projects and teams by managerId, live members only, and assembles the scope', async () => {
    const { h, out } = run({
      projects: [
        { id: 'p-live', seniorId: 'sen-1', dropId: 'drop-1', archivedAt: null },
        { id: 'p-arch', seniorId: 'sen-old', dropId: 'drop-old', archivedAt: D },
      ],
      teams: [
        { id: 't-live', archivedAt: null },
        { id: 't-arch', archivedAt: D },
      ],
    })
    const scope = await out
    // SR-L-1: archived projects/teams are out of scope (owner Q1): sen-old / drop-old are absent.
    expect([...scope.readableUserIds].sort()).toEqual(['drop-1', 'hr-1', 'jun-1', 'sen-1'])

    const [projects] = byFrom(h.calls, 'projects')
    expect(projects?.fields).toEqual(['id', 'seniorId', 'dropId', 'archivedAt'])
    expect(projects?.where).toEqual({ sql: '"projects"."manager_id" = $1', params: [MGR] })
    const [teams] = byFrom(h.calls, 'teams')
    expect(teams?.fields).toEqual(['id', 'archivedAt'])
    expect(teams?.where).toEqual({ sql: '"teams"."manager_id" = $1', params: [MGR] })

    const [tm] = byFrom(h.calls, 'team_members')
    expect(tm?.fields).toEqual(['userId'])
    expect(tm?.where).toEqual({
      sql: '("team_members"."team_id" in ($1) and "team_members"."left_at" is null)',
      params: ['t-live'],
    })
    const [pm] = byFrom(h.calls, 'project_members')
    expect(pm?.fields).toEqual(['userId'])
    expect(pm?.where).toEqual({
      sql: '("project_members"."project_id" in ($1) and "project_members"."left_at" is null)',
      params: ['p-live'],
    })
  })

  it('no live team and no live project: no member query, an empty readable set', async () => {
    const { h, out } = run({
      projects: [{ id: 'p-arch', seniorId: 'sen-old', dropId: null, archivedAt: D }],
      teams: [{ id: 't-arch', archivedAt: D }],
    })
    expect([...(await out).readableUserIds]).toEqual([])
    // no member query; the owner-Q7 query (users + its three NOT EXISTS sub-selects) always runs
    expect(h.calls.map((c) => c.from)).toEqual([
      'projects',
      'teams',
      'users',
      'team_members',
      'projects',
      'project_members',
    ])
  })

  it('owner Q7: a tie-less user he created joins; the query pins createdById and the three live ties', async () => {
    const h = fakeDb((c) => (c.from === 'users' ? [{ userId: 'made-1' }, { userId: MGR }] : []))
    expect([...(await getManagerScope(h.db, MGR)).readableUserIds]).toEqual(['made-1'])

    const [made] = byFrom(h.calls, 'users')
    expect(made?.fields).toEqual(['userId'])
    expect(made?.where?.sql).toMatch(
      /^\("users"\."created_by_id" = \$1 and not exists .+ and not exists .+ and not exists .+\)$/,
    )
    expect(made?.where?.params[0]).toBe(MGR)

    const [team] = byFrom(h.calls, 'team_members', 'teams')
    expect(team?.join?.on).toBe('"teams"."id" = "team_members"."team_id"')
    expect(team?.where?.sql).toBe(
      '("team_members"."user_id" = "users"."id" and "team_members"."left_at" is null and "teams"."archived_at" is null)',
    )
    const owned = byFrom(h.calls, 'projects').find((c) => c.fields.length === 0)
    expect(owned?.where?.sql).toBe(
      '(("projects"."senior_id" = "users"."id" or "projects"."drop_id" = "users"."id") and "projects"."archived_at" is null)',
    )
    const [member] = byFrom(h.calls, 'project_members', 'projects')
    expect(member?.join?.on).toBe('"projects"."id" = "project_members"."project_id"')
    expect(member?.where?.sql).toBe(
      '("project_members"."user_id" = "users"."id" and "project_members"."left_at" is null and "projects"."archived_at" is null)',
    )
  })
})

describe('isExclusivelyMine — queries', () => {
  function run(target: unknown, ties: { team?: unknown[]; owned?: unknown[]; member?: unknown[] }) {
    const h = fakeDb((c) => {
      if (c.from === 'users') return target ? [target] : []
      if (c.from === 'team_members') return ties.team ?? []
      if (c.from === 'projects') return ties.owned ?? []
      if (c.from === 'project_members') return ties.member ?? []
      return []
    })
    return { h, out: isExclusivelyMine(h.db, MGR, 'u-1') }
  }

  it('reads the target once, then the three live tie kinds with their predicates', async () => {
    const { h, out } = run(
      { role: 'JUNIOR', createdById: null },
      { team: [{ managerId: MGR }], owned: [{ managerId: MGR }], member: [{ managerId: MGR }] },
    )
    expect(await out).toBe(true)

    const [user] = byFrom(h.calls, 'users')
    expect(user?.fields).toEqual(['role', 'createdById'])
    expect(user?.where).toEqual({ sql: '"users"."id" = $1', params: ['u-1'] })
    expect(user?.limit).toBe(1)

    const [team] = byFrom(h.calls, 'team_members', 'teams')
    expect(team?.fields).toEqual(['managerId'])
    expect(team?.join?.on).toBe('"teams"."id" = "team_members"."team_id"')
    expect(team?.where).toEqual({
      sql: '("team_members"."user_id" = $1 and "team_members"."left_at" is null and "teams"."archived_at" is null)',
      params: ['u-1'],
    })

    const [owned] = byFrom(h.calls, 'projects')
    expect(owned?.fields).toEqual(['managerId'])
    expect(owned?.where).toEqual({
      sql: '(("projects"."senior_id" = $1 or "projects"."drop_id" = $2) and "projects"."archived_at" is null)',
      params: ['u-1', 'u-1'],
    })

    const [member] = byFrom(h.calls, 'project_members', 'projects')
    expect(member?.fields).toEqual(['managerId'])
    expect(member?.join?.on).toBe('"projects"."id" = "project_members"."project_id"')
    expect(member?.where).toEqual({
      sql: '("project_members"."user_id" = $1 and "project_members"."left_at" is null and "projects"."archived_at" is null)',
      params: ['u-1'],
    })
  })

  it('one foreign tie among his makes the user not his', async () => {
    const { out } = run(
      { role: 'HR', createdById: MGR },
      { team: [{ managerId: MGR }], member: [{ managerId: 'mgr-2' }] },
    )
    expect(await out).toBe(false)
  })

  it('no tie: his own creation only', async () => {
    expect(await run({ role: 'SENIOR', createdById: MGR }, {}).out).toBe(true)
    expect(await run({ role: 'SENIOR', createdById: 'mgr-2' }, {}).out).toBe(false)
  })

  it.each([
    ['a missing user', undefined],
    ['an ADMIN', { role: 'ADMIN', createdById: MGR }],
    ['a MANAGER', { role: 'MANAGER', createdById: MGR }],
  ])('%s is never his, and no tie is read', async (_l, target) => {
    const { h, out } = run(target, { team: [{ managerId: MGR }] })
    expect(await out).toBe(false)
    expect(h.calls.map((c) => c.from)).toEqual(['users'])
  })
})

describe('exclusivelyMineIds — batched queries (CR-M-1)', () => {
  function run(
    targets: unknown[],
    ties: { team?: unknown[]; owned?: unknown[]; member?: unknown[] },
    ids: string[] = ['u-1', 'u-2'],
  ) {
    const h = fakeDb((c) => {
      if (c.from === 'users') return targets
      if (c.from === 'team_members') return ties.team ?? []
      if (c.from === 'projects') return ties.owned ?? []
      if (c.from === 'project_members') return ties.member ?? []
      return []
    })
    return { h, out: exclusivelyMineIds(h.db, MGR, ids) }
  }

  it('reads the targets once, then the three live tie kinds for the placeable ones', async () => {
    const { h, out } = run(
      [
        { id: 'u-1', role: 'JUNIOR', createdById: null },
        { id: 'u-2', role: 'SENIOR', createdById: null },
        { id: 'u-adm', role: 'ADMIN', createdById: MGR },
      ],
      {
        team: [{ userId: 'u-1', managerId: MGR }],
        owned: [{ seniorId: 'u-2', dropId: 'u-1', managerId: MGR }],
        member: [{ userId: 'u-2', managerId: MGR }],
      },
      ['u-1', 'u-2', 'u-adm'],
    )
    expect(await out).toEqual(new Set(['u-1', 'u-2']))

    const [user] = byFrom(h.calls, 'users')
    expect(user?.fields).toEqual(['id', 'role', 'createdById'])
    expect(user?.where).toEqual({
      sql: '"users"."id" in ($1, $2, $3)',
      params: ['u-1', 'u-2', 'u-adm'],
    })

    const [team] = byFrom(h.calls, 'team_members', 'teams')
    expect(team?.fields).toEqual(['userId', 'managerId'])
    expect(team?.join?.on).toBe('"teams"."id" = "team_members"."team_id"')
    expect(team?.where).toEqual({
      sql: '("team_members"."user_id" in ($1, $2) and "team_members"."left_at" is null and "teams"."archived_at" is null)',
      params: ['u-1', 'u-2'],
    })

    const [owned] = byFrom(h.calls, 'projects')
    expect(owned?.fields).toEqual(['seniorId', 'dropId', 'managerId'])
    expect(owned?.where).toEqual({
      sql: '(("projects"."senior_id" in ($1, $2) or "projects"."drop_id" in ($3, $4)) and "projects"."archived_at" is null)',
      params: ['u-1', 'u-2', 'u-1', 'u-2'],
    })

    const [member] = byFrom(h.calls, 'project_members', 'projects')
    expect(member?.fields).toEqual(['userId', 'managerId'])
    expect(member?.join?.on).toBe('"projects"."id" = "project_members"."project_id"')
    expect(member?.where).toEqual({
      sql: '("project_members"."user_id" in ($1, $2) and "project_members"."left_at" is null and "projects"."archived_at" is null)',
      params: ['u-1', 'u-2'],
    })
  })

  it('each user is decided on his own ties: a foreign tie (as senior or as drop) makes him not mine', async () => {
    const targets = [
      { id: 'u-1', role: 'SENIOR', createdById: null },
      { id: 'u-2', role: 'JUNIOR', createdById: null },
      { id: 'u-3', role: 'JUNIOR', createdById: null },
    ]
    const { out } = run(
      targets,
      {
        team: [
          { userId: 'u-1', managerId: MGR },
          { userId: 'u-2', managerId: MGR },
          { userId: 'u-3', managerId: MGR },
        ],
        owned: [
          { seniorId: 'u-1', dropId: null, managerId: 'mgr-2' },
          { seniorId: 'x', dropId: 'u-2', managerId: 'mgr-2' },
        ],
      },
      ['u-1', 'u-2', 'u-3'],
    )
    expect(await out).toEqual(new Set(['u-3']))
  })

  it('no tie: his own creation only', async () => {
    const { out } = run(
      [
        { id: 'u-1', role: 'SENIOR', createdById: MGR },
        { id: 'u-2', role: 'SENIOR', createdById: 'mgr-2' },
      ],
      {},
    )
    expect(await out).toEqual(new Set(['u-1']))
  })

  it('an empty ask, or only ADMIN / MANAGER / unknown targets, reads no tie', async () => {
    const empty = run([], {}, [])
    expect(await empty.out).toEqual(new Set())
    expect(empty.h.calls).toEqual([])

    const unplaceable = run(
      [
        { id: 'u-1', role: 'ADMIN', createdById: MGR },
        { id: 'u-2', role: 'MANAGER', createdById: MGR },
      ],
      { team: [{ userId: 'u-1', managerId: MGR }] },
    )
    expect(await unplaceable.out).toEqual(new Set())
    expect(unplaceable.h.calls.map((c) => c.from)).toEqual(['users'])
  })
})

describe('groupTies', () => {
  it('groups tie rows per user and drops a row without a user', () => {
    expect(
      groupTies([
        { userId: 'u-1', managerId: MGR },
        { userId: null, managerId: MGR },
        { userId: 'u-2', managerId: null },
        { userId: 'u-1', managerId: 'mgr-2' },
      ]),
    ).toEqual(
      new Map([
        ['u-1', [{ managerId: MGR }, { managerId: 'mgr-2' }]],
        ['u-2', [{ managerId: null }]],
      ]),
    )
  })
})

describe('resolveTeamManagerId — query', () => {
  function run(ids: (string | null | undefined)[], rows: unknown[]) {
    const h = fakeDb(() => rows)
    return { h, out: resolveTeamManagerId(h.conn, ids) }
  }

  it('distinct managers of the live, managed teams the given users are active in', async () => {
    const { h, out } = run(['sen-1', null, undefined, 'drop-1'], [{ managerId: MGR }])
    expect(await out).toBe(MGR)
    const [c] = h.calls
    expect(c?.kind).toBe('selectDistinct')
    expect(c?.fields).toEqual(['managerId'])
    expect(c?.from).toBe('team_members')
    expect(c?.join?.on).toBe('"teams"."id" = "team_members"."team_id"')
    expect(c?.where).toEqual({
      sql: '("team_members"."user_id" in ($1, $2) and "team_members"."left_at" is null and "teams"."archived_at" is null and "teams"."manager_id" is not null)',
      params: ['sen-1', 'drop-1'],
    })
  })

  it('two managers give null', async () => {
    expect(await run(['sen-1'], [{ managerId: MGR }, { managerId: 'mgr-2' }]).out).toBeNull()
  })

  it('no id at all: null without a query', async () => {
    const { h, out } = run([null, undefined], [{ managerId: MGR }])
    expect(await out).toBeNull()
    expect(h.calls).toEqual([])
  })
})

describe('getManagerProjectIds — query', () => {
  // #1615 g3 (owner 2026-12-10): his archived projects stay in his read set (read-only).
  it('his projects by managerId, archived included', async () => {
    const h = fakeDb(() => [{ id: 'p-1' }, { id: 'p-2' }])
    expect(await getManagerProjectIds(h.db, MGR)).toEqual(['p-1', 'p-2'])
    const [c] = h.calls
    expect(c?.fields).toEqual(['id'])
    expect(c?.from).toBe('projects')
    expect(c?.where).toEqual({
      sql: '"projects"."manager_id" = $1',
      params: [MGR],
    })
  })
})
