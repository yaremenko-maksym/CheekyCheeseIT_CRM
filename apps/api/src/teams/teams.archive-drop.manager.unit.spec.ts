/**
 * #1615 g3 (review round 1 on PR #1623, CR-H-2 / SR-H-1): a MANAGER's DROP team archive checks the
 * drop cascade inside `archiveDropTeam`, after the drop `users` row and the `teams` row are locked
 * FOR UPDATE and before any write. A drop replaced since the early check answers 409; a drop added
 * since it is checked under the lock. The race on the drop's other teams is proven in
 * `teams.locked-decisions.realdb.integration.spec.ts`, the serial HTTP path (his own DROP team archives
 * and unarchives, another manager's is refused) in `projects/manager-archive.rbac.integration.spec.ts`.
 */
import type { SessionUser } from '@crm/shared'
import { asc, type SQL } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError } from '../common/api-error'
import { RestartTransaction } from '../database/pg-errors'
import { projects, teams, users } from '../database/schema'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { assertArchiveCascadeInScope } from '../users/manager-user-writes'
import { lockOtherTeamsOf, lockTiedProjectsOf } from './team-members-write.util'
import { TeamsService } from './teams.service'

vi.mock('../users/manager-user-writes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../users/manager-user-writes')>()),
  assertArchiveCascadeInScope: vi.fn(),
}))
vi.mock('../job-sourcing/dirty-producers')
vi.mock('./team-members-write.util', { spy: true })

const cascadeGate = vi.mocked(assertArchiveCascadeInScope)

const mgr = { id: 'm-1', role: 'MANAGER' } as unknown as SessionUser
const admin = { id: 'a-1', role: 'ADMIN' } as unknown as SessionUser
const dropTeam = { id: 't1', type: 'DROP', archivedAt: null, managerId: 'm-1' }

/**
 * Scripted tx; `log` records row locks, the share cancel, the cascade gate and writes in call order.
 * Select results, in the order `archiveDropTeam` awaits them (a MANAGER's `FOR SHARE` lock of the
 * other teams and projects of the drop takes none): locked drops, live projects of each locked
 * drop, team, active drop rows, active senior. `archived`: the projects its UPDATE returns.
 */
function harness(selects: unknown[][], archived: string[] = []) {
  const log: string[] = []
  const orders: SQL[][] = []
  const queue = [...selects]
  const tx = {
    select: vi.fn(() => {
      const c: Record<string, unknown> = {}
      for (const m of ['from', 'innerJoin', 'where']) c[m] = () => c
      c.orderBy = (...cols: SQL[]) => {
        orders.push(cols)
        return c
      }
      c.for = (mode: string) => {
        log.push(`lock:${mode}`)
        return mode === 'share' ? Promise.resolve([]) : c
      }
      c.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(queue.shift() ?? []).then(res, rej)
      return c
    }),
    update: vi.fn(() => {
      log.push('write')
      const returning = () => Promise.resolve(archived.map((id) => ({ id })))
      return { set: () => ({ where: () => Object.assign(Promise.resolve(), { returning }) }) }
    }),
  }
  cascadeGate.mockImplementation(async () => {
    log.push('gate')
  })
  const cancelShare = vi.fn(async (..._args: unknown[]) => {
    log.push('cancel')
  })
  const service = new TeamsService(
    { db: {} } as never,
    { cancelShareProposalsInTx: cancelShare } as never,
    { record: vi.fn().mockResolvedValue(undefined) } as never,
    makeNotificationsStub(),
  )
  return { service, tx, log, orders, cancelShare }
}

const withLiveProjects = (...ids: string[]) => [
  [{ id: 'drop-1' }],
  ids.map((id) => ({ id })),
  [dropTeam],
  [{ userId: 'drop-1' }],
  [],
]

const OUT = apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403)

beforeEach(() => {
  cascadeGate.mockReset()
  vi.mocked(lockOtherTeamsOf).mockClear()
  vi.mocked(lockTiedProjectsOf).mockClear()
})

describe('TeamsService.archiveDropTeam — MANAGER actor', () => {
  it('checks the drop cascade after the drop and team FOR UPDATE, before any write', async () => {
    const h = harness([[{ id: 'drop-1' }], [], [dropTeam], [{ userId: 'drop-1' }], []])
    await h.service.archiveDropTeam('t1', h.tx as never, 'drop-1', mgr)
    expect(cascadeGate).toHaveBeenCalledWith({ db: h.tx }, 'm-1', 'drop-1')
    // The other teams of the drops are locked before the first write and before the drop team.
    expect(vi.mocked(lockOtherTeamsOf).mock.calls).toEqual([[h.tx, 't1', ['drop-1']]])
    // The other projects of the drop after the team row, before the check that reads them.
    expect(vi.mocked(lockTiedProjectsOf).mock.calls).toEqual([[h.tx, 'drop-1']])
    expect(h.log.slice(0, 7)).toEqual([
      'lock:update',
      'lock:share',
      'cancel',
      'lock:update',
      'lock:share',
      'gate',
      'write',
    ])
    // PR #1798, CR-L-4: the drops are locked in the id order of `lockDropOfTeam`.
    expect(h.orders).toEqual([[asc(users.id)], [asc(teams.id)], [asc(projects.id)]])
  })

  it('a drop added since the early check is checked under the lock; out of scope archives nothing', async () => {
    const h = harness([[{ id: 'drop-9' }], [], [dropTeam], [{ userId: 'drop-9' }]])
    cascadeGate.mockImplementation(async () => {
      h.log.push('gate')
      throw OUT
    })
    await expect(h.service.archiveDropTeam('t1', h.tx as never, undefined, mgr)).rejects.toBe(OUT)
    expect(cascadeGate).toHaveBeenCalledWith({ db: h.tx }, 'm-1', 'drop-9')
    expect(h.log).toEqual([
      'lock:update',
      'lock:share',
      'cancel',
      'lock:update',
      'lock:share',
      'gate',
    ])
    expect(h.tx.update).not.toHaveBeenCalled()
  })

  it('a drop replaced since the early check answers 409 and archives nothing', async () => {
    const h = harness([[{ id: 'drop-2' }], [], [dropTeam], [{ userId: 'drop-2' }]])
    await expect(
      h.service.archiveDropTeam('t1', h.tx as never, 'drop-1', mgr),
    ).rejects.toMatchObject({ status: 409 })
    expect(cascadeGate).not.toHaveBeenCalled()
    expect(h.tx.update).not.toHaveBeenCalled()
  })

  it('a drop team with no active drop skips the gate of the drop', async () => {
    const h = harness([[], [dropTeam], [], []])
    await h.service.archiveDropTeam('t1', h.tx as never, undefined, mgr)
    expect(cascadeGate).not.toHaveBeenCalled()
    expect(h.tx.update).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['with an active drop', [{ id: 'drop-1' }]],
    ['with no active drop', []],
  ])(
    'the locked team of another manager is refused before its rows change: %s',
    async (_l, drops) => {
      const live = drops.map(() => [])
      const rows = drops.map((d) => ({ userId: d.id }))
      const h = harness([drops, ...live, [{ ...dropTeam, managerId: 'm-2' }], rows, []])
      await expect(
        h.service.archiveDropTeam('t1', h.tx as never, undefined, mgr),
      ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_TEAM_OUT_OF_SCOPE' } })
      expect(cascadeGate).not.toHaveBeenCalled()
      expect(h.tx.update).not.toHaveBeenCalled()
    },
  )

  // The scope of the team is answered before its state.
  it.each([
    ['archived', { archivedAt: new Date() }, []],
    ['no longer a drop team', { type: 'SENIOR' }, []],
    ['with two drops', {}, [{ userId: 'drop-1' }, { userId: 'drop-2' }]],
  ])('the locked team of another manager, %s, answers its scope', async (_l, state, rows) => {
    const h = harness([[], [{ ...dropTeam, managerId: 'm-2', ...state }], rows])
    await expect(
      h.service.archiveDropTeam('t1', h.tx as never, undefined, mgr),
    ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_TEAM_OUT_OF_SCOPE' } })
  })

  it('an ADMIN actor, or none, skips the gate', async () => {
    for (const actor of [admin, undefined]) {
      const h = harness([[{ id: 'drop-1' }], [], [dropTeam], [{ userId: 'drop-1' }], []])
      await h.service.archiveDropTeam('t1', h.tx as never, 'drop-1', actor)
      expect(cascadeGate).not.toHaveBeenCalled()
      expect(h.log).not.toContain('lock:share')
      // the projects, the drop user row, then the team row
      expect(h.tx.update).toHaveBeenCalledTimes(3)
    }
  })

  // The pending shares of the drop's live projects end with the archive, named after the real operator.
  it.each([
    ['the actor', [mgr], 'm-1'],
    ['the real operator behind the actor', [{ ...admin, impersonatorId: 'real-1' }], 'real-1'],
    ['nobody without an actor', [], null],
    ['the operator a user archive names', [undefined, 'op-1'], 'op-1'],
    ['nobody when a user archive names none', [admin, null], null],
  ])('cancels the pending shares as %s', async (_l, rest, operatorId) => {
    const h = harness(withLiveProjects('p-1', 'p-2'), ['p-1', 'p-2'])
    await h.service.archiveDropTeam('t1', h.tx as never, 'drop-1', ...(rest as [SessionUser]))
    expect(h.cancelShare.mock.calls).toEqual([
      [h.tx, 'drop-1', operatorId, { id: 't1', strength: 'update' }, ['p-1', 'p-2']],
    ])
  })

  it('archives the projects whose shares it cancelled, in whatever order the rows come back', async () => {
    const h = harness(withLiveProjects('p-1', 'p-2'), ['p-2', 'p-1'])
    await expect(h.service.archiveDropTeam('t1', h.tx as never, 'drop-1', admin)).resolves.toEqual({
      archivedProjects: 2,
    })
  })

  it.each([
    ['one more', ['p-1', 'p-2', 'p-3']],
    ['one less', ['p-1']],
    ['another one', ['p-1', 'p-3']],
  ])('starts again when the archived projects are not the cancelled ones: %s', async (_l, ids) => {
    const h = harness(withLiveProjects('p-1', 'p-2'), ids)
    const run = h.service.archiveDropTeam('t1', h.tx as never, 'drop-1', admin)
    await expect(run).rejects.toBeInstanceOf(RestartTransaction)
    await expect(run).rejects.toThrow('the projects of the drop changed while the archive waited')
    expect(h.tx.update).toHaveBeenCalledTimes(1)
  })

  it('a team with no active drop cancels nothing', async () => {
    const h = harness([[], [dropTeam], [], []])
    await h.service.archiveDropTeam('t1', h.tx as never, undefined, admin)
    expect(h.cancelShare).not.toHaveBeenCalled()
  })
})
