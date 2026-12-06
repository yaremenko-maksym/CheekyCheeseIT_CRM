/** Manager-role plan PR 3, part 2a: `UsersAccessService` hands its DB to the user-write gates. */
import { describe, expect, it, vi } from 'vitest'
import { assertArchiveCascadeInScope, assertManagerMayWriteUser } from './manager-user-writes'
import { UsersAccessService } from './users-access.service'

vi.mock('./manager-user-writes', () => ({
  assertManagerMayWriteUser: vi.fn(async () => undefined),
  assertArchiveCascadeInScope: vi.fn(async () => undefined),
}))

describe('UsersAccessService — MANAGER user-write gates', () => {
  const db = { db: {} }
  const svc = new UsersAccessService(db as never)

  it('the write gate gets the service DB, his id and the target', async () => {
    await svc.assertManagerMayWriteUser('mgr-1', 'u-1')
    expect(vi.mocked(assertManagerMayWriteUser)).toHaveBeenCalledWith(db, 'mgr-1', 'u-1')
  })

  it('the archive gate gets the service DB, his id and the target', async () => {
    await svc.assertArchiveCascadeInScope('mgr-1', 'u-1')
    expect(vi.mocked(assertArchiveCascadeInScope)).toHaveBeenCalledWith(db, 'mgr-1', 'u-1')
  })

  it('a refusal propagates', async () => {
    vi.mocked(assertManagerMayWriteUser).mockRejectedValueOnce(new Error('refused'))
    await expect(svc.assertManagerMayWriteUser('mgr-1', 'u-1')).rejects.toThrow('refused')
    vi.mocked(assertArchiveCascadeInScope).mockRejectedValueOnce(new Error('out'))
    await expect(svc.assertArchiveCascadeInScope('mgr-1', 'u-1')).rejects.toThrow('out')
  })
})
