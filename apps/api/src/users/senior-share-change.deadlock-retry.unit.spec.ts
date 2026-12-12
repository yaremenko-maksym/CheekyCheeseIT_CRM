/**
 * PR #1623 fix round 5 (security r4 scope note; owner decision 2026-12-12 "every archive /
 * unarchive / share writer"): the user-level senior-share writers re-run their WHOLE transaction
 * when Postgres kills it with 40P01, and answer 409 — never 500 — once the attempts run out.
 * The real-DB lock behaviour is the integration specs' job; this file is what the mutation gate
 * can execute.
 */
import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { PG_DEADLOCK_DETECTED } from '../database/pg-errors'
import { SeniorShareChangeService } from './senior-share-change.service'

vi.mock('./user-read.util', () => ({ loadUserById: vi.fn(async () => ({ id: 'admin-1' })) }))

const admin = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'a@test.spec',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 50,
} as SessionUser

/** The shape drizzle-orm surfaces: the SQLSTATE lives on `.cause`. */
const deadlock = () =>
  Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('deadlock detected'), { code: PG_DEADLOCK_DETECTED }),
  })

/** `transaction` never runs its body here: each call stands for one whole attempt. */
function makeSvc(transaction: ReturnType<typeof vi.fn>) {
  const profile = { buildProfileView: vi.fn(async () => 'PROFILE_VIEW') }
  const svc = new SeniorShareChangeService(
    { db: { transaction } } as never,
    {} as never,
    profile as never,
    {} as never,
  )
  return { svc, profile }
}

const WRITERS: [string, (svc: SeniorShareChangeService) => Promise<unknown>][] = [
  ['approveSeniorShareChange', (svc) => svc.approveSeniorShareChange('senior-1', admin)],
  ['rejectSeniorShareChange', (svc) => svc.rejectSeniorShareChange('senior-1', 'no', admin)],
  ['cancelSeniorShareChange', (svc) => svc.cancelSeniorShareChange('senior-1', admin)],
]

describe.each(WRITERS)('SeniorShareChangeService.%s — deadlock retry', (_name, call) => {
  it('a 40P01 on the first attempt opens a fresh transaction, which commits', async () => {
    const transaction = vi.fn().mockRejectedValueOnce(deadlock()).mockResolvedValueOnce(undefined)
    const { svc, profile } = makeSvc(transaction)

    await expect(call(svc)).resolves.toBe('PROFILE_VIEW')
    expect(transaction).toHaveBeenCalledTimes(2)
    // The read-back after commit runs once, not once per attempt.
    expect(profile.buildProfileView).toHaveBeenCalledTimes(1)
  })

  it('a 40P01 on every attempt answers 409 FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', async () => {
    const transaction = vi.fn().mockRejectedValue(deadlock())
    const { svc, profile } = makeSvc(transaction)

    const err = (await call(svc).catch((e: unknown) => e)) as HttpException
    expect(err).toBeInstanceOf(HttpException)
    expect(err.getStatus()).toBe(409)
    expect(err.getResponse()).toMatchObject({ code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' })
    expect(transaction).toHaveBeenCalledTimes(3)
    expect(profile.buildProfileView).not.toHaveBeenCalled()
  })
})
