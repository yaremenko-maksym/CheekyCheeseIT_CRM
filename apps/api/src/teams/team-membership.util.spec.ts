import { ForbiddenException } from '@nestjs/common'
import type { SQL } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'
import { isExclusivelyMine } from '../common/manager-scope'
import { RestartTransaction } from '../database/pg-errors'
import { projectMembers, teamMembers, teams, users } from '../database/schema'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import {
  LEFT,
  type M,
  admin,
  dropTeam,
  makeDeps,
  manager,
  refusal,
  render,
  team,
} from '../test/__test-helpers__/team-membership-deps'
import { MEMBER_ROLES } from './team-access.util'
import { MEMBER_TARGET_ROLES, addTeamMember, removeTeamMember } from './team-membership.util'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')
// manager-role plan PR 3 p2a: the "exclusively his" query is proven in common/manager-scope.
vi.mock('../common/manager-scope', () => ({ isExclusivelyMine: vi.fn() }))
// The first lock is proven in team-access.util.spec, the ties' in users/archive-scope-lock.util.spec.
vi.mock('./team-access.util', async (original) => ({
  ...(await original<typeof import('./team-access.util')>()),
  lockTeamActor: vi.fn(),
}))
vi.mock('../users/archive-scope-lock.util', async (original) => ({
  ...(await original<typeof import('../users/archive-scope-lock.util')>()),
  lockTiesOf: vi.fn(),
}))

const hr = { id: 'hr-1', role: 'HR' } as unknown as SessionUser
const senior = { id: 'sen-1', role: 'SENIOR' } as unknown as SessionUser
const WITH = { members: { with: { user: true } } }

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
    await expect(addTeamMember(m.deps, 'T1', 'U-9', hr)).rejects.toMatchObject(
      refusal(404, 'USER_NOT_FOUND'),
    )
    const q = render((m.usersFind.mock.calls[0]![0] as { where: SQL }).where)
    expect(q.sql).toBe('"users"."id" = $1')
    expect(q.params).toEqual(['u-9'])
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
  // SR-R10-M-1: the senior's advisory lock (dirty mark) comes after the membership write AND the
  // notification insert (which locks each recipient's user row), never before either.
  it.each([
    ['a fresh member', { existing: undefined }],
    ['a reactivated member', { existing: { id: 'row-u1', userId: 'u1', leftAt: LEFT } }],
  ])('marks the senior dirty last, after write and notify (%s)', async (_name, extra) => {
    vi.mocked(markSeniorDirty).mockClear()
    const m = makeDeps({
      team: team([]),
      user: { id: 'u1', role: 'SENIOR', displayName: 'U' },
      ...extra,
    })
    const insert = vi.fn(m.tx.insert)
    const update = vi.fn(m.tx.update)
    Object.assign(m.tx, { insert, update })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    const write = [...insert.mock.invocationCallOrder, ...update.mock.invocationCallOrder]
    // SO-R11-L-1: the notification insert itself (`createManyInTx`, inside the `emitInTx` callback).
    const notified = m.createManyInTx.mock.invocationCallOrder
    const marked = vi.mocked(markSeniorDirty).mock.invocationCallOrder
    expect(write).toHaveLength(1)
    expect(notified).toHaveLength(1)
    expect(marked).toHaveLength(1)
    expect(write[0]!).toBeLessThan(notified[0]!)
    expect(notified[0]!).toBeLessThan(marked[0]!)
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
    // A JUNIOR reads `project_members` only (backlog 406), never the active `team_members` rows.
    expect(m.reads.map((r) => r.table)).toEqual([projectMembers])
    expect(m.transaction).toHaveBeenCalledTimes(1)
  })

  describe('MANAGER (manager-role plan PR 3 p2a, design §5)', () => {
    const mine = () => team([], 'Team A', 'mgr-1')
    // Round 6 (SO-R5-1/2): the user row, then his live team row, locked inside the transaction.
    // Round 7 (CR7-L-1): the user row lock reads the role, still the one read before the transaction.
    const LIVE_TEAM = { archivedAt: null, managerId: 'mgr-1', type: 'SENIOR' }
    // Round 8 (SO-R7-E1, CR8-M-1): then the team's active members, read under the team lock.
    const locked = (role = 'JUNIOR', t: unknown = LIVE_TEAM, members: unknown[] = []) => [
      [{ role }],
      [t],
      members,
    ]
    const addAsManager = async (
      role: string,
      exclusive = true,
      t: unknown = mine(),
      txRows: unknown[][] = locked(role),
    ) => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(exclusive)
      const m = makeDeps({ team: t, user: { id: 'u1', role, displayName: 'U' }, txRows })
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
        expect(vi.mocked(isExclusivelyMine).mock.calls).toEqual([
          [{ db: m.deps.db }, 'mgr-1', 'u1'],
          [{ db: m.tx }, 'mgr-1', 'u1'],
        ])
        const [userLock, teamLock, ...rest] = m.txSelects
        expect(userLock).toMatchObject({
          fields: ['role', 'archivedAt'],
          table: users,
          lock: 'update',
        })
        expect(render(userLock!.where!)).toMatchObject({ sql: '"users"."id" = $1', params: ['u1'] })
        expect(teamLock).toMatchObject({
          fields: ['archivedAt', 'managerId', 'type'],
          table: teams,
          lock: 'update',
        })
        expect(render(teamLock!.where!)).toMatchObject({ sql: '"teams"."id" = $1', params: ['T1'] })
        // Round 7: under the locks a SENIOR is re-checked for another regular team (SO-R6-E1), a
        // JUNIOR for an active project (SO-R6-F1).
        const recheck = { SENIOR: [teamMembers], JUNIOR: [projectMembers] }[role] ?? []
        expect(rest.map((r) => r.table)).toEqual([teamMembers, ...recheck])
        const [members] = rest
        expect(members).toMatchObject({ fields: ['userId', 'role'], join: users })
        expect(render(members!.where!)).toMatchObject({
          sql: '("team_members"."team_id" = $1 and "team_members"."left_at" is null)',
          params: ['T1'],
        })
      }
    })

    it('starts again after a deadlock and adds him once', async () => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const user = { id: 'u1', role: 'JUNIOR', displayName: 'U' }
      const m = makeDeps({ team: mine(), user, txRows: locked() })
      m.transaction.mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: '40P01' }))
      await addTeamMember(m.deps, 'T1', 'u1', manager)
      expect(m.transaction).toHaveBeenCalledTimes(2)
      expect(m.inserts).toHaveLength(1)
    })

    // Round 7 (CR7-L-1): the role every check above used is the one read under the user row lock.
    it.each([
      ['the role changed', '409 FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', [[{ role: 'HR' }]]],
      ['the user row is gone', '404 USER_NOT_FOUND', [[]]],
    ])('under the user lock %s: %s, nothing written', async (_l, want, txRows) => {
      const { out, m } = await addAsManager('JUNIOR', true, mine(), [...txRows, [LIVE_TEAM]])
      expect(out).toBe(want)
      expect(m.inserts).toHaveLength(0)
      expect(m.updates).toHaveLength(0)
      expect(m.createManyInTx).not.toHaveBeenCalled()
    })

    // Round 7 (SO-R6-E1): two concurrent adds of one senior to two regular teams of his serialise on
    // the user row lock; the second sees the first membership and is refused.
    it('a SENIOR whose regular membership appeared before the lock: 400, nothing written', async () => {
      const { out, m } = await addAsManager('SENIOR', true, mine(), [
        ...locked('SENIOR'),
        [{ id: 'row-elsewhere' }],
      ])
      expect(out).toBe('400 TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM')
      const check = m.txSelects[3]!
      expect(check).toMatchObject({ table: teamMembers, join: teams })
      expect(render(check.where!)).toMatchObject({
        sql: '(("team_members"."user_id" = $1 and "team_members"."left_at" is null) and "teams"."type" <> $2)',
        params: ['u1', 'DROP'],
      })
      expect(m.inserts).toHaveLength(0)
      expect(m.createManyInTx).not.toHaveBeenCalled()
    })

    // Round 7 (SO-R6-F1): a JUNIOR put on a project between the pre-check and the lock is refused.
    it('a JUNIOR whose active project appeared before the lock: 400, nothing written', async () => {
      const { out, m } = await addAsManager('JUNIOR', true, mine(), [...locked(), [{ id: 'pm-1' }]])
      expect(out).toBe('400 JUNIOR_ALREADY_ON_ANOTHER_PROJECT')
      const check = m.txSelects[3]!
      expect(check).toMatchObject({ table: projectMembers, fields: ['id'] })
      expect(render(check.where!)).toMatchObject({
        sql: '("project_members"."user_id" = $1 and "project_members"."left_at" is null)',
        params: ['u1'],
      })
      expect(m.inserts).toHaveLength(0)
      expect(m.createManyInTx).not.toHaveBeenCalled()
    })

    // Round 11 (SR-R11-M-1): on a DROP team the senior's row, then the team's drop row, then the
    // team row; then insert, notify and mark. No regular-team re-check under the locks.
    it('a SENIOR added to his DROP team: senior, drop, team locks, then write, notify, mark', async () => {
      vi.mocked(markSeniorDirty).mockClear()
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const m = makeDeps({
        team: dropTeam([], 'mgr-1'),
        user: { id: 'u1', role: 'SENIOR', displayName: 'U' },
        txRows: [
          [{ role: 'SENIOR' }],
          [{ id: 'd0' }],
          [{ ...LIVE_TEAM, type: 'DROP' }],
          [],
          [{ id: 'row-elsewhere' }],
        ],
      })
      const insert = vi.fn(m.tx.insert)
      Object.assign(m.tx, { insert })
      const out = await addTeamMember(m.deps, 'T1', 'u1', manager).then(
        () => 'ADDED',
        (e: { status?: number; response?: { code?: string } }) => `${e.status} ${e.response?.code}`,
      )
      expect(out).toBe('ADDED')
      const [own, drop, lockedTeam] = m.txSelects
      expect(m.txSelects).toHaveLength(4)
      expect(own).toMatchObject({ table: users, lock: 'update' })
      expect(drop).toMatchObject({
        table: users,
        join: teamMembers,
        fields: ['id'],
        lock: 'update',
        lockOf: users,
        // G3: on a team with two drops, two adds lock them in one order.
        order: users.id,
      })
      expect(render(drop!.where!).params).toEqual(['T1', 'DROP'])
      expect(lockedTeam).toMatchObject({ table: teams, lock: 'update' })
      expect(m.inserts).toHaveLength(1)
      const order = [
        ...m.tx.select.mock.invocationCallOrder,
        insert.mock.invocationCallOrder[0]!,
        m.createManyInTx.mock.invocationCallOrder[0]!,
        vi.mocked(markSeniorDirty).mock.invocationCallOrder[0]!,
      ]
      expect(order).toHaveLength(7)
      expect(order).toEqual([...order].sort((a, b) => a - b))
    })

    // Round 8 (SO-R7-E1, CR8-M-1): two concurrent adds to one team serialise on the team lock; the
    // second sees the first's row among the team's active members and is refused.
    it.each([
      [
        'SENIOR',
        'another senior',
        [{ userId: 'sen-2', role: 'SENIOR' }],
        '400 TEAM_ALREADY_HAS_SENIOR',
      ],
      ['JUNIOR', 'his own row', [{ userId: 'u1', role: 'JUNIOR' }], '400 TEAM_USER_ALREADY_MEMBER'],
      ['HR', 'his own row', [{ userId: 'u1', role: 'HR' }], '400 TEAM_USER_ALREADY_MEMBER'],
    ])(
      'a %s add when %s appeared before the team lock: %s, nothing written',
      async (role, _l, rows, want) => {
        const { out, m } = await addAsManager(role, true, mine(), locked(role, LIVE_TEAM, rows))
        expect(out).toBe(want)
        expect(m.txSelects).toHaveLength(3)
        expect(m.inserts).toHaveLength(0)
        expect(m.updates).toHaveLength(0)
        expect(m.createManyInTx).not.toHaveBeenCalled()
      },
    )

    // SO-R9-M1: an uppercase body uuid must match the lowercase uuid Postgres returns for the member.
    it('an uppercase userId already active on the team: 400 TEAM_USER_ALREADY_MEMBER, nothing written', async () => {
      const m = makeDeps({
        team: mine(),
        user: { id: 'u1', role: 'JUNIOR', displayName: 'U' },
        txRows: locked('JUNIOR', LIVE_TEAM, [{ userId: 'u1', role: 'JUNIOR' }]),
      })
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      await expect(addTeamMember(m.deps, 'T1', 'U1', manager)).rejects.toMatchObject(
        refusal(400, 'TEAM_USER_ALREADY_MEMBER'),
      )
      expect(m.txSelects).toHaveLength(3)
      expect(m.inserts).toHaveLength(0)
      expect(m.updates).toHaveLength(0)
      expect(m.createManyInTx).not.toHaveBeenCalled()
    })

    it('another senior on the team does not block a JUNIOR / HR add under the lock', async () => {
      for (const role of ['JUNIOR', 'HR']) {
        const senior = [{ userId: 'sen-2', role: 'SENIOR' }]
        const { out } = await addAsManager(role, true, mine(), locked(role, LIVE_TEAM, senior))
        expect(out, role).toBe('ADDED')
      }
    })

    it('an active non-senior member does not block a SENIOR add under the lock', async () => {
      const hrRow = [{ userId: 'hr-2', role: 'HR' }]
      const { out } = await addAsManager('SENIOR', true, mine(), locked('SENIOR', LIVE_TEAM, hrRow))
      expect(out).toBe('ADDED')
    })

    // Round 6 (SO-R5-1/2): what was checked before the transaction may have changed by the lock.
    it.each([
      ['the team row is gone', '404 TEAM_NOT_FOUND', locked().slice(0, 1).concat([[]])],
      [
        'the team went to another manager',
        '403 MANAGER_TEAM_OUT_OF_SCOPE',
        locked('JUNIOR', { ...LIVE_TEAM, managerId: 'mgr-2' }),
      ],
      [
        'the team was archived',
        '403 MANAGER_TEAM_OUT_OF_SCOPE',
        locked('JUNIOR', { ...LIVE_TEAM, archivedAt: LEFT }),
      ],
    ])('under the locks %s: %s, nothing written', async (_l, want, txRows) => {
      const { out, m } = await addAsManager('JUNIOR', true, mine(), txRows)
      expect(out).toBe(want)
      expect(m.inserts).toHaveLength(0)
      expect(m.createManyInTx).not.toHaveBeenCalled()
    })

    it.each([
      ['a fresh add', undefined],
      ['a reactivation', { id: 'row-u1', leftAt: LEFT }],
    ])(
      '%s of a user tied elsewhere by the lock: 403 MANAGER_USER_NOT_EXCLUSIVE, nothing written',
      async (_l, existing) => {
        const m = makeDeps({
          team: mine(),
          user: { id: 'u1', role: 'JUNIOR', displayName: 'U' },
          txRows: locked(),
          existing,
        })
        // Exclusive when asked before the transaction, no longer when asked under the locks.
        vi.mocked(isExclusivelyMine)
          .mockReset()
          .mockImplementation(async (h) => (h.db as unknown) !== m.tx)
        await expect(addTeamMember(m.deps, 'T1', 'u1', manager)).rejects.toMatchObject(
          refusal(403, 'MANAGER_USER_NOT_EXCLUSIVE'),
        )
        expect(vi.mocked(isExclusivelyMine)).toHaveBeenLastCalledWith({ db: m.tx }, 'mgr-1', 'u1')
        expect(m.inserts).toHaveLength(0)
        expect(m.updates).toHaveLength(0)
        expect(m.createManyInTx).not.toHaveBeenCalled()
      },
    )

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
      expect(foreign.updates).toEqual([])
      expect(foreign.record).not.toHaveBeenCalled()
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

  it('the team SENIOR added again is told he is already a member (backlog 568)', async () => {
    const m = makeDeps({
      team: team([{ userId: 'u1', role: 'SENIOR' }]),
      user: { role: 'SENIOR' },
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_USER_ALREADY_MEMBER'),
    )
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

  // Backlog 406: one bounded `project_members` lookup instead of loading every project.
  it('400 JUNIOR_ALREADY_ON_ANOTHER_PROJECT when the junior has an active project row', async () => {
    const m = makeDeps({
      team: team([]),
      user: { role: 'JUNIOR' },
      projectRows: [{ id: 'pm-1' }],
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'JUNIOR_ALREADY_ON_ANOTHER_PROJECT'),
    )
    expect(m.inserts).toHaveLength(0)
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('a junior with no active project row (only left ones, or none) may be added: one bounded query', async () => {
    const m = makeDeps({ team: team([]), user: { role: 'JUNIOR', displayName: 'J' } })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    const projectReads = m.reads.filter((r) => r.table === projectMembers)
    expect(projectReads).toHaveLength(1)
    expect(render(projectReads[0]!.where!)).toMatchObject({
      sql: '("project_members"."user_id" = $1 and "project_members"."left_at" is null)',
      params: ['u1'],
    })
    expect(m.inserts).toHaveLength(1)
  })

  // Round 15 of S5: a project may take him between the check above and the lock on his row.
  it.each([
    ['ADMIN', admin, 'key share'],
    ['HR', hr, 'share'],
  ])(
    '%s: 400 for a JUNIOR who is on a project by the time his row is locked',
    async (_r, actor, teamLock) => {
      const m = makeDeps({
        team: team([{ userId: 'hr-1', role: 'HR' }]),
        user: { role: 'JUNIOR', displayName: 'J' },
        projectRows: [],
        txRows: [[{ archivedAt: null }], [{ archivedAt: null }], [{ id: 'pm-1' }]],
      })
      await expect(addTeamMember(m.deps, 'T1', 'u1', actor)).rejects.toMatchObject(
        refusal(400, 'JUNIOR_ALREADY_ON_ANOTHER_PROJECT'),
      )
      expect(m.txSelects.map((s) => [s.table, s.lock])).toEqual([
        [users, 'share'],
        [teams, teamLock],
        [projectMembers, undefined],
      ])
      expect(render(m.txSelects[2]!.where!).params).toEqual(['u1'])
      expect(m.inserts).toHaveLength(0)
      expect(m.emitInTx).not.toHaveBeenCalled()
    },
  )

  it('does not look up projects for a non-JUNIOR user', async () => {
    const m = makeDeps({ team: team([]), user: { role: 'HR', displayName: 'H' } })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.reads.filter((r) => r.table === projectMembers)).toHaveLength(0)
    expect(m.txSelects.filter((s) => s.table === projectMembers)).toHaveLength(0)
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
    expect(q.sql).toBe('("team_members"."id" = $1 and "team_members"."left_at" is not null)')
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

  it('400 TEAM_USER_ALREADY_MEMBER when another add brought him back first: nobody is told', async () => {
    const m = makeDeps({
      team: team([]),
      user: { role: 'HR', displayName: 'Back Again' },
      existing: { id: 'row-9', leftAt: LEFT },
      alreadyBack: true,
    })
    const marksBefore = vi.mocked(markSeniorDirty).mock.calls.length
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_USER_ALREADY_MEMBER'),
    )
    expect(m.inserts).toHaveLength(0)
    expect(m.emitInTx).not.toHaveBeenCalled()
    expect(vi.mocked(markSeniorDirty).mock.calls).toHaveLength(marksBefore)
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
    expect(m.inserts).toEqual([{ table: teamMembers, values: [{ teamId: 'T9', userId: 'u7' }] }])
    expect(m.emitInTx.mock.calls[0]![0]).toBe(m.tx)
    // r5 4.6 S5: the roster dirty row is enqueued on the SAME transaction handle as the insert.
    expect(vi.mocked(markSeniorDirty).mock.calls.at(-1)).toEqual([m.tx, 'u7', 'senior.team'])
  })

  // SR-H-1 and CR-L-1 of #1716: an edit of the HR list may commit while the add waits for the team
  // row, or before its retry.
  describe('the members read again under the team lock', () => {
    const before = team([
      { userId: 'hr-1', role: 'HR' },
      { userId: 'hr-2', role: 'HR' },
    ])
    const hr2 = [before.members[1]]
    const user = { role: 'JUNIOR', displayName: 'U' }

    it.each([
      ['a fresh member', undefined],
      ['a reactivated member', { id: 'row-u1', userId: 'u1', leftAt: LEFT }],
    ])('an HR who is no longer one of them: 403, nothing written (%s)', async (_name, existing) => {
      const m = makeDeps({ team: before, user, existing, lockedMembers: hr2 })
      await expect(addTeamMember(m.deps, 'T1', 'u1', hr)).rejects.toBeInstanceOf(ForbiddenException)
      expect([m.inserts, m.updates]).toEqual([[], []])
      expect(m.emitInTx).not.toHaveBeenCalled()
      // Read after the last row lock, the team's.
      expect(m.txSelects.filter((s) => s.lock).at(-1)).toMatchObject({
        table: teams,
        lock: 'share',
      })
      expect(m.tx.select.mock.invocationCallOrder.at(-1)!).toBeLessThan(
        m.txMembersFind.mock.invocationCallOrder[0]!,
      )
      const arg = m.txMembersFind.mock.calls[0]![0] as { where: SQL; with: unknown }
      expect(render(arg.where)).toMatchObject({
        sql: '("team_members"."team_id" = $1 and "team_members"."left_at" is null)',
        params: ['T1'],
      })
      expect(arg.with).toEqual({ user: true })
    })

    it('an ADMIN needs no row, and only who is still a member is told', async () => {
      const m = makeDeps({ team: before, user, lockedMembers: hr2 })
      await addTeamMember(m.deps, 'T1', 'u1', admin)
      const told = m.createManyInTx.mock.calls[0]![1] as Array<{ userId: string }>
      expect(told.map((n) => n.userId)).toEqual(['u1', 'hr-2'])
    })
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
    expect(m.updates).toEqual([])
    expect(m.record).not.toHaveBeenCalled()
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
    expect(m.updates).toEqual([])
    expect(m.record).not.toHaveBeenCalled()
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
    expect(m.transaction).toHaveBeenCalledTimes(1)
  })

  it('an HR whose user row is not locked yet: starts again, and the second pass locks it', async () => {
    const h1: M = { userId: 'h1', role: 'HR' }
    const m = makeDeps({ team: team([h1, { userId: 'h2', role: 'HR' }]) })
    m.teamsFind.mockResolvedValueOnce(team([h1])) // `h2` joins after the first read
    await removeTeamMember(m.deps, 'T1', 'h1', admin)
    expect(m.transaction).toHaveBeenCalledTimes(2)
    expect(m.updates).toHaveLength(1)
    const locks = m.txSelects.filter((s) => s.lock).map((s) => render(s.where!).params[0])
    expect(locks).toEqual(['admin-1', 'h1', 'T1', 'admin-1', 'h1', 'h2', 'T1'])
  })

  it('HRs that keep changing end the removal with 409, and nobody is removed', async () => {
    const m = makeDeps({})
    let reads = 0
    m.teamsFind.mockImplementation(async () => {
      reads += 1
      return team([
        { userId: 'h1', role: 'HR' },
        { userId: `h-${reads}`, role: 'HR' },
      ])
    })
    await expect(removeTeamMember(m.deps, 'T1', 'h1', admin)).rejects.toMatchObject(
      refusal(409, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'),
    )
    await expect(m.transaction.mock.results[0]!.value).rejects.toEqual(
      new RestartTransaction('the HRs of the team changed while the removal waited'),
    )
    expect(m.updates).toEqual([])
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

  // Backlog 501: the route accepts an uppercase uuid, the stored one is lowercase.
  it('an uppercase userId removes the member; the update and the audit row carry the stored id', async () => {
    const m = makeDeps({ team: team([{ userId: 'j1', role: 'JUNIOR' }]) })
    await removeTeamMember(m.deps, 'T1', 'J1', admin)
    expect(render(m.updates[0]!.where).params).toEqual(['T1', 'j1'])
    expect(m.record.mock.calls[0]![0]).toMatchObject({
      changes: { userId: { before: 'j1', after: null } },
    })
  })

  it('404 and no audit row when the row was closed since the read', async () => {
    const m = makeDeps({ team: team([{ userId: 'j1', role: 'JUNIOR' }]), alreadyBack: true })
    await expect(removeTeamMember(m.deps, 'T1', 'j1', admin)).rejects.toMatchObject(
      refusal(404, 'TEAM_MEMBER_NOT_FOUND'),
    )
    expect(m.record).not.toHaveBeenCalled()
  })

  it('locks the session user, the actor, the member and the HRs by id under share, then the team, and reads the team again', async () => {
    const m = makeDeps({})
    const heldAtRead: number[] = []
    m.teamsFind.mockImplementation(async () => {
      heldAtRead.push(m.txSelects.length)
      return team([
        { userId: 'j1', role: 'JUNIOR' },
        { userId: 'h1', role: 'HR' },
      ])
    })
    const as = { id: 'imp-as', role: 'ADMIN', impersonatorId: 'real-op' } as unknown as SessionUser
    await removeTeamMember(m.deps, 'T1', 'J1', as)
    expect(heldAtRead).toEqual([0, 5])
    expect(m.txSelects.map((s) => [s.table, s.lock, render(s.where!).params])).toEqual([
      [users, 'share', ['h1']],
      [users, 'share', ['imp-as']],
      [users, 'share', ['j1']],
      [users, 'share', ['real-op']],
      [teams, 'no key update', ['T1']],
    ])
    expect(m.txSelects[4]!.fields).toEqual(['id'])
    expect(m.updates).toHaveLength(1)
  })

  const roster: M[] = [
    { userId: 'hr-1', role: 'HR' },
    { userId: 'mgr', role: 'MANAGER' },
    { userId: 'j1', role: 'JUNIOR' },
    { userId: 's0', role: 'SENIOR' },
  ]

  it.each([
    ['has no team role', { role: 'JUNIOR' }, { status: 403, message: 'Forbidden' }],
    [
      'is archived',
      { role: 'ADMIN', archivedAt: LEFT },
      refusal(403, 'FORBIDDEN_INSUFFICIENT_ROLE'),
    ],
    [
      'is a MANAGER of another team',
      { role: 'MANAGER' },
      refusal(403, 'MANAGER_TEAM_OUT_OF_SCOPE'),
    ],
  ])('an ADMIN who %s by now removes nobody', async (_l, now, refused) => {
    const m = makeDeps({ team: team(roster), lockedUsers: { 'admin-1': now } })
    await expect(removeTeamMember(m.deps, 'T1', 'j1', admin)).rejects.toMatchObject(refused)
    expect(m.updates).toEqual([])
  })

  it('an ADMIN who is an HR of the team by now does not remove a MANAGER', async () => {
    const m = makeDeps({ team: team(roster) })
    const was = { id: 'hr-1', role: 'ADMIN' } as unknown as SessionUser
    await expect(removeTeamMember(m.deps, 'T1', 'mgr', was)).rejects.toMatchObject(
      refusal(403, 'TEAM_REMOVE_MANAGER_ADMIN_ONLY'),
    )
    expect(m.updates).toEqual([])
  })

  it('under impersonation the role of the impersonated user decides, not that of the operator', async () => {
    const m = makeDeps({ team: team(roster), lockedUsers: { 'imp-as': { role: 'JUNIOR' } } })
    const as = { id: 'imp-as', role: 'ADMIN', impersonatorId: 'admin-1' } as unknown as SessionUser
    await expect(removeTeamMember(m.deps, 'T1', 'j1', as)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(m.updates).toEqual([])
  })

  it('an HR who loses the membership while the call waits is refused', async () => {
    const m = makeDeps({ team: team(roster.slice(1)) })
    m.teamsFind.mockResolvedValueOnce(team(roster))
    await expect(removeTeamMember(m.deps, 'T1', 'j1', hr)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(m.updates).toEqual([])
  })

  it.each([
    ['an HR of another team', { id: 'hr-9', role: 'HR' }, 'j1', 403],
    ['a MANAGER of another team', { id: 'mgr-1', role: 'MANAGER' }, 'j1', 403],
    ['an HR who names a MANAGER', hr, 'mgr', 403],
    ['a caller who names a SENIOR', admin, 's0', 400],
    ['a caller who names someone outside the team', admin, 'nobody', 404],
  ])('%s is refused before any lock', async (_l, user, target, status) => {
    const m = makeDeps({ team: team(roster) })
    await expect(removeTeamMember(m.deps, 'T1', target, user as SessionUser)).rejects.toMatchObject(
      { status },
    )
    expect(m.txSelects).toEqual([])
  })

  it('starts again after a deadlock', async () => {
    const m = makeDeps({ team: team([{ userId: 'j1', role: 'JUNIOR' }]) })
    m.transaction.mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: '40P01' }))
    await removeTeamMember(m.deps, 'T1', 'j1', admin)
    expect(m.transaction).toHaveBeenCalledTimes(2)
    expect(m.updates).toHaveLength(1)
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
