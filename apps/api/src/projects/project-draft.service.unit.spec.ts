/**
 * QA-M-1 of #1693: the DRAFT decision paths on recorded doubles, for the mutation gate. The same over
 * HTTP and a real DB is in `draft-drop-replaced.rbac.integration.spec.ts`.
 */
import type { SQL, Table } from 'drizzle-orm'
import { getTableName } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { NOTIFICATION_TITLES, type ApprovalGroupStatus, type SessionUser } from '@crm/shared'
import { makeProposeInTxStub } from '../approvals/__test-helpers__/approvals-stub'
import { RestartTransaction } from '../database/pg-errors'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { ProjectDraftService } from './project-draft.service'

const PROJECT = { id: 'p1', companyName: 'Acme' }
const DROP = { id: 'd1', role: 'DROP' } as SessionUser
const LOCKED: ReadonlySet<string> = new Set(['adm', 'd1'])
const LOCK = 'projects "projects"."id" = $1 ["p1"] for no key update'

function harness(aggregate: ApprovalGroupStatus = 'PENDING') {
  const steps: string[] = []
  const log = (name: string) => vi.fn(async () => void steps.push(name))
  const sqlOf = (w: SQL) => {
    const q = new PgDialect().sqlToQuery(w)
    return `${q.sql} ${JSON.stringify(q.params)}`
  }
  const tx = {
    select: () => ({
      from: (t: Table) => ({
        where: (w: SQL) => ({
          for: async (mode: string) => {
            steps.push(`${getTableName(t)} ${sqlOf(w)} for ${mode}`)
            return []
          },
        }),
      }),
    }),
    update: () => ({
      set: (v: { status: string }) => ({ where: async () => void steps.push(v.status) }),
    }),
  }
  const transaction = vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
    const result = await cb(tx)
    steps.push('commit')
    return result
  })
  const approvals = {
    lockPeopleFirst: vi.fn(async () => (steps.push('people'), LOCKED)),
    approveInTx: log('approve'),
    rejectInTx: log('reject'),
    withdrawApproverInTx: log('withdraw'),
    addApproversInTx: makeProposeInTxStub('row'),
    getStatusInTx: vi.fn(async () => aggregate),
  }
  const notifications = makeNotificationsStub()
  const loadForResponse = vi.fn(async () => (steps.push('response'), 'dto'))
  const service = new ProjectDraftService(
    { db: { transaction } } as never,
    approvals as never,
    { loadForResponse } as never,
    notifications,
  )
  return { service, tx, steps, transaction, approvals, notifications, loadForResponse }
}

const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' })

describe('ProjectDraftService approve / reject', () => {
  it.each([
    ['approve', 'APPROVED', 'ACTIVE', deadlock(), undefined],
    ['reject', 'REJECTED', 'REJECTED', new RestartTransaction('x'), new Map([['p1', 'no']])],
  ] as const)(
    '%s: people, project, approval rows, response, all before the commit; a lost lock is retried',
    async (action, aggregate, status, lost, reasons) => {
      const h = harness(aggregate)
      h.transaction.mockRejectedValueOnce(lost)
      const answer =
        action === 'approve'
          ? h.service.approveDraft('p1', DROP)
          : h.service.rejectDraft('p1', 'no', DROP)
      await expect(answer).resolves.toBe('dto')
      expect(h.transaction).toHaveBeenCalledTimes(2)
      expect(h.steps).toEqual(['people', LOCK, action, status, 'response', 'commit'])
      expect(h.approvals.lockPeopleFirst).toHaveBeenCalledWith(h.tx, 'PROJECT', 'p1', 'd1')
      expect(h.approvals[`${action}InTx`]).toHaveBeenCalledWith(h.tx, expect.anything(), LOCKED)
      expect(h.loadForResponse).toHaveBeenCalledWith('p1', DROP, reasons, h.tx)
    },
  )
})

describe('ProjectDraftService.replaceDropApprover', () => {
  const replace = (h: ReturnType<typeof harness>, from: string | null, to: string | null) =>
    h.service.replaceDropApprover(h.tx as never, PROJECT, from, to, 'adm')

  it('withdraws the old drop, asks the new one and tells him which approval it is', async () => {
    const h = harness()
    await replace(h, 'd0', 'd1')
    expect(h.approvals.withdrawApproverInTx).toHaveBeenCalledWith(h.tx, 'PROJECT', 'p1', 'd0')
    expect(h.approvals.addApproversInTx).toHaveBeenCalledWith(h.tx, {
      subjectType: 'PROJECT',
      subjectId: 'p1',
      approverUserIds: ['d1'],
      proposedByUserId: 'adm',
    })
    expect(h.notifications.emitInTx).toHaveBeenCalledWith(h.tx, expect.any(Function))
    expect(h.notifications.createManyInTx).toHaveBeenCalledWith(h.tx, [
      {
        userId: 'd1',
        type: 'PROJECT_CONFIRM_REQUIRED',
        title: NOTIFICATION_TITLES.PROJECT_CONFIRM_REQUIRED,
        subjectType: 'PROJECT',
        subjectId: 'p1',
        data: { projectName: 'Acme', approvalId: 'row-1' },
      },
    ])
    expect(h.steps).toEqual(['withdraw'])
  })

  it('no old drop: nobody is withdrawn', async () => {
    const h = harness()
    await replace(h, null, 'd1')
    expect(h.approvals.withdrawApproverInTx).not.toHaveBeenCalled()
    expect(h.approvals.addApproversInTx).toHaveBeenCalledTimes(1)
  })

  it('a cleared drop: nobody is asked, and the project nobody blocks any more is ACTIVE', async () => {
    const h = harness('APPROVED')
    await replace(h, 'd0', null)
    expect(h.approvals.addApproversInTx).not.toHaveBeenCalled()
    expect(h.notifications.emitInTx).not.toHaveBeenCalled()
    expect(h.steps).toEqual(['withdraw', 'ACTIVE'])
  })
})
