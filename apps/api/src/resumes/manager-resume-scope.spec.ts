import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import type { DrizzleTx } from '../database/types'
import {
  canWriteResume,
  gatedWrite,
  resolveManagerResumeScope,
  resumeRights,
  resumeWriteGate,
} from './manager-resume-scope'

const { getManagerScope, isExclusivelyMine, lockExclusiveForManager } = vi.hoisted(() => ({
  getManagerScope: vi.fn(),
  isExclusivelyMine: vi.fn(),
  lockExclusiveForManager: vi.fn(),
}))
vi.mock('../common/manager-scope', () => ({ getManagerScope, isExclusivelyMine }))
vi.mock('../common/manager-write-lock', () => ({ lockExclusiveForManager }))

/** Manager-role plan PR 3b: the DB half of the MANAGER resume rule; the real queries are pinned by
 * `resumes.manager-scope.rbac.integration.spec.ts`. */

const db = {} as DatabaseService
const MANAGER = { id: 'manager-1', role: 'MANAGER' as const }
const SENIOR = 'senior-1'
const MINE = { readable: true, exclusive: true }
const READ_ONLY = { readable: true, exclusive: false }

describe('resolveManagerResumeScope', () => {
  beforeEach(() => {
    getManagerScope.mockReset()
    isExclusivelyMine.mockReset()
  })

  it.each(['ADMIN', 'HR', 'SENIOR', 'JUNIOR', 'DROP'] as const)(
    '%s gets no scope and no query runs',
    async (role) => {
      expect(await resolveManagerResumeScope(db, { id: 'x', role }, SENIOR)).toBeUndefined()
      expect(getManagerScope).not.toHaveBeenCalled()
      expect(isExclusivelyMine).not.toHaveBeenCalled()
    },
  )

  it('a senior outside his scope is neither readable nor his, without the exclusivity query', async () => {
    getManagerScope.mockResolvedValue({ readableUserIds: new Set(['someone-else']) })
    expect(await resolveManagerResumeScope(db, MANAGER, SENIOR)).toEqual({
      readable: false,
      exclusive: false,
    })
    expect(getManagerScope).toHaveBeenCalledWith(db, MANAGER.id)
    expect(isExclusivelyMine).not.toHaveBeenCalled()
  })

  it.each([true, false])('a senior he reads carries exclusive = %s', async (exclusive) => {
    getManagerScope.mockResolvedValue({ readableUserIds: new Set([SENIOR]) })
    isExclusivelyMine.mockResolvedValue(exclusive)
    expect(await resolveManagerResumeScope(db, MANAGER, SENIOR)).toEqual({
      readable: true,
      exclusive,
    })
    expect(isExclusivelyMine).toHaveBeenCalledWith(db, MANAGER.id, SENIOR)
  })
})

describe('resumeRights / canWriteResume (PR #1580 round 1, CR-M-1)', () => {
  it.each([
    ['MANAGER, exclusively his', MANAGER, MINE, { canEdit: true, canConfirm: true }],
    ['MANAGER, only readable', MANAGER, READ_ONLY, { canEdit: false, canConfirm: false }],
    ['HR', { id: 'hr', role: 'HR' as const }, undefined, { canEdit: true, canConfirm: true }],
    [
      'SENIOR, own',
      { id: SENIOR, role: 'SENIOR' as const },
      undefined,
      { canEdit: false, canConfirm: false },
    ],
  ])('%s', (_label, viewer, scope, rights) => {
    expect(resumeRights(viewer, SENIOR, scope)).toEqual(rights)
  })

  it('canWriteResume resolves the scope once and answers canEdit', async () => {
    getManagerScope.mockReset().mockResolvedValue({ readableUserIds: new Set([SENIOR]) })
    isExclusivelyMine.mockReset().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await canWriteResume(db, MANAGER, SENIOR)).toBe(true)
    expect(await canWriteResume(db, MANAGER, SENIOR)).toBe(false)
    expect(getManagerScope).toHaveBeenCalledTimes(2)
  })
})

describe('resumeWriteGate / gatedWrite (PR #1580 round 1, CR-H-2)', () => {
  const tx = { tx: true } as unknown as DrizzleTx
  const pool = { pool: true }
  const dbWithTx = {
    db: { ...pool, transaction: vi.fn(async (fn: (t: DrizzleTx) => unknown) => fn(tx)) },
  } as unknown as DatabaseService

  beforeEach(() => lockExclusiveForManager.mockReset())

  it.each(['ADMIN', 'HR', 'SENIOR'] as const)('%s gets no gate', (role) => {
    expect(resumeWriteGate({ id: 'x', role }, SENIOR)).toBeUndefined()
  })

  it("a MANAGER's gate locks that senior on the transaction it is given", async () => {
    lockExclusiveForManager.mockResolvedValue({ role: 'SENIOR', archivedAt: null })
    await expect(resumeWriteGate(MANAGER, SENIOR)!(tx)).resolves.toBeUndefined()
    expect(lockExclusiveForManager).toHaveBeenCalledWith(tx, MANAGER, SENIOR)
  })

  // PR #1580 round 2, S18-2: the locked row is re-validated as `assertAccess` admitted it.
  it.each(['HR', 'ADMIN', 'JUNIOR'])(
    'a senior who became %s under the lock is 404 RESUME_SENIOR_ONLY',
    async (role) => {
      lockExclusiveForManager.mockResolvedValue({ role, archivedAt: null })
      await expect(resumeWriteGate(MANAGER, SENIOR)!(tx)).rejects.toMatchObject({
        status: 404,
        response: { code: 'RESUME_SENIOR_ONLY' },
      })
    },
  )

  it('a senior row gone under the lock is the same 404 RESUME_SENIOR_ONLY, not a crash', async () => {
    lockExclusiveForManager.mockResolvedValue(undefined)
    await expect(resumeWriteGate(MANAGER, SENIOR)!(tx)).rejects.toMatchObject({
      status: 404,
      response: { code: 'RESUME_SENIOR_ONLY' },
    })
  })

  it('without a gate the write runs on the pool, no transaction', async () => {
    const write = vi.fn().mockResolvedValue('done')
    expect(await gatedWrite(dbWithTx, undefined, write)).toBe('done')
    expect(write).toHaveBeenCalledWith(dbWithTx.db)
    expect(dbWithTx.db.transaction).not.toHaveBeenCalled()
  })

  it('with a gate: one transaction, the gate first, then the write on the same handle', async () => {
    const calls: string[] = []
    const gate = vi.fn(async (t: DrizzleTx) => void calls.push(t === tx ? 'gate:tx' : 'gate:?'))
    const write = vi.fn(async (conn: unknown) => {
      calls.push(conn === tx ? 'write:tx' : 'write:?')
      return 'done'
    })
    expect(await gatedWrite(dbWithTx, gate, write)).toBe('done')
    expect(calls).toEqual(['gate:tx', 'write:tx'])
  })

  it('a refused gate stops the write', async () => {
    const refusal = new Error('MANAGER_USER_NOT_EXCLUSIVE')
    const write = vi.fn()
    await expect(gatedWrite(dbWithTx, () => Promise.reject(refusal), write)).rejects.toBe(refusal)
    expect(write).not.toHaveBeenCalled()
  })
})
