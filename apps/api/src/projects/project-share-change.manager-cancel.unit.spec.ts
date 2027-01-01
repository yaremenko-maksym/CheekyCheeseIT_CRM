/**
 * Manager-role plan PR 3 part 2a, item 4: a MANAGER withdraws a pending senior-share proposal only on
 * his live project. Owner OQ-4: never on a proposal for himself (he is the project senior), and he
 * does not approve or reject one either. The real-DB proof is
 * `projects.manager-writes.rbac.integration.spec.ts`; this file is what the mutation gate can execute.
 */
import { HttpException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { lockUserRowsFirst } from '../common/lock-order'
import { lockSessionActor } from '../common/lock-session-actor'
import { assertNotOwnSeniorShare, assertSeniorShareSettable } from './project-access.service'
import { ProjectShareChangeService } from './project-share-change.service'

// PR #1623 fix round 3: the lock-order helper is proven in common/lock-order.spec.ts; inert here.
vi.mock('../common/lock-order')
vi.mock('../common/lock-session-actor')
const lockCaller = vi.mocked(lockSessionActor)
beforeEach(() => {
  lockCaller.mockReset().mockResolvedValue([])
  vi.mocked(lockUserRowsFirst).mockResolvedValue([])
})

const user = (role: SessionUser['role']) =>
  ({
    id: 'manager-1',
    role,
    displayName: role,
    email: 'u@test.spec',
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
  }) as SessionUser

/** Stops the transaction body right after the gate: the test only asks whether it was reached. */
const REACHED = new Error('reached the withdrawal')

function makeSvc(rows: unknown[]) {
  const chain = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue(rows),
  }
  const select = vi.fn((_fields: Record<string, unknown>) => chain)
  // `select` on the prototype: the transaction still equals `{}` in an assertion.
  const tx = Object.create({ select }) as object
  const transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx))
  const db = { db: { select, transaction } }
  const approvals = {
    cancelInTx: vi.fn().mockRejectedValue(REACHED),
    approveInTx: vi.fn().mockRejectedValue(REACHED),
    rejectInTx: vi.fn().mockRejectedValue(REACHED),
  }
  const svc = new ProjectShareChangeService(
    db as never,
    approvals as never,
    {} as never,
    {} as never,
    {} as never,
  )
  return { svc, transaction, approvals, select }
}

const refusal = async (p: Promise<unknown>) => {
  const err = (await p.catch((e: unknown) => e)) as HttpException
  return { status: err.getStatus(), body: err.getResponse() }
}

describe('ProjectShareChangeService.cancelSeniorShareChange — MANAGER', () => {
  it('his live project: reaches the withdrawal', async () => {
    const { svc, approvals } = makeSvc([{ managerId: 'manager-1', archivedAt: null }])
    await expect(svc.cancelSeniorShareChange('proj-1', user('MANAGER'))).rejects.toBe(REACHED)
    expect(approvals.cancelInTx).toHaveBeenCalledWith({}, 'PROJECT_SENIOR_SHARE', 'proj-1')
  })

  it('reads only the scope columns of the project', async () => {
    const { svc, select } = makeSvc([{ managerId: 'manager-1', archivedAt: null }])
    await svc.cancelSeniorShareChange('proj-1', user('MANAGER')).catch(() => undefined)
    expect(Object.keys(select.mock.calls[0]![0]).sort()).toEqual([
      'archivedAt',
      'managerId',
      'seniorId',
    ])
  })

  for (const [label, rows, status, code] of [
    [
      'his live project where he is the senior (OQ-4)',
      [{ managerId: 'manager-1', archivedAt: null, seniorId: 'manager-1' }],
      403,
      'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN',
    ],
    [
      'a foreign project',
      [{ managerId: 'manager-2', archivedAt: null }],
      403,
      'MANAGER_PROJECT_OUT_OF_SCOPE',
    ],
    [
      'an unmanaged project',
      [{ managerId: null, archivedAt: null }],
      403,
      'MANAGER_PROJECT_OUT_OF_SCOPE',
    ],
    [
      'his archived project',
      [{ managerId: 'manager-1', archivedAt: new Date('2026-11-01') }],
      400,
      'PROJECT_ALREADY_ARCHIVED',
    ],
    [
      "another manager's archived project",
      [{ managerId: 'manager-2', archivedAt: new Date('2026-11-01') }],
      403,
      'MANAGER_PROJECT_OUT_OF_SCOPE',
    ],
    ['a missing project', [], 404, 'PROJECT_NOT_FOUND'],
  ] as const) {
    it(`${label}: ${status} ${code}, nothing withdrawn`, async () => {
      const { svc, approvals } = makeSvc([...rows])
      const r = await refusal(svc.cancelSeniorShareChange('proj-1', user('MANAGER')))
      expect(r.status).toBe(status)
      expect(r.body).toMatchObject({ code })
      expect(approvals.cancelInTx).not.toHaveBeenCalled()
    })
  }

  it.each(['ADMIN', 'MANAGER'] as const)(
    'a locked %s who is refused: his own 403, before any read of the project',
    async (role) => {
      const { svc, approvals, select } = makeSvc([])
      lockCaller.mockImplementation(async (_tx, _actor, _others, _allowed, refuse) => {
        throw refuse!()
      })
      const r = await refusal(svc.cancelSeniorShareChange('proj-1', user(role)))
      expect(r).toMatchObject({
        status: 403,
        body: { code: 'SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY' },
      })
      const call = lockCaller.mock.calls[0]!.slice(0, 4)
      expect(call).toEqual([{}, user(role), [], ['ADMIN', 'MANAGER']])
      expect(select).not.toHaveBeenCalled()
      expect(approvals.cancelInTx).not.toHaveBeenCalled()
    },
  )

  it('an ADMIN has no scope: no read of it', async () => {
    const { svc, select } = makeSvc([])
    await expect(svc.cancelSeniorShareChange('proj-1', user('ADMIN'))).rejects.toBe(REACHED)
    expect(select).not.toHaveBeenCalled()
  })

  it('an HR is still refused with the admin-only code, without a project lookup', async () => {
    const { svc, transaction } = makeSvc([{ managerId: 'manager-1', archivedAt: null }])
    const r = await refusal(svc.cancelSeniorShareChange('proj-1', user('HR')))
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ code: 'SHARE_CANCEL_ADMIN_ACCOUNTANT_ONLY' })
    expect(transaction).not.toHaveBeenCalled()
  })
})

// Round 17 of S5 (the class of SR-H-2 of #1719): the same checks once more, on the row the withdrawal
// locked. The real-DB proof is `project-write-race.realdb.integration.spec.ts`.
describe('cancelSeniorShareChange — the project changed while the call waited', () => {
  const HIS = { managerId: 'manager-1', archivedAt: null, seniorId: 'senior-1' }

  function waiting(locked: object) {
    const { svc, approvals, transaction } = makeSvc([])
    approvals.cancelInTx.mockResolvedValue(undefined)
    const update = vi.fn(() => {
      throw REACHED
    })
    const forLock = vi.fn((_mode: string) => ({ limit: async () => [locked] }))
    const where = () => ({ limit: async () => [HIS], for: forLock })
    const tx = { select: () => ({ from: () => ({ where }) }), update }
    transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx))
    return { svc, approvals, update, forLock }
  }

  it.each([
    ['another manager has it', { managerId: 'manager-2' }, 403, 'MANAGER_PROJECT_OUT_OF_SCOPE'],
    ['it is archived', { archivedAt: new Date() }, 400, 'PROJECT_ALREADY_ARCHIVED'],
    ['he is its senior', { seniorId: 'manager-1' }, 403, 'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN'],
  ])('%s: refused under the lock, nothing written', async (_l, over, status, code) => {
    const h = waiting({ ...HIS, ...over })
    const r = await refusal(h.svc.cancelSeniorShareChange('proj-1', user('MANAGER')))
    expect(r).toMatchObject({ status, body: { code } })
    expect(h.approvals.cancelInTx).toHaveBeenCalledOnce()
    expect(h.forLock).toHaveBeenCalledWith('update')
    expect(h.update).not.toHaveBeenCalled()
  })

  it('still his: the withdrawal is written', async () => {
    const h = waiting(HIS)
    await expect(h.svc.cancelSeniorShareChange('proj-1', user('MANAGER'))).rejects.toBe(REACHED)
  })

  it('an ADMIN has no scope: a project of another manager, archived, is written', async () => {
    const h = waiting({ ...HIS, managerId: 'manager-2', archivedAt: new Date() })
    await expect(h.svc.cancelSeniorShareChange('proj-1', user('ADMIN'))).rejects.toBe(REACHED)
  })
})

describe('ProjectShareChangeService approve / reject — owner OQ-4', () => {
  const act = {
    approve: (svc: ProjectShareChangeService, who: SessionUser) =>
      svc.approveSeniorShareChange('proj-1', who),
    reject: (svc: ProjectShareChangeService, who: SessionUser) =>
      svc.rejectSeniorShareChange('proj-1', 'no', who),
  }

  for (const [name, run] of Object.entries(act)) {
    it(`${name}: a MANAGER who is the project senior → 403 MANAGER_OWN_SENIOR_SHARE_FORBIDDEN, nothing written`, async () => {
      const { svc, transaction, select } = makeSvc([{ seniorId: 'manager-1' }])
      const r = await refusal(run(svc, user('MANAGER')))
      expect(r.status).toBe(403)
      expect(r.body).toMatchObject({ code: 'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN' })
      expect(transaction).not.toHaveBeenCalled()
      expect(Object.keys(select.mock.calls[0]![0])).toEqual(['seniorId', 'managerId'])
    })

    it(`${name}: a MANAGER who is not the senior reaches the approver check`, async () => {
      const { svc, transaction } = makeSvc([{ seniorId: 'senior-9' }])
      await expect(run(svc, user('MANAGER'))).rejects.toBe(REACHED)
      expect(transaction).toHaveBeenCalledOnce()
    })

    it(`${name}: a MANAGER on a missing project reaches the approver check (its 404)`, async () => {
      const { svc, transaction } = makeSvc([])
      await expect(run(svc, user('MANAGER'))).rejects.toBe(REACHED)
      expect(transaction).toHaveBeenCalledOnce()
    })

    it(`${name}: a SENIOR approver is not looked up`, async () => {
      const { svc, select } = makeSvc([{ seniorId: 'manager-1' }])
      await expect(run(svc, user('SENIOR'))).rejects.toBe(REACHED)
      expect(select).not.toHaveBeenCalled()
    })
  }
})

describe('assertNotOwnSeniorShare (owner OQ-4)', () => {
  it('a MANAGER who is the project senior: 403 MANAGER_OWN_SENIOR_SHARE_FORBIDDEN', () => {
    expect(() => assertNotOwnSeniorShare({ seniorId: 'manager-1' }, user('MANAGER'))).toThrow(
      expect.objectContaining({
        status: 403,
        response: expect.objectContaining({ code: 'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN' }),
      }),
    )
  })

  it('a MANAGER who is not the senior passes', () => {
    expect(() => assertNotOwnSeniorShare({ seniorId: 'senior-1' }, user('MANAGER'))).not.toThrow()
  })

  it('only a MANAGER is refused: another role that is the senior passes', () => {
    expect(() => assertNotOwnSeniorShare({ seniorId: 'manager-1' }, user('SENIOR'))).not.toThrow()
  })
})

describe('manager-owned project (owner decision 2026-12-03)', () => {
  const OWNED = { seniorId: 'manager-1', managerId: 'manager-1' }
  const CODE = 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN'

  it('approve: the MANAGER gets 400 with the manager-owned code, nothing written', async () => {
    const { svc, transaction } = makeSvc([OWNED])
    const r = await refusal(svc.approveSeniorShareChange('proj-1', user('MANAGER')))
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ code: CODE })
    expect(transaction).not.toHaveBeenCalled()
  })

  it('reject: the MANAGER keeps the OQ-4 refusal (reject is not a setter)', async () => {
    const { svc } = makeSvc([OWNED])
    const r = await refusal(svc.rejectSeniorShareChange('proj-1', 'no', user('MANAGER')))
    expect(r.status).toBe(403)
    expect(r.body).toMatchObject({ code: 'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN' })
  })

  it('approve: re-checked under the row lock, so an ADMIN approver writes nothing', async () => {
    const update = vi.fn()
    const tx = {
      select: () => ({
        from: () => ({ where: () => ({ for: () => ({ limit: async () => [OWNED] }) }) }),
      }),
      update,
    }
    const approvals = { approveInTx: vi.fn(async () => undefined) }
    const svc = new ProjectShareChangeService(
      { db: { transaction: async (fn: (t: unknown) => Promise<unknown>) => fn(tx) } } as never,
      approvals as never,
      {} as never,
      {} as never,
      {} as never,
    )
    const r = await refusal(svc.approveSeniorShareChange('proj-1', user('ADMIN')))
    expect(r.status).toBe(400)
    expect(r.body).toMatchObject({ code: CODE })
    expect(approvals.approveInTx).toHaveBeenCalledOnce()
    expect(update).not.toHaveBeenCalled()
  })

  it('assertSeniorShareSettable refuses any role on a manager-owned project', () => {
    for (const role of ['ADMIN', 'MANAGER'] as const) {
      expect(() => assertSeniorShareSettable(OWNED, user(role))).toThrow(
        expect.objectContaining({ status: 400, response: expect.objectContaining({ code: CODE }) }),
      )
    }
  })

  it('assertSeniorShareSettable passes an unmanaged or differently managed project', () => {
    const admin = user('ADMIN')
    expect(() => assertSeniorShareSettable({ seniorId: 's', managerId: null }, admin)).not.toThrow()
    expect(() => assertSeniorShareSettable({ seniorId: 's', managerId: 'm' }, admin)).not.toThrow()
  })

  it('assertSeniorShareSettable keeps OQ-4 for a MANAGER senior of a foreign project', () => {
    expect(() =>
      assertSeniorShareSettable({ seniorId: 'manager-1', managerId: 'm' }, user('MANAGER')),
    ).toThrow(expect.objectContaining({ status: 403 }))
  })
})
