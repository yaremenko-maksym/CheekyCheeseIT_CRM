/**
 * Manager-role plan PR 3 (design §5), unit doubles of the projects grants. The real-DB proof is
 * `projects.manager-scope.rbac.integration.spec.ts`; the mutation gate runs unit specs only, so
 * these pin the same branches with the scope helpers mocked.
 */
import { describe, expect, it, vi } from 'vitest'
import { ForbiddenException } from '@nestjs/common'
import type { CreateProjectDto, SessionUser } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { lockSessionActor } from '../common/lock-session-actor'
import { isExclusivelyMine, resolveTeamManagerId } from '../common/manager-scope'
import { makeProposeInTxStub } from '../approvals/__test-helpers__/approvals-stub'
import { projectFinanceSettings } from '../database/schema'
import { ProjectAccessService } from './project-access.service'
import type { ProjectWithRelations } from './project-map.util'
import { buildProjectsService } from './__test-helpers__/build-projects-service'

vi.mock('../common/manager-scope', () => ({
  isExclusivelyMine: vi.fn(),
  resolveTeamManagerId: vi.fn(),
}))
// The locked caller is the subject of lock-session-actor.spec.ts and projects.locked-actor.realdb.
vi.mock('../common/lock-session-actor')
vi.mock('../job-sourcing/dirty-producers')

const MGR = 'mgr-1'
const OTHER_MGR = 'mgr-2'
const SENIOR_ID = 'senior-1'
const DROP_ID = 'drop-1'

const session = (role: SessionUser['role'], id: string): SessionUser => ({
  id,
  role,
  displayName: id,
  email: `${id}@test.spec`,
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
})

function accessService() {
  const isApprover = vi.fn().mockResolvedValue(false)
  const select = vi.fn(() => ({
    from: () => ({
      where: () => Promise.resolve([]),
      innerJoin: () => ({ where: () => Promise.resolve([]) }),
    }),
  }))
  const db = { db: { select } }
  return { svc: new ProjectAccessService(db as never, { isApprover } as never), db }
}

const activeProject = (managerId: string | null, over: Record<string, unknown> = {}) =>
  ({
    id: 'p-1',
    status: 'ACTIVE',
    seniorId: SENIOR_ID,
    dropId: null,
    managerId,
    archivedAt: null,
    members: [],
    ...over,
  }) as unknown as ProjectWithRelations

describe('ProjectAccessService.assertHrCanManageProject — MANAGER', () => {
  it('his project passes', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertHrCanManageProject(
        { seniorId: SENIOR_ID, dropId: null, managerId: MGR },
        session('MANAGER', MGR),
      ),
    ).resolves.toBeUndefined()
  })

  it.each([
    ['the other manager project', OTHER_MGR],
    ['a project with no manager', null],
    ['a caller that passes no managerId', undefined],
  ])('%s → 403 MANAGER_PROJECT_OUT_OF_SCOPE', async (_l, managerId) => {
    const { svc } = accessService()
    await expect(
      svc.assertHrCanManageProject(
        { seniorId: SENIOR_ID, dropId: null, managerId } as Parameters<
          typeof svc.assertHrCanManageProject
        >[0],
        session('MANAGER', MGR),
      ),
    ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_PROJECT_OUT_OF_SCOPE' } })
  })

  it('the ADMIN is not held to managerId', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertHrCanManageProject(
        { seniorId: SENIOR_ID, dropId: null, managerId: null },
        session('ADMIN', 'admin-1'),
      ),
    ).resolves.toBeUndefined()
  })
})

describe('ProjectAccessService.assertManagerMayStaff', () => {
  it('a non-MANAGER is never checked', async () => {
    const { svc } = accessService()
    vi.mocked(isExclusivelyMine).mockClear()
    await svc.assertManagerMayStaff([SENIOR_ID], session('HR', 'hr-1'))
    expect(isExclusivelyMine).not.toHaveBeenCalled()
  })

  it('checks every given id (empty ids skipped) against the acting manager', async () => {
    const { svc, db } = accessService()
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
    await svc.assertManagerMayStaff([SENIOR_ID, null, 'drop-1'], session('MANAGER', MGR))
    expect(vi.mocked(isExclusivelyMine).mock.calls).toEqual([
      [db, MGR, SENIOR_ID],
      [db, MGR, 'drop-1'],
    ])
  })

  it('one id not exclusively his → 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
    const { svc } = accessService()
    vi.mocked(isExclusivelyMine)
      .mockReset()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    await expect(
      svc.assertManagerMayStaff([SENIOR_ID, 'drop-1'], session('MANAGER', MGR)),
    ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' } })
  })
})

describe('ProjectAccessService.assertAccess — MANAGER on an ACTIVE project', () => {
  it('his project passes', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertAccess(activeProject(MGR), session('MANAGER', MGR)),
    ).resolves.toBeUndefined()
  })

  it('the other manager project is refused', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertAccess(activeProject(OTHER_MGR), session('MANAGER', MGR)),
    ).rejects.toThrow()
  })

  // #1615 g3 (owner 2026-12-10; supersedes QA-MED-1 / owner Q1): his archived project opens read-only.
  it('#1615 g3: his ARCHIVED project passes the read gate', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertAccess(
        activeProject(MGR, { archivedAt: new Date('2026-11-01') }),
        session('MANAGER', MGR),
      ),
    ).resolves.toBeUndefined()
  })

  it("#1615 g3: another manager's ARCHIVED project stays refused", async () => {
    const { svc } = accessService()
    await expect(
      svc.assertAccess(
        activeProject(OTHER_MGR, { archivedAt: new Date('2026-11-01') }),
        session('MANAGER', MGR),
      ),
    ).rejects.toThrow(ForbiddenException)
  })

  it('QA-MED-1: the ADMIN still reads an archived project', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertAccess(
        activeProject(MGR, { archivedAt: new Date('2026-11-01') }),
        session('ADMIN', 'admin-1'),
      ),
    ).resolves.toBeUndefined()
  })

  it('managerId = me grants nothing to a non-MANAGER role', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertAccess(activeProject('junior-1'), session('JUNIOR', 'junior-1')),
    ).rejects.toThrow()
  })
})

function listedProject(id: string, managerId: string | null) {
  return {
    id,
    name: id,
    companyName: 'Acme',
    domain: 'Other',
    logoDocumentId: null,
    logoExternalUrl: null,
    startDate: new Date('2026-01-01'),
    seniorId: SENIOR_ID,
    dropId: null,
    managerId,
    rate: 1000,
    currency: 'USDT',
    seniorSharePercentOverride: null,
    dropSharePercentOverride: null,
    techStack: null,
    teamSize: null,
    benefits: null,
    paymentType: null,
    salaryReview: null,
    corpTech: null,
    notesGeneral: null,
    status: 'ACTIVE' as const,
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    senior: null,
    drop: null,
    members: [],
    legend: null,
  }
}

function buildProjects(opts: { list?: unknown[]; lockedDrop?: Record<string, unknown> } = {}) {
  let capturedValues: Record<string, unknown> | undefined
  const lockedReads: unknown[] = []
  let capturedMirror: Record<string, unknown> | undefined
  let txHandle: unknown
  const db = {
    db: {
      query: {
        users: { findFirst: async () => ({ id: SENIOR_ID, role: 'SENIOR', archivedAt: null }) },
        projects: {
          findMany: async () => opts.list ?? [],
          findFirst: async () => ({ ...listedProject('proj-new', null), status: 'DRAFT' }),
        },
        teamMembers: { findFirst: async () => null, findMany: async () => [] },
      },
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([]),
          innerJoin: () => ({ where: () => Promise.resolve([]) }),
        }),
      }),
      transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
        fn(
          (txHandle = {
            // The user rows a create locks and re-checks: the senior, live, then the drop.
            select: (fields: unknown) => ({
              from: () => ({
                where: () => ({
                  for: async (mode: unknown) => {
                    lockedReads.push([fields, mode])
                    if (lockedReads.length === 1) return [{ role: 'SENIOR', archivedAt: null }]
                    return opts.lockedDrop ? [opts.lockedDrop] : []
                  },
                }),
              }),
            }),
            query: { projectFinanceSettings: { findFirst: async () => undefined } },
            insert: (table: unknown) => ({
              values: (values: Record<string, unknown>) => {
                if (table === projectFinanceSettings) {
                  capturedMirror = values
                  return undefined
                }
                capturedValues = values
                return { returning: async () => [{ id: 'proj-new', ...values }] }
              },
            }),
          }),
        ),
    },
  }
  const approvals = {
    proposeInTx: makeProposeInTxStub(),
    isApprover: vi.fn(async () => false),
    listSubjectIdsForApprover: vi.fn(async () => new Set<string>()),
    getPendingApproverIds: vi.fn(async () => new Map<string, Set<string>>()),
    getRejectionReasons: vi.fn(async () => new Map<string, string>()),
    getStatus: vi.fn(async () => 'NONE' as const),
  }
  const service = buildProjectsService(db as never, {
    projectAuditLogService: { record: vi.fn(async () => undefined) } as never,
    hrAccess: new HrAccessService(db as never),
    approvals: approvals as never,
  })
  return {
    service,
    db,
    approvals,
    values: () => capturedValues,
    mirror: () => capturedMirror,
    lockedReads,
    tx: () => txHandle,
  }
}

describe('ProjectsService.findAll — MANAGER', () => {
  it('lists his projects only', async () => {
    const { service } = buildProjects({
      list: [
        listedProject('mine', MGR),
        listedProject('theirs', OTHER_MGR),
        listedProject('owner', null),
      ],
    })
    const res = (await service.findAll(session('MANAGER', MGR))) as { id: string }[]
    expect(res.map((p) => p.id)).toEqual(['mine'])
  })

  // #1615 g3 (owner 2026-12-10; supersedes QA-MED-1): the archived filter lists his archived project.
  it('#1615 g3: lists his archived project under ?archived=all, never a foreign archived one', async () => {
    const { service } = buildProjects({
      list: [
        listedProject('mine', MGR),
        { ...listedProject('mine-archived', MGR), archivedAt: new Date('2026-11-01') },
        { ...listedProject('theirs-archived', OTHER_MGR), archivedAt: new Date('2026-11-01') },
      ],
    })
    const res = (await service.findAll(session('MANAGER', MGR), { archived: 'all' })) as {
      id: string
    }[]
    expect(res.map((p) => p.id)).toEqual(['mine', 'mine-archived'])
  })
})

describe('owner Q2: his own DRAFT / REJECTED project joins his read scope', () => {
  it.each(['DRAFT', 'REJECTED'])(
    'assertAccess: his live %s project passes, no approvals lookup',
    async (status) => {
      const { svc } = accessService()
      const approver = (svc as unknown as { approvals: { isApprover: ReturnType<typeof vi.fn> } })
        .approvals.isApprover
      await expect(
        svc.assertAccess(activeProject(MGR, { status }), session('MANAGER', MGR)),
      ).resolves.toBeUndefined()
      expect(approver).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['foreign', OTHER_MGR, null],
    ['unmanaged', null, null],
    ['foreign archived', OTHER_MGR, new Date('2026-11-01')],
  ])(
    'assertAccess: a %s DRAFT project is 404 PROJECT_NOT_FOUND',
    async (_l, managerId, archivedAt) => {
      const { svc } = accessService()
      await expect(
        svc.assertAccess(
          activeProject(managerId, { status: 'DRAFT', archivedAt }),
          session('MANAGER', MGR),
        ),
      ).rejects.toMatchObject({ status: 404, response: { code: 'PROJECT_NOT_FOUND' } })
    },
  )

  // #1615 g3 (owner 2026-12-10): his archived DRAFT opens read-only like any project of his.
  it('assertAccess: his archived DRAFT project passes', async () => {
    const { svc } = accessService()
    await expect(
      svc.assertAccess(
        activeProject(MGR, { status: 'DRAFT', archivedAt: new Date('2026-11-01') }),
        session('MANAGER', MGR),
      ),
    ).resolves.toBeUndefined()
  })

  it('findAll: lists his DRAFT and REJECTED projects, never a foreign draft, and asks no approvals', async () => {
    const { service, approvals } = buildProjects({
      list: [
        listedProject('mine', MGR),
        { ...listedProject('mine-draft', MGR), status: 'DRAFT' },
        { ...listedProject('mine-rejected', MGR), status: 'REJECTED' },
        { ...listedProject('theirs-draft', OTHER_MGR), status: 'DRAFT' },
      ],
    })
    const res = (await service.findAll(session('MANAGER', MGR))) as { id: string }[]
    expect(res.map((p) => p.id)).toEqual(['mine', 'mine-draft', 'mine-rejected'])
    expect(approvals.listSubjectIdsForApprover).not.toHaveBeenCalled()
  })

  it('findAll: an HR still gets the draft pre-filter', async () => {
    const { service, approvals } = buildProjects({
      list: [{ ...listedProject('draft', null), status: 'DRAFT' }],
    })
    const res = (await service.findAll(session('HR', 'hr-1'))) as { id: string }[]
    expect(res).toEqual([])
    expect(approvals.listSubjectIdsForApprover).toHaveBeenCalledOnce()
  })
})

const DTO: CreateProjectDto = {
  name: 'Proj',
  companyName: 'Co',
  domain: 'Other',
  startDate: '2026-01-01T00:00:00.000Z',
  seniorId: SENIOR_ID,
  rate: 1000,
  currency: 'USDT',
}

describe('ProjectsService.create — manager assignment (AC 6)', () => {
  it('a MANAGER: the staffing check runs on the senior, managerId = me, no team lookup', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
    vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(OTHER_MGR)
    const h = buildProjects()
    const { service, values } = h
    await service.create(DTO, session('MANAGER', MGR))
    // Round 6 (SO-R5-E2): once before the transaction, once on it under the senior's row lock.
    expect(vi.mocked(isExclusivelyMine).mock.calls.map((c) => c.slice(1))).toEqual([
      [MGR, SENIOR_ID],
      [MGR, SENIOR_ID],
    ])
    expect(vi.mocked(isExclusivelyMine).mock.calls[1]?.[0]).toEqual({ db: h.tx() })
    expect(h.lockedReads).toEqual([
      [{ role: expect.anything(), archivedAt: expect.anything() }, 'update'],
    ])
    expect(values()).toMatchObject({ managerId: MGR })
    expect(resolveTeamManagerId).not.toHaveBeenCalled()
  })

  it('a MANAGER with a senior not exclusively his → 403, nothing inserted', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(false)
    const { service, values } = buildProjects()
    await expect(service.create(DTO, session('MANAGER', MGR))).rejects.toMatchObject({
      status: 403,
      response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' },
    })
    expect(values()).toBeUndefined()
  })

  // Review round 2 on PR #1559 (SO-4): the staffing check runs before any lookup, so an id outside
  // his scope is a 403 and never tells him whether the user exists (404) or is not a senior (400).
  it.each([
    ['an unknown senior id', { seniorId: 'ghost-1' }, ['ghost-1']],
    ['a drop id that is no DROP', { dropId: 'not-a-drop' }, [SENIOR_ID, 'not-a-drop']],
  ] as const)(
    'a MANAGER with %s outside his scope → 403 before any lookup',
    async (_l, patch, ids) => {
      vi.mocked(isExclusivelyMine)
        .mockReset()
        .mockImplementation(async (_db, _mgr, id) => id === SENIOR_ID)
      const { service, db, values } = buildProjects()
      const findUser = vi.fn(async () => undefined)
      db.db.query.users.findFirst = findUser as never
      await expect(
        service.create({ ...DTO, ...patch }, session('MANAGER', MGR)),
      ).rejects.toMatchObject({
        status: 403,
        response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' },
      })
      expect(vi.mocked(isExclusivelyMine).mock.calls.map((c) => c[2])).toEqual(ids)
      expect(findUser).not.toHaveBeenCalled()
      expect(values()).toBeUndefined()
    },
  )

  it('the ADMIN: managerId = the manager of the senior / drop team', async () => {
    vi.mocked(isExclusivelyMine).mockReset()
    vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(MGR)
    const { service, tx, values } = buildProjects()
    await service.create(DTO, session('ADMIN', 'admin-1'))
    expect(vi.mocked(resolveTeamManagerId).mock.calls).toEqual([[tx(), [SENIOR_ID, null]]])
    expect(values()).toMatchObject({ managerId: MGR })
    expect(isExclusivelyMine).not.toHaveBeenCalled()
  })

  it.each([
    ['MANAGER', DROP_ID, 'update'],
    ['MANAGER', undefined, 'update'],
    ['HR', DROP_ID, 'no key update'],
    ['ADMIN', undefined, 'no key update'],
  ] as const)(
    'a %s create (drop %s) locks the caller first, with the staff its checks lock',
    async (role, dropId, seniorLock) => {
      const staff = [[SENIOR_ID, seniorLock], ...(dropId ? [[dropId, 'update']] : [])]
      vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
      const h = buildProjects({ lockedDrop: { role: 'DROP', archivedAt: null } })
      const access = vi.spyOn(ProjectAccessService.prototype, 'assertHrCanManageProject')
      access.mockResolvedValue(undefined)
      h.db.db.query.users.findFirst = vi
        .fn()
        .mockResolvedValueOnce({ id: SENIOR_ID, role: 'SENIOR', archivedAt: null })
        .mockResolvedValueOnce({ id: DROP_ID, role: 'DROP', archivedAt: null })
      let lockedBefore: number | undefined
      vi.mocked(lockSessionActor)
        .mockReset()
        .mockImplementationOnce(async () => {
          lockedBefore = h.lockedReads.length
          return []
        })
      const caller = session(role, 'caller-1')
      await h.service.create({ ...DTO, dropId }, caller)
      expect(vi.mocked(lockSessionActor).mock.calls).toEqual([
        [h.tx(), caller, staff, ['ADMIN', 'HR', 'MANAGER']],
      ])
      expect(lockedBefore).toBe(0)
      // The team scope of an HR: asked before the transaction and once more on it.
      const scope = [{ seniorId: SENIOR_ID, dropId: null }, caller]
      expect(access.mock.calls).toEqual(
        role === 'MANAGER' ? [] : [scope, [...scope, { db: h.tx() }]],
      )
      access.mockRestore()
    },
  )

  it.each(['the locked caller', 'the team scope under the locks'])(
    'a refusal of %s: nothing is written',
    async (check) => {
      vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(null)
      const h = buildProjects()
      const access = vi.spyOn(ProjectAccessService.prototype, 'assertHrCanManageProject')
      access.mockResolvedValueOnce(undefined)
      if (check === 'the locked caller') {
        vi.mocked(lockSessionActor).mockRejectedValueOnce(new ForbiddenException())
      } else access.mockRejectedValueOnce(new ForbiddenException())
      await expect(h.service.create(DTO, session('HR', 'hr-1'))).rejects.toThrow(ForbiddenException)
      expect(h.values()).toBeUndefined()
      expect(resolveTeamManagerId).not.toHaveBeenCalled()
      // Refused before the staff is read, so the answer says nothing about the senior.
      expect(h.lockedReads).toEqual([])
      access.mockRestore()
    },
  )

  it('owner OQ-3: a MANAGER sets the senior and drop share at create, as the ADMIN does', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
    const { service, values, mirror } = buildProjects()
    await service.create(
      { ...DTO, seniorSharePercentOverride: 35, dropSharePercentOverride: 7 },
      session('MANAGER', MGR),
    )
    expect(values()).toMatchObject({ seniorSharePercentOverride: 35, dropSharePercentOverride: 7 })
    expect(mirror()).toMatchObject({ seniorSharePercentOverride: 35, updatedBy: MGR })
  })

  it('the settings of a project created under impersonation name the operator', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
    const { service, mirror } = buildProjects()
    await service.create(
      { ...DTO, seniorSharePercentOverride: 35 },
      { ...session('MANAGER', MGR), impersonatorId: 'real-admin' },
    )
    expect(mirror()).toMatchObject({ updatedBy: 'real-admin' })
  })

  it('owner OQ-2: a MANAGER create with paymentType → 403, nothing inserted', async () => {
    vi.mocked(isExclusivelyMine).mockReset().mockResolvedValue(true)
    const { service, values } = buildProjects()
    await expect(
      service.create({ ...DTO, paymentType: 'USDT' }, session('MANAGER', MGR)),
    ).rejects.toMatchObject({ status: 403, response: { code: 'PAYMENT_TYPE_CHANGE_FORBIDDEN' } })
    expect(values()).toBeUndefined()
  })

  it('an HR create with a share override is still refused', async () => {
    const { service, values } = buildProjects()
    await expect(
      service.create({ ...DTO, seniorSharePercentOverride: 35 }, session('HR', 'hr-1')),
    ).rejects.toMatchObject({ status: 403, response: { code: 'SENIOR_SHARE_OVERRIDE_FORBIDDEN' } })
    expect(values()).toBeUndefined()
  })

  // Review round 5 on PR #1559 (item 8): the drop is re-read under a row lock inside the create's
  // transaction. A drop archived or moved out of the DROP role after the lookup before it is
  // refused there: no project row and no approval.
  const liveDrop = { id: DROP_ID, role: 'DROP', archivedAt: null }
  const usersInOrder = (h: ReturnType<typeof buildProjects>) => {
    h.db.db.query.users.findFirst = vi
      .fn()
      .mockResolvedValueOnce({ id: SENIOR_ID, role: 'SENIOR', archivedAt: null })
      .mockResolvedValueOnce(liveDrop) as never
  }

  it.each([
    ['archived', { role: 'DROP', archivedAt: new Date('2026-02-01') }, 'DROP_ARCHIVED'],
    ['no longer a DROP', { role: 'JUNIOR', archivedAt: null }, 'USER_NOT_DROP'],
  ] as const)(
    'a drop %s by the time of the lock → 400, no project, no approval',
    async (_l, locked, code) => {
      vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(null)
      const h = buildProjects({ lockedDrop: locked })
      usersInOrder(h)
      await expect(
        h.service.create({ ...DTO, dropId: DROP_ID }, session('ADMIN', 'admin-1')),
      ).rejects.toMatchObject({ status: 400, response: { code } })
      expect(h.lockedReads).toEqual([
        [{ role: expect.anything(), archivedAt: expect.anything() }, 'no key update'],
        [{ role: expect.anything(), archivedAt: expect.anything() }, 'update'],
      ])
      expect(h.values()).toBeUndefined()
      expect(h.approvals.proposeInTx).not.toHaveBeenCalled()
    },
  )

  it('a drop still active under the lock: the project is inserted and both approve', async () => {
    vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(null)
    const h = buildProjects({ lockedDrop: { role: 'DROP', archivedAt: null } })
    usersInOrder(h)
    await h.service.create({ ...DTO, dropId: DROP_ID }, session('ADMIN', 'admin-1'))
    expect(h.lockedReads).toHaveLength(2)
    expect(h.values()).toMatchObject({ dropId: DROP_ID })
    expect(h.approvals.proposeInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ approverUserIds: [SENIOR_ID, DROP_ID] }),
    )
  })

  // #1690: a drop's add to the senior's team locks the same two user rows in the other order.
  it('a deadlock in the create transaction runs the whole transaction again', async () => {
    vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(null)
    const h = buildProjects()
    const real = h.db.db.transaction
    const transaction = vi
      .fn(real)
      .mockRejectedValueOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }))
    h.db.db.transaction = transaction as never
    await h.service.create(DTO, session('ADMIN', 'admin-1'))
    expect(transaction).toHaveBeenCalledTimes(2)
    expect(h.approvals.proposeInTx).toHaveBeenCalledTimes(1)
  })

  // Review round 6 on PR #1559 (SO-R5-E2, SO-R5-E4): staff exclusively his at the pre-check but no
  // longer under the row lock inside the transaction is refused there: no project, no approval.
  it.each([
    ['senior', null, SENIOR_ID, [{ role: expect.anything(), archivedAt: expect.anything() }]],
    [
      'drop',
      DROP_ID,
      DROP_ID,
      [
        { role: expect.anything(), archivedAt: expect.anything() },
        { role: expect.anything(), archivedAt: expect.anything() },
      ],
    ],
  ] as const)(
    'a MANAGER whose %s stops being exclusively his under the lock → 403, no project, no approval',
    async (_l, dropId, lostId, locks) => {
      vi.mocked(resolveTeamManagerId).mockReset()
      const h = buildProjects({ lockedDrop: { role: 'DROP', archivedAt: null } })
      vi.mocked(isExclusivelyMine)
        .mockReset()
        .mockImplementation(async (handle, _mgr, id) => handle.db !== h.tx() || id !== lostId)
      if (dropId) usersInOrder(h)
      await expect(
        h.service.create({ ...DTO, dropId }, session('MANAGER', MGR)),
      ).rejects.toMatchObject({ status: 403, response: { code: 'MANAGER_USER_NOT_EXCLUSIVE' } })
      expect(h.lockedReads.map((r) => (r as unknown[])[0])).toEqual(locks)
      expect(vi.mocked(isExclusivelyMine).mock.calls.at(-1)).toEqual([{ db: h.tx() }, MGR, lostId])
      expect(h.values()).toBeUndefined()
      expect(h.approvals.proposeInTx).not.toHaveBeenCalled()
    },
  )

  it.each(['SENIOR', 'JUNIOR', 'DROP'] as const)('a %s cannot create', async (role) => {
    const { service, values } = buildProjects()
    await expect(service.create(DTO, session(role, 'x-1'))).rejects.toMatchObject({ status: 403 })
    expect(values()).toBeUndefined()
  })
})

// Owner decision 2026-12-06: a drop-project starts with a 20% senior share unless the creator sends
// one. Literal 20 (not the constant) so a changed constant fails here.
describe('ProjectsService.create — drop-project senior share default', () => {
  const withDrop = () => {
    vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(null)
    const h = buildProjects({ lockedDrop: { role: 'DROP', archivedAt: null } })
    h.db.db.query.users.findFirst = vi
      .fn()
      .mockResolvedValueOnce({ id: SENIOR_ID, role: 'SENIOR', archivedAt: null })
      .mockResolvedValueOnce({ id: DROP_ID, role: 'DROP', archivedAt: null }) as never
    return h
  }

  it('a drop and no override → stores 20 and mirrors it to finance settings', async () => {
    const h = withDrop()
    await h.service.create({ ...DTO, dropId: DROP_ID }, session('ADMIN', 'admin-1'))
    expect(h.values()).toMatchObject({ dropId: DROP_ID, seniorSharePercentOverride: 20 })
    expect(h.mirror()).toMatchObject({ seniorSharePercentOverride: 20 })
  })

  it('no drop and no override → null, no mirror (regular project unchanged)', async () => {
    vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(null)
    const h = buildProjects()
    await h.service.create(DTO, session('ADMIN', 'admin-1'))
    expect(h.values()).toMatchObject({ seniorSharePercentOverride: null })
    expect(h.mirror()).toBeUndefined()
  })

  it.each([
    ['33', 33],
    ['null', null],
  ] as const)('a drop and an explicit %s override → the explicit value wins', async (_l, v) => {
    const h = withDrop()
    await h.service.create(
      { ...DTO, dropId: DROP_ID, seniorSharePercentOverride: v },
      session('ADMIN', 'admin-1'),
    )
    expect(h.values()).toMatchObject({ seniorSharePercentOverride: v })
  })

  it.each([
    ['with a drop', true],
    ['without a drop', false],
  ] as const)(
    'an explicit null override %s still mirrors null to finance settings',
    async (_l, drop) => {
      vi.mocked(resolveTeamManagerId).mockReset().mockResolvedValue(null)
      const h = drop ? withDrop() : buildProjects()
      await h.service.create(
        { ...DTO, ...(drop ? { dropId: DROP_ID } : {}), seniorSharePercentOverride: null },
        session('ADMIN', 'admin-1'),
      )
      expect(h.values()).toMatchObject({ seniorSharePercentOverride: null })
      expect(h.mirror()).toMatchObject({ seniorSharePercentOverride: null })
    },
  )

  it('an HR create with a drop (no override sent) gets 20 and no 403', async () => {
    const spy = vi
      .spyOn(ProjectAccessService.prototype, 'assertHrCanManageProject')
      .mockResolvedValue(undefined)
    try {
      const h = withDrop()
      await h.service.create({ ...DTO, dropId: DROP_ID }, session('HR', 'hr-1'))
      expect(h.values()).toMatchObject({ seniorSharePercentOverride: 20 })
    } finally {
      spy.mockRestore()
    }
  })
})
