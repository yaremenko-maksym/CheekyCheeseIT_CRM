import { ConflictException, ForbiddenException, HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import type { DatabaseService } from '../database/database.service'
import { projectMembers, projects } from '../database/schema'
import type { UsersService } from '../users/users.service'
import { ProjectArchiveService } from './project-archive.service'
import type { ProjectAuditLogService } from './project-audit-log.service'
import type { ProjectReadService } from './project-read.service'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { lockSessionActor } from '../common/lock-session-actor'

vi.mock('../job-sourcing/dirty-producers')
vi.mock('../common/lock-session-actor')

const admin: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'a@x.com',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const impersonated: SessionUser = { ...admin, id: 'target-9', impersonatorId: 'real-admin' }
const hr: SessionUser = { ...admin, id: 'hr-1', role: 'HR' }

const ARCHIVE_ROLES = ['ADMIN', 'MANAGER']

const FOUND = { sentinel: 'findOne-result' }

interface Recorded {
  selectArgs: unknown[]
  updates: { table: unknown; values: Record<string, unknown> }[]
  /** `.for(mode)` row locks, in call order. */
  locks: string[]
  /** The table each `.for(mode)` row lock is on, in call order. */
  lockTables: unknown[]
}

/** Scriptable transaction: `select()` chains resolve the queued results in call order. */
function makeHarness(selectResults: unknown[][]) {
  const rec: Recorded = { selectArgs: [], updates: [], locks: [], lockTables: [] }
  const queue = [...selectResults]
  const chain = (result: unknown) => {
    const c: Record<string, unknown> = {}
    let table: unknown
    for (const m of ['innerJoin', 'where', 'orderBy', 'limit']) c[m] = () => c
    c.from = (t: unknown) => {
      table = t
      return c
    }
    c.for = (mode: string) => {
      rec.locks.push(mode)
      rec.lockTables.push(table)
      return c
    }
    c.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve(result).then(res, rej)
    return c
  }
  const tx = {
    select: (arg?: unknown) => {
      rec.selectArgs.push(arg)
      return chain(queue.shift())
    },
    update: (table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        rec.updates.push({ table, values })
        return { where: () => Promise.resolve() }
      },
    }),
  }
  const findFirst = vi.fn()
  const dbHandle = {
    transaction: async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    query: { projects: { findFirst } },
    select: (arg?: unknown) => {
      rec.selectArgs.push(arg)
      return chain(queue.shift())
    },
  }
  const record = vi.fn().mockResolvedValue(undefined)
  const unarchivePairTx = vi.fn().mockResolvedValue(undefined)
  const findOne = vi.fn().mockResolvedValue(FOUND)
  const cancelPendingOfProjectsInTx = vi.fn(async (..._args: unknown[]) => undefined)
  const service = new ProjectArchiveService(
    { db: dbHandle } as unknown as DatabaseService,
    { record } as unknown as ProjectAuditLogService,
    { unarchivePairTx } as unknown as UsersService,
    { findOne } as unknown as ProjectReadService,
    { cancelPendingOfProjectsInTx } as never,
  )
  const mocks = { record, unarchivePairTx, findOne, findFirst, cancelPendingOfProjectsInTx }
  return { service, rec, tx, db: dbHandle, ...mocks }
}

describe('ProjectArchiveService.archive', () => {
  it('rejects non-ADMIN before touching the db', async () => {
    const h = makeHarness([])
    await expect(h.service.archive('p1', hr)).rejects.toBeInstanceOf(ForbiddenException)
    expect(h.rec.selectArgs).toHaveLength(0)
  })

  it('404s on a missing project and 400s on an already archived one', async () => {
    const missing = makeHarness([[]])
    await expect(missing.service.archive('p1', admin)).rejects.toMatchObject({ status: 404 })
    const row = { id: 'p1', archivedAt: new Date() }
    const archived = makeHarness([[row], [row]])
    const err: unknown = await archived.service.archive('p1', admin).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(HttpException)
    expect((err as HttpException).getStatus()).toBe(400)
    expect(archived.rec.updates).toHaveLength(0)
  })

  it('archives, closes active junior memberships and audits each (real operator under impersonation)', async () => {
    const h = makeHarness([
      [{ id: 'p1', archivedAt: null }],
      [{ id: 'p1', archivedAt: null }],
      [
        { id: 'pm-1', userId: 'j1', role: 'JUNIOR' },
        { id: 'pm-2', userId: 'j2', role: 'JUNIOR' },
      ],
    ])
    const result = await h.service.archive('p1', impersonated)

    expect(result).toBe(FOUND)
    expect(h.findOne).toHaveBeenCalledWith('p1', impersonated)
    // third select is the active-junior lookup, with the exact projection
    expect(h.rec.selectArgs[2]).toEqual({
      id: projectMembers.id,
      userId: projectMembers.userId,
      role: expect.anything(),
    })
    const [projUpdate, memberUpdate] = h.rec.updates
    expect(projUpdate?.table).toBe(projects)
    const now = projUpdate?.values.archivedAt as Date
    expect(now).toBeInstanceOf(Date)
    expect(projUpdate?.values).toEqual({ archivedAt: now, updatedAt: now })
    expect(memberUpdate?.table).toBe(projectMembers)
    expect(memberUpdate?.values).toEqual({ leftAt: now })

    expect(h.record).toHaveBeenCalledTimes(3)
    expect(h.record).toHaveBeenNthCalledWith(
      1,
      {
        actorId: 'real-admin',
        targetId: 'p1',
        action: 'project_member_removed',
        changes: { userId: { before: 'j1', after: null } },
      },
      h.tx,
    )
    expect(h.record).toHaveBeenNthCalledWith(
      2,
      {
        actorId: 'real-admin',
        targetId: 'p1',
        action: 'project_member_removed',
        changes: { userId: { before: 'j2', after: null } },
      },
      h.tx,
    )
    expect(h.record).toHaveBeenNthCalledWith(
      3,
      {
        actorId: 'real-admin',
        targetId: 'p1',
        action: 'project_archived',
        changes: { archivedAt: { before: null, after: now.toISOString() } },
      },
      h.tx,
    )
  })

  // PR #1623 fix round 3 (SR-M-4): the audit rows reference the actor, so his users row is taken
  // before the project row. Project unarchive locks the senior and then the project; an
  // ADMIN archiving his own project otherwise closed a cycle with it.
  it.each([
    ['under impersonation', impersonated],
    ['without impersonation', admin],
  ])('locks the caller before the project row: %s', async (_label, user) => {
    const h = makeHarness([[{ id: 'p1', archivedAt: null }], [{ id: 'p1', archivedAt: null }], []])
    let projectLocksBefore = -1
    vi.mocked(lockSessionActor).mockClear()
    vi.mocked(lockSessionActor).mockImplementationOnce(async () => {
      projectLocksBefore = h.rec.locks.length
      return []
    })
    await h.service.archive('p1', user)
    expect(lockSessionActor).toHaveBeenCalledTimes(1)
    expect(lockSessionActor).toHaveBeenCalledWith(h.tx, user, [], ARCHIVE_ROLES)
    expect(projectLocksBefore).toBe(0)
    expect(h.rec.locks).toEqual(['update'])
    expect(h.rec.lockTables).toEqual([projects])
  })

  it.each([
    ['the real operator under impersonation', impersonated, 'real-admin'],
    ['the caller without impersonation', admin, 'admin-1'],
  ])(
    'cancels the pending share between the actor row and the project row: %s',
    async (_label, user, actorId) => {
      const h = makeHarness([
        [{ id: 'p1', archivedAt: null }],
        [{ id: 'p1', archivedAt: null }],
        [],
      ])
      vi.mocked(lockSessionActor).mockClear()
      let before: unknown
      h.cancelPendingOfProjectsInTx.mockImplementationOnce(async () => {
        const actorLocks = vi.mocked(lockSessionActor).mock.calls.length
        before = { actorLocks, rowLocks: h.rec.locks.length }
        return undefined
      })
      await h.service.archive('p1', user)
      expect(before).toEqual({ actorLocks: 1, rowLocks: 0 })
      expect(h.cancelPendingOfProjectsInTx.mock.calls).toEqual([[h.tx, ['p1'], actorId]])
    },
  )

  const manager: SessionUser = { ...admin, id: 'mgr-1', role: 'MANAGER' }

  it("locks only the caller for a MANAGER on another's project", async () => {
    vi.mocked(lockSessionActor).mockClear()
    const h = makeHarness([[{ id: 'p1', archivedAt: null, managerId: 'mgr-2' }]])
    await expect(h.service.archive('p1', manager)).rejects.toMatchObject({
      response: { code: 'MANAGER_PROJECT_OUT_OF_SCOPE' },
    })
    expect(vi.mocked(lockSessionActor).mock.calls).toEqual([[h.tx, manager, [], ARCHIVE_ROLES]])
    expect(h.cancelPendingOfProjectsInTx).not.toHaveBeenCalled()
    expect(h.rec.locks).toEqual([])
  })

  it.each([
    ['given to another MANAGER', [{ id: 'p1', archivedAt: null, managerId: 'mgr-2' }], 403],
    ['gone', [], 404],
  ])(
    'the project is %s when its row is locked: refused, nothing written',
    async (_l, row, status) => {
      const h = makeHarness([[{ id: 'p1', archivedAt: null, managerId: 'mgr-1' }], row])
      await expect(h.service.archive('p1', manager)).rejects.toMatchObject({ status })
      expect(h.rec.updates).toHaveLength(0)
      expect(h.record).not.toHaveBeenCalled()
    },
  )

  it('takes no lock at all for a role that may not archive', async () => {
    vi.mocked(lockSessionActor).mockClear()
    await expect(makeHarness([]).service.archive('p1', hr)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(lockSessionActor).not.toHaveBeenCalled()
  })

  it('with no active juniors writes only the project row and the single archive audit row', async () => {
    const h = makeHarness([[{ id: 'p1', archivedAt: null }], [{ id: 'p1', archivedAt: null }], []])
    await h.service.archive('p1', admin)
    expect(h.rec.updates).toHaveLength(1)
    expect(h.record).toHaveBeenCalledTimes(1)
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'admin-1', action: 'project_archived' }),
      h.tx,
    )
  })
})

describe('ProjectArchiveService.unarchive', () => {
  const archivedAt = new Date('2026-01-02T03:04:05.000Z')
  const project = { id: 'p1', seniorId: 's1', archivedAt }
  const senior = (over: Record<string, unknown> = {}) => ({
    id: 's1',
    role: 'SENIOR',
    displayName: 'Sen',
    archivedAt: null,
    ...over,
  })

  it('rejects non-ADMIN, missing and not-archived projects', async () => {
    await expect(makeHarness([]).service.unarchive('p1', hr)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    await expect(makeHarness([[]]).service.unarchive('p1', admin)).rejects.toMatchObject({
      status: 404,
    })
    const notArchived = makeHarness([
      [{ ...project, archivedAt: null }],
      [senior()],
      [{ ...project, archivedAt: null }],
    ])
    const err: unknown = await notArchived.service.unarchive('p1', admin).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(400)
  })

  it('unarchives a clean project (no cascade), restoring nothing else, auditing with before=previous', async () => {
    const h = makeHarness([[project], [senior()], [project]])
    const result = await h.service.unarchive('p1', impersonated)

    expect(result).toBe(FOUND)
    expect(h.unarchivePairTx).not.toHaveBeenCalled()
    expect(h.rec.updates).toHaveLength(1)
    expect(h.rec.updates[0]?.table).toBe(projects)
    expect(h.rec.updates[0]?.values).toEqual({ archivedAt: null, updatedAt: expect.any(Date) })
    expect(h.record).toHaveBeenCalledTimes(1)
    expect(h.record).toHaveBeenCalledWith(
      {
        actorId: 'real-admin',
        targetId: 'p1',
        action: 'project_unarchived',
        changes: { archivedAt: { before: archivedAt.toISOString(), after: null } },
      },
      h.tx,
    )
  })

  it('actor is the session user when not impersonating', async () => {
    const h = makeHarness([[project], [senior()], [project]])
    await h.service.unarchive('p1', admin)
    expect(h.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'admin-1' }), h.tx)
  })

  it('409s with the archived senior listed when cascade is not requested', async () => {
    const h = makeHarness([[project], [senior({ archivedAt: new Date() })], [project], [], []])
    const err: unknown = await h.service.unarchive('p1', admin).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ConflictException)
    expect((err as ConflictException).getResponse()).toEqual({
      requiresCascade: true,
      entities: [{ type: 'user', id: 's1', name: 'Sen' }],
    })
    expect(h.rec.updates).toHaveLength(0)
    expect(h.record).not.toHaveBeenCalled()
  })

  it('409 lists senior then archived team, with exact entity shape', async () => {
    const h = makeHarness([
      [project],
      [senior({ archivedAt: new Date() })],
      [project],
      [{ teamId: 't1' }],
      [{ id: 't1', name: 'Team', archivedAt: new Date() }],
    ])
    const err: unknown = await h.service.unarchive('p1', admin).catch((e: unknown) => e)
    expect((err as ConflictException).getResponse()).toEqual({
      requiresCascade: true,
      entities: [
        { type: 'user', id: 's1', name: 'Sen' },
        { type: 'team', id: 't1', name: 'Team' },
      ],
    })
  })

  it('asks nothing about an active senior and looks up no team, an archived one stays archived (SO7-4)', async () => {
    const h = makeHarness([[project], [senior()], [project]])
    await expect(h.service.unarchive('p1', admin)).resolves.toBe(FOUND)
    // the project pre-read, then the senior and the project under their locks
    expect(h.rec.selectArgs).toHaveLength(3)
    expect(h.rec.updates.map((u) => u.table)).toEqual([projects])
  })

  it('cascade with archived senior pair-unarchives inside the same tx, attributed to the real operator', async () => {
    vi.mocked(markSeniorDirty).mockClear()
    const h = makeHarness([
      [project],
      [senior({ archivedAt: new Date() })],
      [project],
      [{ teamId: 't1' }],
      [{ id: 't1', name: 'Team', archivedAt: new Date() }],
    ])
    await h.service.unarchive('p1', impersonated, true)
    expect(h.unarchivePairTx).toHaveBeenCalledTimes(1)
    expect(h.unarchivePairTx).toHaveBeenCalledWith(h.tx, 's1', 'real-admin', impersonated, 't1')
    expect(h.rec.updates).toHaveLength(1)
    expect(h.record).toHaveBeenCalledTimes(1)
    // R9-M-1: the senior's dirty mark (advisory lock) comes after the project row and audit writes.
    expect(vi.mocked(markSeniorDirty)).toHaveBeenCalledWith(h.tx, 's1', 'senior.unarchive')
    expect(vi.mocked(markSeniorDirty).mock.invocationCallOrder[0]!).toBeGreaterThan(
      h.record.mock.invocationCallOrder[0]!,
    )
  })

  it('cascade=true with an active senior does not pair-unarchive', async () => {
    const h = makeHarness([[project], [senior()], [project]])
    vi.mocked(markSeniorDirty).mockClear()
    await h.service.unarchive('p1', admin, true)
    expect(h.unarchivePairTx).not.toHaveBeenCalled()
    expect(markSeniorDirty).not.toHaveBeenCalled()
    expect(h.rec.updates).toHaveLength(1)
  })

  it('tolerates a project whose senior row is gone (cascade requested)', async () => {
    const h = makeHarness([[project], [], [project]])
    await expect(h.service.unarchive('p1', admin, true)).resolves.toBe(FOUND)
    expect(h.unarchivePairTx).not.toHaveBeenCalled()
    // no membership/team lookup without a senior: only the project pre-read, senior and project locks ran
    expect(h.rec.selectArgs).toHaveLength(3)
  })

  it('an archived senior without a team to restore: the restore expects none', async () => {
    const h = makeHarness([[project], [senior({ archivedAt: new Date() })], [project], []])
    await expect(h.service.unarchive('p1', admin, true)).resolves.toBe(FOUND)
    expect(h.unarchivePairTx).toHaveBeenCalledWith(h.tx, 's1', 'admin-1', admin, null)
  })
})

describe('ProjectArchiveService.getArchiveImpact', () => {
  it('rejects non-ADMIN', async () => {
    const h = makeHarness([])
    await expect(h.service.getArchiveImpact('p1', hr)).rejects.toBeInstanceOf(ForbiddenException)
    expect(h.findFirst).not.toHaveBeenCalled()
  })

  it('404s when the project is missing', async () => {
    const h = makeHarness([])
    h.findFirst.mockResolvedValue(undefined)
    await expect(h.service.getArchiveImpact('p1', admin)).rejects.toMatchObject({ status: 404 })
  })

  it('counts only the active juniors returned for the project', async () => {
    const h = makeHarness([[{ id: 'a' }, { id: 'b' }, { id: 'c' }]])
    h.findFirst.mockResolvedValue({ id: 'p1' })
    await expect(h.service.getArchiveImpact('p1', admin)).resolves.toEqual({
      type: 'project',
      activeMembersCount: 3,
    })
    expect(h.findFirst).toHaveBeenCalledWith({ where: expect.anything() })
    expect(h.rec.selectArgs[0]).toEqual({ id: projectMembers.id })
  })
})

// #1615 g3 (owner 2026-12-10; supersedes OQ-5 of PR #1559): a MANAGER archives, unarchives and
// previews only his own project, and an unarchive cascade only when it stays in his scope.
describe('ProjectArchiveService — MANAGER (#1615 g3)', () => {
  const mgr: SessionUser = { ...admin, id: 'm-1', role: 'MANAGER' }
  const archivedAt = new Date('2026-01-02T03:04:05.000Z')
  const mine = { id: 'p1', seniorId: 's1', managerId: 'm-1', archivedAt }
  const foreign = { ...mine, managerId: 'm-2' }
  const sen = { id: 's1', role: 'SENIOR', displayName: 'Sen', archivedAt: new Date() }
  const scopeErr = (code: string) =>
    expect.objectContaining({ response: expect.objectContaining({ code }) })

  it('archives his own live project, checked on the project row FOR UPDATE', async () => {
    const h = makeHarness([[{ ...mine, archivedAt: null }], [{ ...mine, archivedAt: null }], []])
    await expect(h.service.archive('p1', mgr)).resolves.toBe(FOUND)
    expect(h.rec.updates).toHaveLength(1)
    expect(h.rec.locks).toEqual(['update'])
  })

  it('unarchive locks the caller and the senior, then the project row (CD-2: users before projects), before the senior is read', async () => {
    const h = makeHarness([[mine], [{ ...sen, archivedAt: null }], [mine]])
    let before: unknown
    vi.mocked(lockSessionActor).mockClear()
    vi.mocked(lockSessionActor).mockImplementationOnce(async () => {
      before = { reads: h.rec.selectArgs.length, rowLocks: h.rec.locks.length }
      return []
    })
    await expect(h.service.unarchive('p1', mgr)).resolves.toBe(FOUND)
    expect(before).toEqual({ reads: 1, rowLocks: 0 })
    expect(vi.mocked(lockSessionActor).mock.calls).toEqual([
      [h.tx, mgr, [['s1', 'update']], ARCHIVE_ROLES],
    ])
    expect(h.rec.locks).toEqual(['update'])
    expect(h.rec.lockTables).toEqual([projects])
  })

  it.each(['archive', 'unarchive'] as const)(
    '%s refused on the locked caller writes nothing',
    async (write) => {
      const h = makeHarness([[mine], [sen], [mine]])
      vi.mocked(lockSessionActor).mockRejectedValueOnce(new ForbiddenException())
      await expect(h.service[write]('p1', mgr, true)).rejects.toBeInstanceOf(ForbiddenException)
      expect(h.rec.locks).toEqual([])
      expect(h.rec.updates).toEqual([])
      expect(h.cancelPendingOfProjectsInTx).not.toHaveBeenCalled()
      expect(h.findOne).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['archive', 'his', [mine]],
    ['archive', "another manager's", [foreign]],
    ['archive', 'unknown', []],
    ['unarchive', 'his', [mine]],
    ['unarchive', "another manager's", [foreign]],
    ['unarchive', 'unknown', []],
  ] as const)(
    '%s refused on the locked caller answers that refusal, the project %s',
    async (write, _l, row) => {
      const h = makeHarness([[...row]])
      const refused = new ForbiddenException()
      vi.mocked(lockSessionActor).mockRejectedValueOnce(refused)
      await expect(h.service[write]('p1', mgr, true)).rejects.toBe(refused)
    },
  )

  it.each(['archive', 'unarchive'] as const)(
    '%s reads its answer after the commit',
    async (write) => {
      const row = { ...mine, archivedAt: write === 'archive' ? null : archivedAt }
      const answers = {
        archive: [[row], [row], []],
        unarchive: [[row], [{ ...sen, archivedAt: null }], [row]],
      }
      const h = makeHarness(answers[write])
      const committed = vi.fn()
      const run = h.db.transaction
      h.db.transaction = async (cb) => {
        const result = await run(cb)
        committed()
        return result
      }
      await h.service[write]('p1', mgr)
      const [read] = h.findOne.mock.invocationCallOrder
      expect(committed.mock.invocationCallOrder[0]).toBeLessThan(read!)
    },
  )

  it('unarchive answers 409 and writes nothing when the senior changed between the pre-read and the lock', async () => {
    const h = makeHarness([[mine], [sen], [{ ...mine, seniorId: 's2' }]])
    const err: unknown = await h.service.unarchive('p1', mgr, true).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(409)
    expect(err).toEqual(scopeErr('FINANCE_ROW_STATE_CHANGED_WHILE_EDITING'))
    expect(h.rec.updates).toHaveLength(0)
    expect(h.record).not.toHaveBeenCalled()
    expect(h.unarchivePairTx).not.toHaveBeenCalled()
  })

  it('unarchive refuses a project gone or reassigned to another manager under the lock, writing nothing', async () => {
    const gone = makeHarness([[mine], [sen], []])
    await expect(gone.service.unarchive('p1', mgr, true)).rejects.toMatchObject({ status: 404 })
    expect(gone.rec.updates).toHaveLength(0)
    const moved = makeHarness([[mine], [sen], [foreign]])
    const err: unknown = await moved.service.unarchive('p1', mgr, true).catch((e: unknown) => e)
    expect(err).toEqual(scopeErr('MANAGER_PROJECT_OUT_OF_SCOPE'))
    expect(moved.rec.updates).toHaveLength(0)
    expect(moved.unarchivePairTx).not.toHaveBeenCalled()
  })

  it("unarchive answers a missing or another manager's project from the unlocked pre-read, locking only the caller", async () => {
    vi.mocked(lockSessionActor).mockClear()
    const missing = makeHarness([[]])
    await expect(missing.service.unarchive('p1', mgr)).rejects.toMatchObject({ status: 404 })
    expect(missing.rec.locks).toEqual([])
    const other = makeHarness([[foreign], [sen], [foreign]])
    await expect(other.service.unarchive('p1', mgr)).rejects.toEqual(
      scopeErr('MANAGER_PROJECT_OUT_OF_SCOPE'),
    )
    expect(other.rec.locks).toEqual([])
    expect(vi.mocked(lockSessionActor).mock.calls).toEqual([
      [missing.tx, mgr, [], ARCHIVE_ROLES],
      [other.tx, mgr, [], ARCHIVE_ROLES],
    ])
  })

  it('unarchives his project with nothing to cascade: no scope read for an active senior', async () => {
    const h = makeHarness([[mine], [{ ...sen, archivedAt: null }], [mine]])
    await expect(h.service.unarchive('p1', mgr)).resolves.toBe(FOUND)
    expect(h.rec.updates).toEqual([
      { table: projects, values: expect.objectContaining({ archivedAt: null }) },
    ])
  })

  it("refuses another manager's project with 403 before the state check, writing nothing", async () => {
    const h = makeHarness([[{ ...foreign, archivedAt: null }]])
    const err: unknown = await h.service.archive('p1', mgr).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(403)
    expect(err).toEqual(scopeErr('MANAGER_PROJECT_OUT_OF_SCOPE'))
    expect(h.rec.updates).toHaveLength(0)
    // an already archived foreign project still answers 403, not 400
    const h2 = makeHarness([[foreign]])
    const err2: unknown = await h2.service.unarchive('p1', mgr).catch((e: unknown) => e)
    expect((err2 as HttpException).getStatus()).toBe(403)
  })

  it('unarchives his project with a cascade whose team and senior teams are all his', async () => {
    const h = makeHarness([
      [mine],
      [sen],
      [mine],
      [{ teamId: 't1' }],
      [{ id: 't1', name: 'Team', managerId: 'm-1', archivedAt: new Date() }],
      [{ managerId: 'm-1' }],
    ])
    await h.service.unarchive('p1', mgr, true)
    expect(h.unarchivePairTx).toHaveBeenCalledWith(h.tx, 's1', 'm-1', mgr, 't1')
  })

  it('refuses the cascade (403, no 409 naming entities) when the team is not his', async () => {
    const h = makeHarness([
      [mine],
      [sen],
      [mine],
      [{ teamId: 't1' }],
      [{ id: 't1', name: 'Team', managerId: 'm-2', archivedAt: new Date() }],
      [{ managerId: 'm-2' }],
    ])
    const err: unknown = await h.service.unarchive('p1', mgr).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(403)
    expect(err).toEqual(scopeErr('MANAGER_ARCHIVE_OUT_OF_SCOPE'))
    expect(h.unarchivePairTx).not.toHaveBeenCalled()
  })

  it('refuses the cascade when the senior also sits in a team of another manager', async () => {
    const h = makeHarness([
      [mine],
      [sen],
      [mine],
      [{ teamId: 't1' }],
      [{ id: 't1', name: 'Team', managerId: 'm-1', archivedAt: null }],
      [{ managerId: 'm-1' }, { managerId: 'm-2' }],
    ])
    const err: unknown = await h.service.unarchive('p1', mgr, true).catch((e: unknown) => e)
    expect(err).toEqual(scopeErr('MANAGER_ARCHIVE_OUT_OF_SCOPE'))
    expect(h.unarchivePairTx).not.toHaveBeenCalled()
  })

  it('impact preview: his project counts, a foreign one is 403', async () => {
    const h = makeHarness([[{ id: 'a' }]])
    h.findFirst.mockResolvedValue(mine)
    await expect(h.service.getArchiveImpact('p1', mgr)).resolves.toEqual({
      type: 'project',
      activeMembersCount: 1,
    })
    const f = makeHarness([])
    f.findFirst.mockResolvedValue(foreign)
    await expect(f.service.getArchiveImpact('p1', mgr)).rejects.toEqual(
      scopeErr('MANAGER_PROJECT_OUT_OF_SCOPE'),
    )
    expect(f.rec.selectArgs).toHaveLength(0)
  })
})
