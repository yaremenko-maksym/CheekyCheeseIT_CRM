/**
 * Manager-role plan PR 3b-1: the role gates and scope checks of `InterviewsService.create`,
 * `remove` and `getHrSummary` for the scoped-board roles (HR, MANAGER). The real queries are pinned
 * by `interviews.manager-scope.rbac.integration.spec.ts` and `hr-summary.integration.spec.ts`; these
 * doubles let the mutation gate see the branches.
 */
import { ForbiddenException, HttpException } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { InterviewsService } from './interviews.service'
import { lockSessionActor } from '../common/lock-session-actor'
import { lockExclusiveForManager } from '../common/manager-write-lock'
import { lockSeniorBoard } from './senior-board-lock'
import { purgeInterviewRecordingsInTx } from '../integrations/meeting-recorder/media/recording-media-purge.service'
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'
import { recordingDb } from '../test/__test-helpers__/recording-db'

vi.mock('../common/lock-session-actor', () => ({ lockSessionActor: vi.fn() }))
const sessionMock = vi.mocked(lockSessionActor)
/** The caller still has the role of his session. */
const roleUnchanged: typeof lockSessionActor = async (_tx, actor, _others, allowed) => {
  if (!allowed.includes(actor.role)) throw new ForbiddenException()
  return []
}
vi.mock('../common/manager-write-lock', () => ({ lockExclusiveForManager: vi.fn() }))
vi.mock('../users/archive-scope-lock.util', () => ({ lockTeamsOf: vi.fn() }))
const lockMock = vi.mocked(lockExclusiveForManager)
vi.mock('./senior-board-lock', () => ({ lockSeniorBoard: vi.fn() }))
const boardMock = vi.mocked(lockSeniorBoard)
vi.mock('../integrations/meeting-recorder/media/recording-media-purge.service', () => ({
  purgeInterviewRecordingsInTx: vi.fn(),
}))
const purgeMock = vi.mocked(purgeInterviewRecordingsInTx)
/** The team ids of an HR, read before the board is locked; no step of the write itself. */
const noTeams = { from: () => ({ where: () => Promise.resolve([]) }) }
/** Stops a write right after the step under test, so the double needs no further query shape. */
const STOP = new Error('stop after the step under test')

const IN_SCOPE = 'b1000000-0000-4000-aa00-000000000001'
const FOREIGN = 'b1000000-0000-4000-aa00-000000000002'
const VIEWER_ID = 'c1000000-0000-4000-aa00-000000000009'
const OPERATOR_ID = 'c1000000-0000-4000-aa00-00000000000a'

function viewer(role: string): SessionUser {
  return { id: VIEWER_ID, role } as unknown as SessionUser
}

function service(opts: { seniorIds?: string[]; interviewSeniorId?: string } = {}) {
  const wheres: unknown[] = []
  const select = vi.fn(() => ({
    from: () => ({
      where: (w: unknown) => {
        wheres.push(w)
        return Promise.resolve([{ openCount: 2, hiredThisMonthCount: 1, cnt: 3 }])
      },
    }),
  }))
  const deleted: unknown[] = []
  const calls: string[] = []
  sessionMock.mockReset()
  sessionMock.mockImplementation(roleUnchanged)
  lockMock.mockReset()
  lockMock.mockImplementation(async () => (calls.push('lock'), undefined))
  boardMock.mockReset()
  boardMock.mockImplementation(async () => {
    calls.push('board')
    return [{ id: 'int-1', stage: 'HR_SCREEN' }]
  })
  purgeMock.mockReset()
  purgeMock.mockImplementation(async () => {
    calls.push('purge')
    return { recordings: [], purgedIds: [], artifacts: [] }
  })
  const del = vi.fn(() => ({
    where: (w: unknown) => (calls.push('delete'), deleted.push(w), Promise.resolve()),
  }))
  const update = vi.fn(() => {
    calls.push('update')
    throw STOP
  })
  // `create`'s first query after the locks (the `max(position)` read).
  const txSelect = vi.fn((cols: Record<string, unknown>) => {
    if ('teamId' in cols) return noTeams
    calls.push('select')
    throw STOP
  })
  const tx = { delete: del, update, select: txSelect }
  const transaction = vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
  const findFirst = vi
    .fn()
    .mockResolvedValue(
      opts.interviewSeniorId ? { id: 'int-1', seniorId: opts.interviewSeniorId } : undefined,
    )
  const db = { db: { select, transaction, query: { interviews: { findFirst } } } }
  const accessPolicy = {
    assertSeniorHasActiveTeam: vi.fn().mockResolvedValue(undefined),
    getAccessibleSeniorIds: vi.fn().mockResolvedValue(new Set(opts.seniorIds ?? [IN_SCOPE])),
    assertManagerOwnsBoard: vi.fn().mockResolvedValue(undefined),
    assertUpdateAccess: vi.fn().mockResolvedValue(undefined),
  }
  const svc = new InterviewsService(db as never, {} as never, accessPolicy as never)
  return { svc, select, wheres, del, deleted, findFirst, accessPolicy, calls, tx }
}

const codeOf = (e: unknown) => ((e as HttpException).getResponse() as { code?: string }).code

describe('InterviewsService.create — role gate and board scope', () => {
  it.each(['JUNIOR', 'DROP'])('%s is refused at the gate (plain 403)', async (role) => {
    const { svc, accessPolicy } = service()
    const err = await svc
      .create({ seniorId: IN_SCOPE } as never, viewer(role))
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ForbiddenException)
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
  })

  it.each(['HR', 'MANAGER'])(
    '%s on a senior outside the scope: 403 INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS, ownership never checked',
    async (role) => {
      const { svc, accessPolicy } = service()
      const err = await svc
        .create({ seniorId: FOREIGN } as never, viewer(role))
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(403)
      expect(codeOf(err)).toBe('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS')
      expect(accessPolicy.getAccessibleSeniorIds).toHaveBeenCalledWith(viewer(role))
      expect(accessPolicy.assertManagerOwnsBoard).not.toHaveBeenCalled()
    },
  )
})

// Owner 2026-12-05 (decision (c) on #1593): interview delete is ADMIN-only for a MANAGER — his
// board keeps create / update / move; the delete is refused before any lookup, so every id answers
// the same 403 (no existence oracle). HR keeps its scoped delete (not part of the decision).
describe('InterviewsService.remove — role gate and board scope', () => {
  it.each(['JUNIOR', 'SENIOR', 'DROP', 'MANAGER'])(
    '%s is refused before any lookup (plain 403)',
    async (role) => {
      const { svc, findFirst, del } = service({ interviewSeniorId: IN_SCOPE })
      await expect(svc.remove('int-1', viewer(role))).rejects.toBeInstanceOf(ForbiddenException)
      expect(findFirst).not.toHaveBeenCalled()
      expect(del).not.toHaveBeenCalled()
    },
  )

  it('a missing card is 404 INTERVIEW_NOT_FOUND', async () => {
    const { svc, del } = service()
    const err = await svc.remove('int-1', viewer('HR')).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(404)
    expect(codeOf(err)).toBe('INTERVIEW_NOT_FOUND')
    expect(del).not.toHaveBeenCalled()
  })

  it('HR: a card on a foreign senior is 403 INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS and kept', async () => {
    const { svc, del, accessPolicy } = service({ interviewSeniorId: FOREIGN })
    const err = await svc.remove('int-1', viewer('HR')).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(403)
    expect(codeOf(err)).toBe('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS')
    expect(accessPolicy.assertManagerOwnsBoard).not.toHaveBeenCalled()
    expect(del).not.toHaveBeenCalled()
  })

  it('HR: a card on a senior in scope is deleted after the ownership check', async () => {
    const HR = viewer('HR')
    const { svc, deleted, accessPolicy, calls, tx } = service({ interviewSeniorId: IN_SCOPE })
    await svc.remove('int-1', HR)
    expect(accessPolicy.assertManagerOwnsBoard).toHaveBeenCalledWith(HR, IN_SCOPE)
    expect(compileWhere(deleted[0]).params).toEqual(['int-1'])
    // CR-H-2 / SR-M-R3-1: the senior lock + re-check, then the board, inside the delete's
    // transaction, before the delete.
    expect(boardMock).toHaveBeenCalledWith(tx, IN_SCOPE)
    expect(lockMock).toHaveBeenCalledWith(tx, HR, IN_SCOPE)
    // Backlog 280: the card's recordings are purged in the same tx, by the deleting user.
    expect(purgeMock).toHaveBeenCalledWith(tx, 'int-1', VIEWER_ID)
    expect(calls).toEqual(['lock', 'board', 'purge', 'delete'])
  })

  it('the purge names the ADMIN behind an impersonated session', async () => {
    const { svc, tx } = service({ interviewSeniorId: IN_SCOPE })
    await svc.remove('int-1', { ...viewer('HR'), impersonatorId: OPERATOR_ID } as SessionUser)
    expect(purgeMock).toHaveBeenCalledWith(tx, 'int-1', OPERATOR_ID)
  })

  it('CR-H-2: a senior refused under the lock refuses the delete and keeps the card', async () => {
    const { svc, del } = service({ interviewSeniorId: IN_SCOPE })
    lockMock.mockRejectedValue(new ForbiddenException())
    await expect(svc.remove('int-1', viewer('HR'))).rejects.toBeInstanceOf(ForbiddenException)
    expect(del).not.toHaveBeenCalled()
  })

  it('a refused ownership check keeps the card', async () => {
    const { svc, del, accessPolicy } = service({ interviewSeniorId: IN_SCOPE })
    accessPolicy.assertManagerOwnsBoard.mockRejectedValue(new ForbiddenException())
    await expect(svc.remove('int-1', viewer('HR'))).rejects.toBeInstanceOf(ForbiddenException)
    expect(del).not.toHaveBeenCalled()
  })

  it('ADMIN deletes any card without a scope lookup', async () => {
    const { svc, deleted, accessPolicy } = service({ interviewSeniorId: FOREIGN })
    await svc.remove('int-1', viewer('ADMIN'))
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
    expect(deleted).toHaveLength(1)
  })
})

describe('CR-H-2 / SR-M-R3-1: every board write locks the senior, then the board, then writes', () => {
  const MANAGER = viewer('MANAGER')
  const ops = (svc: InterviewsService, actor: SessionUser) => ({
    create: () => svc.create({ seniorId: IN_SCOPE } as never, actor),
    update: () => svc.update('int-1', {} as never, actor),
    move: () => svc.move('int-1', { stage: 'HIRED', position: 0 } as never, actor),
    // The delete is ADMIN / HR only (owner 2026-12-05): its lock order is pinned with HR.
    remove: () => svc.remove('int-1', actor.role === 'MANAGER' ? viewer('HR') : actor),
  })
  // The first step of each op after the two locks (`create` reads `max(position)` first, `update`
  // re-reads the call key under the lock, S19-3; a hire reads the card's linked project).
  const firstWrite = { create: 'select', update: 'select', move: 'select', remove: 'purge' }

  it.each(['create', 'update', 'move', 'remove'] as const)(
    '%s: the senior lock + re-check, then the board lock on the same tx, then the write',
    async (op) => {
      const { svc, calls, tx } = service({ interviewSeniorId: IN_SCOPE })
      await ops(svc, MANAGER)
        [op]()
        .catch((e: unknown) => {
          if (e !== STOP) throw e
        })
      expect(boardMock).toHaveBeenCalledWith(tx, IN_SCOPE)
      expect(lockMock).toHaveBeenCalledWith(tx, op === 'remove' ? viewer('HR') : MANAGER, IN_SCOPE)
      // `remove` has no STOP: its first write (the recording purge) is followed by the delete.
      expect(calls.slice(0, 3)).toEqual(['lock', 'board', firstWrite[op]])
    },
  )

  it.each(['create', 'update', 'move', 'remove'] as const)(
    '%s: a senior shared under the lock stops the write before the board lock',
    async (op) => {
      const { svc, calls } = service({ interviewSeniorId: IN_SCOPE })
      const refused = new ForbiddenException()
      lockMock.mockImplementation(async () => {
        calls.push('lock')
        throw refused
      })
      await expect(ops(svc, MANAGER)[op]()).rejects.toBe(refused)
      expect(calls).toEqual(['lock'])
    },
  )

  // S18-2: the locked senior is re-validated as the pre-check admitted him (a SENIOR).
  it.each([
    ['create', 403, 'INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS'],
    ['update', 404, 'INTERVIEW_NOT_FOUND'],
    ['move', 404, 'INTERVIEW_NOT_FOUND'],
    ['remove', 404, 'INTERVIEW_NOT_FOUND'],
  ] as const)(
    '%s: a senior whose role changed under the lock is %i %s, nothing written',
    async (op, status, code) => {
      const { svc, calls } = service({ interviewSeniorId: IN_SCOPE })
      lockMock.mockImplementation(async () => {
        calls.push('lock')
        return { role: 'HR', archivedAt: null }
      })
      const err = await ops(svc, MANAGER)
        [op]()
        .catch((e: unknown) => e)
      expect((err as HttpException).getStatus()).toBe(status)
      expect(codeOf(err)).toBe(code)
      expect(calls).toEqual(['lock'])
    },
  )

  it('a locked senior who is still a SENIOR goes on to the write', async () => {
    const { svc, calls } = service({ interviewSeniorId: IN_SCOPE })
    lockMock.mockImplementation(async () => {
      calls.push('lock')
      return { role: 'SENIOR', archivedAt: null }
    })
    await svc.remove('int-1', viewer('HR'))
    expect(calls).toEqual(['lock', 'board', 'purge', 'delete'])
  })

  // S19-3: the card deleted between the pre-transaction read and the lock is a 404, never a
  // silent success with an audit row for a card that no longer exists.
  it.each(['ADMIN', 'MANAGER'])(
    'update (%s): a card gone from the locked board is 404 INTERVIEW_NOT_FOUND, nothing read or written',
    async (role) => {
      const { svc, calls } = service({ interviewSeniorId: IN_SCOPE })
      boardMock.mockImplementation(async () => (calls.push('board'), []))
      const err = await svc.update('int-1', {} as never, viewer(role)).catch((e: unknown) => e)
      expect((err as HttpException).getStatus()).toBe(404)
      expect(codeOf(err)).toBe('INTERVIEW_NOT_FOUND')
      expect(calls).toEqual(['lock', 'board'])
    },
  )
})

describe('every write asks for the current role of the caller before it answers anything', () => {
  const BOARD = ['ADMIN', 'HR', 'MANAGER', 'SENIOR']
  const WRITES = [
    ['create', BOARD, (svc: InterviewsService, a: SessionUser) => svc.create({} as never, a)],
    ['update', BOARD, (svc: InterviewsService, a: SessionUser) => svc.update('x', {} as never, a)],
    ['move', BOARD, (svc: InterviewsService, a: SessionUser) => svc.move('x', {} as never, a)],
    ['remove', ['ADMIN', 'HR'], (svc: InterviewsService, a: SessionUser) => svc.remove('x', a)],
  ] as const

  it.each(WRITES)('%s: refused under the lock, nothing looked up', async (_write, allowed, run) => {
    const { svc, findFirst, accessPolicy, tx, calls } = service()
    const refused = new ForbiddenException()
    sessionMock.mockRejectedValue(refused)
    const actor = viewer('HR')
    await expect(run(svc, actor)).rejects.toBe(refused)
    expect(sessionMock.mock.calls).toEqual([[tx, actor, [], allowed]])
    expect(findFirst).not.toHaveBeenCalled()
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })

  it.each(WRITES)('%s: a DROP is a plain 403', async (_write, _allowed, run) => {
    const { svc, findFirst } = service()
    await expect(run(svc, viewer('DROP'))).rejects.toBeInstanceOf(ForbiddenException)
    expect(findFirst).not.toHaveBeenCalled()
  })
})

describe('InterviewsService.getHrSummary — role gate and scope', () => {
  it.each(['JUNIOR', 'SENIOR', 'DROP'])(
    '%s: 403 INTERVIEW_HR_SUMMARY_FORBIDDEN, no query',
    async (role) => {
      const { svc, select } = service()
      const err = await svc.getHrSummary(viewer(role)).catch((e: unknown) => e)
      expect((err as HttpException).getStatus()).toBe(403)
      expect(codeOf(err)).toBe('INTERVIEW_HR_SUMMARY_FORBIDDEN')
      expect(select).not.toHaveBeenCalled()
    },
  )

  it('ADMIN: no scope filter on either count, no scope lookup', async () => {
    const { svc, wheres, accessPolicy } = service()
    expect(await svc.getHrSummary(viewer('ADMIN'))).toEqual({
      openInterviews: 2,
      hiredThisMonth: 1,
      activeProjects: 3,
    })
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
    expect(compileWhere(wheres[0]).params).toEqual([])
    expect(wheres[1]).toBeUndefined()
  })

  it.each(['HR', 'MANAGER'])('%s with no seniors: all zero, no query', async (role) => {
    const { svc, select } = service({ seniorIds: [] })
    expect(await svc.getHrSummary(viewer(role))).toEqual({
      openInterviews: 0,
      hiredThisMonth: 0,
      activeProjects: 0,
    })
    expect(select).not.toHaveBeenCalled()
  })

  it('HR: interviews and projects are scoped to its seniors', async () => {
    const { svc, wheres } = service()
    await svc.getHrSummary(viewer('HR'))
    expect(compileWhere(wheres[0]).params).toEqual([IN_SCOPE])
    const projects = compileWhere(wheres[1])
    expect(projects.sql).toContain('"senior_id"')
    expect(projects.params).toEqual([IN_SCOPE])
  })

  it('MANAGER: interviews of his seniors; projects he manages only', async () => {
    const { svc, wheres } = service()
    await svc.getHrSummary(viewer('MANAGER'))
    expect(compileWhere(wheres[0]).params).toEqual([IN_SCOPE])
    const projects = compileWhere(wheres[1])
    expect(projects.sql).toContain('"manager_id"')
    expect(projects.params).toEqual([VIEWER_ID])
  })

  // Real drizzle over a recorder: the double above never sees the select list.
  it.each([
    ['one second before Kyiv midnight', '2026-12-31T21:59:59.000Z', '2026-11-30T22:00:00.000Z'],
    ['at Kyiv midnight', '2026-12-31T22:00:00.000Z', '2026-12-31T22:00:00.000Z'],
  ])('counts the hires since the start of the Kyiv month: %s', async (_case, now, monthStart) => {
    vi.useFakeTimers({ now: new Date(now) })
    try {
      const { db, statements } = recordingDb((s) => (s.includes('"interviews"') ? [[2, 1]] : [[3]]))
      const svc = new InterviewsService({ db } as never, {} as never, {} as never)
      expect(await svc.getHrSummary(viewer('ADMIN'))).toMatchObject({ hiredThisMonth: 1 })
      expect(statements[0]).toContain(
        `filter (where "stage" = 'HIRED' and "updated_at" >= '${monthStart}')`,
      )
    } finally {
      vi.useRealTimers()
    }
  })
})

// PR #1580 round 4, CR-H-R4-1 (the two S19-3 mutation survivors in `update`).
describe('InterviewsService.update — the card and its call key are taken from under the lock', () => {
  const OLD_URL = 'https://meet.example/old'
  const NEW_URL = 'https://meet.example/new'

  /**
   * `tx.select(cols)` answers like Postgres: only the selected columns of the locked row. The
   * pre-transaction read (`findFirst`) already carries the new URL, so only the locked re-read
   * shows that the call key changes; the second `findFirst` (the result read) stops the call.
   */
  function updateService(
    board: { id: string; stage: string }[],
    locked: Record<string, unknown> | null = { callUrl: OLD_URL, scheduledAt: null },
  ) {
    const selected: Record<string, unknown>[] = []
    const audits: Record<string, unknown>[] = []
    const writes: Record<string, unknown>[] = []
    sessionMock.mockReset()
    sessionMock.mockImplementation(roleUnchanged)
    lockMock.mockReset()
    lockMock.mockResolvedValue(undefined)
    boardMock.mockReset()
    boardMock.mockResolvedValue(board)
    const tx = {
      select: vi.fn((cols: Record<string, unknown>) => {
        selected.push(cols)
        const rows = locked
          ? [Object.fromEntries(Object.keys(cols).map((k) => [k, locked[k]]))]
          : []
        return { from: () => ({ where: () => Promise.resolve(rows) }) }
      }),
      update: vi.fn(() => ({
        set: (data: Record<string, unknown>) => (
          writes.push(data),
          { where: () => Promise.resolve() }
        ),
      })),
      insert: vi.fn(() => ({
        values: (v: Record<string, unknown>) => (audits.push(v), Promise.resolve()),
      })),
    }
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        id: 'int-1',
        seniorId: IN_SCOPE,
        callUrl: NEW_URL,
        scheduledAt: null,
      })
      .mockRejectedValueOnce(STOP)
    const db = {
      db: {
        transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
        query: { interviews: { findFirst } },
      },
    }
    const accessPolicy = {
      assertUpdateAccess: vi.fn().mockResolvedValue(undefined),
      getAccessibleSeniorIds: vi.fn().mockResolvedValue(new Set([IN_SCOPE])),
    }
    const svc = new InterviewsService(db as never, {} as never, accessPolicy as never)
    return { svc, tx, selected, audits, writes }
  }

  it('a locked board that holds other cards but not this one is 404, nothing read or written', async () => {
    const { svc, tx } = updateService([{ id: 'int-other', stage: 'HR_SCREEN' }])
    const err = await svc
      .update('int-1', { callUrl: NEW_URL } as never, viewer('ADMIN'))
      .catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(404)
    expect(codeOf(err)).toBe('INTERVIEW_NOT_FOUND')
    expect(tx.select).not.toHaveBeenCalled()
    expect(tx.update).not.toHaveBeenCalled()
    expect(tx.insert).not.toHaveBeenCalled()
  })

  it('the call key read under the lock, not the stale pre-transaction one, decides the change and the audit "before"', async () => {
    const { svc, selected, audits, writes } = updateService([{ id: 'int-1', stage: 'HR_SCREEN' }])
    await expect(svc.update('int-1', { callUrl: NEW_URL } as never, viewer('ADMIN'))).rejects.toBe(
      STOP,
    )
    expect(selected.map((cols) => Object.keys(cols).sort())).toEqual([['callUrl', 'scheduledAt']])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ callUrl: NEW_URL, matchKeyChangedAt: sql`now()` })
    expect(audits).toEqual([
      expect.objectContaining({
        action: 'interview-call-changed',
        interviewId: 'int-1',
        // OLD_URL was under the lock; the stale copy had none, which would say 'set'.
        metadata: { callUrl: 'changed', scheduledAt: { before: null, after: null } },
      }),
    ])
  })
  const BOARD = [{ id: 'int-1', stage: 'HR_SCREEN' }]
  const AT_OLD = new Date('2026-12-01T10:00:00.000Z')
  const AT_NEW = new Date('2026-12-02T10:00:00.000Z')

  it('the card gone by the locked re-read is 404, nothing written', async () => {
    const { svc, writes, audits } = updateService(BOARD, null)
    const err = await svc
      .update('int-1', { callUrl: NEW_URL } as never, viewer('ADMIN'))
      .catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(404)
    expect(codeOf(err)).toBe('INTERVIEW_NOT_FOUND')
    expect([writes, audits]).toEqual([[], []])
  })

  it.each([
    ['the same call URL as the locked row', { callUrl: OLD_URL }],
    ['no call key in the payload', { companyName: 'Renamed Co' }],
    ['the same time as the locked row', { scheduledAt: AT_OLD.toISOString() }],
  ])('%s: no call change, no matchKeyChangedAt, no audit', async (_name, dto) => {
    const { svc, writes, audits } = updateService(BOARD, {
      callUrl: OLD_URL,
      scheduledAt: AT_OLD,
    })
    await expect(svc.update('int-1', dto as never, viewer('ADMIN'))).rejects.toBe(STOP)
    expect(writes).toHaveLength(1)
    expect(writes[0]).not.toHaveProperty('matchKeyChangedAt')
    expect(audits).toEqual([])
  })

  it.each([
    ['a plain session: the session user', {}, VIEWER_ID],
    ['an impersonated session: the ADMIN behind it', { impersonatorId: OPERATOR_ID }, OPERATOR_ID],
  ])('the call audit names the operator, %s', async (_label, session, actorUserId) => {
    const { svc, audits } = updateService(BOARD)
    const actor = { ...viewer('HR'), ...session } as SessionUser
    await expect(svc.update('int-1', { callUrl: NEW_URL } as never, actor)).rejects.toBe(STOP)
    expect(audits).toEqual([expect.objectContaining({ actorUserId })])
  })

  it('only the time changes: the audit says the link is unchanged and carries the new time', async () => {
    const { svc, writes, audits } = updateService(BOARD, {
      callUrl: OLD_URL,
      scheduledAt: AT_OLD,
    })
    await expect(
      svc.update('int-1', { scheduledAt: AT_NEW.toISOString() } as never, viewer('ADMIN')),
    ).rejects.toBe(STOP)
    expect(writes[0]).toMatchObject({ matchKeyChangedAt: sql`now()` })
    expect(audits[0]?.['metadata']).toEqual({
      callUrl: 'unchanged',
      scheduledAt: { before: AT_OLD.toISOString(), after: AT_NEW.toISOString() },
    })
  })

  it.each([
    ['the time is cleared', AT_OLD, null],
    ['a time is set on an unscheduled card', null, AT_NEW],
  ])('%s: a call change against the locked time', async (_label, locked, next) => {
    const { svc, writes, audits } = updateService(BOARD, {
      callUrl: OLD_URL,
      scheduledAt: locked,
    })
    await expect(
      svc.update(
        'int-1',
        { scheduledAt: next === null ? null : next.toISOString() } as never,
        viewer('ADMIN'),
      ),
    ).rejects.toBe(STOP)
    expect(writes[0]).toMatchObject({ scheduledAt: next, matchKeyChangedAt: sql`now()` })
    expect(audits[0]?.['metadata']).toEqual({
      callUrl: 'unchanged',
      scheduledAt: { before: locked?.toISOString() ?? null, after: next?.toISOString() ?? null },
    })
  })
})

describe('QA-M-40: a move with the hire dialog values passes the project gates first', () => {
  const PROJECT = { name: 'P', rate: 1500 } as never

  function withProjects(
    assertMayCreateFromInterview: () => Promise<void>,
    linkedRows: { createdProjectId: string | null }[] = [{ createdProjectId: null }],
    seniorArchivedAt: Date | null | 'no row' = null,
  ) {
    const built = service({ interviewSeniorId: IN_SCOPE })
    const projects = { assertMayCreateFromInterview: vi.fn(assertMayCreateFromInterview) }
    const seniorRows = seniorArchivedAt === 'no row' ? [] : [{ archivedAt: seniorArchivedAt }]
    // CR-M-2: the card's linked project, read under the board lock. Like Postgres, the double
    // answers only the selected columns, so a read that drops `createdProjectId` sees no link.
    // The other read is the senior's `archivedAt`, once his row is locked.
    const tx = built.tx as unknown as { select: unknown }
    const select = (cols: Record<string, unknown>) => ({
      from: () => ({
        // The HR of the senior's teams: none.
        innerJoin: () => ({ where: () => Promise.resolve([]) }),
        where: () =>
          // The `id` read is the sub-query of the HR lookup, not a read of its own.
          (
            'id' in cols || built.calls.push('archivedAt' in cols ? 'senior' : 'linked'),
            Promise.resolve(
              ('archivedAt' in cols ? seniorRows : linkedRows).map((row) =>
                Object.fromEntries(
                  Object.keys(cols).map((k) => [k, (row as Record<string, unknown>)[k]]),
                ),
              ),
            )
          ),
      }),
    })
    tx.select = vi.fn((cols: Record<string, unknown>) =>
      'teamId' in cols ? noTeams : select(cols),
    )
    const db = (built.svc as unknown as { db: unknown }).db
    const svc = new InterviewsService(db as never, projects as never, built.accessPolicy as never)
    return { ...built, svc, projects }
  }
  const run = (p: Promise<unknown>) =>
    p.catch((e: unknown) => {
      if (e !== STOP) throw e
    })

  it('the gate runs after the board access check, with the senior and the values', async () => {
    const { svc, projects, accessPolicy, calls } = withProjects(async () => undefined)
    const actor = viewer('HR')
    await run(svc.move('int-1', { stage: 'HIRED', position: 0, project: PROJECT } as never, actor))
    expect(accessPolicy.assertUpdateAccess).toHaveBeenCalled()
    expect(projects.assertMayCreateFromInterview).toHaveBeenCalledWith(IN_SCOPE, PROJECT, actor)
    expect(calls).toEqual(['lock', 'board', 'senior', 'linked', 'update'])
  })

  it('CR-M-2: a card that already has a project refuses the values with 409, nothing written', async () => {
    const { svc, calls } = withProjects(async () => undefined, [{ createdProjectId: 'p-1' }])
    const err = await svc
      .move('int-1', { stage: 'HIRED', position: 0, project: PROJECT } as never, viewer('HR'))
      .catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(409)
    expect(codeOf(err)).toBe('INTERVIEW_PROJECT_ALREADY_EXISTS')
    expect(calls).toEqual(['lock', 'board', 'senior', 'linked'])
  })

  it('a plain move of a card that already has a project goes on to the write', async () => {
    const { svc, calls } = withProjects(async () => undefined, [{ createdProjectId: 'p-1' }])
    await run(svc.move('int-1', { stage: 'HIRED', position: 0 } as never, viewer('HR')))
    expect(calls).toEqual(['lock', 'board', 'linked', 'update'])
  })

  it.each(['ADMIN', 'HR', 'MANAGER', 'SENIOR'])(
    'backlog 569: %s cannot make a first hire without the project and its rate, nothing written',
    async (role) => {
      const { svc, calls } = withProjects(async () => undefined)
      const err = await svc
        .move('int-1', { stage: 'HIRED', position: 0 } as never, viewer(role))
        .catch((e: unknown) => e)
      expect((err as HttpException).getStatus()).toBe(400)
      expect(codeOf(err)).toBe('INTERVIEW_HIRE_PROJECT_REQUIRED')
      expect(calls).toEqual(['lock', 'board', 'linked'])
    },
  )

  it('a move to any other stage neither needs nor reads a project', async () => {
    const { svc, calls } = withProjects(async () => undefined)
    await run(svc.move('int-1', { stage: 'REJECTED', position: 0 } as never, viewer('HR')))
    expect(calls).toEqual(['lock', 'board', 'update'])
  })

  it('CR-M-2: no row read back for the card is not a link; the move goes on to the write', async () => {
    const { svc, calls } = withProjects(async () => undefined, [])
    await run(
      svc.move('int-1', { stage: 'HIRED', position: 0, project: PROJECT } as never, viewer('HR')),
    )
    expect(calls).toEqual(['lock', 'board', 'senior', 'linked', 'update'])
  })

  it('no row read back for the card still needs the values: the 400, not a crash', async () => {
    const { svc } = withProjects(async () => undefined, [])
    const err = await svc
      .move('int-1', { stage: 'HIRED', position: 0 } as never, viewer('HR'))
      .catch((e: unknown) => e)
    expect(codeOf(err)).toBe('INTERVIEW_HIRE_PROJECT_REQUIRED')
  })

  it('no row read back for the senior is not an archived senior; the move goes on', async () => {
    const { svc, calls } = withProjects(async () => undefined, undefined, 'no row')
    await run(
      svc.move('int-1', { stage: 'HIRED', position: 0, project: PROJECT } as never, viewer('HR')),
    )
    expect(calls).toEqual(['lock', 'board', 'senior', 'linked', 'update'])
  })

  it.each(['ADMIN', 'HR', 'MANAGER', 'SENIOR'])(
    'backlog 569: %s sending the values for an archived senior is 400, nothing written',
    async (role) => {
      const { svc, calls } = withProjects(async () => undefined, undefined, new Date())
      const err = await svc
        .move('int-1', { stage: 'HIRED', position: 0, project: PROJECT } as never, viewer(role))
        .catch((e: unknown) => e)
      expect((err as HttpException).getStatus()).toBe(400)
      expect(codeOf(err)).toBe('ARCHIVED_USER_CANNOT_JOIN_PROJECT')
      expect(calls).toEqual(['lock', 'board', 'senior'])
    },
  )

  it('SR-L-1: a re-hire for an archived senior creates no project and goes on to the write', async () => {
    const { svc, calls } = withProjects(
      async () => undefined,
      [{ createdProjectId: 'p-1' }],
      new Date(),
    )
    await run(svc.move('int-1', { stage: 'HIRED', position: 0 } as never, viewer('MANAGER')))
    expect(calls).toContain('update')
  })

  // SR-L-1 is the hire's rule only: the other board writes of an archived senior's card stay open.
  it('SR-L-1: a MANAGER editing a card of an archived senior is not refused', async () => {
    const { svc, calls } = withProjects(async () => undefined, undefined, new Date())
    await expect(
      svc.update('int-1', { companyName: 'Acme' } as never, viewer('MANAGER')),
    ).rejects.toBe(STOP)
    expect(calls[0]).toBe('lock')
  })

  it('a refused gate moves nothing: no transaction is opened', async () => {
    const { svc, calls } = withProjects(async () => {
      throw new ForbiddenException()
    })
    await expect(
      svc.move(
        'int-1',
        { stage: 'HIRED', position: 0, project: PROJECT } as never,
        viewer('SENIOR'),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(calls).toEqual([])
  })

  it('a move without the values (a re-hire) never asks the project gates', async () => {
    const { svc, projects } = withProjects(async () => undefined, [{ createdProjectId: 'p-1' }])
    await svc
      .move('int-1', { stage: 'HIRED', position: 0 } as never, viewer('SENIOR'))
      .catch((e: unknown) => {
        if (e !== STOP) throw e
      })
    expect(projects.assertMayCreateFromInterview).not.toHaveBeenCalled()
  })
})
