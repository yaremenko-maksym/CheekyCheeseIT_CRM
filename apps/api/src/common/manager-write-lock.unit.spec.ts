import { beforeEach, describe, expect, it, vi } from 'vitest'

import { isExclusivelyMine } from './manager-scope'
import { lockExclusiveForManager } from './manager-write-lock'

vi.mock('./manager-scope', () => ({ isExclusivelyMine: vi.fn() }))
const exclusive = vi.mocked(isExclusivelyMine)

const MANAGER = { id: 'mgr-1', role: 'MANAGER' }
const USER = 'user-1'

function txDouble(rows: unknown[]) {
  const calls: string[] = []
  const forFn = vi.fn((strength: string) => (calls.push(`lock:${strength}`), Promise.resolve(rows)))
  const tx = { select: vi.fn(() => ({ from: () => ({ where: () => ({ for: forFn }) }) })) }
  exclusive.mockImplementation(async () => (calls.push('recheck'), true))
  return { tx, calls, forFn }
}

describe('lockExclusiveForManager', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each(['ADMIN', 'HR', 'SENIOR'])('%s: no query at all, undefined', async (role) => {
    const { tx } = txDouble([])
    await expect(lockExclusiveForManager(tx as never, { id: 'x', role }, USER)).resolves.toBe(
      undefined,
    )
    expect(tx.select).not.toHaveBeenCalled()
    expect(exclusive).not.toHaveBeenCalled()
  })

  it('MANAGER: locks the row FOR UPDATE, then re-checks on the same tx, returns the row', async () => {
    const row = { role: 'SENIOR', archivedAt: null }
    const { tx, calls } = txDouble([row])
    await expect(lockExclusiveForManager(tx as never, MANAGER, USER)).resolves.toBe(row)
    expect(calls).toEqual(['lock:update', 'recheck'])
    expect(exclusive).toHaveBeenCalledWith({ db: tx }, MANAGER.id, USER)
  })

  it('MANAGER: no longer exclusively his under the lock → 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    const { tx } = txDouble([{ role: 'SENIOR', archivedAt: null }])
    exclusive.mockResolvedValue(false)
    await expect(lockExclusiveForManager(tx as never, MANAGER, USER)).rejects.toMatchObject({
      status: 403,
      response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' },
    })
  })
})
