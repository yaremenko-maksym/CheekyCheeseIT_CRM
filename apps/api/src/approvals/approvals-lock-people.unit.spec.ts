/**
 * Review of #1712, fix round 13 (CR-H-1): a decision locks the people it writes a reference to before
 * the subject, and never meets a new one behind the lock. Recorded doubles for the mutation gate; the
 * same against a real unarchive is in `projects/draft-drop-replaced.rbac.integration.spec.ts`.
 */
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import { RestartTransaction } from '../database/pg-errors'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { buildApprovalsService } from './__test-helpers__/build-approvals-service'

const SUBJECT_ID = 'b1000000-0000-4000-a000-000000000001'
const APPROVER = 'b1000000-0000-4000-a000-000000000005'
const PROPOSER = 'b1000000-0000-4000-a000-000000000004'
const LATER = 'b1000000-0000-4000-a000-000000000009'
const INPUT = { subjectType: 'PROJECT', subjectId: SUBJECT_ID, approverUserId: APPROVER }

const row = (over: Record<string, unknown> = {}) => ({
  id: 'b1000000-0000-4000-a000-000000000101',
  subjectType: 'PROJECT',
  subjectId: SUBJECT_ID,
  approverUserId: APPROVER,
  status: 'PENDING' as const,
  rejectionReason: null,
  decidedAt: null,
  proposedByUserId: PROPOSER,
  supersededAt: null,
  createdAt: new Date('2026-12-19T00:00:00Z'),
  ...over,
})

/** A handle that answers every read with `rows` and records each locking read. */
function handle(rows: Record<string, unknown>[]) {
  const locks: string[] = []
  const select = vi.fn(() => {
    let name = ''
    let params: unknown[] = []
    const chain = {
      from: (t: Table) => ((name = getTableName(t)), chain),
      where: (w: SQL) => ((params = new PgDialect().sqlToQuery(w).params), chain),
      orderBy: () => chain,
      limit: async () => rows,
      for: (mode: string) => (locks.push(`${name} ${params.join()} ${mode}`), chain),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(rows).then(resolve),
    }
    return chain
  })
  const update = vi.fn(() => ({
    set: (v: Record<string, unknown>) => ({
      where: () => ({
        returning: async () => [{ ...rows[0], ...v }],
        then: (resolve: (v: unknown) => unknown) => Promise.resolve([]).then(resolve),
      }),
    }),
  }))
  return { select, update, locks }
}

/** The pool is poisoned: every read below must use the handle it is given. */
function build() {
  const notifications = makeNotificationsStub()
  return { service: buildApprovalsService({ db: {} } as never, { notifications }), notifications }
}

describe('lockPeopleFirst', () => {
  it('locks the actor and every live proposer once, in ascending id order, and returns them', async () => {
    const tx = handle([row({ proposedByUserId: LATER }), row(), row()])
    const locked = await build().service.lockPeopleFirst(
      tx as never,
      'PROJECT',
      SUBJECT_ID,
      APPROVER,
    )
    expect(tx.locks).toEqual([PROPOSER, APPROVER, LATER].map((id) => `users ${id} key share`))
    expect([...locked]).toEqual([PROPOSER, APPROVER, LATER])
  })
})

describe.each(['approve', 'reject'] as const)('%sInTx and the locked people', (action) => {
  const answer = (tx: unknown, b: ReturnType<typeof build>, locked?: ReadonlySet<string>) =>
    action === 'approve'
      ? b.service.approveInTx(tx as never, INPUT, locked)
      : b.service.rejectInTx(tx as never, { ...INPUT, reason: 'no' }, locked)

  it('a proposer nobody locked: the transaction starts again, nothing is written', async () => {
    const tx = handle([row()])
    const b = build()
    await expect(answer(tx, b, new Set([APPROVER]))).rejects.toEqual(
      new RestartTransaction('the proposer changed while the decision waited'),
    )
    expect(tx.update).not.toHaveBeenCalled()
    expect(b.notifications.emitInTx).not.toHaveBeenCalled()
  })

  it.each([
    ['the proposer is locked', new Set([APPROVER, PROPOSER])],
    ['the caller locks nobody (a share change)', undefined],
  ])('%s: answered, and a deadlock of the notification reaches the caller', async (_l, locked) => {
    const tx = handle([row()])
    const b = build()
    await expect(answer(tx, b, locked)).resolves.toMatchObject({
      status: action === 'approve' ? 'APPROVED' : 'REJECTED',
    })
    expect(b.notifications.emitInTx).toHaveBeenCalledWith(tx, expect.any(Function), {
      rethrowDeadlock: true,
    })
  })
})

describe('reads on the handle of the caller', () => {
  it('getStatus and getPendingApproverIds use it', async () => {
    const { service } = build()
    const tx = handle([row()])
    await expect(service.getStatus('PROJECT', SUBJECT_ID, tx as never)).resolves.toBe('PENDING')
    await expect(
      service.getPendingApproverIds('PROJECT', [SUBJECT_ID], tx as never),
    ).resolves.toEqual(new Map([[SUBJECT_ID, new Set([APPROVER])]]))
  })
})
