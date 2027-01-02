import { describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import type { OpenShareProposal } from '../approvals/approvals.service'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SessionUser } from '@crm/shared'
import { getManagerScope } from '../common/manager-scope'
import { ProjectReadService } from './project-read.service'
import type { ProjectWithRelations } from './project-map.util'

vi.mock('../common/manager-scope', () => ({ getManagerScope: vi.fn() }))

type TeamRow = {
  userId: string
  team: { id: string; seniorSharePercentOverride: number | null; archivedAt: Date | null } | null
}

const APPROVAL_ID = 'b1000000-0000-4000-a000-000000000101'

function build(findMany: (arg: unknown) => Promise<TeamRow[]> = async () => []) {
  const findManySpy = vi.fn(findMany)
  const db = { db: { query: { teamMembers: { findMany: findManySpy } } } }
  const approvals = {
    getStatus: vi.fn(async () => 'PENDING' as string),
    findOpenShare: vi.fn(async (): Promise<OpenShareProposal | null> => ({
      approvalId: APPROVAL_ID,
      percent: 30,
    })),
  }
  const access = { assertAccess: vi.fn(async () => undefined) }
  const service = new ProjectReadService(db as never, access as never, approvals as never)
  return { service, findMany: findManySpy, approvals, access }
}

const proj = (seniorId: string | null | undefined) => ({ seniorId }) as ProjectWithRelations

describe('ProjectReadService.loadTeamOverridesBySenior', () => {
  it('does not query at all when no project references a senior', async () => {
    const h = build()
    const map = await h.service.loadTeamOverridesBySenior([proj(null), proj(undefined), proj('')])
    expect(map!.size).toBe(0)
    expect(h.findMany).not.toHaveBeenCalled()
  })

  it('does not query for an empty project list', async () => {
    const h = build()
    await h.service.loadTeamOverridesBySenior([])
    expect(h.findMany).not.toHaveBeenCalled()
  })

  it('queries once with the de-duplicated, non-empty senior ids only', async () => {
    const h = build()
    await h.service.loadTeamOverridesBySenior([
      proj('s1'),
      proj('s1'),
      proj(null),
      proj(''),
      proj('s2'),
    ])
    expect(h.findMany).toHaveBeenCalledTimes(1)
    const where = (h.findMany.mock.calls[0]![0] as { where: SQL }).where
    const { params } = new PgDialect().sqlToQuery(where)
    expect(params).toEqual(['s1', 's2'])
  })

  it('groups active, non-archived teams per senior, keeping a null override as null', async () => {
    const h = build(async () => [
      { userId: 's1', team: { id: 't1', seniorSharePercentOverride: 30, archivedAt: null } },
      { userId: 's1', team: { id: 't2', seniorSharePercentOverride: null, archivedAt: null } },
      { userId: 's2', team: { id: 't3', seniorSharePercentOverride: 35, archivedAt: null } },
    ])
    const map = await h.service.loadTeamOverridesBySenior([proj('s1'), proj('s2')])
    expect(map!.get('s1')).toEqual([
      { id: 't1', seniorSharePercentOverride: 30 },
      { id: 't2', seniorSharePercentOverride: null },
    ])
    expect(map!.get('s2')).toEqual([{ id: 't3', seniorSharePercentOverride: 35 }])
  })

  it('skips memberships whose team is missing or archived', async () => {
    const h = build(async () => [
      { userId: 's1', team: null },
      {
        userId: 's1',
        team: { id: 'old', seniorSharePercentOverride: 10, archivedAt: new Date('2026-01-01') },
      },
      { userId: 's2', team: { id: 't3', seniorSharePercentOverride: 35, archivedAt: null } },
    ])
    const map = await h.service.loadTeamOverridesBySenior([proj('s1'), proj('s2')])
    expect(map!.has('s1')).toBe(false)
    expect(map!.get('s2')).toEqual([{ id: 't3', seniorSharePercentOverride: 35 }])
  })

  it('backlog 187: returns null (not an empty map) when the query throws, and logs without params', async () => {
    const h = build(async () => {
      throw new Error('Failed query: select ... params: s1')
    })
    const logSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const map = await h.service.loadTeamOverridesBySenior([proj('s1')])
    expect(map).toBeNull()
    expect(logSpy).toHaveBeenCalledWith({
      event: 'team_overrides_load_failed',
      seniorCount: 1,
      errorName: 'Error',
    })
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('s1')
    logSpy.mockRestore()
  })

  // Fix round 13 of #1712: its COMMIT would roll back without an error, so null is not an answer there.
  it('inside the transaction of the caller the failure is re-thrown, after the log', async () => {
    const h = build()
    const failure = new Error('x')
    const tx = { query: { teamMembers: { findMany: () => Promise.reject(failure) } } }
    const logSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    await expect(h.service.loadTeamOverridesBySenior([proj('s1')], tx as never)).rejects.toBe(
      failure,
    )
    expect(logSpy).toHaveBeenCalledTimes(1)
    expect(h.findMany).not.toHaveBeenCalled()
    logSpy.mockRestore()
  })

  it('logs the typeof for a non-Error rejection', async () => {
    const h = build(() => Promise.reject('boom'))
    const logSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    expect(await h.service.loadTeamOverridesBySenior([proj('s1')])).toBeNull()
    expect(logSpy).toHaveBeenCalledWith(expect.objectContaining({ errorName: 'string' }))
    logSpy.mockRestore()
  })
})

describe('ProjectReadService.findOne — failed team-override load (backlog 187)', () => {
  it('answers effectiveSeniorSharePercent null, not the senior user default', async () => {
    const project = {
      id: 'p1',
      name: 'P',
      companyName: 'C',
      domain: 'd',
      startDate: new Date('2026-01-01'),
      seniorId: 's1',
      dropId: null,
      managerId: null,
      seniorSharePercentOverride: null,
      status: 'ACTIVE',
      archivedAt: null,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
      senior: { id: 's1', role: 'SENIOR', displayName: 'S', seniorSharePercent: 40 },
      drop: null,
      members: [],
      legend: null,
    }
    const db = {
      db: {
        query: {
          projects: { findFirst: async () => project },
          teamMembers: {
            findMany: async () => {
              throw new Error('connection reset')
            },
          },
        },
      },
    }
    const access = {
      assertManagerMayOpen: vi.fn(async () => undefined),
      assertAccess: vi.fn(async () => undefined),
    }
    const approvals = { getStatus: vi.fn(async () => 'NONE') }
    const service = new ProjectReadService(db as never, access as never, approvals as never)
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    // effectiveTeam is out of scope here; stub it so the test needs no team tables.
    vi.spyOn(service, 'computeEffectiveTeam').mockResolvedValue(undefined as never)

    const dto = await service.findOne('p1', { id: 'admin', role: 'ADMIN' } as SessionUser)

    expect(dto.effectiveSeniorSharePercent).toBeNull()
    expect(dto.effectiveSeniorShareSource).toBeNull()
    vi.restoreAllMocks()
  })
})

describe('ProjectReadService.loadPendingSeniorShare', () => {
  const senior = { id: 's1', displayName: 'Senior One', role: 'SENIOR', seniorSharePercent: 40 }
  const project = (senior: unknown, pendingSeniorSharePercentOverride: number | null) =>
    ({
      id: 'p1',
      seniorId: 's1',
      managerId: null,
      pendingSeniorSharePercentOverride,
      senior,
    }) as never

  it('returns null without asking approvals when there is no senior', async () => {
    const h = build()
    expect(await h.service.loadPendingSeniorShare(project(null, 30), new Map())).toBeNull()
    expect(await h.service.loadPendingSeniorShare(project(undefined, 30), new Map())).toBeNull()
    expect(h.approvals.getStatus).not.toHaveBeenCalled()
  })

  it('asks the senior-share subject type and returns null unless PENDING', async () => {
    const h = build()
    h.approvals.getStatus.mockResolvedValueOnce('NONE')
    expect(await h.service.loadPendingSeniorShare(project(senior, 30), new Map())).toBeNull()
    expect(h.approvals.getStatus).toHaveBeenCalledWith(
      'PROJECT_SENIOR_SHARE',
      'p1',
      expect.anything(),
    )
  })

  it('asks on the handle of the caller', async () => {
    const h = build()
    h.approvals.getStatus.mockResolvedValueOnce('NONE')
    const tx = { tx: true }
    await h.service.loadPendingSeniorShare(project(senior, 30), new Map(), tx as never)
    expect(h.approvals.getStatus).toHaveBeenCalledWith('PROJECT_SENIOR_SHARE', 'p1', tx)
  })

  it('builds the DTO when PENDING, including a cleared (null) proposal', async () => {
    const h = build()
    expect(await h.service.loadPendingSeniorShare(project(senior, 30), new Map())).toEqual({
      percent: 30,
      effectivePercentAfterApproval: 30,
      approverId: 's1',
      approverName: 'Senior One',
      approvalId: APPROVAL_ID,
    })
    h.approvals.findOpenShare.mockResolvedValueOnce({ approvalId: APPROVAL_ID, percent: null })
    const cleared = await h.service.loadPendingSeniorShare(project(senior, null), new Map())
    expect(cleared?.percent).toBeNull()
  })

  it('the percent and the id come from one read of the open proposal', async () => {
    const h = build()
    h.approvals.findOpenShare.mockResolvedValueOnce({ approvalId: 'newer', percent: 20 })
    const tx = { tx: true }
    const dto = await h.service.loadPendingSeniorShare(project(senior, 30), new Map(), tx as never)
    expect(dto).toMatchObject({ percent: 20, approvalId: 'newer' })
    expect(h.approvals.findOpenShare).toHaveBeenCalledWith('PROJECT_SENIOR_SHARE', 'p1', tx)
  })

  it('returns null when the proposal closed before it was read', async () => {
    const h = build()
    h.approvals.findOpenShare.mockResolvedValueOnce(null)
    expect(await h.service.loadPendingSeniorShare(project(senior, 30), new Map())).toBeNull()
  })

  it('still builds the DTO when the overrides load failed (null) — residual of backlog 187', async () => {
    const h = build()
    h.approvals.findOpenShare.mockResolvedValueOnce({ approvalId: APPROVAL_ID, percent: null })
    const dto = await h.service.loadPendingSeniorShare(project(senior, null), null)
    expect(dto?.effectivePercentAfterApproval).toBe(40)
  })
})

describe('ProjectReadService.findOne — effectiveTeam HRs for a MANAGER (SR-M-2)', () => {
  const D = new Date('2026-01-02T03:04:05.000Z')
  const project = {
    id: 'p1',
    name: 'Proj',
    companyName: 'Acme',
    startDate: D,
    seniorId: 'sen1',
    dropId: null,
    rate: 100,
    currency: 'USD',
    status: 'ACTIVE',
    archivedAt: null,
    createdAt: D,
    updatedAt: D,
    senior: { id: 'sen1', role: 'SENIOR', displayName: 'Sen', seniorSharePercent: 40 },
    drop: null,
    legend: null,
    members: [],
  }
  const hr = (userId: string) => ({
    id: 'tm-' + userId,
    userId,
    displayName: userId,
    email: userId + '@x.test',
    avatarUrl: null,
    avatarDocumentId: null,
    role: 'HR' as const,
  })

  function setup() {
    const findFirst = vi.fn(async () => project)
    const db = { db: { query: { projects: { findFirst } } } }
    const approvals = { getStatus: vi.fn(async () => null) }
    const access = {
      assertAccess: vi.fn(async () => undefined),
      assertManagerMayOpen: vi.fn(async () => undefined),
    }
    const service = new ProjectReadService(db as never, access as never, approvals as never)
    vi.spyOn(service, 'loadTeamOverridesBySenior').mockResolvedValue(new Map())
    vi.spyOn(service, 'computeEffectiveTeam').mockResolvedValue({
      senior: null,
      drop: null,
      hrs: [hr('hr-in'), hr('hr-out')],
      juniors: [],
    } as never)
    return { service, db, findFirst, access }
  }

  const viewer = (role: SessionUser['role']) =>
    ({ id: 'viewer-1', role, email: 'v@x.test' }) as SessionUser

  it('a MANAGER keeps only the HRs in his people scope', async () => {
    vi.mocked(getManagerScope).mockResolvedValueOnce({
      readableUserIds: new Set(['hr-in', 'sen1']),
    })
    const { service, db } = setup()
    const dto = await service.findOne('p1', viewer('MANAGER'))
    expect(dto.effectiveTeam?.hrs.map((h) => h.userId)).toEqual(['hr-in'])
    expect(vi.mocked(getManagerScope)).toHaveBeenCalledWith(db, 'viewer-1')
  })

  it.each(['ADMIN', 'HR', 'SENIOR'] as const)('%s keeps every HR, no scope read', async (role) => {
    vi.mocked(getManagerScope).mockClear()
    const { service } = setup()
    const dto = await service.findOne('p1', viewer(role))
    expect(dto.effectiveTeam?.hrs.map((h) => h.userId)).toEqual(['hr-in', 'hr-out'])
    expect(vi.mocked(getManagerScope)).not.toHaveBeenCalled()
  })

  it('SPEC-L-4: the MANAGER pre-check runs before the project is loaded with its people', async () => {
    const { service, findFirst, access } = setup()
    access.assertManagerMayOpen.mockRejectedValueOnce(new Error('refused'))
    await expect(service.findOne('p1', viewer('MANAGER'))).rejects.toThrow('refused')
    expect(access.assertManagerMayOpen).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ id: 'viewer-1' }),
    )
    expect(findFirst).not.toHaveBeenCalled()
    expect(access.assertAccess).not.toHaveBeenCalled()
  })
})
