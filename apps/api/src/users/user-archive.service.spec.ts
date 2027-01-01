/**
 * Unit doubles for UserArchiveService. A scripted tx double returns queued rows
 * for each `select()` in call order and records every `update()` and audit
 * `record()` call, so the exact cascade (writes + audit payloads) is pinned.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { projectMembers, projects, teamMembers, teams, users, type User } from '../database/schema'
import { lockArchiveScope } from './archive-scope-lock.util'
import { UserArchiveService } from './user-archive.service'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { apiError } from '../common/api-error'
import { assertArchiveCascadeInScope, lockWriteActor, type WriteActor } from './manager-user-writes'

// PR #1559 round 2 (item 7): the MANAGER-gated writes take a required actor.
const ADMIN_ACTOR = { id: 'test-admin-actor', role: 'ADMIN' } as const
const IMPERSONATING = { ...ADMIN_ACTOR, impersonatorId: 'real-1' }
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')
// PR #1623 fix round 3: the global lock-order helper is proven in common/lock-order.spec.ts.
vi.mock('../common/lock-order')
// What it locks is pinned in `archive-scope-lock.util.spec.ts`; here: when it runs.
vi.mock('./archive-scope-lock.util')
vi.mock('./manager-user-writes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manager-user-writes')>()),
  assertArchiveCascadeInScope: vi.fn(),
  lockWriteActor: vi.fn().mockResolvedValue([]),
}))
/** The operator's rows and the person's were locked once, on `tx`, before its first other read. */
const expectUsersLockedFirst = (tx: { select: ReturnType<typeof vi.fn> }, ...rest: unknown[]) => {
  const lock = vi.mocked(lockWriteActor).mock
  expect(lock.calls).toEqual([[tx, ...rest]])
  expect(lock.invocationCallOrder[0]!).toBeLessThan(tx.select.mock.invocationCallOrder[0]!)
}

type Row = Record<string, unknown>
type Update = { table: unknown; set: Row; where?: string; params?: unknown[]; returning?: string[] }
type Read = {
  fields?: string[]
  join?: string
  where?: string
  params?: unknown[]
  order?: string[]
  limit?: number
}
const sqlOf = (w: unknown) => new PgDialect().sqlToQuery(w as SQL)
// Review round 8 on PR #1559 (SPEC-R8-L-1): global call order of the team write and the dirty mark.
const lastDirtyOrder = () => vi.mocked(markSeniorDirty).mock.invocationCallOrder.at(-1) ?? -1
const teamUpdateOrder = (tx: { update: ReturnType<typeof vi.fn> }) =>
  tx.update.mock.invocationCallOrder[tx.update.mock.calls.findIndex(([t]) => t === teams)] ??
  Infinity

// `returns` feeds `update(...).returning()` in call order (the SO-2 membership close).
function makeTx(selects: Row[][], returns: Row[][] = []) {
  const queue = [...selects]
  const returnQueue = [...returns]
  const updates: Update[] = []
  const reads: Read[] = []
  const forCalls: string[] = []
  const tx = {
    select: vi.fn((projection?: Row) => {
      const rows = queue.shift() ?? []
      const read: Read = projection ? { fields: Object.keys(projection) } : {}
      reads.push(read)
      const chain: Record<string, unknown> = {}
      chain.from = () => chain
      chain.innerJoin = (t: Table, on: unknown) => {
        read.join = `${getTableName(t)} on ${sqlOf(on).sql}`
        return chain
      }
      chain.where = (w: unknown) => {
        if (w) Object.assign(read, { where: sqlOf(w).sql, params: sqlOf(w).params })
        return chain
      }
      chain.for = (mode: string) => {
        forCalls.push(mode)
        return chain
      }
      // Review round 3 on PR #1559: the team lookups (`team-lookup.util`) end in an order and a limit.
      chain.orderBy = (...o: unknown[]) => {
        read.order = o.map((x) => sqlOf(x).sql)
        return chain
      }
      chain.limit = (n: number) => {
        read.limit = n
        return chain
      }
      chain.then = (res: (v: Row[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(rows).then(res, rej)
      return chain
    }),
    update: vi.fn((table: unknown) => ({
      set: (set: Row) => {
        const u: Update = { table, set }
        updates.push(u)
        return {
          where: (w: unknown) => {
            if (w) Object.assign(u, { where: sqlOf(w).sql, params: sqlOf(w).params })
            return Object.assign(Promise.resolve(), {
              returning: (cols?: Row) => {
                u.returning = Object.keys(cols ?? {})
                return Promise.resolve(returnQueue.shift() ?? [])
              },
            })
          },
        }
      },
    })),
  }
  return { tx, updates, reads, forCalls }
}

function makeService(
  selects: Row[][],
  opts: { archiveDropTeam?: ReturnType<typeof vi.fn>; returns?: Row[][] } = {},
) {
  const { tx, updates, reads, forCalls } = makeTx(selects, opts.returns)
  const audit = { record: vi.fn().mockResolvedValue(undefined) }
  const teamAudit = { record: vi.fn().mockResolvedValue(undefined) }
  const projectAudit = { record: vi.fn().mockResolvedValue(undefined) }
  const teamsService = {
    archiveDropTeam: opts.archiveDropTeam ?? vi.fn().mockResolvedValue({ archivedProjects: 0 }),
  }
  const cancelShares = vi.fn().mockResolvedValue(undefined)
  // The unlocked read before the transaction: the row the transaction reads first.
  const select = () => ({ from: () => ({ where: async () => selects[0] ?? [] }) })
  const db = { db: { select, transaction: (cb: (t: unknown) => unknown) => cb(tx) } }
  const svc = new UserArchiveService(
    db as never,
    teamAudit as never,
    projectAudit as never,
    audit as never,
    teamsService as never,
    { cancelShareProposalsInTx: cancelShares } as never,
  )
  return {
    svc,
    db,
    tx,
    updates,
    reads,
    forCalls,
    audit,
    teamAudit,
    projectAudit,
    teamsService,
    cancelShares,
  }
}

// Review rounds 2-3 on PR #1559 (SO-2, SO-R2-3/4): the team lookups of `team-lookup.util` (pinned
// there), then the drop's active rows on non-DROP teams, closed by id — never a drop-team row.
const TEAM_JOIN = 'teams on "teams"."id" = "team_members"."team_id"'
const ACTIVE = '"team_members"."user_id" = $1 and "team_members"."left_at" is null'
const BY_ID = '"teams"."id" asc'
const SENIOR_TEAM_READ = (id: string, state: 'is null' | 'is not null'): Read => ({
  fields: ['teamId'],
  join: TEAM_JOIN,
  where: `(${ACTIVE} and ("teams"."type" <> $2 and "teams"."archived_at" ${state}))`,
  params: [id, 'DROP'],
  order: ['"teams"."archived_at" desc', BY_ID],
  limit: 1,
})
const DROP_TEAM_READ = (id: string): Read => ({
  fields: ['teamId'],
  join: TEAM_JOIN,
  where: `(${ACTIVE} and "teams"."type" = $2)`,
  params: [id, 'DROP'],
  order: ['"teams"."archived_at" desc', BY_ID],
  limit: 1,
})
const REGULAR_ROWS_READ = (id: string): Read => ({
  fields: ['teamId'],
  join: TEAM_JOIN,
  where: `((${ACTIVE}) and "teams"."type" <> $2)`,
  params: [id, 'DROP'],
})
const LIVE_PROJECTS_READ = (id: string): Read => ({
  fields: ['id'],
  where: '("projects"."senior_id" = $1 and "projects"."archived_at" is null)',
  params: [id],
})
const CLOSE_WHERE = `((${ACTIVE}) and "team_members"."team_id" in ($2))`

const ISO = /^\d{4}-\d{2}-\d{2}T/
const user = (role: string, extra: Row = {}): Row => ({
  id: 'u1',
  role,
  archivedAt: null,
  ...extra,
})

describe('UserArchiveService.archive guards', () => {
  it('missing user -> USER_NOT_FOUND', async () => {
    const { svc } = makeService([[]])
    await expect(svc.archive('u1', 'a1', ADMIN_ACTOR)).rejects.toMatchObject({ status: 404 })
  })

  it('already archived -> 400', async () => {
    const { svc, updates } = makeService([[user('HR', { archivedAt: new Date() })]])
    await expect(svc.archive('u1', 'a1', ADMIN_ACTOR)).rejects.toMatchObject({ status: 400 })
    expect(updates).toHaveLength(0)
  })

  it('ADMIN cannot archive another ADMIN; self and system actor are allowed', async () => {
    const other = makeService([[user('ADMIN')]])
    await expect(other.svc.archive('u1', 'someone-else', ADMIN_ACTOR)).rejects.toMatchObject({
      status: 403,
    })
    expect(other.updates).toHaveLength(0)

    const self = makeService([[user('ADMIN')], [user('ADMIN')]])
    await self.svc.archive('u1', 'u1', ADMIN_ACTOR)
    expect(self.updates).toHaveLength(1)

    const system = makeService([[user('ADMIN')], [user('ADMIN')]])
    await system.svc.archive('u1', null, ADMIN_ACTOR)
    expect(system.updates).toHaveLength(1)
  })

  it('a non-ADMIN target is not subject to the ADMIN guard', async () => {
    const { svc, updates } = makeService([[user('HR')], [], [user('HR')]])
    await svc.archive('u1', 'someone-else', ADMIN_ACTOR)
    expect(updates).toHaveLength(1)
  })
})

// PR #1623 fix round 3: the cascade's audit rows reference the actor, and a DROP's projects can
// have the actor as their senior (project unarchive locks that senior, then the project). So the
// operator's users rows are taken with the archived user's, before any team or project row.
describe('UserArchiveService.archive lock order', () => {
  it('locks the operator rows with the archived user row, first', async () => {
    vi.mocked(lockWriteActor).mockClear()
    const { svc, tx } = makeService([[user('HR')], [], [user('HR')]])
    await svc.archive('u1', 'a1', ADMIN_ACTOR)
    expectUsersLockedFirst(tx, ADMIN_ACTOR, [['u1', 'update']])
  })
})

describe('UserArchiveService.archive cascade', () => {
  it('ADMIN: writes only the user row + user_archived audit', async () => {
    const { svc, updates, audit, teamAudit, projectAudit } = makeService([
      [user('ADMIN')],
      [user('ADMIN')],
    ])
    await svc.archive('u1', 'u1', ADMIN_ACTOR)
    expect(updates).toHaveLength(1)
    expect(updates[0]!.table).toBe(users)
    expect(updates[0]!.set.archivedAt).toBeInstanceOf(Date)
    expect(audit.record).toHaveBeenCalledTimes(1)
    const [payload, txArg] = audit.record.mock.calls[0]!
    expect(payload).toMatchObject({ actorId: 'u1', targetId: 'u1', action: 'user_archived' })
    expect(payload.changes.archivedAt.before).toBeNull()
    expect(payload.changes.archivedAt.after).toMatch(ISO)
    expect(txArg).toBeDefined()
    expect(teamAudit.record).not.toHaveBeenCalled()
    expect(projectAudit.record).not.toHaveBeenCalled()
  })

  it('SENIOR: archives team + each active project; never touches memberships', async () => {
    const { svc, updates, reads, teamAudit, projectAudit, tx } = makeService([
      [user('SENIOR')],
      [{ teamId: 't1' }],
      [{ id: 'p1' }, { id: 'p2' }],
      [{ id: 'p1' }, { id: 'p2' }],
      [user('SENIOR')],
    ])
    await svc.archive('u1', 'a1', IMPERSONATING)
    // SO-R2-3: his live regular team only, never a drop team he also sits on.
    expect(reads[1]).toEqual(SENIOR_TEAM_READ('u1', 'is null'))
    // His live projects: read to lock them, and again once they are locked.
    expect(reads.slice(2, 4)).toEqual([LIVE_PROJECTS_READ('u1'), LIVE_PROJECTS_READ('u1')])
    expect(vi.mocked(markSeniorDirty)).toHaveBeenLastCalledWith(tx, 'u1', 'senior.archive')
    // SPEC-R8-L-1: the dirty mark (advisory lock) comes after the team write.
    expect(lastDirtyOrder()).toBeGreaterThan(teamUpdateOrder(tx))
    // R10-L-2: and after every row write of the cascade, the project updates included.
    expect(updates.map((u) => u.table)).toEqual([users, teams, projects, projects])
    expect(tx.update.mock.invocationCallOrder).toHaveLength(4)
    for (const order of tx.update.mock.invocationCallOrder) {
      expect(order).toBeLessThan(lastDirtyOrder())
    }
    expect(updates[1]!.set.archivedAt).toBeInstanceOf(Date)
    expect(updates[1]!.set.updatedAt).toBeInstanceOf(Date)
    expect(updates[2]!.set.archivedAt).toBeInstanceOf(Date)
    expect(updates[2]!.set.updatedAt).toBeInstanceOf(Date)
    expect(updates.some((u) => u.table === teamMembers || u.table === projectMembers)).toBe(false)
    expect(teamAudit.record).toHaveBeenCalledTimes(1)
    const [tp, ttx] = teamAudit.record.mock.calls[0]!
    expect(tp).toMatchObject({ actorId: 'real-1', targetId: 't1', action: 'team_archived' })
    expect(tp.changes.archivedAt.before).toBeNull()
    expect(tp.changes.archivedAt.after).toMatch(ISO)
    expect(ttx).toBe(tx)
    expect(projectAudit.record).toHaveBeenCalledTimes(2)
    const [pp, ptx] = projectAudit.record.mock.calls[0]!
    expect(pp).toMatchObject({ actorId: 'real-1', targetId: 'p1', action: 'project_archived' })
    expect(pp.changes.archivedAt.before).toBeNull()
    expect(pp.changes.archivedAt.after).toMatch(ISO)
    expect(ptx).toBe(tx)
    expect(projectAudit.record.mock.calls[1]![0]).toMatchObject({ targetId: 'p2' })
  })

  it('SENIOR without a membership: no team write, projects still archived', async () => {
    const { svc, updates, teamAudit } = makeService([
      [user('SENIOR')],
      [],
      [{ id: 'p1' }],
      [{ id: 'p1' }],
      [user('SENIOR')],
    ])
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(updates.map((u) => u.table)).toEqual([users, projects])
    expect(teamAudit.record).not.toHaveBeenCalled()
  })

  it('HR / MANAGER: closes team memberships and audits each removed team', async () => {
    for (const role of ['HR', 'MANAGER']) {
      const { svc, updates, teamAudit, tx } = makeService([
        [user(role)],
        [
          { id: 'm1', teamId: 't1' },
          { id: 'm2', teamId: 't2' },
        ],
        [user(role)],
      ])
      await svc.archive('u1', 'a1', IMPERSONATING)
      expect(tx.select).toHaveBeenCalledWith({ id: teamMembers.id, teamId: teamMembers.teamId })
      expect(updates.map((u) => u.table)).toEqual([users, teamMembers])
      expect(updates[1]!.set.leftAt).toBeInstanceOf(Date)
      expect(teamAudit.record).toHaveBeenCalledTimes(2)
      expect(teamAudit.record.mock.calls[0]![0]).toEqual({
        actorId: 'real-1',
        targetId: 't1',
        action: 'team_member_removed',
        changes: { userId: { before: 'u1', after: null }, role: { before: role, after: null } },
      })
      expect(teamAudit.record.mock.calls[1]![0]).toMatchObject({ targetId: 't2' })
    }
  })

  it('HR / MANAGER without memberships: no membership write, no audit', async () => {
    for (const role of ['HR', 'MANAGER']) {
      const { svc, updates, teamAudit } = makeService([[user(role)], [], [user(role)]])
      await svc.archive('u1', 'a1', IMPERSONATING)
      expect(updates.map((u) => u.table)).toEqual([users])
      expect(teamAudit.record).not.toHaveBeenCalled()
    }
  })

  it('JUNIOR: closes project memberships and audits each', async () => {
    const { svc, updates, projectAudit, teamAudit, tx } = makeService([
      [user('JUNIOR')],
      [{ projectId: 'p1' }, { projectId: 'p2' }],
      [{ id: 'p1' }, { id: 'p2' }],
      [
        { id: 'pm1', projectId: 'p1' },
        { id: 'pm2', projectId: 'p2' },
      ],
      [user('JUNIOR')],
    ])
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(tx.select).toHaveBeenCalledWith({
      id: projectMembers.id,
      projectId: projectMembers.projectId,
    })
    expect(updates.map((u) => u.table)).toEqual([users, projectMembers])
    expect(updates[1]!.set.leftAt).toBeInstanceOf(Date)
    expect(projectAudit.record).toHaveBeenCalledTimes(2)
    expect(projectAudit.record.mock.calls[0]![0]).toEqual({
      actorId: 'real-1',
      targetId: 'p1',
      action: 'project_member_removed',
      changes: { userId: { before: 'u1', after: null } },
    })
    expect(projectAudit.record.mock.calls[1]![0]).toMatchObject({ targetId: 'p2' })
    expect(teamAudit.record).not.toHaveBeenCalled()
  })

  it('JUNIOR without memberships: no write, no project lock', async () => {
    const { svc, updates, projectAudit, forCalls } = makeService([
      [user('JUNIOR')],
      [],
      [],
      [user('JUNIOR')],
    ])
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(updates.map((u) => u.table)).toEqual([users])
    expect(projectAudit.record).not.toHaveBeenCalled()
    expect(forCalls).toEqual(['update'])
  })

  // #1626: lock order projects -> project_members, the order project archive takes them.
  it('JUNIOR: locks his projects FOR KEY SHARE by ascending id before touching project_members', async () => {
    const { svc, updates, reads, forCalls, tx } = makeService([
      [user('JUNIOR')],
      [{ projectId: 'p2' }, { projectId: 'p1' }, { projectId: 'p2' }],
      [{ id: 'p1' }, { id: 'p2' }],
      [{ id: 'pm1', projectId: 'p1' }],
      [user('JUNIOR')],
    ])
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(reads[1]).toMatchObject({ fields: ['projectId'] })
    expect(reads[2]).toEqual({
      fields: ['id'],
      where: '"projects"."id" in ($1, $2)',
      params: ['p2', 'p1'],
      order: ['"projects"."id" asc'],
    })
    expect(forCalls).toEqual(['update', 'key share'])
    // The project lock (3rd select) runs before the project_members UPDATE.
    const pmUpdate = tx.update.mock.calls.findIndex(([t]) => t === projectMembers)
    expect(tx.select.mock.invocationCallOrder[2]!).toBeLessThan(
      tx.update.mock.invocationCallOrder[pmUpdate]!,
    )
    expect(updates.map((u) => u.table)).toEqual([users, projectMembers])
  })

  it('JUNIOR: audits only the memberships still open after the lock wait', async () => {
    // A project archive closed pm2 while this waited on p2: the re-read no longer returns it.
    const { svc, projectAudit } = makeService([
      [user('JUNIOR')],
      [{ projectId: 'p1' }, { projectId: 'p2' }],
      [{ id: 'p1' }, { id: 'p2' }],
      [{ id: 'pm1', projectId: 'p1' }],
      [user('JUNIOR')],
    ])
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(projectAudit.record).toHaveBeenCalledTimes(1)
    expect(projectAudit.record.mock.calls[0]![0]).toMatchObject({ targetId: 'p1' })
  })

  it('DROP: archives his DROP team, closes his other memberships, audits both', async () => {
    const { svc, teamsService, teamAudit, tx, updates, reads } = makeService(
      [[user('DROP')], [{ teamId: 't9' }], [{ teamId: 't-reg' }], [user('DROP')]],
      { returns: [[{ teamId: 't-reg' }]] },
    )
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(reads[1]).toEqual(DROP_TEAM_READ('u1'))
    expect(reads[2]).toEqual(REGULAR_ROWS_READ('u1'))
    expect(teamsService.archiveDropTeam).toHaveBeenCalledWith(
      't9',
      tx,
      'u1',
      IMPERSONATING,
      'real-1',
    ) // SO-R5-4
    // SPEC-R8-L-1: the drop's dirty mark after the drop-team cascade (team row, then advisory lock).
    expect(lastDirtyOrder()).toBeGreaterThan(
      teamsService.archiveDropTeam.mock.invocationCallOrder[0]!,
    )
    expect(updates.map((u) => u.table)).toEqual([users, teamMembers])
    expect(updates[1]).toMatchObject({
      where: CLOSE_WHERE,
      params: ['u1', 't-reg'],
      returning: ['teamId'],
    })
    expect(updates[1]!.set.leftAt).toBeInstanceOf(Date)
    expect(teamAudit.record).toHaveBeenCalledTimes(2)
    expect(teamAudit.record.mock.calls[0]).toEqual([
      {
        actorId: 'real-1',
        targetId: 't-reg',
        action: 'team_member_removed',
        changes: { userId: { before: 'u1', after: null }, role: { before: 'DROP', after: null } },
      },
      tx,
    ])
    const [p, ptx] = teamAudit.record.mock.calls[1]!
    expect(p).toMatchObject({ actorId: 'real-1', targetId: 't9', action: 'team_archived' })
    expect(p.changes.archivedAt.before).toBeNull()
    expect(p.changes.archivedAt.after).toMatch(ISO)
    expect(ptx).toBe(tx)
  })

  it('DROP without a drop team: no cascade, his regular rows still closed', async () => {
    const { svc, teamsService, teamAudit, updates } = makeService(
      [[user('DROP')], [], [{ teamId: 't-reg' }], [user('DROP')]],
      { returns: [[{ teamId: 't-reg' }]] },
    )
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(teamsService.archiveDropTeam).not.toHaveBeenCalled()
    expect(updates[1]).toMatchObject({
      table: teamMembers,
      where: CLOSE_WHERE,
      params: ['u1', 't-reg'],
    })
    expect(teamAudit.record).toHaveBeenCalledTimes(1)
    expect(teamAudit.record.mock.calls[0]![0]).toMatchObject({ targetId: 't-reg' })
  })

  it('DROP on drop teams only: no membership write, a drop-team row is never closed (SO-R2-4)', async () => {
    const { svc, teamsService, updates, tx } = makeService([
      [user('DROP')],
      [{ teamId: 't9' }],
      [],
      [user('DROP')],
    ])
    await svc.archive('u1', 'a1', IMPERSONATING)
    expect(updates.map((u) => u.table)).toEqual([users])
    expect(teamsService.archiveDropTeam).toHaveBeenCalledWith(
      't9',
      tx,
      'u1',
      IMPERSONATING,
      'real-1',
    ) // SO-R5-4
  })
})

// The races are proven in `share-proposal-cancel.realdb.integration.spec.ts`; here: what is locked, when
// the scope is checked again, and what a changed set of projects does.
describe('UserArchiveService.archive: the scope is checked again on the locked rows', () => {
  const MANAGER_ACTOR = { id: 'm1', role: 'MANAGER' } as const
  const OUT = apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403)
  const gate = vi.mocked(assertArchiveCascadeInScope)
  const scopeLock = vi.mocked(lockArchiveScope)
  const SENIOR_ROWS = [
    [user('SENIOR')],
    [{ teamId: 't1' }],
    [{ id: 'p1' }],
    [{ id: 't1' }],
    [{ id: 'p1' }],
    [user('SENIOR')],
  ]
  const JUNIOR_ROWS = [
    [user('JUNIOR')],
    [{ projectId: 'p1' }],
    [{ id: 'p1' }],
    [{ id: 'pm1', projectId: 'p1' }],
    [user('JUNIOR')],
  ]
  beforeEach(() => {
    gate.mockReset()
    gate.mockResolvedValue(undefined)
    scopeLock.mockClear()
  })

  it('SENIOR by a MANAGER: the locks, the team row, the check, then the writes', async () => {
    const { svc, db, tx, reads, forCalls, updates, cancelShares } = makeService(SENIOR_ROWS)
    await svc.archive('u1', 'm1', MANAGER_ACTOR)
    expect(scopeLock.mock.calls).toEqual([[tx, 'u1', 'SENIOR']])
    expect(gate.mock.calls).toEqual([
      [db, 'm1', 'u1'], // before the transaction
      [{ db: tx }, 'm1', 'u1'],
      [{ db: tx }, 'm1', 'u1'],
    ])
    expect(reads[3]).toEqual({ fields: ['id'], where: '"teams"."id" = $1', params: ['t1'] })
    expect(forCalls).toEqual(['update', 'no key update'])
    const second = gate.mock.invocationCallOrder[2]!
    expect(second).toBeGreaterThan(cancelShares.mock.invocationCallOrder[0]!)
    expect(second).toBeGreaterThan(tx.select.mock.invocationCallOrder[3]!)
    expect(second).toBeLessThan(teamUpdateOrder(tx))
    expect(updates.map((u) => u.table)).toEqual([users, teams, projects])
  })

  it('SENIOR by a MANAGER, out of scope on the locked rows: refused before the team is written', async () => {
    gate
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(OUT)
    const { svc, updates, teamAudit, projectAudit } = makeService(SENIOR_ROWS)
    await expect(svc.archive('u1', 'm1', MANAGER_ACTOR)).rejects.toBe(OUT)
    expect(updates.map((u) => u.table)).toEqual([users])
    expect(teamAudit.record).not.toHaveBeenCalled()
    expect(projectAudit.record).not.toHaveBeenCalled()
  })

  it('SENIOR without a team by a MANAGER: no team lock, the check runs again', async () => {
    const { svc, forCalls } = makeService([[user('SENIOR')], [], [], [], [user('SENIOR')]])
    await svc.archive('u1', 'm1', MANAGER_ACTOR)
    expect(forCalls).toEqual(['update'])
    expect(gate).toHaveBeenCalledTimes(3)
  })

  it('JUNIOR by a MANAGER: his projects FOR SHARE, the check, then the memberships', async () => {
    const { svc, tx, forCalls, updates } = makeService(JUNIOR_ROWS)
    await svc.archive('u1', 'm1', MANAGER_ACTOR)
    expect(scopeLock.mock.calls).toEqual([[tx, 'u1', 'JUNIOR']])
    expect(forCalls).toEqual(['update', 'share'])
    expect(gate.mock.calls[2]).toEqual([{ db: tx }, 'm1', 'u1'])
    const second = gate.mock.invocationCallOrder[2]!
    expect(second).toBeGreaterThan(tx.select.mock.invocationCallOrder[2]!)
    expect(second).toBeLessThan(tx.update.mock.invocationCallOrder[1]!)
    expect(updates.map((u) => u.table)).toEqual([users, projectMembers])
  })

  it('JUNIOR by a MANAGER, out of scope on the locked rows: no membership is closed', async () => {
    gate
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(OUT)
    const { svc, updates } = makeService(JUNIOR_ROWS)
    await expect(svc.archive('u1', 'm1', MANAGER_ACTOR)).rejects.toBe(OUT)
    expect(updates.map((u) => u.table)).toEqual([users])
  })

  const DROP_ROWS = [[{ teamId: 't9' }], [{ teamId: 't-reg' }], [user('DROP')]]
  const LEAVERS = [
    {
      name: 'HR',
      role: 'HR',
      row: [user('HR')],
      rest: [[{ id: 'm1', teamId: 't-reg' }], [user('HR')]],
      fire: (svc: UserArchiveService, as: WriteActor) => svc.archive('u1', as.id, as),
    },
    {
      name: 'DROP',
      role: 'DROP',
      row: [user('DROP')],
      rest: DROP_ROWS,
      fire: (svc: UserArchiveService, as: WriteActor) => svc.archive('u1', as.id, as),
    },
    {
      name: 'DROP through archiveDrop',
      role: 'DROP',
      row: [user('DROP')],
      rest: DROP_ROWS,
      fire: (svc: UserArchiveService, as: WriteActor) => svc.archiveDrop('u1', as as SessionUser),
    },
  ]

  it.each(LEAVERS)(
    '$name by a MANAGER: the scope is locked, then the check, then the writes',
    async ({ role, row, rest, fire }) => {
      const { svc, db, tx, forCalls, updates } = makeService([row, ...rest], {
        returns: [[{ teamId: 't-reg' }]],
      })
      await fire(svc, MANAGER_ACTOR)
      expect(scopeLock.mock.calls).toEqual([[tx, 'u1', role]])
      expect(forCalls).toEqual(['update'])
      expect(gate.mock.calls).toEqual([
        [db, 'm1', 'u1'], // before the transaction
        [{ db: tx }, 'm1', 'u1'],
      ])
      const checked = gate.mock.invocationCallOrder[1]!
      const locked = scopeLock.mock.invocationCallOrder[0]!
      expect(locked).toBeGreaterThan(tx.select.mock.invocationCallOrder[0]!)
      expect(checked).toBeGreaterThan(locked)
      expect(checked).toBeLessThan(tx.update.mock.invocationCallOrder[0]!)
      expect(updates.map((u) => u.table)).toContain(teamMembers)
    },
  )

  it.each(LEAVERS)(
    '$name by a MANAGER, out of scope on the locked rows: nothing is written',
    async ({ row, rest, fire }) => {
      gate.mockResolvedValueOnce(undefined).mockRejectedValueOnce(OUT)
      const { svc, updates, teamAudit } = makeService([row, ...rest])
      await expect(fire(svc, MANAGER_ACTOR)).rejects.toBe(OUT)
      expect(updates).toEqual([])
      expect(teamAudit.record).not.toHaveBeenCalled()
    },
  )

  it.each(LEAVERS)('$name by an ADMIN: no scope lock, no check', async ({ row, rest, fire }) => {
    const { svc, forCalls } = makeService([row, ...rest], {
      returns: [[{ teamId: 't-reg' }]],
    })
    await fire(svc, ADMIN_ACTOR)
    expect(forCalls).toEqual(['update'])
    expect(scopeLock).not.toHaveBeenCalled()
    expect(gate).not.toHaveBeenCalled()
  })

  it('an ADMIN is not checked and takes the weaker locks', async () => {
    const senior = makeService([
      [user('SENIOR')],
      [{ teamId: 't1' }],
      [{ id: 'p1' }],
      [{ id: 'p1' }],
      [user('SENIOR')],
    ])
    await senior.svc.archive('u1', 'a1', ADMIN_ACTOR)
    expect(senior.forCalls).toEqual(['update'])
    const junior = makeService(JUNIOR_ROWS)
    await junior.svc.archive('u1', 'a1', ADMIN_ACTOR)
    expect(junior.forCalls).toEqual(['update', 'key share'])
    expect(scopeLock).not.toHaveBeenCalled()
    expect(gate).not.toHaveBeenCalled()
  })

  it.each([
    ['joined', ['p1'], ['p1', 'p2']],
    ['left', ['p1', 'p2'], ['p1']],
    ['was replaced', ['p1'], ['p2']],
  ])(
    'a project %s while it waited: it starts again and locks what is live now',
    async (_n, was, now) => {
      const rows = (ids: string[]) => ids.map((id) => ({ id }))
      const { svc, tx, updates, cancelShares, projectAudit } = makeService([
        [user('SENIOR')],
        [{ teamId: 't1' }],
        rows(was),
        rows(now),
        [user('SENIOR')],
        [{ teamId: 't1' }],
        rows(now),
        rows(now),
        [user('SENIOR')],
      ])
      await svc.archive('u1', 'a1', ADMIN_ACTOR)
      const team = { id: 't1', strength: 'no key update' }
      expect(cancelShares.mock.calls).toEqual([
        [tx, 'u1', 'a1', team, was],
        [tx, 'u1', 'a1', team, now],
      ])
      // The first run stops before the team and the projects.
      expect(updates.map((u) => u.table)).toEqual([users, users, teams, ...now.map(() => projects)])
      expect(projectAudit.record.mock.calls.map(([entry]) => entry.targetId)).toEqual(now)
    },
  )
})

describe('UserArchiveService.unarchive / unarchivePairTx', () => {
  const archivedAt = new Date('2026-01-02T03:04:05.000Z')

  it('missing / not-archived rejections', async () => {
    await expect(makeService([[]]).svc.unarchive('u1')).rejects.toMatchObject({ status: 404 })
    await expect(makeService([[user('HR')]]).svc.unarchive('u1')).rejects.toMatchObject({
      status: 400,
    })
  })

  // Review round 4 on PR #1559 (SO-R3-1): the first read of the pair-unarchive is the user row,
  // locked FOR UPDATE, so two concurrent unarchives of one user serialise.
  it('locks the user row FOR UPDATE on its first read', async () => {
    const { svc, forCalls, reads } = makeService([[user('HR', { archivedAt })], [user('HR')]])
    await svc.unarchive('u1', 'a1')
    expect(forCalls).toEqual(['update'])
    expect(reads[0]).toEqual({ where: '"users"."id" = $1', params: ['u1'] })
  })

  it('HR: clears archivedAt, audits previous value, does not touch teams', async () => {
    const { svc, updates, audit, teamAudit } = makeService([
      [user('HR', { archivedAt })],
      [user('HR')],
    ])
    await svc.unarchive('u1', 'a1')
    expect(updates).toHaveLength(1)
    expect(updates[0]!.table).toBe(users)
    expect(updates[0]!.set.archivedAt).toBeNull()
    expect(updates[0]!.set.updatedAt).toBeInstanceOf(Date)
    expect(audit.record.mock.calls[0]![0]).toEqual({
      actorId: 'a1',
      targetId: 'u1',
      action: 'user_unarchived',
      changes: { archivedAt: { before: archivedAt.toISOString(), after: null } },
    })
    expect(teamAudit.record).not.toHaveBeenCalled()
  })

  it('under impersonation both unarchive records name the real operator', async () => {
    const { svc, audit, teamAudit } = makeService([
      [user('SENIOR', { archivedAt })],
      [{ teamId: 't1' }],
      [{ id: 't1', archivedAt }],
      [user('SENIOR')],
    ])
    await svc.unarchive('u1', 'a1', IMPERSONATING)
    expect(audit.record.mock.calls[0]![0]).toMatchObject({ actorId: 'real-1' })
    expect(teamAudit.record.mock.calls[0]![0]).toMatchObject({ actorId: 'real-1' })
  })

  it('SENIOR: also restores an archived team; projects stay archived', async () => {
    const teamArchivedAt = new Date('2026-01-02T03:04:06.000Z')
    const { svc, updates, reads, teamAudit, tx } = makeService([
      [user('SENIOR', { archivedAt })],
      [{ teamId: 't1' }],
      [{ id: 't1', archivedAt: teamArchivedAt }],
      [user('SENIOR')],
    ])
    await svc.unarchive('u1', 'a1')
    // SO-R2-3: his archived regular team, never a drop team.
    expect(reads[1]).toEqual(SENIOR_TEAM_READ('u1', 'is not null'))
    expect(vi.mocked(markSeniorDirty)).toHaveBeenLastCalledWith(tx, 'u1', 'senior.unarchive')
    expect(lastDirtyOrder()).toBeGreaterThan(teamUpdateOrder(tx))
    expect(updates.map((u) => u.table)).toEqual([users, teams])
    expect(updates[1]!.set.archivedAt).toBeNull()
    expect(updates[1]!.set.updatedAt).toBeInstanceOf(Date)
    expect(teamAudit.record).toHaveBeenCalledTimes(1)
    const [p, ptx] = teamAudit.record.mock.calls[0]!
    expect(p).toEqual({
      actorId: 'a1',
      targetId: 't1',
      action: 'team_unarchived',
      changes: { archivedAt: { before: teamArchivedAt.toISOString(), after: null } },
    })
    expect(ptx).toBe(tx)
  })

  it('DROP: his archived drop team comes back with him, both audited', async () => {
    const teamArchivedAt = new Date('2026-01-02T03:04:06.000Z')
    const { svc, updates, reads, audit, teamAudit, tx } = makeService([
      [user('DROP', { archivedAt })],
      [{ teamId: 't9' }],
      [{ id: 't9', archivedAt: teamArchivedAt }],
      [user('DROP')],
    ])
    await svc.unarchive('u1', 'a1')
    expect(reads[1]).toEqual(DROP_TEAM_READ('u1'))
    expect(updates.map((u) => u.table)).toEqual([users, teams])
    expect(updates[1]!.set.archivedAt).toBeNull()
    expect(audit.record).toHaveBeenCalledTimes(1)
    expect(teamAudit.record.mock.calls).toEqual([
      [
        {
          actorId: 'a1',
          targetId: 't9',
          action: 'team_unarchived',
          changes: { archivedAt: { before: teamArchivedAt.toISOString(), after: null } },
        },
        tx,
      ],
    ])
  })

  it('DROP restored earlier without his team: only the team is written and audited', async () => {
    const { svc, updates, audit, teamAudit } = makeService([
      [user('DROP')],
      [{ teamId: 't9' }],
      [{ id: 't9', archivedAt }],
      [user('DROP')],
    ])
    await svc.unarchive('u1', 'a1')
    expect(updates.map((u) => u.table)).toEqual([teams])
    expect(audit.record).not.toHaveBeenCalled()
    expect(teamAudit.record).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a DROP on a live team', user('DROP'), null],
    ['a SENIOR on an archived team', user('SENIOR'), archivedAt],
  ])('%s who is not archived: 400, nothing written', async (_name, row, teamArchived) => {
    const { svc, updates, audit, teamAudit } = makeService([
      [row],
      [{ teamId: 't9' }],
      [{ id: 't9', archivedAt: teamArchived }],
    ])
    await expect(svc.unarchive('u1', 'a1')).rejects.toMatchObject({
      status: 400,
      response: { code: 'USER_NOT_ARCHIVED' },
    })
    expect(updates).toHaveLength(0)
    expect(audit.record).not.toHaveBeenCalled()
    expect(teamAudit.record).not.toHaveBeenCalled()
  })

  // PR #1798, CR-L-3: a team-side restore names its team; the pair of another team is refused.
  it.each([
    ['another team', [{ teamId: 't9' }], [[{ id: 't9', archivedAt }]]],
    ['no team', [], []],
  ])('a restore that names team t1 and finds %s: 409, nothing written', async (_n, found, rest) => {
    const { svc, updates, audit } = makeService([[user('DROP', { archivedAt })], found, ...rest])
    await expect(svc.unarchive('u1', 'a1', null, 't1')).rejects.toMatchObject({
      status: 409,
      response: { code: 'TEAM_RESTORES_ANOTHER_TEAM' },
    })
    expect(updates).toHaveLength(0)
    expect(audit.record).not.toHaveBeenCalled()
  })

  it('a restore that names the team the pair brings back goes through', async () => {
    const { svc, updates } = makeService([
      [user('DROP', { archivedAt })],
      [{ teamId: 't9' }],
      [{ id: 't9', archivedAt }],
      [user('DROP')],
    ])
    await svc.unarchive('u1', 'a1', null, 't9')
    expect(updates.map((u) => u.table)).toEqual([users, teams])
  })

  // SO7-4: the project cascade found no team to name; a pair that has one is refused.
  it('a restore that expects no team: 409 when there is one, goes through without one', async () => {
    const withTeam = makeService([
      [user('SENIOR', { archivedAt })],
      [{ teamId: 't9' }],
      [{ id: 't9', archivedAt }],
    ])
    await expect(
      withTeam.svc.unarchivePairTx(withTeam.tx as never, 'u1', 'a1', null, null),
    ).rejects.toMatchObject({ status: 409, response: { code: 'TEAM_RESTORES_ANOTHER_TEAM' } })
    expect(withTeam.updates).toHaveLength(0)

    const noTeam = makeService([[user('SENIOR', { archivedAt })], []])
    await noTeam.svc.unarchivePairTx(noTeam.tx as never, 'u1', 'a1', null, null)
    expect(noTeam.updates.map((u) => u.table)).toEqual([users])
  })

  // R10-L-1: the primitive writes rows, but marks nothing. Each caller (unarchive, the project
  // cascade) marks the senior after its own last row write, so the lock never comes before a row.
  it('unarchivePairTx alone marks no senior dirty, even for a SENIOR with an archived team', async () => {
    vi.mocked(markSeniorDirty).mockClear()
    const { svc, tx, updates } = makeService([
      [user('SENIOR', { archivedAt })],
      [{ teamId: 't1' }],
      [{ id: 't1', archivedAt: new Date('2026-01-02T03:04:06.000Z') }],
    ])
    await svc.unarchivePairTx(tx as never, 'u1', 'a1')
    expect(updates.map((u) => u.table)).toEqual([users, teams])
    expect(markSeniorDirty).not.toHaveBeenCalled()
  })

  it('SENIOR: team not archived or missing -> no team write', async () => {
    const notArchived = makeService([
      [user('SENIOR', { archivedAt })],
      [{ teamId: 't1' }],
      [{ id: 't1', archivedAt: null }],
      [user('SENIOR')],
    ])
    await notArchived.svc.unarchive('u1', 'a1')
    expect(notArchived.updates.map((u) => u.table)).toEqual([users])

    const noTeam = makeService([
      [user('SENIOR', { archivedAt })],
      [{ teamId: 't1' }],
      [],
      [user('SENIOR')],
    ])
    await noTeam.svc.unarchive('u1', 'a1')
    expect(noTeam.updates.map((u) => u.table)).toEqual([users])

    const noMembership = makeService([[user('SENIOR', { archivedAt })], [], [user('SENIOR')]])
    await noMembership.svc.unarchive('u1', 'a1')
    expect(noMembership.updates.map((u) => u.table)).toEqual([users])
  })

  it('unarchive returns the re-read user row', async () => {
    const row = user('HR', { displayName: 'fresh' })
    const { svc } = makeService([[user('HR', { archivedAt })], [row]])
    await expect(svc.unarchive('u1')).resolves.toBe(row as unknown as User)
  })
})

describe('UserArchiveService.getArchiveImpact', () => {
  const admin = { id: 'a1', role: 'ADMIN' } as SessionUser
  const PENDING = [{ id: 'tx1', type: 'SALARY', amount: '10' }]

  // select order: 1 user lookup, 2 pending warning rows, then role-specific selects.
  function makeImpact(selects: Row[][], firsts: (Row | undefined)[] = []) {
    const queue = [...selects]
    const firstQueue = [...firsts]
    const mk = (rows: Row[]) => {
      const chain: Record<string, unknown> = {}
      chain.from = () => chain
      chain.where = (w: unknown) => {
        wheres.push(w)
        return chain
      }
      // Review round 3 on PR #1559: the team lookups join, order and limit.
      chain.innerJoin = () => chain
      chain.orderBy = () => chain
      chain.limit = () => chain
      chain.then = (res: (v: Row[]) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve(rows).then(res, rej)
      return chain
    }
    const wheres: unknown[] = []
    const dbInner = {
      select: vi.fn((_projection?: unknown) => mk(queue.shift() ?? [])),
      query: {
        teamMembers: { findFirst: vi.fn(async (_a: unknown) => firstQueue.shift()) },
        teams: { findFirst: vi.fn(async (_a: unknown) => firstQueue.shift()) },
      },
    }
    const svc = new UserArchiveService(
      { db: dbInner } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    )
    return Object.assign(svc, { dbInner, wheres })
  }

  it('rejects non-ADMIN callers before reading anything', async () => {
    const svc = makeImpact([])
    await expect(
      svc.getArchiveImpact('u1', { id: 'x', role: 'SENIOR' } as SessionUser),
    ).rejects.toMatchObject({ status: 403 })
  })

  it('unknown user -> 404', async () => {
    await expect(makeImpact([[]]).getArchiveImpact('u1', admin)).rejects.toMatchObject({
      status: 404,
    })
  })

  it('ADMIN target', async () => {
    const svc = makeImpact([[user('ADMIN')], PENDING])
    await expect(svc.getArchiveImpact('u1', admin)).resolves.toEqual({
      type: 'user',
      role: 'ADMIN',
      noDependencies: true,
      pendingTransactions: PENDING,
    })
  })

  it('HR / MANAGER: teamsCount from active team rows, reported under the own role', async () => {
    for (const role of ['HR', 'MANAGER']) {
      const svc = makeImpact([[user(role)], PENDING, [{ teamId: 't1' }, { teamId: 't2' }]])
      const probe = svc.getArchiveImpact('u1', admin)
      await expect(probe).resolves.toEqual({
        type: 'user',
        role,
        teamsCount: 2,
        pendingTransactions: PENDING,
      })
      expect(svc.dbInner.select).toHaveBeenCalledWith({ teamId: teamMembers.teamId })
    }
  })

  it('MANAGER without team rows: teamsCount 0, never the ADMIN noDependencies shape', async () => {
    const svc = makeImpact([[user('MANAGER')], PENDING, []])
    const out = await svc.getArchiveImpact('u1', admin)
    expect(out).toEqual({
      type: 'user',
      role: 'MANAGER',
      teamsCount: 0,
      pendingTransactions: PENDING,
    })
    expect(out).not.toHaveProperty('noDependencies')
  })

  it('JUNIOR: projectsCount', async () => {
    const svc = makeImpact([[user('JUNIOR')], PENDING, [{ projectId: 'p1' }]])
    await expect(svc.getArchiveImpact('u1', admin)).resolves.toEqual({
      type: 'user',
      role: 'JUNIOR',
      projectsCount: 1,
      pendingTransactions: PENDING,
    })
    expect(svc.dbInner.select).toHaveBeenCalledWith({ projectId: projectMembers.projectId })
  })

  for (const role of ['SENIOR', 'DROP'] as const) {
    it(`${role}: paired counts, team name, other members, juniors`, async () => {
      const svc = makeImpact(
        [
          [user(role)],
          PENDING,
          [{ teamId: 't1' }],
          [{ userId: 'h1' }, { userId: 'h2' }],
          ...(role === 'DROP' ? [[{ displayName: 'Ihor' }, { displayName: 'Olha' }]] : []),
          [
            { id: 'p1', name: 'Alpha' },
            { id: 'p2', name: 'Beta' },
          ],
          [{ userId: 'j1' }, { userId: 'j2' }, { userId: 'j3' }],
        ],
        [{ id: 't1', name: 'Team One' }],
      )
      const out = await svc.getArchiveImpact('u1', admin)
      const sel = svc.dbInner.select
      expect(sel).toHaveBeenCalledWith({ teamId: teamMembers.teamId })
      expect(sel).toHaveBeenCalledWith({ userId: teamMembers.userId })
      expect(sel).toHaveBeenCalledWith({ id: projects.id, name: projects.name })
      expect(sel).toHaveBeenCalledWith({ userId: projectMembers.userId })
      // SO-R2-3 / SO-R2-6: the preview reads the same team as the archive cascade.
      expect(svc.wheres.map((w) => sqlOf(w).sql)).toContain(
        role === 'SENIOR' ? SENIOR_TEAM_READ('u1', 'is null').where : DROP_TEAM_READ('u1').where,
      )
      expect(svc.dbInner.query.teamMembers.findFirst).not.toHaveBeenCalled()
      expect(svc.dbInner.query.teams.findFirst).toHaveBeenCalledWith({
        where: expect.anything(),
      })
      // LOW-8 (QA r1 of #1733): only an active HR counts, not a second senior of the team.
      expect(svc.wheres.map((w) => sqlOf(w))).toContainEqual(
        expect.objectContaining({
          sql: '("team_members"."team_id" = $1 and "team_members"."left_at" is null and "users"."role" = $2)',
          params: ['t1', 'HR'],
        }),
      )
      const juniorsWhere = svc.wheres[svc.wheres.length - 1] as SQL
      expect(new PgDialect().sqlToQuery(juniorsWhere).params).toEqual(['p1', 'p2'])
      expect(out).toEqual({
        type: 'user',
        role,
        isPaired: true,
        teamName: 'Team One',
        projectsCount: 2,
        projectNames: ['Alpha', 'Beta'],
        juniorsAffected: 3,
        hrAccountantsOnTeam: 2,
        ...(role === 'DROP' ? { detachedSeniorName: 'Ihor, Olha' } : {}),
        pendingTransactions: PENDING,
      })
    })

    it(`${role}: no team, no projects -> zeros and null team name`, async () => {
      const svc = makeImpact([[user(role)], PENDING, [], []])
      const out = await svc.getArchiveImpact('u1', admin)
      // user, pending, team lookup, projects only: no junior lookup for an empty project list
      expect(svc.dbInner.select).toHaveBeenCalledTimes(4)
      expect(svc.dbInner.query.teams.findFirst).not.toHaveBeenCalled()
      expect(out).toEqual({
        type: 'user',
        role,
        isPaired: true,
        teamName: null,
        projectsCount: 0,
        projectNames: [],
        juniorsAffected: 0,
        hrAccountantsOnTeam: 0,
        ...(role === 'DROP' ? { detachedSeniorName: null } : {}),
        pendingTransactions: PENDING,
      })
    })

    it(`${role}: team row missing -> teamName null but members still counted`, async () => {
      const svc = makeImpact(
        [[user(role)], PENDING, [{ teamId: 't1' }], [{ userId: 'h1' }], []],
        [undefined],
      )
      const out = await svc.getArchiveImpact('u1', admin)
      expect(out).toMatchObject({ teamName: null, hrAccountantsOnTeam: 1, juniorsAffected: 0 })
    })
  }

  // PR #1798, CR-L-2: the senior a DROP archive detaches is the active one of that team.
  it('DROP: reads the active senior of his team, null when there is none', async () => {
    const svc = makeImpact([[user('DROP')], PENDING, [{ teamId: 't1' }], [], []], [undefined])
    const out = await svc.getArchiveImpact('u1', admin)
    expect(out).toHaveProperty('detachedSeniorName', null)
    expect(svc.dbInner.select).toHaveBeenCalledWith({ displayName: users.displayName })
    expect(svc.wheres.map((w) => sqlOf(w))).toContainEqual(
      expect.objectContaining({
        sql: '("team_members"."team_id" = $1 and "users"."role" = $2 and "team_members"."left_at" is null)',
        params: ['t1', 'SENIOR'],
      }),
    )
  })
})

describe('UserArchiveService.archiveDrop', () => {
  const admin = { id: 'a1', role: 'ADMIN' } as SessionUser

  it('non-ADMIN actor -> 403 before any transaction', async () => {
    const { svc, tx } = makeService([])
    await expect(
      svc.archiveDrop('d1', { id: 'x', role: 'SENIOR' } as SessionUser),
    ).rejects.toMatchObject({ status: 403 })
    expect(tx.select).not.toHaveBeenCalled()
  })

  it('missing -> 404; non-DROP -> 400; already archived -> 400', async () => {
    await expect(makeService([[]]).svc.archiveDrop('d1', admin)).rejects.toMatchObject({
      status: 404,
    })
    const nonDrop = makeService([[user('HR')]])
    await expect(nonDrop.svc.archiveDrop('d1', admin)).rejects.toMatchObject({ status: 400 })
    expect(nonDrop.updates).toHaveLength(0)
    const archived = makeService([[user('DROP', { archivedAt: new Date() })]])
    await expect(archived.svc.archiveDrop('d1', admin)).rejects.toMatchObject({ status: 400 })
    expect(archived.updates).toHaveLength(0)
  })

  it('cascades via archiveDropTeam, returns its result, audits with impersonator id', async () => {
    const result = { archivedProjects: 2 }
    const { svc, teamsService, audit, teamAudit, updates, reads, tx } = makeService(
      [[user('DROP')], [{ teamId: 't1' }], [{ teamId: 't-reg' }]],
      { archiveDropTeam: vi.fn().mockResolvedValue(result), returns: [[{ teamId: 't-reg' }]] },
    )
    const actor = { ...admin, impersonatorId: 'imp1' } as SessionUser
    const out = await svc.archiveDrop('d1', actor)
    expect(out).toBe(result)
    expect(reads[1]).toEqual(DROP_TEAM_READ('d1'))
    expect(reads[2]).toEqual(REGULAR_ROWS_READ('d1'))
    expect(teamsService.archiveDropTeam).toHaveBeenCalledWith('t1', tx, 'd1', actor, 'imp1') // SO-R5-4
    expect(updates.map((u) => u.table)).toEqual([teamMembers, users])
    expect(updates[0]).toMatchObject({
      where: CLOSE_WHERE,
      params: ['d1', 't-reg'],
      returning: ['teamId'],
    })
    expect(teamAudit.record.mock.calls[0]![0]).toMatchObject({
      actorId: 'imp1',
      targetId: 't-reg',
      action: 'team_member_removed',
    })
    expect(updates[1]!.set.archivedAt).toBeInstanceOf(Date)
    expect(updates[1]!.set.updatedAt).toBeInstanceOf(Date)
    const [p, ptx] = audit.record.mock.calls[0]!
    expect(p).toMatchObject({ actorId: 'imp1', targetId: 'd1', action: 'user_archived' })
    expect(p.changes.archivedAt.before).toBeNull()
    expect(p.changes.archivedAt.after).toMatch(ISO)
    expect(ptx).toBe(tx)
  })

  it('locks the drop row FOR UPDATE', async () => {
    const { svc, forCalls } = makeService([[user('DROP')], []])
    await svc.archiveDrop('d1', admin)
    expect(forCalls).toEqual(['update'])
  })

  it.each([
    ['under impersonation', { ...admin, impersonatorId: 'imp1' }],
    ['without impersonation', admin],
  ])('locks the operator rows with the drop row, first: %s', async (_label, actor) => {
    vi.mocked(lockWriteActor).mockClear()
    const { svc, tx } = makeService([[user('DROP')], []])
    await svc.archiveDrop('d1', actor as SessionUser)
    expectUsersLockedFirst(tx, actor, [['d1', 'update']], 'DROP_ARCHIVE_ADMIN_ONLY')
  })

  it('no team: zero result, actor id used when not impersonating', async () => {
    const { svc, teamsService, audit } = makeService([[user('DROP')], []])
    const out = await svc.archiveDrop('d1', admin)
    expect(out).toEqual({ archivedProjects: 0 })
    expect(teamsService.archiveDropTeam).not.toHaveBeenCalled()
    expect(audit.record.mock.calls[0]![0]).toMatchObject({ actorId: 'a1' })
  })
})

// Owner decision 2026-12-26: archiving a person ends their pending share proposals. The cancellation
// itself is proven in `share-proposal-cancel.realdb.integration.spec.ts`; here: who asks for it, when,
// with which operator and which team.
describe('UserArchiveService: pending share proposals', () => {
  const admin = { id: 'a1', role: 'ADMIN' } as SessionUser

  // The number of membership reads between the locked row and the final re-read.
  it.each([
    ['HR', 1],
    ['MANAGER', 1],
    ['JUNIOR', 2],
    ['ADMIN', 0],
  ])('%s: cancelled once, no team', async (role, reads) => {
    const none = Array.from({ length: reads }, (): Row[] => [])
    const { svc, tx, cancelShares } = makeService([[user(role)], ...none, [user(role)]])
    await svc.archive('u1', role === 'ADMIN' ? null : 'a1', ADMIN_ACTOR)
    expect(cancelShares.mock.calls).toEqual([[tx, 'u1', role === 'ADMIN' ? null : 'a1']])
  })

  it('SENIOR: cancelled once, with the regular team, before the team and the projects are written', async () => {
    const { svc, tx, cancelShares } = makeService([
      [user('SENIOR')],
      [{ teamId: 't1' }],
      [{ id: 'p1' }],
      [{ id: 'p1' }],
      [user('SENIOR')],
    ])
    await svc.archive('u1', 'a1', ADMIN_ACTOR)
    expect(cancelShares.mock.calls).toEqual([
      [tx, 'u1', 'a1', { id: 't1', strength: 'no key update' }, ['p1']],
    ])
    expect(cancelShares.mock.invocationCallOrder[0]!).toBeLessThan(teamUpdateOrder(tx))
  })

  it('SENIOR without a team: cancelled once, no team to lock', async () => {
    const { svc, tx, cancelShares } = makeService([[user('SENIOR')], [], [], [], [user('SENIOR')]])
    await svc.archive('u1', 'a1', ADMIN_ACTOR)
    expect(cancelShares.mock.calls).toEqual([[tx, 'u1', 'a1', undefined, []]])
  })

  it('DROP with a drop team: left to `archiveDropTeam`; without one: cancelled here', async () => {
    const paired = makeService([[user('DROP')], [{ teamId: 't9' }], [], [user('DROP')]])
    await paired.svc.archive('u1', 'a1', ADMIN_ACTOR)
    expect(paired.cancelShares).not.toHaveBeenCalled()

    const alone = makeService([[user('DROP')], [], [], [user('DROP')]])
    await alone.svc.archive('u1', 'a1', ADMIN_ACTOR)
    expect(alone.cancelShares.mock.calls).toEqual([[alone.tx, 'u1', 'a1']])
  })

  it('archiveDrop with a drop team: left to `archiveDropTeam`; without one: cancelled here', async () => {
    const paired = makeService([[user('DROP')], [{ teamId: 't9' }], []])
    await paired.svc.archiveDrop('d1', admin)
    expect(paired.cancelShares).not.toHaveBeenCalled()

    const alone = makeService([[user('DROP')], [], []])
    await alone.svc.archiveDrop('d1', { ...admin, impersonatorId: 'imp1' } as SessionUser)
    expect(alone.cancelShares.mock.calls).toEqual([[alone.tx, 'd1', 'imp1']])
  })

  it('under impersonation the real operator is the one the cancellation names', async () => {
    vi.mocked(lockWriteActor).mockClear()
    const actor = { ...ADMIN_ACTOR, impersonatorId: 'real-1' }
    const hr = makeService([[user('HR')], [], [user('HR')]])
    await hr.svc.archive('u1', 'a1', actor)
    expect(vi.mocked(lockWriteActor).mock.calls).toEqual([[hr.tx, actor, [['u1', 'update']]]])
    expect(hr.cancelShares.mock.calls).toEqual([[hr.tx, 'u1', 'real-1']])
    // The audit record names the same operator.
    expect(hr.audit.record.mock.calls[0]![0]).toMatchObject({ actorId: 'real-1' })

    const drop = makeService([[user('DROP')], [{ teamId: 't9' }], [], [user('DROP')]])
    await drop.svc.archive('u1', 'a1', actor)
    expect(drop.teamsService.archiveDropTeam).toHaveBeenCalledWith(
      't9',
      drop.tx,
      'u1',
      actor,
      'real-1',
    )
  })

  it('a refused archive cancels nothing', async () => {
    const { svc, cancelShares } = makeService([[user('HR', { archivedAt: new Date() })]])
    await expect(svc.archive('u1', 'a1', ADMIN_ACTOR)).rejects.toMatchObject({ status: 400 })
    expect(cancelShares).not.toHaveBeenCalled()
  })
})
