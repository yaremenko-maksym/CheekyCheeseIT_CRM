/**
 * Manager-role plan PR 3, part 2a: `ProjectsService.update` wiring — the ADMIN-only `managerId`
 * setter (SPEC-M-1, AC 4) and a MANAGER's drop change on his own project. Unit doubles for the
 * mutation gate; the real-DB proof is `projects.manager-writes.rbac.integration.spec.ts`.
 */
import { type SessionUser, updateProjectSchema } from '@crm/shared'
import { describe, expect, it, vi } from 'vitest'
import { isExclusivelyMine } from '../common/manager-scope'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { ProjectsService } from './projects.service'

vi.mock('../job-sourcing/dirty-producers')
// Round 5 (SO-R4-7): the drop's exclusivity is re-checked under the lock; its query is proven in
// project-drop-lock.unit.spec.ts and the integration spec, so it is a double here.
vi.mock('../common/manager-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-scope')>()),
  isExclusivelyMine: vi.fn(async () => true),
}))

const MGR = 'mgr-1'
const NEW_MGR = 'mgr-2'
const DROP = 'drop-1'
const who = (id: string, role: string, impersonatorId?: string) =>
  ({ id, role, ...(impersonatorId ? { impersonatorId } : {}) }) as unknown as SessionUser

const stored = (managerId: string | null, seniorId = 'sen-1') => ({
  id: 'p-1',
  name: 'P',
  companyName: 'Acme',
  domain: 'Other',
  logoDocumentId: null,
  logoExternalUrl: null,
  startDate: new Date('2026-01-01'),
  seniorId,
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

function harness(managerId: string | null, seniorId?: string) {
  const set = vi.fn((_values: Record<string, unknown>) => ({ where: async () => undefined }))
  const db = {
    db: {
      query: {
        projects: { findFirst: vi.fn(async () => stored(managerId, seniorId)) },
        users: { findFirst: vi.fn(async () => ({ id: DROP, role: 'DROP', archivedAt: null })) },
      },
      select: vi.fn(() => ({
        from: () => ({
          where: () => ({ limit: async () => [{ role: 'MANAGER', archivedAt: null }] }),
        }),
      })),
      update: vi.fn(() => ({ set })),
      // Round 4 (SR-R4-L-1): a new drop is locked and re-checked in the write's transaction.
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<void>) =>
        cb({
          select: () => ({
            from: () => ({
              where: () => ({ for: async () => [{ role: 'DROP', archivedAt: null }] }),
            }),
          }),
          update: vi.fn(() => ({ set })),
        }),
      ),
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
  const shareChange = { proposeSeniorShareChange: vi.fn(async () => undefined) }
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
    shareChange as never,
    {} as never,
  )
  const written = () => set.mock.calls[0]![0]
  return { svc, record, access, written, set, shareChange, db }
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
    expect(vi.mocked(isExclusivelyMine)).toHaveBeenLastCalledWith(expect.anything(), MGR, DROP)
  })

  // Review round 3 on PR #1559 (SO-R2-7): the scope gate runs before the drop lookup, as in create,
  // so an id outside his scope is a 403, never a 404 / 400 that proves the id exists.
  it('a refusal there stops the write, before the drop is looked up', async () => {
    const h = harness(MGR)
    h.access.assertManagerMayStaff.mockRejectedValueOnce(new Error('MANAGER_USER_NOT_EXCLUSIVE'))
    await expect(h.svc.update('p-1', { dropId: DROP }, who(MGR, 'MANAGER'))).rejects.toThrow(
      'MANAGER_USER_NOT_EXCLUSIVE',
    )
    expect(h.db.db.query.users.findFirst).not.toHaveBeenCalled()
    expect(h.set).not.toHaveBeenCalled()
  })

  it('re-sending the current drop (here: none) asks no scope gate', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { dropId: null }, who(MGR, 'MANAGER'))
    expect(h.access.assertManagerMayStaff).not.toHaveBeenCalled()
  })

  // Review round 4 on PR #1559 (CR4-L-3): the clearing case proper — the project HAS a drop and
  // the MANAGER sends null. The gate gets only the null (which it skips: no user to check), there
  // is no drop lookup, and the drop is cleared.
  it('clearing a set drop checks no user and writes dropId null', async () => {
    const h = harness(MGR)
    h.db.db.query.projects.findFirst.mockResolvedValue({ ...stored(MGR), dropId: DROP } as never)
    await h.svc.update('p-1', { dropId: null }, who(MGR, 'MANAGER'))
    expect(h.access.assertManagerMayStaff).toHaveBeenCalledWith([null], expect.anything())
    expect(h.db.db.query.users.findFirst).not.toHaveBeenCalled()
    expect(h.written()['dropId']).toBeNull()
  })

  // R10-L-3: the body uuid may be uppercase; the drop already set is the same drop, so no scope gate.
  it('re-sending the current drop in uppercase asks no scope gate', async () => {
    const h = harness(MGR)
    h.db.db.query.projects.findFirst.mockResolvedValue({ ...stored(MGR), dropId: DROP } as never)
    await h.svc.update('p-1', { dropId: DROP.toUpperCase() }, who(MGR, 'MANAGER'))
    expect(h.access.assertManagerMayStaff).not.toHaveBeenCalled()
  })

  // Review round 6 on PR #1559 (SO-R5-E2): an update never changes the senior. The update schema has
  // no `seniorId` (Zod strips it at the controller); a body that slips one through is not written.
  it('a MANAGER update carrying a seniorId leaves the senior alone', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { name: 'N', seniorId: 'sen-2' } as never, who(MGR, 'MANAGER'))
    expect(h.written()).toMatchObject({ name: 'N' })
    expect(h.written()).not.toHaveProperty('seniorId')
    expect(updateProjectSchema.parse({ seniorId: 'sen-2' })).not.toHaveProperty('seniorId')
  })
})

describe('ProjectsService.update — owner OQ-4: no senior-share change for himself', () => {
  it('a MANAGER who is the senior of a project he does not manage: 403, nothing written', async () => {
    const h = harness(NEW_MGR, MGR)
    await expect(
      h.svc.update('p-1', { name: 'X', seniorSharePercentOverride: 40 }, who(MGR, 'MANAGER')),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'MANAGER_OWN_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(h.set).not.toHaveBeenCalled()
    expect(h.shareChange.proposeSeniorShareChange).not.toHaveBeenCalled()
  })

  it('the same MANAGER editing another field (share unchanged) is not refused', async () => {
    const h = harness(MGR, MGR)
    await h.svc.update('p-1', { name: 'X', seniorSharePercentOverride: null }, who(MGR, 'MANAGER'))
    expect(h.written()['name']).toBe('X')
    expect(h.shareChange.proposeSeniorShareChange).not.toHaveBeenCalled()
  })

  it('a MANAGER who is not the senior opens the proposal', async () => {
    const h = harness(MGR)
    await h.svc.update('p-1', { seniorSharePercentOverride: 40 }, who(MGR, 'MANAGER'))
    expect(h.shareChange.proposeSeniorShareChange).toHaveBeenCalledOnce()
  })

  it('an ADMIN proposes on a project whose senior is a manager of another project', async () => {
    const h = harness(NEW_MGR, MGR)
    await h.svc.update('p-1', { seniorSharePercentOverride: 40 }, who('admin-1', 'ADMIN'))
    expect(h.shareChange.proposeSeniorShareChange).toHaveBeenCalledOnce()
  })
})

describe('ProjectsService.update — manager-owned project (owner decision 2026-12-03)', () => {
  it.each([
    ['the MANAGER', who(MGR, 'MANAGER')],
    ['an ADMIN', who('admin-1', 'ADMIN')],
  ])('%s cannot set a senior override: 400, nothing written, no proposal', async (_, user) => {
    const h = harness(MGR, MGR)
    await expect(
      h.svc.update('p-1', { name: 'X', seniorSharePercentOverride: 40 }, user),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(h.set).not.toHaveBeenCalled()
    expect(h.shareChange.proposeSeniorShareChange).not.toHaveBeenCalled()
  })

  it('one PATCH that makes the senior the manager and sets an override is refused (S5)', async () => {
    const h = harness(null, MGR)
    await expect(
      h.svc.update(
        'p-1',
        { managerId: MGR, seniorSharePercentOverride: 40 },
        who('admin-1', 'ADMIN'),
      ),
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'PROJECT_MANAGER_OWNED_SENIOR_SHARE_FORBIDDEN' },
    })
    expect(h.set).not.toHaveBeenCalled()
    expect(h.shareChange.proposeSeniorShareChange).not.toHaveBeenCalled()
  })

  it('one PATCH that clears the manager may set the override: the post-update project (S5)', async () => {
    const h = harness(MGR, MGR)
    await h.svc.update(
      'p-1',
      { managerId: null, seniorSharePercentOverride: 40 },
      who('admin-1', 'ADMIN'),
    )
    expect(h.shareChange.proposeSeniorShareChange).toHaveBeenCalledOnce()
  })
})
