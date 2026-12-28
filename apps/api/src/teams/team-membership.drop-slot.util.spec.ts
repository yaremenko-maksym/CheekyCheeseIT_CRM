import { describe, expect, it, vi } from 'vitest'
import { isExclusivelyMine } from '../common/manager-scope'
import { teamMembers, teams, users } from '../database/schema'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import {
  LEFT,
  admin,
  dropTeam,
  makeDeps,
  manager,
  refusal,
  render,
  team,
} from '../test/__test-helpers__/team-membership-deps'
import { lockTiesOf } from '../users/archive-scope-lock.util'
import { lockTeamActor } from './team-access.util'
import { addTeamMember } from './team-membership.util'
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

// Moved from team-membership.util.spec.ts (review round 6, CR6-L-1): the DROP-team slot guard.
describe('addTeamMember', () => {
  // The team row the drop guard reads under its lock: live, the MANAGER's (round 5, SO-R4-2).
  const LIVE_TEAM = { archivedAt: null, managerId: 'mgr-1' }

  const ROSTER = [
    { userId: 'd0', role: 'DROP' },
    { userId: 'd-left', role: 'DROP', leftAt: LEFT },
    { userId: 'hr-2', role: 'HR' },
    { userId: 'gone', role: null },
  ]
  const hr = { id: 'hr-2', role: 'HR' } as typeof admin
  const WITH_SENIOR = [
    ...ROSTER,
    { userId: 's0', role: 'SENIOR' },
    { userId: 's-left', role: 'SENIOR', leftAt: LEFT },
  ]
  it.each([
    ['a JUNIOR, a regular team', 'JUNIOR', admin, team(ROSTER), [['u1', 'share']]],
    ['a DROP, a regular team', 'DROP', admin, team(ROSTER), [['u1', 'share']]],
    ['a SENIOR, a regular team', 'SENIOR', admin, team(ROSTER), [['u1', 'no key update']]],
    [
      'a JUNIOR, a drop team',
      'JUNIOR',
      admin,
      dropTeam(ROSTER),
      [
        ['d0', 'update'],
        ['u1', 'share'],
      ],
    ],
    [
      'a DROP, a drop team',
      'DROP',
      admin,
      dropTeam(ROSTER),
      [
        ['d0', 'update'],
        ['u1', 'update'],
      ],
    ],
    [
      'a JUNIOR added by a MANAGER',
      'JUNIOR',
      manager,
      team(ROSTER, 'Team A', 'mgr-1'),
      [['u1', 'update']],
    ],
    // The notification of the add names the team's senior: an HR and a MANAGER take his row here.
    [
      'a JUNIOR added by an HR, a team with a senior',
      'JUNIOR',
      hr,
      team(WITH_SENIOR),
      [
        ['s0', 'key share'],
        ['u1', 'share'],
      ],
    ],
    [
      'a JUNIOR added by a MANAGER, a drop team with a senior',
      'JUNIOR',
      manager,
      dropTeam(WITH_SENIOR, 'mgr-1'),
      [
        ['d0', 'update'],
        ['s0', 'key share'],
        ['u1', 'update'],
      ],
    ],
    [
      'a JUNIOR added by an ADMIN, a team with a senior',
      'JUNIOR',
      admin,
      team(WITH_SENIOR),
      [['u1', 'share']],
    ],
  ])(
    'the first lock takes the session user with every user row of the add: %s',
    async (_l, role, actor, target, others) => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const refused = new Error('refused under the lock')
      vi.mocked(lockTeamActor).mockReset().mockRejectedValueOnce(refused)
      const m = makeDeps({ team: target, user: { role } })
      await expect(addTeamMember(m.deps, 'T1', 'u1', actor)).rejects.toBe(refused)
      expect(vi.mocked(lockTeamActor).mock.calls).toEqual([
        [m.tx, actor, others, ['ADMIN', 'HR', 'MANAGER']],
      ])
      expect(m.txSelects).toEqual([])
      expect(m.inserts).toEqual([])
    },
  )

  it.each([
    ['a drop to a drop team', dropTeam([], 'mgr-1'), 'DROP'],
    ['a drop to a regular team', team([], 'Team A', 'mgr-1'), 'DROP'],
  ])(
    'a MANAGER adds %s: the ties are locked after the team row, before the exclusivity check',
    async (_l, target, role) => {
      let tied = false
      vi.mocked(isExclusivelyMine)
        .mockReset()
        .mockImplementation(async () => !tied)
      const m = makeDeps({
        team: target,
        user: { role, displayName: 'D' },
        txRows: [[{ archivedAt: null }], [LIVE_TEAM]],
      })
      vi.mocked(lockTiesOf)
        .mockReset()
        .mockImplementationOnce(async () => {
          expect(m.txSelects.map((r) => r.table)).toEqual([users, teams])
          tied = true
        })
      await expect(addTeamMember(m.deps, 'T1', 'u1', manager)).rejects.toMatchObject(
        refusal(403, 'MANAGER_USER_NOT_EXCLUSIVE'),
      )
      expect(vi.mocked(lockTiesOf).mock.calls).toEqual([[m.tx, ['u1']]])
      expect(m.inserts).toHaveLength(0)
    },
  )

  it('an ADMIN adds a drop to a drop team: no ties locked', async () => {
    vi.mocked(lockTiesOf).mockReset()
    const m = makeDeps({
      team: dropTeam([]),
      user: { role: 'DROP', displayName: 'D' },
      txRows: [[{ archivedAt: null }], [LIVE_TEAM]],
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.inserts).toHaveLength(1)
    expect(lockTiesOf).not.toHaveBeenCalled()
  })

  // Review round 3 on PR #1559 (SO-R2-1 / CR3-M-1): a regular team (his manager's, OQ-7) takes any
  // number of drops; the one-drop guard is for DROP teams only, so it never reads the drops there.
  // Round 6 (SO-R5-1/2): a MANAGER's add still takes the user and team locks; round 8 (SO-R7-E1,
  // CR8-M-1): then reads the team's active members under them, and nothing more.
  it.each([
    // #1690 (SR-L-1, SR-L-5): the ADMIN's add locks the joining user's own row, then the team row
    // to re-read `archivedAt`, and nothing more.
    [
      'the ADMIN',
      admin,
      [
        [users, 'share'],
        [teams, 'key share'],
      ],
    ],
    [
      'a MANAGER',
      manager,
      [
        [users, 'update'],
        [teams, 'update'],
        [teamMembers, undefined],
      ],
    ],
  ])(
    '%s adds a second drop to a regular team: written, no drop guard',
    async (_l, actor, locks) => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const m = makeDeps({
        team: team([{ userId: 'd0', role: 'DROP' }], 'Team A', 'mgr-1'),
        user: { role: 'DROP', displayName: 'D' },
        // The MANAGER path reads the first three, the ADMIN path two; the last would refuse, were the
        // drop guard to run.
        txRows: [[{ role: 'DROP' }], [LIVE_TEAM], [{ userId: 'd0' }], [{ teamId: 'T9' }]],
      })
      await addTeamMember(m.deps, 'T1', 'u1', actor)
      expect(m.inserts).toEqual([{ table: teamMembers, values: [{ teamId: 'T1', userId: 'u1' }] }])
      expect(m.txSelects.map((r) => [r.table, r.lock])).toEqual(locks)
    },
  )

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
    expect(m.inserts).toEqual([{ table: teamMembers, values: [{ teamId: 'T1', userId: 'u1' }] }])
    expect(vi.mocked(isExclusivelyMine)).toHaveBeenLastCalledWith({ db: m.tx }, 'mgr-1', 'u1')
  })

  // Round 6 (SO-R5-1): the drop got a tie to another senior or manager between the check and the lock.
  it('a MANAGER whose drop is no longer exclusively his under the lock: 403, nothing written', async () => {
    const m = makeDeps({
      team: dropTeam([], 'mgr-1'),
      user: DROP_USER,
      txRows: [[{ role: 'DROP', archivedAt: null }], [LIVE_TEAM]],
    })
    vi.mocked(isExclusivelyMine)
      .mockReset()
      .mockImplementation(async (h) => (h.db as unknown) !== m.tx)
    await expect(addTeamMember(m.deps, 'T1', 'u1', manager)).rejects.toMatchObject(
      refusal(403, 'MANAGER_USER_NOT_EXCLUSIVE'),
    )
    expect(m.txSelects).toHaveLength(2) // the drop-count read never ran
    expect(m.inserts).toHaveLength(0)
    expect(m.createManyInTx).not.toHaveBeenCalled()
  })

  it('the drop guard locks the user row, then the team row, then reads both conditions', async () => {
    // Round 6 (SO-R5-1): the under-lock exclusivity check is the MANAGER's; the ADMIN never runs it.
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(false)
    const m = makeDeps({
      team: dropTeam([]),
      user: DROP_USER,
      txRows: [[{ role: 'DROP' }], [LIVE_TEAM]],
    })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.inserts).toHaveLength(1)
    expect(isExclusivelyMine).not.toHaveBeenCalled()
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

  // Round 11 (SR-R11-M-1): a non-DROP add to a drop team runs no drop-slot guard, but locks the
  // team's drop user row (and the joining user's own row before it) before the insert, notify and
  // mark: drop archive locks that row first, then the team row.
  // A SENIOR joins under the stronger team lock, and the team's active senior is re-read under it.
  it.each([
    { role: 'HR', userLock: 'share', teamLock: 'key share', reads: 3 },
    { role: 'SENIOR', userLock: 'no key update', teamLock: 'no key update', reads: 4 },
  ])(
    'an ADMIN add of a $role to a drop team locks the drop row before the team row',
    async ({ role, userLock, teamLock, reads }) => {
      vi.mocked(markSeniorDirty).mockClear()
      const m = makeDeps({
        team: dropTeam([{ userId: 'd0', role: 'DROP' }]),
        user: { id: 'u1', role, displayName: 'H' },
      })
      const insert = vi.fn(m.tx.insert)
      Object.assign(m.tx, { insert })
      await addTeamMember(m.deps, 'T1', 'u1', admin)
      expect(m.txSelects).toHaveLength(reads)
      const [own, drop, joined] = m.txSelects
      expect(own).toMatchObject({ table: users, fields: ['role', 'archivedAt'], lock: userLock })
      expect(render(own!.where!)).toMatchObject({ sql: '"users"."id" = $1', params: ['u1'] })
      expect(drop).toMatchObject({
        table: users,
        join: teamMembers,
        fields: ['id'],
        lock: 'update',
        lockOf: users,
      })
      expect(render(drop!.where!)).toMatchObject({
        sql: '("team_members"."team_id" = $1 and "team_members"."left_at" is null and "users"."role" = $2)',
        params: ['T1', 'DROP'],
      })
      expect(joined).toMatchObject({ table: teams, fields: ['archivedAt'], lock: teamLock })
      expect(render(joined!.where!)).toMatchObject({ sql: '"teams"."id" = $1', params: ['T1'] })
      const order = [
        ...m.tx.select.mock.invocationCallOrder,
        insert.mock.invocationCallOrder[0]!,
        m.createManyInTx.mock.invocationCallOrder[0]!,
        vi.mocked(markSeniorDirty).mock.invocationCallOrder[0]!,
      ]
      expect(order).toHaveLength(reads + 3)
      expect(order).toEqual([...order].sort((a, b) => a - b))
      expect(m.inserts).toHaveLength(1)
    },
  )

  it('an ADMIN add of a SENIOR is refused when another senior joined before the team lock', async () => {
    const m = makeDeps({
      team: dropTeam([{ userId: 'd0', role: 'DROP' }]),
      user: { id: 'u1', role: 'SENIOR', displayName: 'S' },
      txRows: [[{ archivedAt: null }], [{ id: 'd0' }], [{ archivedAt: null }], [{ userId: 's0' }]],
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_ALREADY_HAS_SENIOR'),
    )
    expect(m.inserts).toHaveLength(0)
    const senior = m.txSelects[3]!
    expect(senior).toMatchObject({ table: teamMembers, join: users, fields: ['userId'] })
    expect(render(senior.where!)).toMatchObject({
      sql: '("team_members"."team_id" = $1 and "users"."role" = $2 and "team_members"."left_at" is null)',
      params: ['T1', 'SENIOR'],
    })
  })

  // #1690 (SR-H-2): the senior's own row first, then the memberships are read again under it.
  it.each([
    ['another regular team, joined before the lock', [{ id: 'row-s1' }], 'refused'],
    ['no other regular team', [], 'written'],
  ])('an ADMIN add of a SENIOR on %s', async (_l, others, result) => {
    const m = makeDeps({
      team: team([]),
      user: { id: 'u1', role: 'SENIOR', displayName: 'S' },
      txRows: [[{ archivedAt: null }], [{ archivedAt: null }], [], others],
    })
    const outcome = await addTeamMember(m.deps, 'T1', 'u1', admin).then(
      () => 'written',
      (e: { status: number; response: { code: string } }) => {
        expect(e).toMatchObject(refusal(400, 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM'))
        return 'refused'
      },
    )
    expect(outcome).toBe(result)
    expect(m.inserts).toHaveLength(result === 'written' ? 1 : 0)
    expect(m.txSelects).toMatchObject([
      { table: users, lock: 'no key update' },
      { table: teams, lock: 'no key update' },
      { table: teamMembers, join: users },
      { table: teamMembers, join: teams },
    ])
    expect(render(m.txSelects[3]!.where!)).toMatchObject({
      sql: '(("team_members"."user_id" = $1 and "team_members"."left_at" is null) and "teams"."type" <> $2)',
      params: ['u1', 'DROP'],
    })
  })

  it('an add of a user whose role changed before the lock: 409, nothing written', async () => {
    const m = makeDeps({
      team: team([]),
      user: { id: 'u1', role: 'HR', displayName: 'H' },
      txRows: [[{ role: 'SENIOR', archivedAt: null }]],
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(409, 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'),
    )
    expect(m.txSelects).toHaveLength(1)
    expect(m.inserts).toHaveLength(0)
  })

  it('an add to a regular team takes no drop-row lock, only the joining user’s and the team’s', async () => {
    const m = makeDeps({ team: team([]), user: { id: 'u1', role: 'HR', displayName: 'H' } })
    await addTeamMember(m.deps, 'T1', 'u1', admin)
    expect(m.inserts).toHaveLength(1)
    expect(m.txSelects).toMatchObject([
      { table: users, lock: 'share' },
      { table: teams, lock: 'key share' },
    ])
  })

  // #1690 (SR-L-5): the ADMIN/HR branch had no archived-team check at all.
  it.each([
    ['insert', undefined],
    ['reactivation', { id: 'tm-1', leftAt: LEFT }],
  ])('an ADMIN add to an archived team, %s: 400, nothing written', async (_l, existing) => {
    const m = makeDeps({
      team: team([]),
      user: { id: 'u1', role: 'HR', displayName: 'H' },
      existing,
      txRows: [[{ archivedAt: null }], [{ archivedAt: LEFT }]],
    })
    await expect(addTeamMember(m.deps, 'T1', 'u1', admin)).rejects.toMatchObject(
      refusal(400, 'TEAM_ALREADY_ARCHIVED'),
    )
    expect(m.inserts).toHaveLength(0)
    expect(m.updates).toHaveLength(0)
    expect(m.createManyInTx).not.toHaveBeenCalled()
  })
})
