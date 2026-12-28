/**
 * Direct coverage for ProjectInterviewSeedService (extracted verbatim from
 * ProjectsService.createFromInterview). Pins the seam: the facade delegates
 * to the injected collaborator and forwards (interview, user, tx) untouched;
 * the collaborator, used on its own, maps interview notes onto the DRAFT
 * project, proposes to the senior only, and seats only eligible teammates.
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { ProjectInterviewSeedService } from './project-interview-seed.service'
import { buildProjectsService } from './__test-helpers__/build-projects-service'
import { projectMembers, projects } from '../database/schema'
import { compileWhere } from '../finance/__test-helpers__/drizzle-where-introspection'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { makeProposeInTxStub } from '../approvals/__test-helpers__/approvals-stub'
import { markProjectClientDirty } from '../job-sourcing/dirty-producers'
import { resolveTeamManagerId } from '../common/manager-scope'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
// The team-manager lookup of PR 3 is a real-DB query (manager-scope.integration.spec.ts); the
// hand-rolled db mocks here do not model it.
vi.mock('../common/manager-scope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/manager-scope')>()),
  resolveTeamManagerId: vi.fn().mockResolvedValue(null),
}))
vi.mock('../job-sourcing/dirty-producers')

const ACTOR = { id: 'actor-1', role: 'ADMIN' } as unknown as SessionUser
const SENIOR_ID = 'senior-1'

type Interview = Parameters<ProjectInterviewSeedService['createFromInterview']>[0]
const interview = {
  seniorId: SENIOR_ID,
  companyName: 'Seed Co',
  notesDomain: null,
  senior: null,
} as unknown as Interview

type Teammate = {
  user: { id: string; role: string; archivedAt: Date | null } | null
}

function makeSeed(
  opts: { returned?: unknown[]; memberships?: unknown[]; teammates?: Teammate[] } = {},
) {
  const inserted: Record<string, unknown>[] = []
  const seated: Record<string, unknown>[] = []
  const findManyArgs: Record<string, unknown>[] = []
  const findMany = vi.fn(async (args: Record<string, unknown>) => {
    findManyArgs.push(args)
    return findManyArgs.length === 1 ? (opts.memberships ?? []) : (opts.teammates ?? [])
  })
  const bound: Record<string, unknown>[] = []
  const db = {
    db: {
      query: { teamMembers: { findMany } },
      select: () => ({
        from: () => ({
          where: () => ({
            for: async () => [
              { category: 'LOGO', deletedAt: null, projectId: null, uploadedBy: ACTOR.id },
            ],
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          bound.push(vals)
          return { where: () => ({ returning: () => Promise.resolve([{ id: 'doc-1' }]) }) }
        },
      }),
      insert: vi.fn((table: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          if (table === projects) inserted.push(vals)
          if (table === projectMembers) seated.push(vals)
          return Object.assign(Promise.resolve(undefined), {
            returning: () =>
              Promise.resolve(opts.returned ?? [{ id: 'p-1', companyName: 'Seed Co' }]),
          })
        },
      })),
    },
  }
  const proposeInTx = makeProposeInTxStub()
  const seed = new ProjectInterviewSeedService(
    db as never,
    { proposeInTx } as never,
    makeNotificationsStub(),
  )
  return { seed, inserted, seated, bound, proposeInTx, findManyArgs }
}

describe('ProjectInterviewSeedService', () => {
  it('defaults the domain to "Other", mints DRAFT, proposes to the senior only', async () => {
    const { seed, inserted, proposeInTx } = makeSeed()

    const result = await seed.createFromInterview(interview, ACTOR)

    expect(result?.id).toBe('p-1')
    // r5 4.6 S5 (CR-H-1): the new project's client is marked dirty on the insert's connection.
    const [conn, ...rest] = vi.mocked(markProjectClientDirty).mock.calls.at(-1)!
    expect(rest).toEqual(['p-1', 'project.create'])
    expect(vi.mocked(proposeInTx).mock.calls.at(-1)![0]).toBe(conn)
    expect(inserted[0]).toMatchObject({
      domain: 'Other',
      status: 'DRAFT',
      rate: 0,
      currency: 'USDT',
      techStack: null,
      teamSize: null,
      benefits: null,
      salaryReview: null,
      corpTech: null,
      notesGeneral: null,
    })
    expect(proposeInTx).toHaveBeenCalledWith(expect.anything(), {
      subjectType: 'PROJECT',
      subjectId: 'p-1',
      approverUserIds: [SENIOR_ID],
      proposedByUserId: 'actor-1',
    })
  })

  it('PR 3 (AC 6): the project gets the manager of the interview senior team', async () => {
    vi.mocked(resolveTeamManagerId).mockResolvedValueOnce('mgr-1')
    const { seed, inserted } = makeSeed()
    await seed.createFromInterview(interview, ACTOR)
    expect(vi.mocked(resolveTeamManagerId).mock.calls.at(-1)![1]).toEqual([SENIOR_ID])
    expect(inserted[0]).toMatchObject({ managerId: 'mgr-1' })
  })

  it('PR 3b-1: a MANAGER hire is his project; the team-manager lookup is skipped', async () => {
    vi.mocked(resolveTeamManagerId).mockClear()
    const { seed, inserted } = makeSeed()
    const manager = { id: 'mgr-self', role: 'MANAGER' } as unknown as SessionUser
    await seed.createFromInterview(interview, manager)
    expect(inserted[0]).toMatchObject({ managerId: 'mgr-self' })
    expect(resolveTeamManagerId).not.toHaveBeenCalled()
  })

  it('copies every interview note onto the project', async () => {
    const { seed, inserted } = makeSeed()
    const full = {
      ...interview,
      notesDomain: 'ai',
      notesTechStack: 'ts',
      notesTeamSize: '5',
      notesBenefits: 'b',
      notesSalaryReview: 'sr',
      notesCorpTech: 'ct',
      notesGeneral: 'g',
    } as unknown as Interview

    await seed.createFromInterview(full, ACTOR)

    expect(inserted[0]).toMatchObject({
      name: 'Seed Co',
      companyName: 'Seed Co',
      domain: 'ai',
      techStack: 'ts',
      teamSize: '5',
      benefits: 'b',
      salaryReview: 'sr',
      corpTech: 'ct',
      notesGeneral: 'g',
    })
  })

  it('QA-M-40: the hire dialog values replace the interview seed in the one insert', async () => {
    const { seed, inserted } = makeSeed()
    const project = {
      name: 'Dialog name',
      companyName: 'Dialog client',
      domain: 'AI / ML',
      logoDocumentId: null,
      logoExternalUrl: 'https://logo.example/x.png',
      rate: 1500,
      currency: 'USD',
      startDate: '2026-12-01T00:00:00.000Z',
    } as const

    await seed.createFromInterview(interview, ACTOR, undefined, project)

    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toMatchObject({
      name: 'Dialog name',
      companyName: 'Dialog client',
      domain: 'AI / ML',
      logoDocumentId: null,
      logoExternalUrl: 'https://logo.example/x.png',
      rate: 1500,
      currency: 'USD',
      startDate: new Date('2026-12-01T00:00:00.000Z'),
      status: 'DRAFT',
    })
  })

  it('backlog 570: the logo of the hire dialog goes to the new project', async () => {
    const { seed, bound } = makeSeed()
    await seed.createFromInterview(interview, ACTOR, undefined, {
      name: 'Dialog name',
      companyName: 'Dialog client',
      domain: 'AI / ML',
      logoDocumentId: 'doc-1',
      logoExternalUrl: null,
      rate: 1500,
      currency: 'USD',
      startDate: '2026-12-01T00:00:00.000Z',
    })
    expect(bound).toEqual([{ projectId: 'p-1' }])
  })

  it('without dialog values the project starts today from the interview', async () => {
    const { seed, inserted } = makeSeed()
    const before = Date.now()
    await seed.createFromInterview(interview, ACTOR)
    const start = (inserted[0] as { startDate: Date }).startDate.getTime()
    expect(start).toBeGreaterThanOrEqual(before)
    expect(inserted[0]).toMatchObject({ logoDocumentId: null, logoExternalUrl: null })
  })

  it('returns early without proposing when the insert yields no row', async () => {
    const { seed, proposeInTx, findManyArgs } = makeSeed({ returned: [] })
    vi.mocked(markProjectClientDirty).mockClear()

    const result = await seed.createFromInterview(interview, ACTOR)

    expect(result).toBeUndefined()
    expect(proposeInTx).not.toHaveBeenCalled()
    expect(markProjectClientDirty).not.toHaveBeenCalled()
    expect(findManyArgs).toHaveLength(0)
  })

  it('seats only active HR teammates, once each, of the senior team ids', async () => {
    const { seed, seated, findManyArgs } = makeSeed({
      memberships: [{ teamId: 'team-1' }, { teamId: 'team-2' }],
      teammates: [
        { user: null },
        { user: { id: 'u-archived', role: 'HR', archivedAt: new Date() } },
        { user: { id: 'u-junior', role: 'JUNIOR', archivedAt: null } },
        // manager-role plan PR 2: an active MANAGER teammate is not seated (HR only)
        { user: { id: 'u-manager', role: 'MANAGER', archivedAt: null } },
        { user: { id: 'u-hr', role: 'HR', archivedAt: null } },
        { user: { id: 'u-hr', role: 'HR', archivedAt: null } },
      ],
    })

    await seed.createFromInterview(interview, ACTOR)

    expect(seated).toEqual([{ projectId: 'p-1', userId: 'u-hr' }])
    const teammatesWhere = compileWhere((findManyArgs[1] as { where?: unknown }).where)
    expect(teammatesWhere.params).toEqual(expect.arrayContaining(['team-1', 'team-2']))
  })

  it('facade delegates to the injected collaborator with all four arguments', async () => {
    const createFromInterview = vi.fn(async () => ({ id: 'x' }))
    const facade = buildProjectsService({} as never, {
      approvals: {} as never,
      notifications: {} as never,
      interviewSeed: { createFromInterview } as never,
    })
    const tx = {} as never
    const project = { name: 'P' } as never

    await facade.createFromInterview(interview, ACTOR, tx, project)

    expect(createFromInterview).toHaveBeenCalledWith(interview, ACTOR, tx, project)
  })
})
