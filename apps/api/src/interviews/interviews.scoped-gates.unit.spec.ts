/**
 * Manager-role plan PR 3b-1: the role gates and scope checks of `InterviewsService.create`,
 * `remove` and `getHrSummary` for the scoped-board roles (HR, MANAGER). The real queries are pinned
 * by `interviews.manager-scope.rbac.integration.spec.ts` and `hr-summary.integration.spec.ts`; these
 * doubles let the mutation gate see the branches.
 */
import { ForbiddenException, HttpException } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'

import { InterviewsService } from './interviews.service'
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'

const IN_SCOPE = 'b1000000-0000-4000-aa00-000000000001'
const FOREIGN = 'b1000000-0000-4000-aa00-000000000002'
const VIEWER_ID = 'c1000000-0000-4000-aa00-000000000009'

function viewer(role: string): SessionUser {
  return { id: VIEWER_ID, role } as unknown as SessionUser
}

function service(opts: { seniorIds?: string[]; interviewSeniorId?: string } = {}) {
  const wheres: unknown[] = []
  const select = vi.fn(() => ({
    from: () => ({
      where: (w: unknown) => {
        wheres.push(w)
        return Promise.resolve([{ openCount: 2, hiredThisMonthCount: 1, cnt: 3 }])
      },
    }),
  }))
  const deleted: unknown[] = []
  const del = vi.fn(() => ({ where: (w: unknown) => (deleted.push(w), Promise.resolve()) }))
  const findFirst = vi
    .fn()
    .mockResolvedValue(
      opts.interviewSeniorId ? { id: 'int-1', seniorId: opts.interviewSeniorId } : undefined,
    )
  const db = { db: { select, delete: del, query: { interviews: { findFirst } } } }
  const accessPolicy = {
    assertSeniorHasActiveTeam: vi.fn().mockResolvedValue(undefined),
    getAccessibleSeniorIds: vi.fn().mockResolvedValue(new Set(opts.seniorIds ?? [IN_SCOPE])),
    assertManagerOwnsBoard: vi.fn().mockResolvedValue(undefined),
  }
  const svc = new InterviewsService(db as never, {} as never, accessPolicy as never)
  return { svc, select, wheres, del, deleted, findFirst, accessPolicy }
}

const codeOf = (e: unknown) => ((e as HttpException).getResponse() as { code?: string }).code

describe('InterviewsService.create — role gate and board scope', () => {
  it.each(['JUNIOR', 'DROP'])('%s is refused at the gate (plain 403)', async (role) => {
    const { svc, accessPolicy } = service()
    const err = await svc
      .create({ seniorId: IN_SCOPE } as never, viewer(role))
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ForbiddenException)
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
  })

  it.each(['HR', 'MANAGER'])(
    '%s on a senior outside the scope: 403 INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS, ownership never checked',
    async (role) => {
      const { svc, accessPolicy } = service()
      const err = await svc
        .create({ seniorId: FOREIGN } as never, viewer(role))
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(HttpException)
      expect((err as HttpException).getStatus()).toBe(403)
      expect(codeOf(err)).toBe('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS')
      expect(accessPolicy.getAccessibleSeniorIds).toHaveBeenCalledWith(viewer(role))
      expect(accessPolicy.assertManagerOwnsBoard).not.toHaveBeenCalled()
    },
  )
})

describe('InterviewsService.remove — role gate and board scope', () => {
  it.each(['JUNIOR', 'SENIOR', 'DROP'])(
    '%s is refused before any lookup (plain 403)',
    async (role) => {
      const { svc, findFirst, del } = service({ interviewSeniorId: IN_SCOPE })
      await expect(svc.remove('int-1', viewer(role))).rejects.toBeInstanceOf(ForbiddenException)
      expect(findFirst).not.toHaveBeenCalled()
      expect(del).not.toHaveBeenCalled()
    },
  )

  it('a missing card is 404 INTERVIEW_NOT_FOUND', async () => {
    const { svc, del } = service()
    const err = await svc.remove('int-1', viewer('MANAGER')).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(404)
    expect(codeOf(err)).toBe('INTERVIEW_NOT_FOUND')
    expect(del).not.toHaveBeenCalled()
  })

  it.each(['HR', 'MANAGER'])('%s: a card on a foreign senior is 403 and kept', async (role) => {
    const { svc, del, accessPolicy } = service({ interviewSeniorId: FOREIGN })
    const err = await svc.remove('int-1', viewer(role)).catch((e: unknown) => e)
    expect((err as HttpException).getStatus()).toBe(403)
    expect(codeOf(err)).toBe('INTERVIEW_SENIOR_NOT_IN_YOUR_TEAMS')
    expect(accessPolicy.assertManagerOwnsBoard).not.toHaveBeenCalled()
    expect(del).not.toHaveBeenCalled()
  })

  it.each(['HR', 'MANAGER'])(
    '%s: a card on a senior in scope is deleted after the ownership check',
    async (role) => {
      const { svc, deleted, accessPolicy } = service({ interviewSeniorId: IN_SCOPE })
      await svc.remove('int-1', viewer(role))
      expect(accessPolicy.assertManagerOwnsBoard).toHaveBeenCalledWith(viewer(role), IN_SCOPE)
      expect(compileWhere(deleted[0]).params).toEqual(['int-1'])
    },
  )

  it('a refused ownership check keeps the card', async () => {
    const { svc, del, accessPolicy } = service({ interviewSeniorId: IN_SCOPE })
    accessPolicy.assertManagerOwnsBoard.mockRejectedValue(new ForbiddenException())
    await expect(svc.remove('int-1', viewer('MANAGER'))).rejects.toBeInstanceOf(ForbiddenException)
    expect(del).not.toHaveBeenCalled()
  })

  it('ADMIN deletes any card without a scope lookup', async () => {
    const { svc, deleted, accessPolicy } = service({ interviewSeniorId: FOREIGN })
    await svc.remove('int-1', viewer('ADMIN'))
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
    expect(deleted).toHaveLength(1)
  })
})

describe('InterviewsService.getHrSummary — role gate and scope', () => {
  it.each(['JUNIOR', 'SENIOR', 'DROP'])(
    '%s: 403 INTERVIEW_HR_SUMMARY_FORBIDDEN, no query',
    async (role) => {
      const { svc, select } = service()
      const err = await svc.getHrSummary(viewer(role)).catch((e: unknown) => e)
      expect((err as HttpException).getStatus()).toBe(403)
      expect(codeOf(err)).toBe('INTERVIEW_HR_SUMMARY_FORBIDDEN')
      expect(select).not.toHaveBeenCalled()
    },
  )

  it('ADMIN: no scope filter on either count, no scope lookup', async () => {
    const { svc, wheres, accessPolicy } = service()
    expect(await svc.getHrSummary(viewer('ADMIN'))).toEqual({
      openInterviews: 2,
      hiredThisMonth: 1,
      activeProjects: 3,
    })
    expect(accessPolicy.getAccessibleSeniorIds).not.toHaveBeenCalled()
    expect(compileWhere(wheres[0]).params).toEqual([])
    expect(wheres[1]).toBeUndefined()
  })

  it.each(['HR', 'MANAGER'])('%s with no seniors: all zero, no query', async (role) => {
    const { svc, select } = service({ seniorIds: [] })
    expect(await svc.getHrSummary(viewer(role))).toEqual({
      openInterviews: 0,
      hiredThisMonth: 0,
      activeProjects: 0,
    })
    expect(select).not.toHaveBeenCalled()
  })

  it('HR: interviews and projects are scoped to its seniors', async () => {
    const { svc, wheres } = service()
    await svc.getHrSummary(viewer('HR'))
    expect(compileWhere(wheres[0]).params).toEqual([IN_SCOPE])
    const projects = compileWhere(wheres[1])
    expect(projects.sql).toContain('"senior_id"')
    expect(projects.params).toEqual([IN_SCOPE])
  })

  it('MANAGER: interviews of his seniors; projects he manages only', async () => {
    const { svc, wheres } = service()
    await svc.getHrSummary(viewer('MANAGER'))
    expect(compileWhere(wheres[0]).params).toEqual([IN_SCOPE])
    const projects = compileWhere(wheres[1])
    expect(projects.sql).toContain('"manager_id"')
    expect(projects.params).toEqual([VIEWER_ID])
  })
})
