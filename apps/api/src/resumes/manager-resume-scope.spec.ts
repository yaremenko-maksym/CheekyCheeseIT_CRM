import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import { resolveManagerResumeScope } from './manager-resume-scope'

const { getManagerScope, isExclusivelyMine } = vi.hoisted(() => ({
  getManagerScope: vi.fn(),
  isExclusivelyMine: vi.fn(),
}))
vi.mock('../common/manager-scope', () => ({ getManagerScope, isExclusivelyMine }))

/** Manager-role plan PR 3b: the DB half of the MANAGER resume rule; the real queries are pinned by
 * `resumes.manager-scope.rbac.integration.spec.ts`. */

const db = {} as DatabaseService
const MANAGER = { id: 'manager-1', role: 'MANAGER' as const }
const SENIOR = 'senior-1'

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
