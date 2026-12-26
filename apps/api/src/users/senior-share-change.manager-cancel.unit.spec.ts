/**
 * Manager-role plan PR 3 part 2a, item 4: a MANAGER withdraws a pending senior-share proposal only on
 * a user exclusively his. The real-DB proof is `users.manager-writes.rbac.integration.spec.ts`; this
 * file is what the mutation gate can execute.
 */
import { HttpException } from '@nestjs/common'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { assertManagerMayWriteUser } from './manager-user-writes'
import { SeniorShareChangeService } from './senior-share-change.service'

vi.mock('./manager-user-writes', () => ({ assertManagerMayWriteUser: vi.fn() }))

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

/** Stops the transaction right at its start: the test only asks whether it was reached. */
const REACHED = new Error('reached the withdrawal')

function makeSvc() {
  const transaction = vi.fn(async () => {
    throw REACHED
  })
  const db = { db: { transaction } }
  return {
    svc: new SeniorShareChangeService(
      db as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ),
    db,
    transaction,
  }
}

describe('SeniorShareChangeService.cancelSeniorShareChange — MANAGER', () => {
  // Braced: a function returned from `beforeEach` is run by Vitest as teardown.
  beforeEach(() => {
    vi.mocked(assertManagerMayWriteUser).mockReset()
  })

  it('a user exclusively his: the scope check runs, then the withdrawal', async () => {
    vi.mocked(assertManagerMayWriteUser).mockResolvedValue(undefined)
    const { svc, db } = makeSvc()
    await expect(svc.cancelSeniorShareChange('senior-1', user('MANAGER'))).rejects.toBe(REACHED)
    expect(assertManagerMayWriteUser).toHaveBeenCalledWith(db, 'manager-1', 'senior-1')
  })

  it('a user not his: the scope refusal propagates, nothing withdrawn', async () => {
    const refused = new Error('MANAGER_USER_OUT_OF_SCOPE')
    vi.mocked(assertManagerMayWriteUser).mockRejectedValue(refused)
    const { svc, transaction } = makeSvc()
    await expect(svc.cancelSeniorShareChange('senior-2', user('MANAGER'))).rejects.toBe(refused)
    expect(transaction).not.toHaveBeenCalled()
  })

  it('an HR is still refused with the admin-only code, without the scope check', async () => {
    const { svc, transaction } = makeSvc()
    const err = (await svc
      .cancelSeniorShareChange('senior-1', user('HR'))
      .catch((e: unknown) => e)) as HttpException
    expect(err.getStatus()).toBe(403)
    expect(err.getResponse()).toMatchObject({ code: 'SHARE_CANCEL_ADMIN_ONLY' })
    expect(assertManagerMayWriteUser).not.toHaveBeenCalled()
    expect(transaction).not.toHaveBeenCalled()
  })
})
