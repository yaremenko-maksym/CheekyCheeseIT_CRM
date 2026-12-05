import { ForbiddenException } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { DatabaseService } from '../database/database.service'
import {
  hasScopedBoards,
  InterviewAccessPolicyService,
  outOfBoardError,
} from './interview-access-policy.service'

const { getManagerScope, isExclusivelyMine, exclusivelyMineIds } = vi.hoisted(() => ({
  getManagerScope: vi.fn(),
  isExclusivelyMine: vi.fn(),
  exclusivelyMineIds: vi.fn(),
}))
vi.mock('../common/manager-scope', () => ({
  getManagerScope,
  isExclusivelyMine,
  exclusivelyMineIds,
}))

/**
 * Manager-role plan PR 3b: a MANAGER's interview boards are the SENIOR users among the people he
 * reads (`getManagerScope().readableUserIds`). The real query is pinned by
 * `interviews.manager-scope.rbac.integration.spec.ts`; these doubles let the mutation gate see
 * the branch.
 */

const MANAGER: SessionUser = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'manager@policy.test',
  displayName: 'Manager',
  avatarUrl: null,
  role: 'MANAGER',
  seniorSharePercent: 0,
  locale: 'uk',
  legalFullName: null,
}
const MY_SENIOR = '44444444-4444-4444-8444-444444444444'
const FOREIGN_SENIOR = '55555555-5555-4555-8555-555555555555'

function makePolicy(seniorRows: { id: string }[]) {
  const usersFindMany = vi.fn().mockResolvedValue(seniorRows)
  const teamMembersFindMany = vi.fn().mockResolvedValue([])
  const db = {
    db: {
      query: { users: { findMany: usersFindMany }, teamMembers: { findMany: teamMembersFindMany } },
    },
  } as unknown as DatabaseService
  return { policy: new InterviewAccessPolicyService(db), usersFindMany, teamMembersFindMany, db }
}

describe('hasScopedBoards', () => {
  it.each([
    ['HR', true],
    ['MANAGER', true],
    ['ADMIN', false],
    ['SENIOR', false],
    ['JUNIOR', false],
    ['DROP', false],
  ])('%s → %s', (role, expected) => {
    expect(hasScopedBoards(role)).toBe(expected)
  })
})

describe('InterviewAccessPolicyService — MANAGER', () => {
  beforeEach(() => {
    getManagerScope.mockReset()
    isExclusivelyMine.mockReset()
    exclusivelyMineIds.mockReset()
  })

  it('reads his seniors through getManagerScope, never the HR team-membership path', async () => {
    getManagerScope.mockResolvedValue({ readableUserIds: new Set([MY_SENIOR, 'a-junior']) })
    const { policy, usersFindMany, teamMembersFindMany, db } = makePolicy([{ id: MY_SENIOR }])

    const ids = await policy.getAccessibleSeniorIds(MANAGER)

    expect([...ids]).toEqual([MY_SENIOR])
    expect(getManagerScope).toHaveBeenCalledWith(db, MANAGER.id)
    expect(usersFindMany).toHaveBeenCalledTimes(1)
    expect(teamMembersFindMany).not.toHaveBeenCalled()
    const query = usersFindMany.mock.calls[0]![0] as {
      where: Parameters<PgDialect['sqlToQuery']>[0]
      columns: unknown
    }
    expect(query.columns).toEqual({ id: true })
    const compiled = new PgDialect().sqlToQuery(query.where)
    expect(compiled.sql).toContain('"users"."id" in')
    expect(compiled.sql).toContain('"users"."role" =')
    expect(compiled.params).toEqual([MY_SENIOR, 'a-junior', 'SENIOR'])
  })

  it('an empty scope answers no seniors without querying users', async () => {
    getManagerScope.mockResolvedValue({ readableUserIds: new Set() })
    const { policy, usersFindMany } = makePolicy([{ id: MY_SENIOR }])

    const ids = await policy.getAccessibleSeniorIds(MANAGER)

    expect(ids.size).toBe(0)
    expect(usersFindMany).not.toHaveBeenCalled()
  })

  it('update access: his exclusive senior passes, a senior outside his scope is the missing-id 404 (S7-3)', async () => {
    getManagerScope.mockResolvedValue({ readableUserIds: new Set([MY_SENIOR]) })
    isExclusivelyMine.mockResolvedValue(true)
    const { policy, db } = makePolicy([{ id: MY_SENIOR }])

    await expect(
      policy.assertUpdateAccess({ seniorId: MY_SENIOR }, MANAGER),
    ).resolves.toBeUndefined()
    expect(isExclusivelyMine).toHaveBeenCalledWith(db, MANAGER.id, MY_SENIOR)
    await expect(
      policy.assertUpdateAccess({ seniorId: FOREIGN_SENIOR }, MANAGER),
    ).rejects.toMatchObject({ status: 404, response: { code: 'INTERVIEW_NOT_FOUND' } })
  })

  it('outOfBoardError: a MANAGER gets the missing-id 404, HR keeps the given refusal (S7-3)', () => {
    const hrError = new ForbiddenException()
    expect(outOfBoardError('MANAGER', hrError)).toMatchObject({
      status: 404,
      response: { code: 'INTERVIEW_NOT_FOUND' },
    })
    expect(outOfBoardError('HR', hrError)).toBe(hrError)
  })

  it('update access: a senior he reads but shares with another manager is 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    getManagerScope.mockResolvedValue({ readableUserIds: new Set([MY_SENIOR]) })
    isExclusivelyMine.mockResolvedValue(false)
    const { policy } = makePolicy([{ id: MY_SENIOR }])

    await expect(policy.assertUpdateAccess({ seniorId: MY_SENIOR }, MANAGER)).rejects.toMatchObject(
      {
        status: 403,
        response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' },
      },
    )
  })

  it('assertManagerOwnsBoard is a no-op for every other role', async () => {
    const { policy } = makePolicy([])
    for (const role of ['ADMIN', 'HR', 'SENIOR'] as const) {
      await expect(
        policy.assertManagerOwnsBoard({ ...MANAGER, role }, MY_SENIOR),
      ).resolves.toBeUndefined()
    }
    expect(isExclusivelyMine).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'managerOwnsBoard answers isExclusivelyMine (%s) for a MANAGER, with his id and the senior',
    async (exclusive) => {
      isExclusivelyMine.mockResolvedValue(exclusive)
      const { policy } = makePolicy([])
      await expect(policy.managerOwnsBoard(MANAGER, MY_SENIOR)).resolves.toBe(exclusive)
      expect(isExclusivelyMine).toHaveBeenCalledWith(expect.anything(), MANAGER.id, MY_SENIOR)
    },
  )

  it('managerOwnsBoard is true for every other role without a query', async () => {
    const { policy } = makePolicy([])
    for (const role of ['ADMIN', 'HR', 'SENIOR'] as const) {
      await expect(policy.managerOwnsBoard({ ...MANAGER, role }, MY_SENIOR)).resolves.toBe(true)
    }
    expect(isExclusivelyMine).not.toHaveBeenCalled()
  })

  it('ownedBoards: a MANAGER gets the batch answer, with his id and the seniors', async () => {
    exclusivelyMineIds.mockResolvedValue(new Set([MY_SENIOR]))
    const { policy } = makePolicy([])
    await expect(policy.ownedBoards(MANAGER, [MY_SENIOR, FOREIGN_SENIOR])).resolves.toEqual(
      new Set([MY_SENIOR]),
    )
    expect(exclusivelyMineIds).toHaveBeenCalledWith(expect.anything(), MANAGER.id, [
      MY_SENIOR,
      FOREIGN_SENIOR,
    ])
  })

  it('ownedBoards: every other role owns every board asked, without a query', async () => {
    const { policy } = makePolicy([])
    for (const role of ['ADMIN', 'HR', 'SENIOR'] as const) {
      await expect(
        policy.ownedBoards({ ...MANAGER, role }, [MY_SENIOR, FOREIGN_SENIOR]),
      ).resolves.toEqual(new Set([MY_SENIOR, FOREIGN_SENIOR]))
    }
    expect(exclusivelyMineIds).not.toHaveBeenCalled()
  })
})
