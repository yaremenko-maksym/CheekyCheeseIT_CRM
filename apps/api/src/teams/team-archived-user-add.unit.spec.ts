/**
 * Backlog 503(b), owner decision: an ARCHIVED user (employment ended) is never added to a team, the
 * team twin of the projects refusal `assertCanAddMember` (`ARCHIVED_USER_CANNOT_JOIN_PROJECT`).
 *
 * `addTeamMember` checks the user row it already reads (fresh insert and reactivation alike), then
 * again on the user row every add locks inside the write (#1690, SR-L-1: FOR UPDATE on a MANAGER add,
 * FOR NO KEY UPDATE on a SENIOR, FOR SHARE otherwise), so an archive committed between the read and the lock is refused. The
 * locked cases keep the first read live and archive only the locked row: a passing first check must
 * not hide a removed second one. Writes are recorded, so "nothing written" is asserted, not assumed.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { isExclusivelyMine } from '../common/manager-scope'
import {
  LEFT,
  admin,
  dropTeam,
  makeDeps,
  manager,
  team,
} from '../test/__test-helpers__/team-membership-deps'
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

const hr = { id: 'hr-1', role: 'HR' } as unknown as SessionUser
const ARCHIVED = new Date('2026-12-01T00:00:00.000Z')
const LIVE_TEAM = { archivedAt: null, managerId: 'mgr-1', type: 'REGULAR' }

type Deps = ReturnType<typeof makeDeps>
async function outcome(m: Deps, actor: SessionUser): Promise<string> {
  return addTeamMember(m.deps, 'T1', 'u1', actor).then(
    () => 'ADDED',
    (e: { status?: number; response?: { code?: string } }) => `${e.status} ${e.response?.code}`,
  )
}
function expectNothingWritten(m: Deps): void {
  expect(m.inserts).toHaveLength(0)
  expect(m.updates).toHaveLength(0)
  expect(m.createManyInTx).not.toHaveBeenCalled()
}

describe('addTeamMember refuses an archived user (backlog 503b)', () => {
  const user = (role: string, archivedAt: Date | null) => ({
    id: 'u1',
    role,
    displayName: 'U',
    archivedAt,
  })

  it.each(['JUNIOR', 'HR', 'SENIOR', 'DROP', 'MANAGER'])(
    'ADMIN add of an archived %s: 400 ARCHIVED_USER_CANNOT_JOIN_TEAM, no transaction',
    async (role) => {
      const m = makeDeps({ team: team([]), user: user(role, ARCHIVED) })
      expect(await outcome(m, admin)).toBe('400 ARCHIVED_USER_CANNOT_JOIN_TEAM')
      expect(m.transaction).not.toHaveBeenCalled()
      expectNothingWritten(m)
    },
  )

  it('ADMIN add of a live user still succeeds (insert written)', async () => {
    const m = makeDeps({ team: team([]), user: user('JUNIOR', null) })
    expect(await outcome(m, admin)).toBe('ADDED')
    expect(m.inserts).toHaveLength(1)
  })

  it('HR of the team adding an archived JUNIOR: refused, nothing written', async () => {
    const m = makeDeps({
      team: team([{ userId: 'hr-1', role: 'HR' }]),
      user: user('JUNIOR', ARCHIVED),
    })
    expect(await outcome(m, hr)).toBe('400 ARCHIVED_USER_CANNOT_JOIN_TEAM')
    expectNothingWritten(m)
  })

  it('HR of the team adding a live JUNIOR still succeeds', async () => {
    const m = makeDeps({ team: team([{ userId: 'hr-1', role: 'HR' }]), user: user('JUNIOR', null) })
    expect(await outcome(m, hr)).toBe('ADDED')
    expect(m.inserts).toHaveLength(1)
  })

  it('reactivating an old (left) membership row of an archived user: refused, no update', async () => {
    const m = makeDeps({
      team: team([]),
      user: user('HR', ARCHIVED),
      existing: { id: 'row-u1', userId: 'u1', leftAt: LEFT },
    })
    expect(await outcome(m, admin)).toBe('400 ARCHIVED_USER_CANNOT_JOIN_TEAM')
    expectNothingWritten(m)
  })

  it('reactivating an old membership row of a live user still succeeds (update written)', async () => {
    const m = makeDeps({
      team: team([]),
      user: user('HR', null),
      existing: { id: 'row-u1', userId: 'u1', leftAt: LEFT },
    })
    expect(await outcome(m, admin)).toBe('ADDED')
    expect(m.updates).toHaveLength(1)
  })

  it('ADMIN add of an archived DROP to a DROP team: refused before the drop-slot guard', async () => {
    const m = makeDeps({ team: dropTeam([]), user: user('DROP', ARCHIVED) })
    expect(await outcome(m, admin)).toBe('400 ARCHIVED_USER_CANNOT_JOIN_TEAM')
    expect(m.transaction).not.toHaveBeenCalled()
  })

  it('the 403 scope refusals answer before the archived check (no archived-status oracle)', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(false)
    const m = makeDeps({
      team: { ...team([], 'Team A', 'mgr-1'), type: 'REGULAR' },
      user: user('JUNIOR', ARCHIVED),
    })
    expect(await outcome(m, manager)).toBe('403 MANAGER_USER_NOT_EXCLUSIVE')
  })

  describe('re-checked on the user row locked inside the write', () => {
    it('MANAGER add: user archived after the first read, before the lock: refused', async () => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const m = makeDeps({
        team: { ...team([], 'Team A', 'mgr-1'), type: 'REGULAR' },
        user: user('JUNIOR', null),
        txRows: [[{ role: 'JUNIOR', archivedAt: ARCHIVED }], [LIVE_TEAM], []],
      })
      expect(await outcome(m, manager)).toBe('400 ARCHIVED_USER_CANNOT_JOIN_TEAM')
      expect(m.txSelects[0]).toMatchObject({ fields: ['role', 'archivedAt'], lock: 'update' })
      expectNothingWritten(m)
    })

    it('MANAGER add: live under the lock still succeeds', async () => {
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const m = makeDeps({
        team: { ...team([], 'Team A', 'mgr-1'), type: 'REGULAR' },
        user: user('JUNIOR', null),
        txRows: [[{ role: 'JUNIOR', archivedAt: null }], [LIVE_TEAM], []],
      })
      expect(await outcome(m, manager)).toBe('ADDED')
      expect(m.inserts).toHaveLength(1)
    })

    it('ADMIN add of a SENIOR to a DROP team: archived under the own-row lock: refused', async () => {
      const m = makeDeps({
        team: dropTeam([{ userId: 'd0', role: 'DROP' }]),
        user: user('SENIOR', null),
        txRows: [[{ archivedAt: ARCHIVED }]],
      })
      expect(await outcome(m, admin)).toBe('400 ARCHIVED_USER_CANNOT_JOIN_TEAM')
      expect(m.txSelects[0]).toMatchObject({
        fields: ['role', 'archivedAt'],
        lock: 'no key update',
      })
      expect(m.txSelects).toHaveLength(1)
      expectNothingWritten(m)
    })

    // #1690 (SR-L-1): the adds that had no check under a lock, on both write branches.
    const leftRow = { id: 'row-u1', userId: 'u1', leftAt: LEFT }
    it.each([
      ['ADMIN', 'insert', admin, undefined],
      ['ADMIN', 'reactivation', admin, leftRow],
      ['HR', 'insert', hr, undefined],
      ['HR', 'reactivation', hr, leftRow],
    ])(
      '%s add to a regular team, %s branch: archived under the lock: refused',
      async (_role, _branch, actor, existing) => {
        const m = makeDeps({
          team: team([{ userId: 'hr-1', role: 'HR' }]),
          user: user('JUNIOR', null),
          existing,
          txRows: [[{ archivedAt: ARCHIVED }]],
        })
        expect(await outcome(m, actor)).toBe('400 ARCHIVED_USER_CANNOT_JOIN_TEAM')
        expect(m.txSelects).toMatchObject([{ fields: ['role', 'archivedAt'], lock: 'share' }])
        expectNothingWritten(m)
      },
    )

    it('ADMIN add of a SENIOR to a DROP team: live under the lock still succeeds', async () => {
      const m = makeDeps({
        team: dropTeam([{ userId: 'd0', role: 'DROP' }]),
        user: user('SENIOR', null),
        txRows: [[{ archivedAt: null }]],
      })
      expect(await outcome(m, admin)).toBe('ADDED')
      expect(m.inserts).toHaveLength(1)
    })
  })
})
