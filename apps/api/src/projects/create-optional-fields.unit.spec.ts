/**
 * Unit tests pinning `ProjectsService.create()`'s optional-field mapping —
 * PRE-EXISTING logic (verified against `origin/main`, byte-identical) that
 * task-project-draft-status only RELOCATED inside a new `db.transaction(...)`
 * wrapper (decision D1 — the insert and the approvals proposal must commit together).
 * Never covered by a dedicated assertion before this file: the mutation gate
 * flagged 14 survivors here once the relocation made these lines "changed"
 * for the first time. Captures the REAL argument passed to `.values(...)`
 * (the existing `buildHrScopingHarness` mock in projects.service.spec.ts
 * ignores it and always returns a canned row, which is why none of these
 * mutants were ever caught) — one assertion per optional field, covering
 * BOTH "provided" and "omitted" for each `?? null` / `&&... null` /
 * ternary-spread the create payload uses.
 */
import { describe, expect, it, vi } from 'vitest'
import type { CreateProjectDto, SessionUser } from '@crm/shared'
import { HrAccessService } from '../common/hr-access.service'
import { buildProjectsService } from './__test-helpers__/build-projects-service'
import { makeProposeInTxStub } from '../approvals/__test-helpers__/approvals-stub'
import { documents } from '../database/schema'
import { markProjectClientDirty } from '../job-sourcing/dirty-producers'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
// The team-manager lookup of PR 3 is a real-DB query (manager-scope.integration.spec.ts); the
// hand-rolled db mocks here do not model it.
vi.mock('../common/manager-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-scope')>()),
  resolveTeamManagerId: vi.fn().mockResolvedValue(null),
}))
// The locked caller is the subject of lock-session-actor.spec.ts and projects.locked-actor.realdb.
vi.mock('../common/lock-session-actor')
vi.mock('../job-sourcing/dirty-producers')

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@test.spec',
  avatarUrl: null,
  avatarDocumentId: null,
  seniorSharePercent: 26,
  locale: 'uk',
}
const SENIOR_ID = 'senior-1'

const MINIMAL_DTO: CreateProjectDto = {
  name: 'Proj',
  companyName: 'Co',
  domain: 'Other',
  startDate: '2026-01-01T00:00:00.000Z',
  seniorId: SENIOR_ID,
  rate: 1000,
  currency: 'USDT',
}

const LOGO_ROW = { id: 'doc-1', category: 'LOGO', deletedAt: null, projectId: null }

function buildHarness() {
  let capturedValues: Record<string, unknown> | undefined
  const logoBindings: Record<string, unknown>[] = []
  const tx = {
    // A create locks and re-checks the senior row and the logo file.
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          for: async () => [table === documents ? LOGO_ROW : { role: 'SENIOR', archivedAt: null }],
        }),
      }),
    }),
    insert: (_table: unknown) => ({
      values: (values: Record<string, unknown>) => {
        capturedValues = values
        return { returning: async () => [{ id: 'proj-new', ...values }] }
      },
    }),
    // The one update of the transaction: the logo goes to the new project (backlog 570).
    update: vi.fn((_table: unknown) => ({
      set: (values: Record<string, unknown>) => {
        logoBindings.push(values)
        return { where: () => ({ returning: async () => [{ id: 'doc-1' }] }) }
      },
    })),
  }
  let inTransaction = false
  const db = {
    db: {
      query: {
        users: { findFirst: async () => ({ id: SENIOR_ID, role: 'SENIOR', archivedAt: null }) },
        documents: {
          findFirst: async () => LOGO_ROW,
        },
        projects: {
          findFirst: async () => ({
            id: 'proj-new',
            status: 'DRAFT',
            senior: null,
            drop: null,
            members: [],
            legend: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            startDate: new Date(),
          }),
        },
      },
      transaction: async <T>(fn: (handle: unknown) => Promise<T>): Promise<T> => {
        inTransaction = true
        const result = await fn(tx)
        inTransaction = false
        return result
      },
    },
  }
  const auditLog = { record: vi.fn(async () => undefined) }
  const usersService = {}
  const hrAccess = new HrAccessService(db as never)
  const approvals = { proposeInTx: makeProposeInTxStub() }
  const notifications = makeNotificationsStub()
  const service = buildProjectsService(db as never, {
    projectAuditLogService: auditLog as never,
    usersService: usersService as never,
    hrAccess,
    approvals: approvals as never,
    notifications,
  })
  /** The calls of the settings write, each with whether the creating transaction was still open. */
  const settingsWrites: { args: unknown[]; inTransaction: boolean }[] = []
  const { shareChange } = service as unknown as {
    shareChange: { syncFinanceSettingsOverride: (...args: unknown[]) => Promise<void> }
  }
  vi.spyOn(shareChange, 'syncFinanceSettingsOverride').mockImplementation(async (...args) => {
    settingsWrites.push({ args, inTransaction })
  })
  return {
    service,
    approvals,
    notifications,
    tx,
    settingsWrites,
    logoBindings,
    getCapturedValues: () => capturedValues,
  }
}

describe('ProjectsService.create — optional field mapping (pre-existing, relocated by decision D1)', () => {
  it('omitted optional fields all map to null, and paymentType is OMITTED (not null) from the insert', async () => {
    const { service, getCapturedValues } = buildHarness()
    await service.create(MINIMAL_DTO, ADMIN)
    const values = getCapturedValues()!
    expect(values['logoDocumentId']).toBeNull()
    expect(values['logoExternalUrl']).toBeNull()
    expect(values['techStack']).toBeNull()
    expect(values['teamSize']).toBeNull()
    expect(values['benefits']).toBeNull()
    expect(values['salaryReview']).toBeNull()
    expect(values['corpTech']).toBeNull()
    expect(values['notesGeneral']).toBeNull()
    // Omitted so the column DEFAULT ('FOP') applies — the key must be ABSENT,
    // not present-with-null (a NULL would override the DEFAULT and violate
    // the NOT NULL column).
    expect('paymentType' in values).toBe(false)
  })

  it('provided optional fields pass through verbatim, including paymentType', async () => {
    const { service, getCapturedValues, logoBindings } = buildHarness()
    await service.create(
      {
        ...MINIMAL_DTO,
        logoDocumentId: 'doc-1',
        logoExternalUrl: null,
        techStack: 'TypeScript',
        teamSize: '5',
        benefits: 'Remote',
        salaryReview: 'Annual',
        corpTech: 'Slack',
        notesGeneral: 'Notes',
        paymentType: 'USDT',
      },
      ADMIN,
    )
    const values = getCapturedValues()!
    expect(values['logoDocumentId']).toBe('doc-1')
    expect(logoBindings).toEqual([{ projectId: 'proj-new' }])
    expect(values['techStack']).toBe('TypeScript')
    expect(values['teamSize']).toBe('5')
    expect(values['benefits']).toBe('Remote')
    expect(values['salaryReview']).toBe('Annual')
    expect(values['corpTech']).toBe('Slack')
    expect(values['notesGeneral']).toBe('Notes')
    expect(values['paymentType']).toBe('USDT')
  })

  it('every new project starts DRAFT, regardless of who creates it', async () => {
    const { service, getCapturedValues } = buildHarness()
    await service.create(MINIMAL_DTO, ADMIN)
    expect(getCapturedValues()!['status']).toBe('DRAFT')
    // r5 4.6 S5 (CR-M-2): the new project is marked PROJECT_CLIENT-dirty inside the create tx.
    expect(vi.mocked(markProjectClientDirty).mock.calls.at(-1)?.[2]).toBe('project.create')
  })

  // Backlog 502: approval and notification inserts lock `users` rows, so they come before the
  // advisory lock of the dirty mark (the order `enqueueDerivedDirty` documents).
  it('marks the project dirty only after the approval and the notification inserts', async () => {
    const { service, approvals, notifications } = buildHarness()
    vi.mocked(markProjectClientDirty).mockClear()
    await service.create(MINIMAL_DTO, ADMIN)
    const [mark] = vi.mocked(markProjectClientDirty).mock.invocationCallOrder
    expect(approvals.proposeInTx.mock.invocationCallOrder[0]).toBeLessThan(mark!)
    const notified = vi.mocked(notifications.createManyInTx).mock.invocationCallOrder[0]
    expect(notified).toBeLessThan(mark!)
  })

  it('decision D1: the approval is proposed to exactly [seniorId] when there is no drop', async () => {
    const { service, approvals } = buildHarness()
    await service.create(MINIMAL_DTO, ADMIN)
    expect(approvals.proposeInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ approverUserIds: [SENIOR_ID] }),
    )
  })
})

// FS-1: a save of the finance settings between the two commits met a missing or a stale row.
describe('ProjectsService.create — the finance settings', () => {
  it.each([35, null])(
    'an explicit senior share (%s) is copied in the creating tx',
    async (share) => {
      const { service, tx, settingsWrites } = buildHarness()
      await service.create({ ...MINIMAL_DTO, seniorSharePercentOverride: share }, ADMIN)
      expect(settingsWrites).toHaveLength(1)
      expect(settingsWrites[0]!.args.slice(0, 3)).toEqual(['proj-new', share, ADMIN.id])
      expect(settingsWrites[0]!.args[3]).toBe(tx)
      expect(settingsWrites[0]!.inTransaction).toBe(true)
    },
  )

  it('no share given and no drop: no settings row', async () => {
    const { service, settingsWrites } = buildHarness()
    await service.create(MINIMAL_DTO, ADMIN)
    expect(settingsWrites).toEqual([])
  })
})
