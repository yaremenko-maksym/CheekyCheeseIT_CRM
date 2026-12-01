import { ForbiddenException } from '@nestjs/common'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'
import { isExclusivelyMine } from '../common/manager-scope'
import { teamMembers, teams, users } from '../database/schema'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { MEMBER_ROLES } from './team-access.util'
import {
  MEMBER_TARGET_ROLES,
  addTeamMember,
  removeTeamMember,
  type TeamMembershipDeps,
} from './team-membership.util'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')
// manager-role plan PR 3 p2a: the "exclusively his" query is proven in common/manager-scope.
vi.mock('../common/manager-scope', () => ({ isExclusivelyMine: vi.fn() }))

const dialect = new PgDialect()
const render = (cond: SQL) => dialect.sqlToQuery(cond)

const admin = { id: 'admin-1', role: 'ADMIN' } as unknown as SessionUser
const hr = { id: 'hr-1', role: 'HR' } as unknown as SessionUser
const senior = { id: 'sen-1', role: 'SENIOR' } as unknown as SessionUser
const manager = { id: 'mgr-1', role: 'MANAGER' } as unknown as SessionUser
const WITH = { members: { with: { user: true } } }

interface M {
  userId: string
  role: string | null
  leftAt?: Date | null
  id?: string
}
const LEFT = new Date('2026-01-02T03:04:05.000Z')

function team(rows: M[], name = 'Team A', managerId: string | null = null) {
  return {
    id: 'T1',
    name,
    managerId,
    archivedAt: null as Date | null,
    members: rows.map((r) => ({
      id: r.id ?? `row-${r.userId}`,
      userId: r.userId,
      leftAt: r.leftAt ?? null,
      user: r.role === null ? null : { id: r.userId, role: r.role },
    })),
  }
}
const dropTeam = (rows: M[], managerId: string | null = null) => ({
  ...team(rows, 'Drop A', managerId),
  type: 'DROP' as const,
})

function makeDeps(opts: {
  team?: unknown
  user?: unknown
  existing?: unknown
  projects?: unknown[]
  /** Active `team_members` rows of the target anywhere (the one-active-team check). */
  activeRows?: unknown[]
  /** Rows of each `tx.select` in order (the in-transaction drop-team guard). */
  txRows?: unknown[][]
}) {
  const activeWhere: SQL[] = []
  const joins: Array<{ table: unknown; on: SQL }> = []
  const where = (w: SQL) => {
    activeWhere.push(w)
    return Promise.resolve(opts.activeRows ?? [])
  }
  const select = vi.fn(() => ({
    from: () => ({
      where,
      innerJoin: (table: unknown, on: SQL) => {
        joins.push({ table, on })
        return { where }
      },
    }),
  }))
  const teamsFind = vi.fn().mockResolvedValue(opts.team)
  const usersFind = vi.fn().mockResolvedValue(opts.user)
  const membersFind = vi.fn().mockResolvedValue(opts.existing)
  const updates: Array<{ table: unknown; set: unknown; where: SQL }> = []
  const inserts: Array<{ table: unknown; values: unknown }> = []
  // Each `tx.select` takes the next `txRows` entry; `txSelects` records what it read and how.
  const txSelects: Array<{
    fields: string[]
    table: unknown
    join?: unknown
    where?: SQL
    lock?: string
  }> = []
  const txQueue = [...(opts.txRows ?? [])]
  const txSelect = vi.fn((fields: Record<string, unknown>) => ({
    from: (table: unknown) => {
      const s: (typeof txSelects)[number] = { fields: Object.keys(fields), table }
      txSelects.push(s)
      const rows = Promise.resolve(txQueue.shift() ?? [])
      const tail = (w: SQL) => {
        s.where = w
        return {
          for: (lock: string) => {
            s.lock = lock
            return rows
          },
          limit: () => rows,
        }
      }
      return {
        where: tail,
        innerJoin: (join: unknown) => {
          s.join = join
          return { where: tail }
        },
      }
    },
  }))
  const tx = {
    marker: 'tx',
    select: txSelect,
    update: (table: unknown) => ({
      set: (set: unknown) => ({
        where: async (where: SQL) => {
          updates.push({ table, set, where })
        },
      }),
    }),
    insert: (table: unknown) => ({
      values: async (values: unknown) => {
        inserts.push({ table, values })
      },
    }),
  }
  const transaction = vi.fn(async (cb: (t: unknown) => Promise<unknown>) => cb(tx))
  const sp = { marker: 'sp' }
  const emitInTx = vi.fn(async (_tx: unknown, cb: (s: unknown) => Promise<void>) => cb(sp))
  const createManyInTx = vi.fn().mockResolvedValue(undefined)
  const record = vi.fn().mockResolvedValue(undefined)
  const fetchAllProjects = vi.fn().mockResolvedValue(opts.projects ?? [])
  const deps = {
    db: {
      query: {
        teams: { findFirst: teamsFind },
        users: { findFirst: usersFind },
        teamMembers: { findFirst: membersFind },
      },
      select,
      transaction,
    },
    teamAuditLogService: { record },
    notifications: { emitInTx, createManyInTx },
    fetchAllProjects,
  } as unknown as TeamMembershipDeps
  return {
    deps,
    teamsFind,
    usersFind,
    membersFind,
    updates,
    inserts,
    transaction,
    tx,
    sp,
    emitInTx,
    createManyInTx,
    record,
    fetchAllProjects,
    select,
    activeWhere,
    joins,
    txSelects,
  }
}

const refusal = (status: number, code: string) => ({ status, response: { code } })

describe('addTeamMember', () => {
  it('rejects a non-ADMIN/HR caller before touching the db', async () => {
    const m = makeDeps({})
    await expect(addTeamMember(m.deps, 'T1', 'u1', senior)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(m.teamsFind).not.toHaveBeenCalled()
  })

  it('404 TEAM_NOT_FOUND, looking the team up by id with members+user', async () => {
    const m = makeDeps({ team: undefined })
    await expect(addTeamMember(m.deps, 'T-X', 'u1', admin)).rejects.toMatchObject(
      refusal(404, 'TEAM_NOT_FOUND'),
    )
    const arg = m.teamsFind.mock.calls[0]![0] as { where: SQL; with: unknown }
    const q = render(arg.where)
    expect(q.sql).toBe('"teams"."id" = $1')
    expect(q.params).toEqual(['T-X'])
    expect(arg.with).toEqual(WITH)
  })

  it('403 for an HR who is not an active HR of the team (removed HR cannot re-add self)', async () => {
    const m = makeDeps({
      team: team([{ userId: 'hr-1', role: 'HR', leftAt: LEFT }]),
      user: { role: 'JUNIOR' },
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', hr)).rejects.toBeInstanceOf(ForbiddenException)
    expect(m.usersFind).not.toHaveBeenCalled()
  })

  it('404 USER_NOT_FOUND, looking the user up by id', async () => {
    const m = makeDeps({ team: team([{ userId: 'hr-1', role: 'HR' }]), user: undefined })
    await expect(addTeamMember(m.deps, 'T1', 'u-X', hr)).rejects.toMatchObject(
      refusal(404, 'USER_NOT_FOUND'),
    )
    const q = render((m.usersFind.mock.calls[0]![0] as { where: SQL }).where)
    expect(q.sql).toBe('"users"."id" = $1')
    expect(q.params).toEqual(['u-X'])
  })

  it('400 TEAM_ADMIN_CANNOT_BE_MEMBER', async () => {
    const m = makeDeps({ team: team([]), user: { role: 'ADMIN' } })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_ADMIN_CANNOT_BE_MEMBER'),
    )
  })

  // manager-role plan PR 2 (review round 1, SPEC-H-2 / SR-L-2): the target role is an allow-list.
  // Review round 2 (SPEC-H-5, owner decision 2026-11-29): ADMIN may add a MANAGER as a member; the
  // row grants him no team access (`assertAccess` / `findAll` deny him). `Record<Role, …>` makes a
  // new role fail typecheck until its row is written.
  const ADD_BY_ADMIN: Record<Role, string> = {
    SENIOR: 'ADDED',
    JUNIOR: 'ADDED',
    HR: 'ADDED',
    DROP: 'ADDED',
    ADMIN: 'TEAM_ADMIN_CANNOT_BE_MEMBER',
    MANAGER: 'ADDED',
  }
  async function addAs(role: string): Promise<string> {
    const m = makeDeps({ team: team([]), user: { id: 'u1', role, displayName: 'U' } })
    return addTeamMember(m.deps, 'T1', 'u1', admin).then(
      () => (m.transaction.mock.calls.length === 1 ? 'ADDED' : 'NOT WRITTEN'),
      (e: { status?: number; response?: { code?: string } }) => {
        if (m.transaction.mock.calls.length > 0) return 'WROTE THEN FAILED'
        expect(e.status).toBe(400)
        return String(e.response?.code)
      },
    )
  }
  it.each(Object.entries(ADD_BY_ADMIN))('ADMIN adds a %s target: %s', async (role, want) => {
    expect(await addAs(role)).toBe(want)
  })
  // Security review on PR 3 p2a: one regular team per SENIOR holds on this path too, for every
  // actor; review round 1 (CR-H-1): DROP teams are not counted, as on main.
  it('400 TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM: a senior active on another regular team', async () => {
    const m = makeDeps({
      team: team([]),
      user: { id: 'u1', role: 'SENIOR', displayName: 'U' },
      activeRows: [{ id: 'row-elsewhere' }],
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM'),
    )
    expect(m.transaction).not.toHaveBeenCalled()
    const q = render(m.activeWhere[0]!)
    expect(q.sql).toBe(
      '(("team_members"."user_id" = $1 and "team_members"."left_at" is null) and "teams"."type" <> $2)',
    )
    expect(q.params).toEqual(['u1', 'DROP'])
    expect(m.joins).toHaveLength(1)
    expect(m.joins[0]!.table).toBe(teams)
    expect(render(m.joins[0]!.on).sql).toBe('"teams"."id" = "team_members"."team_id"')
  })

  it('a DROP target team: no one-active-team check, the senior is added (main behaviour)', async () => {
    const m = makeDeps({
      team: { ...team([]), type: 'DROP' },
      user: { id: 'u1', role: 'SENIOR', displayName: 'U' },
      activeRows: [{ id: 'row-elsewhere' }],
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.select).not.toHaveBeenCalled()
    expect(m.transaction).toHaveBeenCalledTimes(1)
  })

  it('the one-active-team check runs for a SENIOR only', async () => {
    const m = makeDeps({
      team: team([]),
      user: { id: 'u1', role: 'JUNIOR', displayName: 'U' },
      activeRows: [{ id: 'row-elsewhere' }],
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.select).not.toHaveBeenCalled()
    expect(m.transaction).toHaveBeenCalledTimes(1)
  })

  describe('MANAGER (manager-role plan PR 3 p2a, design §5)', () => {
    const mine = () => team([], 'Team A', 'mgr-1')
    const addAsManager = async (role: string, exclusive = true, t: unknown = mine()) => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(exclusive)
      const m = makeDeps({ team: t, user: { id: 'u1', role, displayName: 'U' } })
      const out = await addTeamMember(m.deps, 'T1', 'u1', manager).then(
        () => 'ADDED',
        (e: { status?: number; response?: { code?: string } }) => `${e.status} ${e.response?.code}`,
      )
      return { out, m }
    }

    it('adds a JUNIOR / HR / SENIOR exclusively his to his live team', async () => {
      for (const role of ['JUNIOR', 'HR', 'SENIOR']) {
        const { out, m } = await addAsManager(role)
        expect(out, role).toBe('ADDED')
        expect(m.transaction).toHaveBeenCalledTimes(1)
        expect(vi.mocked(isExclusivelyMine)).toHaveBeenCalledWith({ db: m.deps.db }, 'mgr-1', 'u1')
      }
    })

    it('a user not exclusively his: 403 MANAGER_USER_NOT_EXCLUSIVE, nothing written', async () => {
      const { out, m } = await addAsManager('JUNIOR', false)
      expect(out).toBe('403 MANAGER_USER_NOT_EXCLUSIVE')
      expect(m.transaction).not.toHaveBeenCalled()
    })

    it('a MANAGER: ADMIN only, asked before exclusivity', async () => {
      expect((await addAsManager('MANAGER')).out).toBe('403 TEAM_ADD_MANAGER_ADMIN_ONLY')
      expect(vi.mocked(isExclusivelyMine)).not.toHaveBeenCalled()
    })

    it('a DROP (owner 2026-12-01, OQ-7): added when exclusively his, else 403', async () => {
      const mine = await addAsManager('DROP')
      expect(mine.out).toBe('ADDED')
      expect(mine.m.select).not.toHaveBeenCalled()
      const foreign = await addAsManager('DROP', false)
      expect(foreign.out).toBe('403 MANAGER_USER_NOT_EXCLUSIVE')
      expect(foreign.m.transaction).not.toHaveBeenCalled()
    })

    it('a team not his, or his archived one: 403 MANAGER_TEAM_OUT_OF_SCOPE before the user lookup', async () => {
      const archived = { ...mine(), archivedAt: LEFT }
      for (const t of [team([], 'Team B', 'mgr-2'), team([]), archived]) {
        const { out, m } = await addAsManager('JUNIOR', true, t)
        expect(out).toBe('403 MANAGER_TEAM_OUT_OF_SCOPE')
        expect(m.usersFind).not.toHaveBeenCalled()
      }
    })

    it('removes a member of his live team; a team not his is refused, nothing written', async () => {
      const rows: M[] = [
        { userId: 'u1', role: 'JUNIOR' },
        { userId: 'hr-1', role: 'HR' },
      ]
      const ok = makeDeps({ team: team(rows, 'Team A', 'mgr-1') })
      await removeTeamMember(ok.deps, 'T1', 'u1', manager)
      expect(ok.transaction).toHaveBeenCalledTimes(1)
      const foreign = makeDeps({ team: team(rows, 'Team B', 'mgr-2') })
      await expect(removeTeamMember(foreign.deps, 'T1', 'u1', manager)).rejects.toMatchObject(
        refusal(403, 'MANAGER_TEAM_OUT_OF_SCOPE'),
      )
      expect(foreign.transaction).not.toHaveBeenCalled()
    })
  })

  // CR2-M-1: the target set is the access set plus MANAGER, exactly; one cannot drift alone.
  it('member targets = roles membership grants access to, plus MANAGER', () => {
    expect([...MEMBER_TARGET_ROLES].sort()).toEqual([...MEMBER_ROLES, 'MANAGER'].sort())
    expect(MEMBER_ROLES.has('MANAGER')).toBe(false)
  })
  it('a target role no branch names is refused before any write', async () => {
    expect(await addAs('ACCOUNTANT')).toBe('TEAM_ROLE_CANNOT_BE_MEMBER')
  })

  it('403 TEAM_ADD_SENIOR_ADMIN_ONLY when HR adds a SENIOR', async () => {
    const m = makeDeps({
      team: team([{ userId: 'hr-1', role: 'HR' }]),
      user: { role: 'SENIOR' },
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', hr)).rejects.toMatchObject(
      refusal(403, 'TEAM_ADD_SENIOR_ADMIN_ONLY'),
    )
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('403 TEAM_ADD_DROP_ADMIN_ONLY when HR adds a DROP (drop membership grants HR scope)', async () => {
    const m = makeDeps({
      team: team([{ userId: 'hr-1', role: 'HR' }]),
      user: { role: 'DROP' },
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', hr)).rejects.toMatchObject(
      refusal(403, 'TEAM_ADD_DROP_ADMIN_ONLY'),
    )
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('403 TEAM_ADD_MANAGER_ADMIN_ONLY when HR adds a MANAGER (owner: only ADMIN adds him)', async () => {
    const m = makeDeps({
      team: team([{ userId: 'hr-1', role: 'HR' }]),
      user: { role: 'MANAGER' },
      existing: undefined,
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', hr)).rejects.toMatchObject(
      refusal(403, 'TEAM_ADD_MANAGER_ADMIN_ONLY'),
    )
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('the drop gate lets ADMIN add a DROP and HR add a JUNIOR', async () => {
    const byAdmin = makeDeps({ team: team([]), user: { role: 'DROP' }, existing: undefined })
    await addTeamMember(byAdmin.deps, 'T1', 'u1', admin)
    expect(byAdmin.transaction).toHaveBeenCalledTimes(1)

    const byHr = makeDeps({
      team: team([{ userId: 'hr-1', role: 'HR' }]),
      user: { role: 'JUNIOR' },
      existing: undefined,
    })
    await addTeamMember(byHr.deps, 'T1', 'u1', hr)
    expect(byHr.transaction).toHaveBeenCalledTimes(1)
  })

  it('400 TEAM_ALREADY_HAS_SENIOR when an ACTIVE senior exists (user-less rows tolerated)', async () => {
    const m = makeDeps({
      team: team([
        { userId: 'ghost', role: null },
        { userId: 's0', role: 'SENIOR' },
      ]),
      user: { role: 'SENIOR' },
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_ALREADY_HAS_SENIOR'),
    )
  })

  // Review round 3 on PR #1559 (SO-R2-1 / CR3-M-1): a regular team (his manager's, OQ-7) takes any
  // number of drops; the one-drop guard is for DROP teams only, so it never reads anything here.
  it.each([
    ['the ADMIN', admin],
    ['a MANAGER', manager],
  ] as const)(
    '%s adds a second drop to a regular team: written, no drop guard',
    async (_l, actor) => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const m = makeDeps({
        team: team([{ userId: 'd0', role: 'DROP' }], 'Team A', 'mgr-1'),
        user: { role: 'DROP', displayName: 'D' },
        txRows: [[], [{ userId: 'd0' }], [{ teamId: 'T9' }]], // would refuse, were the guard to run
      })
      await addTeamMember(m.deps, 'T1', 'u1', actor)
      expect(m.inserts).toEqual([{ table: teamMembers, values: { teamId: 'T1', userId: 'u1' } }])
      expect(m.txSelects).toEqual([])
    },
  )

  // The team row the drop guard reads under its lock: live, the MANAGER's (round 5, SO-R4-2).
  const LIVE_TEAM = { archivedAt: null, managerId: 'mgr-1' }
  // SO-1 (rounds 2-3): one active DROP per DROP team, every actor; locked user row, then team row.
  it.each([
    ['the ADMIN', admin],
    ['a MANAGER', manager],
  ] as const)(
    '%s adding a DROP to a drop team with an active drop: 400 TEAM_ALREADY_HAS_DROP, nothing written',
    async (_l, actor) => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const m = makeDeps({
        team: dropTeam([], 'mgr-1'), // his team, so only the drop guard can refuse the MANAGER
        user: { role: 'DROP', displayName: 'D' },
        txRows: [[{ role: 'DROP' }], [LIVE_TEAM], [{ userId: 'd0' }]],
      })
      await expect(addTeamMember(m.deps, 'T1', 'u1', actor)).rejects.toMatchObject(
        refusal(400, 'TEAM_ALREADY_HAS_DROP'),
      )
      expect(m.inserts).toHaveLength(0)
      expect(m.createManyInTx).not.toHaveBeenCalled()
    },
  )

  const DROP_USER = { role: 'DROP', displayName: 'D' } as const
  const OTHER_DROP_TEAM = [[{ role: 'DROP' }], [LIVE_TEAM], [], [{ teamId: 'T9' }]]
  it.each([
    ['a drop on another live drop team', OTHER_DROP_TEAM, 'TEAM_DROP_ON_OTHER_DROP_TEAM'],
    ['a drop whose role changed before the lock', [[{ role: 'JUNIOR' }]], 'USER_NOT_DROP'],
    ['a drop row gone under the lock', [[]], 'USER_NOT_DROP'],
    // Round 5 (SO-R4-2 / SR-R5-L-2): the rows read under the locks are checked again.
    ['a drop archived before the lock', [[{ role: 'DROP', archivedAt: LEFT }]], 'DROP_ARCHIVED'],
    [
      'a team archived before the lock',
      [[{ role: 'DROP' }], [{ ...LIVE_TEAM, archivedAt: LEFT }]],
      'TEAM_ALREADY_ARCHIVED',
    ],
  ])('%s: 400 %s, nothing written', async (_l, txRows, code) => {
    const m = makeDeps({ team: dropTeam([]), user: DROP_USER, txRows })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(refusal(400, code))
    expect(m.inserts).toHaveLength(0)
    expect(m.updates).toHaveLength(0)
  })

  it('a team row gone under the lock: 404 TEAM_NOT_FOUND, nothing written', async () => {
    const m = makeDeps({ team: dropTeam([]), user: DROP_USER, txRows: [[{ role: 'DROP' }], []] })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(404, 'TEAM_NOT_FOUND'),
    )
    expect(m.inserts).toHaveLength(0)
  })

  // Round 5 (SO-R4-2): the MANAGER's team ownership is checked again on the locked team row.
  it.each([
    ['handed to another manager', { ...LIVE_TEAM, managerId: 'mgr-2' }],
    ['with no manager', { ...LIVE_TEAM, managerId: null }],
  ])(
    'a MANAGER whose drop team was %s before the lock: 403 MANAGER_TEAM_OUT_OF_SCOPE',
    async (_l, lockedTeam) => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const m = makeDeps({
        team: dropTeam([], 'mgr-1'),
        user: DROP_USER,
        txRows: [[{ role: 'DROP' }], [lockedTeam]],
      })
      await expect(addTeamMember(m.deps, 'T1', 'u1', manager)).rejects.toMatchObject(
        refusal(403, 'MANAGER_TEAM_OUT_OF_SCOPE'),
      )
      expect(m.inserts).toHaveLength(0)
    },
  )

  it('a MANAGER adds a drop to his locked live drop team: written', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
    const m = makeDeps({
      team: dropTeam([], 'mgr-1'),
      user: DROP_USER,
      txRows: [[{ role: 'DROP', archivedAt: null }], [LIVE_TEAM]],
    })
    await addTeamMember(m.deps, 'T1', 'u1', manager)
    expect(m.inserts).toEqual([{ table: teamMembers, values: { teamId: 'T1', userId: 'u1' } }])
  })

  it('the drop guard locks the user row, then the team row, then reads both conditions', async () => {
    const m = makeDeps({
      team: dropTeam([]),
      user: DROP_USER,
      txRows: [[{ role: 'DROP' }], [LIVE_TEAM]],
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.inserts).toHaveLength(1)
    const [userLock, lock, drops, others] = m.txSelects
    expect(userLock).toMatchObject({ fields: ['role', 'archivedAt'], table: users, lock: 'update' })
    expect(render(userLock!.where!)).toMatchObject({ sql: '"users"."id" = $1', params: ['u1'] })
    expect(lock).toMatchObject({
      fields: ['archivedAt', 'managerId'],
      table: teams,
      lock: 'update',
    })
    expect(render(lock!.where!)).toMatchObject({ sql: '"teams"."id" = $1', params: ['T1'] })
    expect(drops).toMatchObject({ fields: ['userId'], table: teamMembers, join: users })
    expect(render(drops!.where!)).toMatchObject({
      sql: '("team_members"."team_id" = $1 and "team_members"."left_at" is null and "users"."role" = $2)',
      params: ['T1', 'DROP'],
    })
    expect(others).toMatchObject({ fields: ['teamId'], table: teamMembers, join: teams })
    expect(render(others!.where!)).toMatchObject({
      sql: '("team_members"."user_id" = $1 and "team_members"."left_at" is null and "teams"."type" = $2 and "teams"."archived_at" is null and "team_members"."team_id" <> $3)',
      params: ['u1', 'DROP', 'T1'],
    })
  })

  it('the drop guard also runs when a left drop row is reactivated', async () => {
    const m = makeDeps({
      team: dropTeam([]),
      user: DROP_USER,
      existing: { id: 'row-u1', leftAt: LEFT },
      txRows: [[{ role: 'DROP' }], [LIVE_TEAM], [{ userId: 'd0' }]],
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_ALREADY_HAS_DROP'),
    )
    expect(m.updates).toHaveLength(0)
  })

  it('a non-DROP add to a drop team runs no drop guard', async () => {
    const m = makeDeps({
      team: dropTeam([{ userId: 'd0', role: 'DROP' }]),
      user: { role: 'HR', displayName: 'H' },
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.inserts).toHaveLength(1)
    expect(m.txSelects).toEqual([])
  })

  it('a rotated-out (left) senior does not block adding a new senior', async () => {
    const m = makeDeps({
      team: team([{ userId: 's0', role: 'SENIOR', leftAt: LEFT }]),
      user: { role: 'SENIOR', displayName: 'New S' },
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.inserts).toHaveLength(1)
  })

  it('a non-SENIOR add is not blocked by an existing senior', async () => {
    const m = makeDeps({
      team: team([{ userId: 's0', role: 'SENIOR' }]),
      user: { role: 'HR', displayName: 'H' },
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.inserts).toHaveLength(1)
  })

  it('400 JUNIOR_ALREADY_ON_ANOTHER_PROJECT when the junior has an active project row', async () => {
    const m = makeDeps({
      team: team([]),
      user: { role: 'JUNIOR' },
      projects: [
        { members: [{ userId: 'other', leftAt: null }] },
        {
          members: [
            { userId: 'u1', leftAt: LEFT },
            { userId: 'u1', leftAt: null },
          ],
        },
      ],
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'JUNIOR_ALREADY_ON_ANOTHER_PROJECT'),
    )
  })

  it('a junior whose only project rows are left, or belong to someone else, may be added', async () => {
    const m = makeDeps({
      team: team([]),
      user: { role: 'JUNIOR', displayName: 'J' },
      projects: [
        { members: [{ userId: 'u1', leftAt: LEFT }] },
        { members: [{ userId: 'other', leftAt: null }] },
        { members: [] },
      ],
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.fetchAllProjects).toHaveBeenCalledTimes(1)
    expect(m.inserts).toHaveLength(1)
  })

  it('does not load projects for a non-JUNIOR user', async () => {
    const m = makeDeps({ team: team([]), user: { role: 'HR', displayName: 'H' } })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.fetchAllProjects).not.toHaveBeenCalled()
  })

  it('400 TEAM_USER_ALREADY_MEMBER for an ACTIVE duplicate, looked up by team+user', async () => {
    const m = makeDeps({
      team: team([]),
      user: { role: 'HR' },
      existing: { id: 'r1', leftAt: null },
    })
    await expect(addTeamMember(m.deps, 'T-1', 'u-2', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_USER_ALREADY_MEMBER'),
    )
    const q = render((m.membersFind.mock.calls[0]![0] as { where: SQL }).where)
    expect(q.sql).toBe('("team_members"."team_id" = $1 and "team_members"."user_id" = $2)')
    expect(q.params).toEqual(['T-1', 'u-2'])
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('reactivates a soft-deleted row (leftAt -> null) in a transaction with the notification, no insert', async () => {
    const m = makeDeps({
      team: team([{ userId: 'x', role: 'HR' }], 'Alpha'),
      user: { role: 'HR', displayName: 'Back Again' },
      existing: { id: 'row-9', leftAt: LEFT },
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).resolves.toBeUndefined()
    expect(m.inserts).toHaveLength(0)
    expect(m.updates).toHaveLength(1)
    expect(m.updates[0]!.table).toBe(teamMembers)
    expect(m.updates[0]!.set).toEqual({ leftAt: null })
    const q = render(m.updates[0]!.where)
    expect(q.sql).toBe('"team_members"."id" = $1')
    expect(q.params).toEqual(['row-9'])
    // r5 4.6 S5: the reactivation marks the roster dirty on the same transaction handle.
    expect(vi.mocked(markSeniorDirty).mock.calls.at(-1)).toEqual([m.tx, 'u1', 'senior.team'])
    expect(m.emitInTx).toHaveBeenCalledTimes(1)
    expect(m.emitInTx.mock.calls[0]![0]).toBe(m.tx)
    expect(m.createManyInTx).toHaveBeenCalledTimes(1)
    expect(m.createManyInTx.mock.calls[0]![0]).toBe(m.sp)
    expect(m.createManyInTx.mock.calls[0]![1]).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'TEAM_MEMBER_ADDED' })]),
    )
  })

  it('inserts a fresh membership row inside the same transaction as the notification', async () => {
    const m = makeDeps({
      team: team([]),
      user: { role: 'HR', displayName: 'Newbie' },
      existing: undefined,
    })
    await addTeamMember(m.deps, 'T9', 'u7', admin)
    expect(m.transaction).toHaveBeenCalledTimes(1)
    expect(m.updates).toHaveLength(0)
    expect(m.inserts).toEqual([{ table: teamMembers, values: { teamId: 'T9', userId: 'u7' } }])
    expect(m.emitInTx.mock.calls[0]![0]).toBe(m.tx)
    // r5 4.6 S5: the roster dirty row is enqueued on the SAME transaction handle as the insert.
    expect(vi.mocked(markSeniorDirty).mock.calls.at(-1)).toEqual([m.tx, 'u7', 'senior.team'])
  })
})

describe('removeTeamMember', () => {
  it('rejects a non-ADMIN/HR caller before touching the db', async () => {
    const m = makeDeps({})
    await expect(removeTeamMember(m.deps, 'T1', 'u1', senior)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(m.teamsFind).not.toHaveBeenCalled()
  })

  it('404 TEAM_NOT_FOUND, looking the team up by id with members+user', async () => {
    const m = makeDeps({ team: undefined })
    await expect(removeTeamMember(m.deps, 'T-X', 'u1', admin)).rejects.toMatchObject(
      refusal(404, 'TEAM_NOT_FOUND'),
    )
    const arg = m.teamsFind.mock.calls[0]![0] as { where: SQL; with: unknown }
    const q = render(arg.where)
    expect(q.sql).toBe('"teams"."id" = $1')
    expect(q.params).toEqual(['T-X'])
    expect(arg.with).toEqual(WITH)
  })

  it('403 for an HR who is not an active HR of the team', async () => {
    const m = makeDeps({ team: team([{ userId: 'jr', role: 'JUNIOR' }]) })
    await expect(removeTeamMember(m.deps, 'T1', 'jr', hr)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('404 TEAM_MEMBER_NOT_FOUND for a non-member and for an already-removed member', async () => {
    const m = makeDeps({ team: team([{ userId: 'gone', role: 'JUNIOR', leftAt: LEFT }]) })
    await expect(removeTeamMember(m.deps, 'T1', 'gone', admin)).rejects.toMatchObject(
      refusal(404, 'TEAM_MEMBER_NOT_FOUND'),
    )
    await expect(removeTeamMember(m.deps, 'T1', 'nobody', admin)).rejects.toMatchObject(
      refusal(404, 'TEAM_MEMBER_NOT_FOUND'),
    )
  })

  it('400 TEAM_CANNOT_REMOVE_SENIOR', async () => {
    const m = makeDeps({ team: team([{ userId: 's0', role: 'SENIOR' }]) })
    await expect(removeTeamMember(m.deps, 'T1', 's0', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_CANNOT_REMOVE_SENIOR'),
    )
  })

  it('403 TEAM_REMOVE_MANAGER_ADMIN_ONLY when the team HR removes a MANAGER: no write (owner 2026-11-29)', async () => {
    const m = makeDeps({
      team: team([
        { userId: 'hr-1', role: 'HR' },
        { userId: 'mgr', role: 'MANAGER' },
      ]),
    })
    await expect(removeTeamMember(m.deps, 'T1', 'mgr', hr)).rejects.toMatchObject(
      refusal(403, 'TEAM_REMOVE_MANAGER_ADMIN_ONLY'),
    )
    expect(m.transaction).not.toHaveBeenCalled()
    expect(m.updates).toEqual([])
    expect(m.record).not.toHaveBeenCalled()
  })

  it('ADMIN removes a MANAGER member; the team HR still removes a JUNIOR', async () => {
    const rows: M[] = [
      { userId: 'hr-1', role: 'HR' },
      { userId: 'mgr', role: 'MANAGER' },
      { userId: 'j1', role: 'JUNIOR' },
    ]
    const a = makeDeps({ team: team(rows) })
    await removeTeamMember(a.deps, 'T1', 'mgr', admin)
    expect(a.updates).toHaveLength(1)
    expect(render(a.updates[0]!.where).params).toEqual(['T1', 'mgr'])
    expect(a.record.mock.calls[0]![0]).toMatchObject({
      changes: { role: { before: 'MANAGER', after: null } },
    })
    const h = makeDeps({ team: team(rows) })
    await removeTeamMember(h.deps, 'T1', 'j1', hr)
    expect(h.updates).toHaveLength(1)
  })

  it('400 HR_REQUIRED_MINIMUM_ONE when the last ACTIVE HR is removed (other roles / left HRs do not count)', async () => {
    const m = makeDeps({
      team: team([
        { userId: 'h1', role: 'HR' },
        { userId: 'h-left', role: 'HR', leftAt: LEFT },
        { userId: 'j1', role: 'JUNIOR' },
        { userId: 'ghost', role: null },
      ]),
    })
    await expect(removeTeamMember(m.deps, 'T1', 'h1', admin)).rejects.toMatchObject(
      refusal(400, 'HR_REQUIRED_MINIMUM_ONE'),
    )
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('removes an HR when a second ACTIVE HR remains (user-less rows tolerated)', async () => {
    const m = makeDeps({
      team: team([
        { userId: 'h1', role: 'HR' },
        { userId: 'h2', role: 'HR' },
        { userId: 'ghost', role: null },
      ]),
    })
    await removeTeamMember(m.deps, 'T1', 'h1', admin)
    expect(m.updates).toHaveLength(1)
  })

  it('soft-deletes the active row and writes the audit row in the SAME tx (real operator under impersonation)', async () => {
    const m = makeDeps({
      team: team([
        { userId: 'h1', role: 'HR' },
        { userId: 'j1', role: 'JUNIOR' },
      ]),
    })
    const impersonated = {
      id: 'imp-as',
      role: 'ADMIN',
      impersonatorId: 'real-op',
    } as unknown as SessionUser
    await removeTeamMember(m.deps, 'T-5', 'j1', impersonated)

    expect(m.updates).toHaveLength(1)
    expect(m.updates[0]!.table).toBe(teamMembers)
    const set = m.updates[0]!.set as { leftAt: Date }
    expect(Object.keys(set)).toEqual(['leftAt'])
    expect(set.leftAt).toBeInstanceOf(Date)
    const q = render(m.updates[0]!.where)
    expect(q.sql).toBe(
      '("team_members"."team_id" = $1 and "team_members"."user_id" = $2 and "team_members"."left_at" is null)',
    )
    expect(q.params).toEqual(['T-5', 'j1'])

    expect(m.record).toHaveBeenCalledTimes(1)
    expect(m.record.mock.calls[0]![0]).toEqual({
      actorId: 'real-op',
      targetId: 'T-5',
      action: 'team_member_removed',
      changes: {
        userId: { before: 'j1', after: null },
        role: { before: 'JUNIOR', after: null },
      },
    })
    expect(m.record.mock.calls[0]![1]).toBe(m.tx)
  })

  it('audit role is null for a member row with no joined user; actor is the caller when not impersonating', async () => {
    const m = makeDeps({ team: team([{ userId: 'ghost', role: null }]) })
    await removeTeamMember(m.deps, 'T1', 'ghost', admin)
    expect(m.record.mock.calls[0]![0]).toEqual({
      actorId: 'admin-1',
      targetId: 'T1',
      action: 'team_member_removed',
      changes: {
        userId: { before: 'ghost', after: null },
        role: { before: null, after: null },
      },
    })
  })
})
