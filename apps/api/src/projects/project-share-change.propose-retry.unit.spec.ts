/**
 * PR #1623 fix round 5 (SPEC-M-1; owner decision 2026-12-12 "every archive / unarchive / share
 * writer"): `proposeSeniorShareChange` re-runs its WHOLE transaction when Postgres kills it with
 * 40P01, and answers 409 — never 500 — once the attempts run out. This file is what the mutation
 * gate can execute.
 */
import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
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

const propose = (svc: ProjectShareChangeService) =>
  svc.proposeSeniorShareChange('proj-1', 'senior-1', 30, 'admin-1', 20, 'Acme')

describe('ProjectShareChangeService.proposeSeniorShareChange — inside the attempt', () => {
  it('asks the project senior, and only them, to confirm', async () => {
    const STOP = new Error('stop after the approval insert')
    const approvals = { proposeInTx: vi.fn().mockRejectedValue(STOP) }
    const transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({}))
    const svc = new ProjectShareChangeService(
      { db: { transaction } } as never,
      approvals as never,
      {} as never,
      {} as never,
      {} as never,
    )

    await expect(propose(svc)).rejects.toBe(STOP)
    expect(approvals.proposeInTx).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ subjectId: 'proj-1', approverUserIds: ['senior-1'] }),
    )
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
