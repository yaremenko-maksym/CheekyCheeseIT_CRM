/**
 * PR #1623 fix round 6 (SPEC-M-3; owner decision 2026-12-12 "every archive / unarchive / share
 * writer"): `adminUpdateUser` and `changeSalary` can open a senior-share proposal
 * (`proposeSeniorShareChangeInTx`) inside their own transaction, so each re-runs that WHOLE
 * transaction when Postgres kills it with 40P01, and answers 409 — never 500 — once the
 * attempts run out. The reads and guards before the transaction run once, not once per attempt.
 * This file is what the mutation gate can execute; the real-DB behaviour is the integration
 * specs' job.
 */
import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
import { AdminUserUpdateService } from './admin-user-update.service'
import { SalaryService } from './salary.service'

vi.mock('./manager-user-writes', () => ({
  assertActorMayWriteUser: vi.fn(async () => undefined),
  lockAndAssertActorMayWriteUser: vi.fn(async () => undefined),
  assertManagerDropRoleChange: vi.fn(async () => undefined),
}))

const ADMIN = { id: 'admin-1', role: 'ADMIN' } as const

/** The shape drizzle-orm surfaces: the SQLSTATE lives on `.cause`. */
const deadlock = () =>
  Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED }),
  })

const senior = {
  id: 'senior-1',
  role: 'SENIOR',
  email: 'senior@test.spec',
  archivedAt: null,
  seniorSharePercent: 26,
  technicalRoles: ['BACKEND'],
}

/** `transaction` never runs its body here: each call stands for one whole attempt. */
function harness(transaction: ReturnType<typeof vi.fn>) {
  const findById = vi.fn(async () => senior)
  const db = { db: { transaction } } as never
  const adminUpdate = new AdminUserUpdateService(db, { findById } as never)
  const salary = new SalaryService(db, { findById } as never)
  return { adminUpdate, salary, findById }
}

const WRITERS: [string, (h: ReturnType<typeof harness>) => Promise<unknown>][] = [
  [
    'AdminUserUpdateService.adminUpdateUser',
    (h) => h.adminUpdate.adminUpdateUser('senior-1', { seniorSharePercent: 30 }, 'admin-1', ADMIN),
  ],
  [
    'SalaryService.changeSalary',
    (h) => h.salary.changeSalary('senior-1', { seniorSharePercent: 30 }, 'admin-1', ADMIN),
  ],
]

describe.each(WRITERS)('%s — deadlock retry', (_name, call) => {
  it('a 40P01 on the first attempt opens a fresh transaction, which commits', async () => {
    const committed = { ...senior, pendingSeniorSharePercent: 30 }
    const transaction = vi.fn().mockRejectedValueOnce(deadlock()).mockResolvedValueOnce(committed)
    const h = harness(transaction)

    await expect(call(h)).resolves.toBe(committed)
    expect(transaction).toHaveBeenCalledTimes(2)
    // The read before the transaction is not repeated per attempt.
    expect(h.findById).toHaveBeenCalledTimes(1)
  })

  it('a 40P01 on every attempt answers 409 FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', async () => {
    const transaction = vi.fn().mockRejectedValue(deadlock())
    const h = harness(transaction)

    const err = (await call(h).catch((e: unknown) => e)) as HttpException
    expect(err).toBeInstanceOf(HttpException)
    expect(err.getStatus()).toBe(409)
    expect(err.getResponse()).toMatchObject({ code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' })
    expect(transaction).toHaveBeenCalledTimes(3)
  })
})
