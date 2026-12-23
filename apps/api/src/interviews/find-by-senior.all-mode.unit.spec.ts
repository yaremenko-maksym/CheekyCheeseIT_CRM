/**
 * Interviews redesign (owner decision D1): `GET /interviews?seniorId=all` answers, in one list, the
 * cards of every board the caller can already open one by one. No role gains a row.
 *
 * - The controller takes exactly the lowercase literal `all` beside a uuid; anything else is 400 as
 *   before, and a missing id keeps its refusal.
 * - Every role reads the seniors its board selector offers (`getBoardSeniors`): HR / MANAGER the
 *   non-archived seniors of `getAccessibleSeniorIds`, ADMIN every non-archived SENIOR. An empty set
 *   answers `[]` with no interviews query (the filter is never dropped).
 * - SENIOR keeps his own board and the teamless refusal; JUNIOR, DROP and unnamed roles stay refused.
 */
import { HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { InterviewsController } from './interviews.controller'
import { InterviewsService } from './interviews.service'
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'

const SENIOR_A = 'b1000000-0000-4000-aa00-0000000000a1'
const SENIOR_B = 'b1000000-0000-4000-aa00-0000000000b2'
const VIEWER_ID = 'c1000000-0000-4000-aa00-000000000019'

function service() {
  const interviewsFindMany = vi.fn().mockResolvedValue([])
  const usersFindMany = vi.fn().mockResolvedValue([])
  const db = {
    db: {
      query: {
        interviews: { findMany: interviewsFindMany },
        users: { findMany: usersFindMany },
      },
    },
  }
  const accessPolicy = {
    assertSeniorHasActiveTeam: vi.fn().mockResolvedValue(undefined),
    getAccessibleSeniorIds: vi.fn().mockResolvedValue(new Set<string>()),
    ownedBoards: vi.fn().mockResolvedValue(new Set<string>()),
  }
  const svc = new InterviewsService(db as never, {} as never, accessPolicy as never)
  return { svc, interviewsFindMany, usersFindMany, accessPolicy }
}

function viewer(role: string): SessionUser {
  return {
    id: VIEWER_ID,
    email: 'fbs-all-viewer@test.spec',
    displayName: 'FBS All Viewer',
    role,
  } as unknown as SessionUser
}

const whereParams = (fn: ReturnType<typeof vi.fn>) =>
  compileWhere(fn.mock.calls[0]?.[0]?.where).params

describe('InterviewsController.findBySenior — the `all` literal', () => {
  function controller() {
    const findBySenior = vi.fn().mockResolvedValue([])
    const ctrl = new InterviewsController({ findBySenior } as never)
    return { ctrl, findBySenior }
  }

  it('passes exactly `all` to the service', async () => {
    const { ctrl, findBySenior } = controller()
    await ctrl.findBySenior('all', viewer('ADMIN'))
    expect(findBySenior).toHaveBeenCalledWith('all', expect.objectContaining({ id: VIEWER_ID }))
  })

  it.each(['ALL', 'All', 'all2', ' all', 'all ', 'everyone', ''])(
    'refuses %j with 400 INTERVIEW_SENIOR_ID_INVALID, the service is never called',
    (raw) => {
      const { ctrl, findBySenior } = controller()
      expect(() => ctrl.findBySenior(raw, viewer('ADMIN'))).toThrow(
        expect.objectContaining({
          status: 400,
          response: expect.objectContaining({ code: 'INTERVIEW_SENIOR_ID_INVALID' }),
        }),
      )
      expect(findBySenior).not.toHaveBeenCalled()
    },
  )

  it('DROP is refused before the literal is read', () => {
    const { ctrl, findBySenior } = controller()
    expect(() => ctrl.findBySenior('all', viewer('DROP'))).toThrow(
      expect.objectContaining({
        status: 403,
        response: expect.objectContaining({ code: 'INTERVIEW_DROP_FORBIDDEN' }),
      }),
    )
    expect(findBySenior).not.toHaveBeenCalled()
  })
})

describe('InterviewsService.findBySenior(`all`) — per role', () => {
  it.each(['HR', 'MANAGER'])(
    '%s with no accessible senior gets [] and no interviews query',
    async (role) => {
      const { svc, interviewsFindMany } = service()
      await expect(svc.findBySenior('all', viewer(role))).resolves.toEqual([])
      expect(interviewsFindMany).not.toHaveBeenCalled()
    },
  )

  it.each(['HR', 'MANAGER'])(
    '%s reads exactly the boards of the selector: accessible seniors, archived ones left out',
    async (role) => {
      const { svc, interviewsFindMany, usersFindMany, accessPolicy } = service()
      accessPolicy.getAccessibleSeniorIds.mockResolvedValue(new Set([SENIOR_A, SENIOR_B]))
      // the users query leaves an archived senior out: only SENIOR_A answers
      usersFindMany.mockResolvedValue([{ id: SENIOR_A }])
      await svc.findBySenior('all', viewer(role))
      const users = compileWhere(usersFindMany.mock.calls[0]?.[0]?.where)
      expect(users.params.sort()).toEqual([SENIOR_A, SENIOR_B].sort())
      expect(users.sql).toMatch(/"archived_at" is null/i)
      expect(whereParams(interviewsFindMany)).toEqual([SENIOR_A])
    },
  )

  it.each(['HR', 'MANAGER'])(
    '%s whose accessible seniors are all archived gets [] and no interviews query',
    async (role) => {
      const { svc, interviewsFindMany, accessPolicy } = service()
      accessPolicy.getAccessibleSeniorIds.mockResolvedValue(new Set([SENIOR_A]))
      await expect(svc.findBySenior('all', viewer(role))).resolves.toEqual([])
      expect(interviewsFindMany).not.toHaveBeenCalled()
    },
  )

  it('ADMIN reads the boards of the selector seniors (role SENIOR, not archived)', async () => {
    const { svc, interviewsFindMany, usersFindMany } = service()
    usersFindMany.mockResolvedValue([{ id: SENIOR_A }, { id: SENIOR_B }])
    await svc.findBySenior('all', viewer('ADMIN'))
    const users = compileWhere(usersFindMany.mock.calls[0]?.[0]?.where)
    expect(users.params).toContain('SENIOR')
    expect(users.sql).toMatch(/"archived_at" is null/i)
    expect(whereParams(interviewsFindMany).sort()).toEqual([SENIOR_A, SENIOR_B].sort())
  })

  it('ADMIN with no selector senior gets [] and no interviews query', async () => {
    const { svc, interviewsFindMany } = service()
    await expect(svc.findBySenior('all', viewer('ADMIN'))).resolves.toEqual([])
    expect(interviewsFindMany).not.toHaveBeenCalled()
  })

  it('keeps the board order: stage, position, createdAt, id', async () => {
    const { svc, interviewsFindMany, usersFindMany, accessPolicy } = service()
    accessPolicy.getAccessibleSeniorIds.mockResolvedValue(new Set([SENIOR_A]))
    usersFindMany.mockResolvedValue([{ id: SENIOR_A }])
    await svc.findBySenior('all', viewer('HR'))
    const call = interviewsFindMany.mock.calls[0]?.[0]
    expect(call.with).toEqual({ senior: true, hr: true })
    expect(call.orderBy.map((o: never) => compileWhere(o).sql)).toEqual(
      ['stage', 'position', 'created_at', 'id'].map((column) => `"interviews"."${column}" asc`),
    )
  })

  it('SENIOR gets only his own board', async () => {
    const { svc, interviewsFindMany, accessPolicy } = service()
    await svc.findBySenior('all', viewer('SENIOR'))
    expect(accessPolicy.assertSeniorHasActiveTeam).toHaveBeenCalledWith(VIEWER_ID)
    expect(whereParams(interviewsFindMany)).toEqual([VIEWER_ID])
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
  })

  it('a teamless SENIOR is refused as today, no board is read', async () => {
    const { svc, interviewsFindMany, accessPolicy } = service()
    const refusal = new HttpException({ code: 'INTERVIEW_NO_ACTIVE_TEAM' }, 403)
    accessPolicy.assertSeniorHasActiveTeam.mockRejectedValue(refusal)
    await expect(svc.findBySenior('all', viewer('SENIOR'))).rejects.toBe(refusal)
    expect(interviewsFindMany).not.toHaveBeenCalled()
  })

  it.each(['ADMIN', 'HR', 'MANAGER'])(
    '%s with no seniorId keeps the 403 INTERVIEW_SENIOR_ID_REQUIRED, nothing is read',
    async (role) => {
      const { svc, interviewsFindMany, usersFindMany } = service()
      await expect(svc.findBySenior(undefined, viewer(role))).rejects.toMatchObject({
        status: 403,
        response: { code: 'INTERVIEW_SENIOR_ID_REQUIRED' },
      })
      expect(interviewsFindMany).not.toHaveBeenCalled()
      expect(usersFindMany).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['JUNIOR', 'INTERVIEW_JUNIOR_FORBIDDEN'],
    ['DROP', 'FORBIDDEN_INSUFFICIENT_ROLE'],
    ['ACCOUNTANT', 'FORBIDDEN_INSUFFICIENT_ROLE'],
  ])('%s is refused (403 %s), nothing is read', async (role, code) => {
    const { svc, interviewsFindMany, usersFindMany, accessPolicy } = service()
    await expect(svc.findBySenior('all', viewer(role))).rejects.toMatchObject({
      status: 403,
      response: { code },
    })
    expect(interviewsFindMany).not.toHaveBeenCalled()
    expect(usersFindMany).not.toHaveBeenCalled()
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
  })
})
