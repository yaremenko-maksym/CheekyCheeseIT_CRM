/**
 * Unit tests for task-project-status-filter-ui fix-round-1's SPEC-M-2 fix —
 * `ProjectDto.seniorApprovalPending` / `dropApprovalPending`, the fields
 * `ProjectRow.tsx`'s pendingCaption now reads instead of `dropId`'s mere
 * presence (see that component's own comment for the bug this replaces:
 * a project stays DRAFT after only ONE of two invited approvers decides —
 * business spec §4.1 partial agreement — and the old caption kept naming
 * an already-decided drop).
 *
 * Companion to `rejection-reason.unit.spec.ts` (same house style, same
 * `ProjectsService` constructor shape) — kept in its own file because it
 * exercises a DIFFERENT status branch (DRAFT, not REJECTED) with a
 * different-shaped batched map (`Map<string, Set<string>>`, not
 * `Map<string, string>`).
 */
import { describe, expect, it, vi } from 'vitest'
import type { ProjectStatus, SessionUser } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { buildProjectsService } from './__test-helpers__/build-projects-service'
import { makeProposeInTxStub } from '../approvals/__test-helpers__/approvals-stub'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
import { markProjectEditDirty } from '../job-sourcing/dirty-producers'
// The team-manager lookup of PR 3 is a real-DB query (manager-scope.integration.spec.ts); the
// hand-rolled db mocks here do not model it.
vi.mock('../common/manager-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-scope')>()),
  resolveTeamManagerId: vi.fn().mockResolvedValue(null),
}))
// The locked caller is the subject of lock-session-actor.spec.ts and projects.locked-actor.realdb.
vi.mock('../common/lock-session-actor')
vi.mock('../job-sourcing/dirty-producers', async (importOriginal) => ({
  // The real column predicate decides whether the update opens a transaction; the enqueue is inert.
  ...(await importOriginal<typeof import('../job-sourcing/dirty-producers')>()),
  markProjectClientDirty: vi.fn(),
  markProjectEditDirty: vi.fn(),
}))

const SENIOR_ID = 'senior-1'
const DROP_ID = 'drop-1'
const ADMIN_ID = 'admin-1'
const DROP_VIEWER_ID = 'drop-1'
const PROJECT_ID = 'draft-proj-1'

function baseProjectFields() {
  return {
    name: 'Acme',
    companyName: 'Acme',
    domain: 'Other',
    logoDocumentId: null,
    logoExternalUrl: null,
    startDate: new Date('2026-01-01'),
    seniorId: SENIOR_ID,
    dropId: DROP_ID,
    rate: 3000,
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
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    senior: {
      id: SENIOR_ID,
      displayName: 'Senior',
      email: 'senior@test.spec',
      avatarUrl: null,
      avatarDocumentId: null,
      role: 'SENIOR',
      seniorSharePercent: 26,
    },
    drop: {
      id: DROP_ID,
      displayName: 'Drop',
      email: 'drop@test.spec',
      avatarUrl: null,
      avatarDocumentId: null,
      role: 'DROP',
      dropSharePercent: 5,
    },
    members: [],
    legend: null,
  }
}

function draftProject() {
  return { ...baseProjectFields(), id: PROJECT_ID, status: 'DRAFT' as ProjectStatus }
}

function sessionFor(id: string, role: SessionUser['role']): SessionUser {
  return {
    id,
    role,
    displayName: id,
    email: `${id}@test.spec`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
    locale: 'uk',
  }
}

function buildService(projectRows: ReturnType<typeof draftProject>[]) {
  const db = {
    db: {
      query: {
        projects: {
          findFirst: async () => projectRows[0],
          findMany: async () => projectRows,
        },
        teamMembers: { findFirst: async () => null, findMany: async () => [] },
      },
      select: () => ({
        from: () => ({
          where: () => Promise.resolve([]),
          innerJoin: () => ({ where: () => Promise.resolve([]) }),
        }),
      }),
    },
  }
  const auditLog = { record: vi.fn(async () => undefined) }
  const hrAccess = new HrAccessService(db as never)
  const approvals = {
    // merge of origin/main (#648): `loadPendingSeniorShare` now asks this on
    // findOne/update/loadForResponse for ADMIN/SENIOR viewers — 'NONE' here,
    // this file is not about share proposals (same stub as draft-visibility.unit.spec.ts).
    getStatus: vi.fn(async () => 'NONE' as const),
    isApprover: vi.fn(async () => true),
    listSubjectIdsForApprover: vi.fn(async () => new Set(projectRows.map((p) => p.id))),
    getPendingApproverIds: vi.fn(async (_subjectType: string, ids: string[]) => {
      const map = new Map<string, Set<string>>()
      if (ids.includes(PROJECT_ID)) map.set(PROJECT_ID, new Set([SENIOR_ID]))
      return map
    }),
  }
  const service = buildProjectsService(db as never, {
    projectAuditLogService: auditLog as never,
    hrAccess,
    approvals: approvals as never,
  })
  return { service, approvals }
}

describe('ProjectsService — seniorApprovalPending/dropApprovalPending on findAll/findOne (SPEC-M-2)', () => {
  it('findAll: only the senior is in the live-pending set — dropApprovalPending is false, not derived from dropId presence', async () => {
    const { service } = buildService([draftProject()])
    const result = await service.findAll(sessionFor(ADMIN_ID, 'ADMIN'), { archived: false })
    const project = result.find((p) => p.id === PROJECT_ID)
    expect(project?.seniorApprovalPending).toBe(true)
    expect(project?.dropApprovalPending).toBe(false)
  })

  it('findAll: called with ONLY the DRAFT project ids, not the ACTIVE ones', async () => {
    const activeRow = {
      ...draftProject(),
      id: 'active-proj-1',
      status: 'ACTIVE' as const,
    }
    const { service, approvals } = buildService([draftProject(), activeRow])

    await service.findAll(sessionFor(ADMIN_ID, 'ADMIN'), { archived: false })

    // Mutating `[project.id]` to `[]` in that call must fail this.
    expect(approvals.getPendingApproverIds).toHaveBeenCalledWith('PROJECT', [PROJECT_ID])
  })

  it("findAll: mapProject's own status===DRAFT gate defends an ACTIVE project even if the returned map INCORRECTLY carries an entry for its id too (defense in depth — the guarded query at the call site is not the only thing standing between a stale/buggy map and a wrong boolean)", async () => {
    const activeRow = {
      ...draftProject(),
      id: 'active-proj-1',
      status: 'ACTIVE' as const,
    }
    const db = {
      db: {
        query: {
          projects: {
            findFirst: async () => draftProject(),
            findMany: async () => [draftProject(), activeRow],
          },
          teamMembers: { findFirst: async () => null, findMany: async () => [] },
        },
        select: () => ({
          from: () => ({
            where: () => Promise.resolve([]),
            innerJoin: () => ({ where: () => Promise.resolve([]) }),
          }),
        }),
      },
    }
    const auditLog = { record: vi.fn(async () => undefined) }
    const hrAccess = new HrAccessService(db as never)
    const approvals = {
      // merge of origin/main (#648): `loadPendingSeniorShare` now asks this on
      // findOne/update/loadForResponse for ADMIN/SENIOR viewers — 'NONE' here,
      // this file is not about share proposals (same stub as draft-visibility.unit.spec.ts).
      getStatus: vi.fn(async () => 'NONE' as const),
      isApprover: vi.fn(async () => true),
      listSubjectIdsForApprover: vi.fn(async () => new Set(['draft-proj-1', 'active-proj-1'])),
      // Poisoned on purpose: a real caller only ever asks about DRAFT ids,
      // but this mock answers for BOTH regardless of what it's asked —
      // proving mapProject's OWN status gate (not just the call-site guard)
      // is what keeps the ACTIVE project's booleans false.
      getPendingApproverIds: vi.fn(
        async () =>
          new Map([
            ['draft-proj-1', new Set([SENIOR_ID, DROP_ID])],
            ['active-proj-1', new Set([SENIOR_ID, DROP_ID])],
          ]),
      ),
    }
    const service = buildProjectsService(db as never, {
      projectAuditLogService: auditLog as never,
      hrAccess,
      approvals: approvals as never,
    })

    const result = await service.findAll(sessionFor(ADMIN_ID, 'ADMIN'), { archived: false })

    const active = result.find((p) => p.id === 'active-proj-1')
    expect(active?.seniorApprovalPending).toBe(false)
    expect(active?.dropApprovalPending).toBe(false)
    // The DRAFT sibling, same poisoned map, correctly stays true — this is
    // a status gate, not a blanket "always false" bug hiding the mutant.
    const draft = result.find((p) => p.id === 'draft-proj-1')
    expect(draft?.seniorApprovalPending).toBe(true)
    expect(draft?.dropApprovalPending).toBe(true)
  })

  it('findAll: dropApprovalPending is false when the project has no drop at all, even if the (poisoned) map says the drop id is pending', async () => {
    // dropId: null here — !!project.dropId must gate this to false. The map
    // is poisoned with project.seniorId under a Set that ALSO happens to
    // satisfy .has(null/undefined) being asked would be a bug — this proves
    // the `!!project.dropId` short-circuit itself is load-bearing, not
    // "vacuously true because the map never has a null entry anyway".
    const seniorOnlyProject = { ...draftProject(), dropId: null, drop: null }
    const db = {
      db: {
        query: {
          projects: {
            findFirst: async () => seniorOnlyProject,
            findMany: async () => [seniorOnlyProject],
          },
          teamMembers: { findFirst: async () => null, findMany: async () => [] },
        },
        select: () => ({
          from: () => ({
            where: () => Promise.resolve([]),
            innerJoin: () => ({ where: () => Promise.resolve([]) }),
          }),
        }),
      },
    }
    const auditLog = { record: vi.fn(async () => undefined) }
    const hrAccess = new HrAccessService(db as never)
    const approvals = {
      // merge of origin/main (#648): `loadPendingSeniorShare` now asks this on
      // findOne/update/loadForResponse for ADMIN/SENIOR viewers — 'NONE' here,
      // this file is not about share proposals (same stub as draft-visibility.unit.spec.ts).
      getStatus: vi.fn(async () => 'NONE' as const),
      isApprover: vi.fn(async () => true),
      listSubjectIdsForApprover: vi.fn(async () => new Set([PROJECT_ID])),
      getPendingApproverIds: vi.fn(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        async () => new Map([[PROJECT_ID, new Set([SENIOR_ID, null as any])]]),
      ),
    }
    const service = buildProjectsService(db as never, {
      projectAuditLogService: auditLog as never,
      hrAccess,
      approvals: approvals as never,
    })

    const result = await service.findAll(sessionFor(ADMIN_ID, 'ADMIN'), { archived: false })

    const project = result.find((p) => p.id === PROJECT_ID)
    expect(project?.dropApprovalPending).toBe(false)
  })

  it('findAll: getPendingApproverIds is never called when the filtered list has no DRAFT project', async () => {
    const activeRow = { ...draftProject(), status: 'ACTIVE' as const }
    const { service, approvals } = buildService([activeRow])
    await service.findAll(sessionFor(ADMIN_ID, 'ADMIN'), { archived: false })
    expect(approvals.getPendingApproverIds).not.toHaveBeenCalled()
  })

  it('findOne: both booleans false (both already decided) when the project id has no entry in the map at all', async () => {
    const db = {
      db: {
        query: {
          projects: { findFirst: async () => draftProject() },
          teamMembers: { findFirst: async () => null, findMany: async () => [] },
        },
      },
    }
    const auditLog = { record: vi.fn(async () => undefined) }
    const hrAccess = new HrAccessService(db as never)
    const approvals = {
      // merge of origin/main (#648): `loadPendingSeniorShare` now asks this on
      // findOne/update/loadForResponse for ADMIN/SENIOR viewers — 'NONE' here,
      // this file is not about share proposals (same stub as draft-visibility.unit.spec.ts).
      getStatus: vi.fn(async () => 'NONE' as const),
      getPendingApproverIds: vi.fn(async () => new Map<string, Set<string>>()),
    }
    const service = buildProjectsService(db as never, {
      projectAuditLogService: auditLog as never,
      hrAccess,
      approvals: approvals as never,
    })

    const result = await service.findOne(PROJECT_ID, sessionFor(ADMIN_ID, 'ADMIN'))

    expect(result.seniorApprovalPending).toBe(false)
    expect(result.dropApprovalPending).toBe(false)
  })

  it('findOne: masking-safety — a viewer for whom seniorId is masked to null (admin-as-senior + non-privileged viewer) still gets the CORRECT seniorApprovalPending, because the check runs against the RAW project.seniorId, not the masked DTO field', async () => {
    // The exact scenario the schema doc for these fields calls out as the
    // reason booleans were chosen over a raw id array: `effectiveSeniorId`
    // masks to null here (senior IS an ADMIN-role user, viewer is DROP —
    // not privileged), but the live-pending computation must not be fooled
    // by that mask.
    const adminAsSeniorProject = {
      ...draftProject(),
      senior: { ...draftProject().senior, role: 'ADMIN' },
    }
    const db = {
      db: {
        query: {
          projects: { findFirst: async () => adminAsSeniorProject },
          teamMembers: { findFirst: async () => null, findMany: async () => [] },
        },
      },
    }
    const auditLog = { record: vi.fn(async () => undefined) }
    const hrAccess = new HrAccessService(db as never)
    const approvals = {
      // merge of origin/main (#648): `loadPendingSeniorShare` now asks this on
      // findOne/update/loadForResponse for ADMIN/SENIOR viewers — 'NONE' here,
      // this file is not about share proposals (same stub as draft-visibility.unit.spec.ts).
      getStatus: vi.fn(async () => 'NONE' as const),
      // DROP is a non-ADMIN viewer on a non-ACTIVE (DRAFT) project —
      // findOne's assertAccess needs this to let the invited drop through.
      isApprover: vi.fn(async () => true),
      getPendingApproverIds: vi.fn(
        async () => new Map([[PROJECT_ID, new Set([SENIOR_ID, DROP_ID])]]),
      ),
    }
    const service = buildProjectsService(db as never, {
      projectAuditLogService: auditLog as never,
      hrAccess,
      approvals: approvals as never,
    })

    const result = await service.findOne(PROJECT_ID, sessionFor(DROP_VIEWER_ID, 'DROP'))

    // The masking this test is actually about — seniorId reads null for
    // this viewer/project combination.
    expect(result.seniorId).toBeNull()
    // ...yet the pending computation is still correct, because it was
    // checked against the raw id, not this masked field.
    expect(result.seniorApprovalPending).toBe(true)
    expect(result.dropApprovalPending).toBe(true)
    // findOne's own guard: mutating `[project.id]` to `[]` in that call
    // must fail this (the mock above only has an entry keyed by PROJECT_ID,
    // but does not itself distinguish the args it was called with —
    // this assertion is what does).
    expect(approvals.getPendingApproverIds).toHaveBeenCalledWith('PROJECT', [PROJECT_ID])
  })
})

describe('ProjectsService.create — seniorApprovalPending/dropApprovalPending computed with ZERO extra query (SPEC-M-2)', () => {
  it('a fresh drop-project: both booleans true, without ever calling getPendingApproverIds — every invited approver is PENDING the instant propose() inserts their row, no query needed to know that', async () => {
    const created = draftProject()
    // create() looks up the senior FIRST (`users.findFirst` for
    // data.seniorId), then the drop SECOND — a call-order-based mock, since
    // the drizzle `where: eq(users.id, ...)` argument isn't easily
    // introspected without evaluating the expression tree.
    const usersFindFirst = vi
      .fn()
      .mockResolvedValueOnce({ id: SENIOR_ID, role: 'SENIOR', archivedAt: null })
      .mockResolvedValueOnce({ id: DROP_ID, role: 'DROP', archivedAt: null })
    const teamMembersFindMany = vi.fn(async () => [])
    const db = {
      db: {
        query: {
          users: { findFirst: usersFindFirst },
          projects: { findFirst: async () => created },
          teamMembers: { findFirst: async () => null, findMany: teamMembersFindMany },
        },
        transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
          // Locked and re-checked in the tx: the senior, then the drop.
          const lockedUser = vi
            .fn()
            .mockResolvedValueOnce([{ role: 'SENIOR', archivedAt: null }])
            .mockResolvedValueOnce([{ role: 'DROP', archivedAt: null }])
          const tx = {
            select: () => ({ from: () => ({ where: () => ({ for: lockedUser }) }) }),
            // A drop-project gets the 20% senior override at create, mirrored to finance settings.
            query: { projectFinanceSettings: { findFirst: async () => undefined } },
            insert: (_table: unknown) => ({
              values: (_v: Record<string, unknown>) => ({
                returning: () => Promise.resolve([{ id: PROJECT_ID }]),
              }),
            }),
          }
          return fn(tx)
        },
      },
    }
    const auditLog = { record: vi.fn(async () => undefined) }
    const hrAccess = new HrAccessService(db as never)
    const approvals = {
      // merge of origin/main (#648): `loadPendingSeniorShare` now asks this on
      // findOne/update/loadForResponse for ADMIN/SENIOR viewers — 'NONE' here,
      // this file is not about share proposals (same stub as draft-visibility.unit.spec.ts).
      getStatus: vi.fn(async () => 'NONE' as const),
      proposeInTx: makeProposeInTxStub(),
      getPendingApproverIds: vi.fn(async () => new Map<string, Set<string>>()),
    }
    const service = buildProjectsService(db as never, {
      projectAuditLogService: auditLog as never,
      hrAccess,
      approvals: approvals as never,
    })

    const result = await service.create(
      {
        name: 'New',
        companyName: 'New Co',
        domain: 'Other',
        seniorId: SENIOR_ID,
        dropId: DROP_ID,
        rate: 3000,
        currency: 'USDT',
        startDate: '2026-01-01T00:00:00.000Z',
      } as never,
      sessionFor(ADMIN_ID, 'ADMIN'),
    )

    expect(result.seniorApprovalPending).toBe(true)
    expect(result.dropApprovalPending).toBe(true)
    expect(approvals.getPendingApproverIds).not.toHaveBeenCalled()
    // The created project's senior is looked up for team overrides (the response
    // is built from the freshly re-read row, not an empty project list).
    expect(teamMembersFindMany).toHaveBeenCalledTimes(1)
  })
})

describe('ProjectsService.update — seniorApprovalPending/dropApprovalPending on a DRAFT project (SPEC-M-2)', () => {
  function buildService(projectRow: ReturnType<typeof draftProject>) {
    const db = {
      db: {
        query: {
          projects: { findFirst: async () => projectRow },
          teamMembers: { findFirst: async () => null, findMany: async () => [] },
        },
        update: (_table: unknown) => ({
          set: (_values: Record<string, unknown>) => ({
            where: (_expr: unknown) => Promise.resolve(),
          }),
        }),
        // An edit locks the project row, then writes through `update`.
        transaction: (cb: (tx: unknown) => Promise<unknown>) =>
          cb({
            ...db.db,
            select: () => ({
              from: () => ({ where: () => ({ for: async () => [projectRow] }) }),
            }),
          }),
      },
    }
    const auditLog = { record: vi.fn(async () => undefined) }
    const hrAccess = new HrAccessService(db as never)
    const approvals = {
      // merge of origin/main (#648): `loadPendingSeniorShare` now asks this on
      // findOne/update/loadForResponse for ADMIN/SENIOR viewers — 'NONE' here,
      // this file is not about share proposals (same stub as draft-visibility.unit.spec.ts).
      getStatus: vi.fn(async () => 'NONE' as const),
      getPendingApproverIds: vi.fn(async (_subjectType: string, ids: string[]) => {
        const map = new Map<string, Set<string>>()
        if (ids.includes(PROJECT_ID)) map.set(PROJECT_ID, new Set([SENIOR_ID, DROP_ID]))
        return map
      }),
    }
    const service = buildProjectsService(db as never, {
      projectAuditLogService: auditLog as never,
      hrAccess,
      approvals: approvals as never,
    })
    return { service, approvals }
  }

  it('ADMIN patches a DRAFT project (e.g. renames it before anyone confirmed) — the response carries the live pending booleans, called with exactly [id]', async () => {
    const { service, approvals } = buildService(draftProject())

    const result = await service.update(
      PROJECT_ID,
      { name: 'Renamed while still DRAFT' },
      sessionFor(ADMIN_ID, 'ADMIN'),
    )

    expect(approvals.getPendingApproverIds).toHaveBeenCalledWith('PROJECT', [PROJECT_ID])
    expect(result.seniorApprovalPending).toBe(true)
    expect(result.dropApprovalPending).toBe(true)
    // r5 4.6 S5: a rename touches a client-deriving column -> marked dirty in the update's tx.
    expect(vi.mocked(markProjectEditDirty)).toHaveBeenLastCalledWith(
      expect.anything(),
      PROJECT_ID,
      expect.objectContaining({ id: PROJECT_ID }),
      expect.objectContaining({ name: 'Renamed while still DRAFT' }),
    )
  })

  it('getPendingApproverIds is never called when the patched project is ACTIVE (same guard as findOne/findAll)', async () => {
    const { service, approvals } = buildService({ ...draftProject(), status: 'ACTIVE' as const })

    await service.update(PROJECT_ID, { name: 'Renamed' }, sessionFor(ADMIN_ID, 'ADMIN'))

    expect(approvals.getPendingApproverIds).not.toHaveBeenCalled()
  })
})
