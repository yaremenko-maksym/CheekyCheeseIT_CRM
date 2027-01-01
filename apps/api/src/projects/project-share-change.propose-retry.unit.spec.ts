/**
 * PR #1623 fix round 5 (SPEC-M-1; owner decision 2026-12-12 "every archive / unarchive / share
 * writer"): `proposeSeniorShareChange` re-runs its WHOLE transaction when Postgres kills it with
 * 40P01, and answers 409 — never 500 — once the attempts run out. Round 17 of S5 (the class of SR-H-2 of
 * #1719): the scope and the share's settability, again on the locked project. This file is what the
 * mutation gate can execute.
 */
import { HttpException } from '@nestjs/common'
import type { Role, SessionUser } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lockSessionActor } from '../common/lock-session-actor'
import { PG_DEADLOCK_DETECTED, PG_UNIQUE_VIOLATION } from '../database/pg-errors'
import { ProjectShareChangeService } from './project-share-change.service'

/** The shape drizzle-orm surfaces: the SQLSTATE lives on `.cause`. */
const deadlock = () =>
  Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED }),
  })

/** `transaction` never runs its body here: each call stands for one whole attempt. */
const makeSvc = (transaction: ReturnType<typeof vi.fn>) =>
  new ProjectShareChangeService(
    { db: { transaction } } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  )

const who = (id: string, role: Role) => ({ id, role }) as SessionUser
const ADMIN = who('admin-1', 'ADMIN')
const MANAGER = who('manager-1', 'MANAGER')

const propose = (svc: ProjectShareChangeService, actor = ADMIN, value: number | null = 30) =>
  svc.proposeSeniorShareChange('proj-1', 'senior-1', value, actor, 'Acme', undefined)

type Person = { role: Role; archivedAt: Date | null }
const SENIOR: Person = { role: 'SENIOR', archivedAt: null }
/** What the first lock returns: the caller, who could not be asked himself, and the approver. */
const people = (approver: Person | null) => [
  { id: 'hr-1', role: 'HR' as const, archivedAt: null },
  ...(approver ? [{ id: 'senior-1', ...approver }] : []),
]
vi.mock('../common/lock-session-actor')
const lockCaller = vi.mocked(lockSessionActor)
beforeEach(() => {
  lockCaller.mockReset().mockResolvedValue(people(SENIOR))
})
const approverTx = { name: 'the transaction' }

describe('ProjectShareChangeService.proposeSeniorShareChange — inside the attempt', () => {
  it('asks the project senior, and only them, to confirm', async () => {
    const STOP = new Error('stop after the approval insert')
    const approvals = { proposeInTx: vi.fn().mockRejectedValue(STOP) }
    const transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(approverTx))
    const svc = new ProjectShareChangeService(
      { db: { transaction } } as never,
      approvals as never,
      {} as never,
      {} as never,
      {} as never,
    )

    await expect(propose(svc)).rejects.toBe(STOP)
    expect(approvals.proposeInTx).toHaveBeenCalledWith(
      approverTx,
      expect.objectContaining({ subjectId: 'proj-1', approverUserIds: ['senior-1'] }),
    )
  })
})

describe('ProjectShareChangeService.proposeSeniorShareChange — on the locked project', () => {
  const HIS = { status: 'ACTIVE', managerId: 'manager-1', archivedAt: null, seniorId: 'senior-1' }
  /** Stops the body at the write: the test only asks whether it was reached. */
  const WRITTEN = new Error('reached the write')

  function harness(rows: object[], approver: Person | null = SENIOR) {
    const steps: string[] = []
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({
            for: async (mode: string) => {
              steps.push(`project ${mode}`)
              return rows
            },
          }),
        }),
      }),
      update: () => {
        steps.push('write')
        throw WRITTEN
      },
    }
    lockCaller.mockImplementation(async () => {
      steps.push('people')
      return people(approver)
    })
    const proposeInTx = vi.fn(async (_tx: unknown, _input: unknown) => {
      steps.push('approval')
      return [{ id: 'approval-1' }]
    })
    /** How each transaction ended: Postgres rolls back only the one whose callback throws. */
    const ends: string[] = []
    const transaction = async (fn: (t: unknown) => Promise<unknown>) => {
      try {
        const result = await fn(tx)
        ends.push('commit')
        return result
      } catch (err) {
        ends.push('rollback')
        throw err
      }
    }
    const svc = new ProjectShareChangeService(
      { db: { transaction } } as never,
      { proposeInTx } as never,
      {} as never,
      {} as never,
      {} as never,
    )
    return { svc, steps, ends, proposeInTx, tx }
  }

  it.each([
    ['gone', ADMIN, [], 404, 'PROJECT_NOT_FOUND'],
    ['of another manager', MANAGER, [{ ...HIS, managerId: 'manager-2' }], 403, undefined],
    ['archived', MANAGER, [{ ...HIS, archivedAt: new Date() }], 400, 'PROJECT_ALREADY_ARCHIVED'],
    [
      'archived, by an ADMIN',
      ADMIN,
      [{ ...HIS, archivedAt: new Date() }],
      400,
      'PROJECT_ALREADY_ARCHIVED',
    ],
    [
      'manager-owned',
      ADMIN,
      [{ ...HIS, managerId: 'senior-1' }],
      400,
      'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN',
    ],
  ])(
    '%s: refused after the approval row, nothing written',
    async (_l, actor, rows, status, code) => {
      const h = harness(rows)
      const err = (await propose(h.svc, actor).catch((e: unknown) => e)) as HttpException
      expect(err.getStatus()).toBe(status)
      expect((err.getResponse() as { code?: string }).code).toBe(code)
      // Order approvals, then project: the one of approve, reject and cancel.
      expect(h.steps).toEqual(['people', 'approval', 'project no key update'])
    },
  )

  it.each([
    ['archived', { ...SENIOR, archivedAt: new Date() }, 'ENTITLEMENT_TARGET_ARCHIVED'],
    ['a JUNIOR by now', { ...SENIOR, role: 'JUNIOR' as const }, 'USER_NOT_SENIOR_OR_ADMIN'],
    ['gone', null, 'USER_NOT_SENIOR_OR_ADMIN'],
  ])('the approver is %s: refused on the locked row, nothing opens', async (_l, approver, code) => {
    const h = harness([{ ...HIS }], approver)
    await expect(propose(h.svc)).rejects.toMatchObject({ status: 400, response: { code } })
    expect(h.steps).toEqual(['people'])
  })

  it('the caller and the approver: one pass, before the approval row', async () => {
    const h = harness([])
    lockCaller.mockRejectedValue(WRITTEN)
    await expect(propose(h.svc, MANAGER)).rejects.toBe(WRITTEN)
    const allowed = ['ADMIN', 'MANAGER']
    expect(lockCaller.mock.calls).toEqual([[h.tx, MANAGER, [['senior-1', 'share']], allowed]])
    expect(h.steps).toEqual([])
  })

  it('an ADMIN approver is asked as a senior is', async () => {
    const h = harness([{ ...HIS }], { role: 'ADMIN', archivedAt: null })
    await expect(propose(h.svc)).rejects.toBe(WRITTEN)
  })

  it.each([
    ['his MANAGER', MANAGER, 'manager-1'],
    ['an ADMIN, who has no scope', ADMIN, 'admin-1'],
    ['an impersonated MANAGER', { ...MANAGER, impersonatorId: 'admin-0' }, 'admin-0'],
  ])('%s: written, proposed by the real operator', async (_l, actor, by) => {
    const h = harness([{ ...HIS }])
    await expect(propose(h.svc, actor)).rejects.toBe(WRITTEN)
    expect(h.steps).toEqual(['people', 'approval', 'project no key update', 'write'])
    expect(h.proposeInTx.mock.calls[0]![1]).toMatchObject({ proposedByUserId: by })
  })

  // G2-1: the edit of `update()` committed before, so the share may have become the active one.
  it.each([
    ['the share', 30, { seniorSharePercentOverride: 30 }],
    ['no override', null, { seniorSharePercentOverride: null }],
    [
      'the share of a project now manager-owned',
      30,
      { seniorSharePercentOverride: 30, managerId: 'senior-1' },
    ],
  ])(
    '%s is already active: nothing opens, the approval row is rolled back',
    async (_l, value, now) => {
      const h = harness([{ ...HIS, ...now }])
      await expect(propose(h.svc, ADMIN, value)).resolves.toBeUndefined()
      expect(h.steps).toEqual(['people', 'approval', 'project no key update'])
      expect(h.ends).toEqual(['rollback'])
    },
  )

  it('already active on the project of another manager: still refused', async () => {
    const h = harness([{ ...HIS, managerId: 'manager-2', seniorSharePercentOverride: 30 }])
    await expect(propose(h.svc, MANAGER)).rejects.toMatchObject({ status: 403 })
  })

  it.each([
    ['clearing an active override', null, 30],
    ['another share', 30, 31],
  ])('%s is a change: written', async (_l, value, active) => {
    const h = harness([{ ...HIS, seniorSharePercentOverride: active }])
    await expect(propose(h.svc, ADMIN, value)).rejects.toBe(WRITTEN)
  })
})

describe('ProjectShareChangeService.proposeSeniorShareChange — another live proposal (CR-M-1)', () => {
  const collision = (constraint: string) =>
    Object.assign(new Error('Failed query'), {
      cause: Object.assign(new Error('duplicate key'), { code: PG_UNIQUE_VIOLATION, constraint }),
    })
  const LIVE = collision('uq_approvals_live_subject_approver')

  function harness(proposeInTx: ReturnType<typeof vi.fn>) {
    const transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(approverTx))
    const svc = new ProjectShareChangeService(
      { db: { transaction } } as never,
      { proposeInTx } as never,
      {} as never,
      {} as never,
      {} as never,
    )
    return { svc, transaction }
  }

  it('runs the whole transaction again', async () => {
    const STOP = new Error('the second attempt')
    const h = harness(vi.fn().mockRejectedValueOnce(LIVE).mockRejectedValueOnce(STOP))
    await expect(propose(h.svc)).rejects.toBe(STOP)
    expect(h.transaction).toHaveBeenCalledTimes(2)
  })

  it('on every attempt: 409 after the third', async () => {
    const h = harness(vi.fn().mockRejectedValue(LIVE))
    const err = (await propose(h.svc).catch((e: unknown) => e)) as HttpException
    expect(err.getStatus()).toBe(409)
    expect(err.getResponse()).toMatchObject({ code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' })
    expect(h.transaction).toHaveBeenCalledTimes(3)
  })

  it('another unique index: rethrown as it is, no second attempt', async () => {
    const other = collision('uq_other')
    const h = harness(vi.fn().mockRejectedValue(other))
    await expect(propose(h.svc)).rejects.toBe(other)
    expect(h.transaction).toHaveBeenCalledTimes(1)
  })
})

describe('ProjectShareChangeService.proposeSeniorShareChange — deadlock retry', () => {
  it('a 40P01 on the first attempt opens a fresh transaction, which commits', async () => {
    const transaction = vi.fn().mockRejectedValueOnce(deadlock()).mockResolvedValueOnce(undefined)

    await expect(propose(makeSvc(transaction))).resolves.toBeUndefined()
    expect(transaction).toHaveBeenCalledTimes(2)
  })

  it('a 40P01 on every attempt answers 409 FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', async () => {
    const transaction = vi.fn().mockRejectedValue(deadlock())

    const err = (await propose(makeSvc(transaction)).catch((e: unknown) => e)) as HttpException
    expect(err).toBeInstanceOf(HttpException)
    expect(err.getStatus()).toBe(409)
    expect(err.getResponse()).toMatchObject({ code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' })
    expect(transaction).toHaveBeenCalledTimes(3)
  })
})
