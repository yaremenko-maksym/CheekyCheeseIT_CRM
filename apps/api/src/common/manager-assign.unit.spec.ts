/**
 * Manager-role plan PR 3 (SPEC-M-1, AC 4): the ADMIN-only `managerId` setter, unit doubles. The
 * real-DB proof is `manager-assign.rbac.integration.spec.ts`.
 */
import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import { isAssignableManager, resolveManagerAssignment } from './manager-assign'

const MGR = '00000000-0000-4000-8000-000000000001'

function dbReturning(rows: { role: string; archivedAt: Date | null }[]) {
  const limit = vi.fn().mockResolvedValue(rows)
  const where = vi.fn(() => ({ limit }))
  const from = vi.fn(() => ({ where }))
  const select = vi.fn(() => ({ from }))
  return { db: { db: { select } } as never, select, limit }
}

async function refusal(p: Promise<unknown>): Promise<{ status: number; code: unknown }> {
  try {
    await p
  } catch (e) {
    const err = e as HttpException
    const body = err.getResponse() as { code?: unknown }
    return { status: err.getStatus(), code: body.code }
  }
  throw new Error('expected a refusal')
}

describe('resolveManagerAssignment', () => {
  it('absent key = no change, for any role, without touching the DB', async () => {
    const { db, select } = dbReturning([])
    expect(await resolveManagerAssignment(db, undefined, { role: 'MANAGER' })).toBeUndefined()
    expect(await resolveManagerAssignment(db, undefined, { role: 'ADMIN' })).toBeUndefined()
    expect(select).not.toHaveBeenCalled()
  })

  it.each(['MANAGER', 'HR', 'SENIOR', 'JUNIOR', 'ACCOUNTANT', 'DROP'])(
    '%s is refused 403 MANAGER_ASSIGN_ADMIN_ONLY, also for null',
    async (role) => {
      const { db, select } = dbReturning([{ role: 'MANAGER', archivedAt: null }])
      expect(await refusal(resolveManagerAssignment(db, MGR, { role } as never))).toEqual({
        status: 403,
        code: 'MANAGER_ASSIGN_ADMIN_ONLY',
      })
      expect(await refusal(resolveManagerAssignment(db, null, { role } as never))).toEqual({
        status: 403,
        code: 'MANAGER_ASSIGN_ADMIN_ONLY',
      })
      expect(select).not.toHaveBeenCalled()
    },
  )

  it('ADMIN null clears without a lookup', async () => {
    const { db, select } = dbReturning([])
    expect(await resolveManagerAssignment(db, null, { role: 'ADMIN' })).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  it('ADMIN with an active MANAGER returns the id', async () => {
    const { db, select, limit } = dbReturning([{ role: 'MANAGER', archivedAt: null }])
    expect(await resolveManagerAssignment(db, MGR, { role: 'ADMIN' })).toBe(MGR)
    expect(select).toHaveBeenCalledWith({ role: expect.anything(), archivedAt: expect.anything() })
    expect(limit).toHaveBeenCalledWith(1)
  })

  // R10-L-3: a body uuid may be uppercase; the returned id is the lowercase one the DB stores.
  it('ADMIN with an uppercase MANAGER id returns the lowercase id', async () => {
    const { db } = dbReturning([{ role: 'MANAGER', archivedAt: null }])
    expect(await resolveManagerAssignment(db, MGR.toUpperCase(), { role: 'ADMIN' })).toBe(MGR)
  })

  it.each([
    ['missing user', []],
    ['not a manager', [{ role: 'HR', archivedAt: null }]],
    ['archived manager', [{ role: 'MANAGER', archivedAt: new Date('2026-01-01T00:00:00Z') }]],
  ])('ADMIN with %s is 400 MANAGER_ASSIGN_NOT_A_MANAGER', async (_label, rows) => {
    const { db } = dbReturning(rows)
    expect(await refusal(resolveManagerAssignment(db, MGR, { role: 'ADMIN' }))).toEqual({
      status: 400,
      code: 'MANAGER_ASSIGN_NOT_A_MANAGER',
    })
  })
})

describe('isAssignableManager', () => {
  it('only an existing, non-archived MANAGER', () => {
    expect(isAssignableManager({ role: 'MANAGER', archivedAt: null })).toBe(true)
    expect(isAssignableManager(undefined)).toBe(false)
    expect(isAssignableManager({ role: 'ADMIN', archivedAt: null })).toBe(false)
    expect(isAssignableManager({ role: 'MANAGER', archivedAt: new Date(0) })).toBe(false)
  })
})
