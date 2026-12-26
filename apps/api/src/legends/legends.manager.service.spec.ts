/**
 * Unit tests for the MANAGER branch of LegendsService (manager-role plan PR 3b, part 3).
 *
 * A MANAGER reaches the legend of his live project (`projects.managerId = me`, not archived), at any
 * status (owner Q2), but never as the project's subject. He gets the subject's legal name and
 * address as defaults only when the subject's role is one he may read (SENIOR | JUNIOR | HR | DROP).
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { LegendsService } from './legends.service'

const scope = vi.hoisted(() => ({ getManagerScope: vi.fn() }))
vi.mock('../common/manager-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-scope')>()),
  getManagerScope: scope.getManagerScope,
}))

function buildService() {
  const chain = {
    select: vi.fn().mockReturnThis(),
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    leftJoin: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockResolvedValue([]),
    limit: vi.fn().mockResolvedValue([]),
    insert: vi.fn().mockReturnThis(),
    values: vi.fn().mockReturnThis(),
    onConflictDoUpdate: vi.fn().mockReturnThis(),
    returning: vi.fn().mockResolvedValue([]),
  }
  const stub = { db: { select: vi.fn(() => chain), insert: vi.fn(() => chain) } }
  const service = new LegendsService(stub as never, new HrAccessService(stub as never))
  return { service, chain }
}

const PROJECT_ID = 'b3b30001-0001-4aaa-8bbb-000000000001'
const MANAGER_ID = 'b3b30001-0001-4aaa-9bbb-000000000001'
const OTHER_MANAGER_ID = 'b3b30001-0001-4aaa-9bbb-000000000002'
const SENIOR_ID = 'b3b30001-0001-4aaa-9bbb-000000000003'

const manager: SessionUser = {
  id: MANAGER_ID,
  role: 'MANAGER',
  email: 'm@test.com',
  displayName: 'M',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

const myProject = {
  id: PROJECT_ID,
  seniorId: SENIOR_ID,
  dropId: null as string | null,
  status: 'ACTIVE' as const,
  managerId: MANAGER_ID as string | null,
  archivedAt: null as Date | null,
}

const legendRow = {
  id: 'b3b30001-0001-4aaa-9bbb-000000000010',
  projectId: PROJECT_ID,
  fullName: 'Persona',
  dateOfBirth: null,
  address: null,
  presentedRole: null,
  presentedStack: null,
  backstory: null,
  hobbies: null,
  notes: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
}

/** The subject of his live project is in his read scope (`buildReadableUserIds`). */
beforeEach(() => {
  scope.getManagerScope.mockReset()
  scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set([SENIOR_ID]) })
})

// Restores spies (the HR case's `hrCoversProject`) even when an assertion fails.
afterEach(() => {
  vi.restoreAllMocks()
})

const PROJECT_NOT_FOUND = {
  response: expect.objectContaining({ code: 'PROJECT_NOT_FOUND', statusCode: 404 }),
}

describe('LegendsService.canAccess — MANAGER', () => {
  it('his live project → true', async () => {
    const { service } = buildService()
    expect(await service.canAccess(manager, myProject)).toBe(true)
  })

  it("another manager's project → false", async () => {
    const { service } = buildService()
    expect(await service.canAccess(manager, { ...myProject, managerId: OTHER_MANAGER_ID })).toBe(
      false,
    )
  })

  it('a project with no manager → false', async () => {
    const { service } = buildService()
    expect(await service.canAccess(manager, { ...myProject, managerId: null })).toBe(false)
  })

  it('his archived project → false', async () => {
    const { service } = buildService()
    expect(await service.canAccess(manager, { ...myProject, archivedAt: new Date() })).toBe(false)
  })

  it('his project where he is the subject (senior) → false', async () => {
    const { service } = buildService()
    expect(await service.canAccess(manager, { ...myProject, seniorId: MANAGER_ID })).toBe(false)
  })

  it('his project where he is the subject (drop) → false', async () => {
    const { service } = buildService()
    expect(await service.canAccess(manager, { ...myProject, dropId: MANAGER_ID })).toBe(false)
  })

  it('a SENIOR whose id is the managerId is still refused (role gate)', async () => {
    const { service } = buildService()
    const senior: SessionUser = { ...manager, role: 'SENIOR' }
    expect(await service.canAccess(senior, myProject)).toBe(false)
  })
})

describe('LegendsService.getLegend — MANAGER', () => {
  it('reads his own DRAFT project legend (owner Q2), with readable-subject defaults', async () => {
    const { service, chain } = buildService()
    chain.limit
      .mockResolvedValueOnce([{ ...myProject, status: 'DRAFT' }])
      .mockResolvedValueOnce([legendRow])
      .mockResolvedValueOnce([
        { legalFullName: 'Real Name', registrationAddress: 'Real Address', role: 'SENIOR' },
      ])
    const result = await service.getLegend(manager, PROJECT_ID)
    expect(result?.fullName).toBe('Persona')
    expect(result?.defaults).toEqual({ fullName: 'Real Name', address: 'Real Address' })
  })

  it("404s on another manager's DRAFT project (existence hidden)", async () => {
    const { service, chain } = buildService()
    chain.limit.mockResolvedValueOnce([
      { ...myProject, status: 'DRAFT', managerId: OTHER_MANAGER_ID },
    ])
    await expect(service.getLegend(manager, PROJECT_ID)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PROJECT_NOT_FOUND', statusCode: 404 }),
    })
  })

  it("another manager's ACTIVE project answers exactly like a missing one (S8-6)", async () => {
    const refusalOf = async (rows: unknown[]) => {
      const { service, chain } = buildService()
      chain.limit.mockResolvedValueOnce(rows)
      return service.getLegend(manager, PROJECT_ID).then(
        () => 'resolved',
        (e: { getStatus(): number; getResponse(): unknown }) => [e.getStatus(), e.getResponse()],
      )
    }
    const missing = await refusalOf([])
    expect(missing).toEqual([404, expect.objectContaining({ code: 'PROJECT_NOT_FOUND' })])
    expect(await refusalOf([{ ...myProject, managerId: OTHER_MANAGER_ID }])).toEqual(missing)
    expect(await refusalOf([{ ...myProject, managerId: null }])).toEqual(missing)
  })

  it('an HR refused an ACTIVE project still gets the 403 (the 404 is MANAGER only)', async () => {
    const { service, chain } = buildService()
    chain.limit.mockResolvedValue([{ ...myProject, managerId: null }])
    const hr: SessionUser = { ...manager, role: 'HR' }
    vi.spyOn(HrAccessService.prototype, 'hrCoversProject').mockResolvedValue(false)
    await expect(service.getLegend(hr, PROJECT_ID)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'LEGEND_ACCESS_DENIED', statusCode: 403 }),
    })
    await expect(service.upsertLegend(hr, PROJECT_ID, { fullName: 'x' })).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'LEGEND_EDIT_ACCESS_DENIED', statusCode: 403 }),
    })
  })

  it('nulls the defaults when the subject is outside his read scope (S8-1)', async () => {
    scope.getManagerScope.mockResolvedValue({ readableUserIds: new Set(['someone-else']) })
    const { service, chain } = buildService()
    chain.limit
      .mockResolvedValueOnce([myProject])
      .mockResolvedValueOnce([legendRow])
      .mockResolvedValueOnce([
        { legalFullName: 'Real Name', registrationAddress: 'Real Address', role: 'SENIOR' },
      ])
    const result = await service.getLegend(manager, PROJECT_ID)
    expect(result?.defaults).toEqual({ fullName: null, address: null })
    expect(scope.getManagerScope).toHaveBeenCalledWith(expect.anything(), MANAGER_ID)
  })

  it('the drop is the subject when set: defaults need the drop in scope, not the senior', async () => {
    const DROP_ID = 'b3b30001-0001-4aaa-9bbb-000000000004'
    const { service, chain } = buildService()
    chain.limit
      .mockResolvedValueOnce([{ ...myProject, dropId: DROP_ID }])
      .mockResolvedValueOnce([legendRow])
      .mockResolvedValueOnce([
        { legalFullName: 'Drop Name', registrationAddress: 'Drop Address', role: 'DROP' },
      ])
    const result = await service.getLegend(manager, PROJECT_ID)
    expect(result?.defaults).toEqual({ fullName: null, address: null })
  })

  it('nulls the defaults when the subject is an ADMIN (not a role he may read)', async () => {
    const { service, chain } = buildService()
    chain.limit
      .mockResolvedValueOnce([myProject])
      .mockResolvedValueOnce([legendRow])
      .mockResolvedValueOnce([
        { legalFullName: 'Admin Name', registrationAddress: 'Admin Address', role: 'ADMIN' },
      ])
    const result = await service.getLegend(manager, PROJECT_ID)
    expect(result?.defaults).toEqual({ fullName: null, address: null })
  })
})

describe('LegendsService writes — MANAGER', () => {
  it('upserts on his project', async () => {
    const { service, chain } = buildService()
    chain.limit
      .mockResolvedValueOnce([myProject])
      .mockResolvedValueOnce([{ legalFullName: null, registrationAddress: null, role: 'SENIOR' }])
    chain.returning.mockResolvedValueOnce([legendRow])
    const result = await service.upsertLegend(manager, PROJECT_ID, { fullName: 'Persona' })
    expect(result.projectId).toBe(PROJECT_ID)
  })

  it("refuses an upsert on another manager's project, writing nothing", async () => {
    const { service, chain } = buildService()
    chain.limit.mockResolvedValueOnce([{ ...myProject, managerId: OTHER_MANAGER_ID }])
    await expect(
      service.upsertLegend(manager, PROJECT_ID, { fullName: 'Persona' }),
    ).rejects.toMatchObject(PROJECT_NOT_FOUND)
    expect(chain.values).not.toHaveBeenCalled()
  })

  it("refuses an entry on another manager's project, writing nothing", async () => {
    const { service, chain } = buildService()
    chain.limit.mockResolvedValueOnce([{ ...myProject, managerId: OTHER_MANAGER_ID }])
    await expect(service.addEntry(manager, PROJECT_ID, { text: 'x' })).rejects.toMatchObject(
      PROJECT_NOT_FOUND,
    )
    expect(chain.values).not.toHaveBeenCalled()
  })
})
