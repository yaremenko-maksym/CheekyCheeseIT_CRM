/**
 * #1615 g3 (owner 2026-12-10): the MANAGER branches of `UserArchiveService` — the archive-impact
 * preview answers only where his archive would pass, and a pair-unarchive he drives checks the
 * unarchive cascade under the row lock. Unit doubles for the mutation gate; the real-DB proof is
 * `projects/manager-archive.rbac.integration.spec.ts`.
 */
import { ForbiddenException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError } from '../common/api-error'
import { managerSnapshotScope } from '../finance/manager-money-scope.util'
import { lockTeamsOf } from './archive-scope-lock.util'
import * as writes from './manager-user-writes'
import { UserArchiveService } from './user-archive.service'
import { loadUserById } from './user-read.util'

vi.mock('./archive-scope-lock.util')
vi.mock('./manager-user-writes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./manager-user-writes')>()),
  assertArchiveCascadeInScope: vi.fn(),
  assertUnarchiveCascadeInScope: vi.fn(),
}))
vi.mock('./user-read.util', () => ({ loadUserById: vi.fn() }))
vi.mock('../finance/manager-money-scope.util', () => ({
  managerSnapshotScope: vi.fn(() => sql`true`),
}))
const archiveGate = vi.mocked(writes.assertArchiveCascadeInScope)
const unarchiveGate = vi.mocked(writes.assertUnarchiveCascadeInScope)

const mgr = { id: 'm-1', role: 'MANAGER' } as unknown as SessionUser
const teamsLock = vi.mocked(lockTeamsOf)
const OUT = apiError('MANAGER_ARCHIVE_OUT_OF_SCOPE', 403)

function service(lockedUser: unknown = undefined) {
  const chain: Record<string, unknown> = {}
  for (const m of ['from', 'where', 'for']) chain[m] = () => chain
  chain.then = (res: (v: unknown) => unknown) => Promise.resolve([lockedUser]).then(res)
  const tx = { select: vi.fn(() => chain) }
  const rows: Record<string, unknown> = {}
  for (const m of ['from', 'where']) rows[m] = () => rows
  rows.then = (res: (v: unknown) => unknown) => Promise.resolve([]).then(res)
  const db = { db: { select: vi.fn(() => rows) } }
  const svc = new UserArchiveService(
    db as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  )
  return { svc, tx, db }
}

beforeEach(() => {
  archiveGate.mockReset()
  unarchiveGate.mockReset()
  teamsLock.mockReset()
  vi.mocked(loadUserById).mockReset()
  vi.mocked(managerSnapshotScope).mockClear()
})

describe('UserArchiveService.getArchiveImpact — MANAGER', () => {
  it('runs the archive cascade gate first; out of scope answers 403 and reads nothing', async () => {
    archiveGate.mockRejectedValue(OUT)
    const { svc, db } = service()
    await expect(svc.getArchiveImpact('u-1', mgr)).rejects.toBe(OUT)
    expect(archiveGate).toHaveBeenCalledWith(db, 'm-1', 'u-1')
    expect(loadUserById).not.toHaveBeenCalled()
  })

  it('in scope, goes on to the user lookup', async () => {
    archiveGate.mockResolvedValue(undefined)
    const { svc } = service()
    await expect(svc.getArchiveImpact('u-1', mgr)).rejects.toMatchObject({ status: 404 })
    expect(loadUserById).toHaveBeenCalledTimes(1)
  })

  it("scopes the pending money rows to his snapshot; an ADMIN's preview is unscoped", async () => {
    archiveGate.mockResolvedValue(undefined)
    vi.mocked(loadUserById).mockResolvedValue({ id: 'u-1', role: 'HR' } as never)
    const { svc } = service()
    await expect(svc.getArchiveImpact('u-1', mgr)).resolves.toMatchObject({ role: 'HR' })
    expect(managerSnapshotScope).toHaveBeenCalledWith('m-1')
    vi.mocked(managerSnapshotScope).mockClear()
    const admin = { id: 'a-1', role: 'ADMIN' } as unknown as SessionUser
    await expect(svc.getArchiveImpact('u-1', admin)).resolves.toMatchObject({ role: 'HR' })
    expect(managerSnapshotScope).not.toHaveBeenCalled()
  })

  it.each(['HR', 'SENIOR', 'JUNIOR', 'ACCOUNTANT', 'DROP'])(
    '%s: 403 before any gate',
    async (role) => {
      const { svc } = service()
      await expect(
        svc.getArchiveImpact('u-1', { id: 'x', role } as unknown as SessionUser),
      ).rejects.toBeInstanceOf(ForbiddenException)
      expect(archiveGate).not.toHaveBeenCalled()
    },
  )
})

describe('UserArchiveService.unarchivePairTx — MANAGER actor', () => {
  it('checks the unarchive cascade under the row lock, before the not-archived 400', async () => {
    unarchiveGate.mockRejectedValue(OUT)
    const { svc, tx } = service({ id: 'u-1', archivedAt: null })
    teamsLock.mockImplementationOnce(async () => expect(unarchiveGate).not.toHaveBeenCalled())
    await expect(svc.unarchivePairTx(tx as never, 'u-1', 'm-1', mgr)).rejects.toBe(OUT)
    expect(teamsLock.mock.calls).toEqual([[tx, 'u-1', 'no key update']])
    expect(unarchiveGate).toHaveBeenCalledWith({ db: tx }, 'm-1', 'u-1')
  })

  it('an ADMIN or a missing actor skips the gate', async () => {
    const { svc, tx } = service({ id: 'u-1', archivedAt: null })
    const admin = { id: 'a-1', role: 'ADMIN' } as unknown as SessionUser
    await expect(svc.unarchivePairTx(tx as never, 'u-1', 'a-1', admin)).rejects.toMatchObject({
      status: 400,
    })
    await expect(svc.unarchivePairTx(tx as never, 'u-1')).rejects.toMatchObject({ status: 400 })
    expect(teamsLock).not.toHaveBeenCalled()
    expect(unarchiveGate).not.toHaveBeenCalled()
  })
})
