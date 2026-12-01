/**
 * Manager-role plan PR 3, part 2a: `ProjectsService.update` wiring — the ADMIN-only `managerId`
 * setter (SPEC-M-1, AC 4) and a MANAGER's drop change on his own project. Unit doubles for the
 * mutation gate; the real-DB proof is `projects.manager-writes.rbac.integration.spec.ts`.
 */
import type { SessionUser } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { ProjectsService } from './projects.service'

vi.mock('../job-sourcing/dirty-producers')

const MGR = 'mgr-1'
const NEW_MGR = 'mgr-2'
const DROP = 'drop-1'
const who = (id: string, role: string, impersonatorId?: string) =>
  ({ id, role, ...(impersonatorId ? { impersonatorId } : {}) }) as unknown as SessionUser

const stored = (managerId: string | null) => ({
  id: 'p-1',
  name: 'P',
  companyName: 'Acme',
  domain: 'Other',
  logoDocumentId: null,
  logoExternalUrl: null,
  startDate: new Date('2026-01-01'),
  seniorId: 'sen-1',
  dropId: null,
  managerId,
  rate: 1000,
  currency: 'USDT',
  seniorSharePercentOverride: null,
  pendingSeniorSharePercentOverride: null,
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
})

function harness(managerId: string | null) {
  const set = vi.fn((_values: Record<string, unknown>) => ({ where: async () => undefined }))
  const db = {
    db: {
      query: {
        projects: { findFirst: vi.fn(async () => stored(managerId)) },
        users: { findFirst: vi.fn(async () => ({ id: DROP, role: 'DROP', archivedAt: null })) },
      },
      select: vi.fn(() => ({
        from: () => ({
          where: () => ({ limit: async () => [{ role: 'MANAGER', archivedAt: null }] }),
        }),
      })),
      update: vi.fn(() => ({ set })),
    },
  }
  const access = {
    assertManagerProjectNotArchived: vi.fn(),
    assertAccess: vi.fn(async () => undefined),
    assertHrCanManageProject: vi.fn(async () => undefined),
    assertManagerMayStaff: vi.fn(async () => undefined),
  }
  const read = {
    loadTeamOverridesBySenior: vi.fn(async () => new Map()),
    loadPendingSeniorShare: vi.fn(async () => null),
  }
  const record = vi.fn(async () => undefined)
  const svc = new ProjectsService(
    db as never,
    { record } as never,
    {} as never,
    {} as never,
    {} as never,
    makeNotificationsStub(),
    access as never,
    undefined,
    read as never,
    undefined,
    undefined,
    {} as never,
  )
  const written = () => set.mock.calls[0]![0]
  return { svc, record, access, written }
}

describe('ProjectsService.update — ADMIN-only managerId setter (AC 4)', () => {
  it('ADMIN sets a new manager: written and audited, the real operator as actor', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { managerId: NEW_MGR }, who('admin-1', 'ADMIN', 'owner-1'))
    expect(h.written()['managerId']).toBe(NEW_MGR)
    expect(h.record).toHaveBeenCalledWith({
      actorId: 'owner-1',
      targetId: 'p-1',
      action: 'project_edited',
      changes: { managerId: { before: MGR, after: NEW_MGR } },
    })
  })

  it('ADMIN clears the manager: null written, audited with the ADMIN as actor', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { managerId: null }, who('admin-1', 'ADMIN'))
    expect(h.written()['managerId']).toBeNull()
    expect(h.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin-1',
        changes: { managerId: { before: MGR, after: null } },
      }),
    )
  })

  it('ADMIN re-sending the same manager audits nothing', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { managerId: MGR }, who('admin-1', 'ADMIN'))
    expect(h.written()['managerId']).toBe(MGR)
    expect(h.record).not.toHaveBeenCalled()
  })

  it('an edit without managerId writes no managerId and audits nothing', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { name: 'Renamed' }, who('admin-1', 'ADMIN'))
    expect('managerId' in h.written()).toBe(false)
    expect(h.record).not.toHaveBeenCalled()
  })
})

describe('ProjectsService.update — MANAGER drop change (design §5 "Set a project senior / drop")', () => {
  it('the new drop must be exclusively his: assertManagerMayStaff gets exactly the new drop', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { dropId: DROP }, who(MGR, 'MANAGER'))
    expect(h.access.assertManagerMayStaff).toHaveBeenCalledWith([DROP], expect.anything())
    expect(h.access.assertHrCanManageProject).toHaveBeenLastCalledWith(
      { seniorId: 'sen-1', dropId: DROP, managerId: MGR },
      expect.anything(),
    )
  })

  it('a refusal there stops the write', async () => {
    const h = harness(MGR)
    h.access.assertManagerMayStaff.mockRejectedValueOnce(new Error('MANAGER_USER_NOT_EXCLUSIVE'))
    await expect(h.svc.update('p-1', { dropId: DROP }, who(MGR, 'MANAGER'))).rejects.toThrow(
      'MANAGER_USER_NOT_EXCLUSIVE',
    )
  })
})
