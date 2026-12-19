/**
 * `joinJuniorProject`, unit doubles (the mutation gate runs unit specs only; the races are proven in
 * `create-junior-project-race.realdb.integration.spec.ts`).
 */
import { getTableName, type SQL } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getHrScope } from '../common/hr-access.service'
import { code, compile } from '../test/create-user-harness'
import { joinJuniorProject } from './junior-project.util'

vi.mock('../common/hr-access.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../common/hr-access.service')>()),
  getHrScope: vi.fn(),
}))

const hrScope = vi.mocked(getHrScope)
const PROJECT = { seniorId: 'senior-1', dropId: 'drop-1', managerId: 'mgr-1', archivedAt: null }
const ARCHIVED = { ...PROJECT, archivedAt: new Date('2026-12-01') }
const ADMIN = { id: 'admin-1', role: 'ADMIN' }
const HR = { id: 'hr-1', role: 'HR' }
const MANAGER = { id: 'mgr-1', role: 'MANAGER' }

/** Records every step; the locked row holds only the columns the query asked for. */
function makeTx(project: Record<string, unknown> | undefined, memberRoles: string[] = []) {
  const steps: unknown[][] = []
  const tx = {
    select: (columns: Record<string, unknown>) => ({
      from: (table: never) => ({
        where: (cond: SQL) => ({
          for: async (strength: string) => {
            steps.push(['lock', getTableName(table), strength, compile(cond)])
            if (!project) return []
            return [Object.fromEntries(Object.keys(columns).map((k) => [k, project[k]]))]
          },
        }),
      }),
    }),
    query: {
      projectMembers: {
        findMany: async ({ where, with: relations }: { where: SQL; with: unknown }) => {
          steps.push(['members', compile(where), relations])
          return memberRoles.map((role) => ({ leftAt: null, user: { role } }))
        },
      },
    },
    insert: (table: never) => ({
      values: async (values: unknown) => void steps.push(['insert', getTableName(table), values]),
    }),
  }
  return { tx: tx as never, steps }
}

const JOINED = ['insert', 'project_members', { projectId: 'p-1', userId: 'junior-1' }]

describe('joinJuniorProject', () => {
  beforeEach(() => {
    hrScope.mockReset()
  })

  it('locks the project, reads its active members under the lock, then inserts the row', async () => {
    const h = makeTx(PROJECT, ['HR'])
    await joinJuniorProject(h.tx, 'junior-1', 'p-1', ADMIN)
    expect(h.steps).toEqual([
      ['lock', 'projects', 'no key update', { sql: '"projects"."id" = $1', params: ['p-1'] }],
      [
        'members',
        {
          sql: '("project_members"."project_id" = $1 and "project_members"."left_at" is null)',
          params: ['p-1'],
        },
        { user: { columns: { role: true } } },
      ],
      JOINED,
    ])
    expect(hrScope).not.toHaveBeenCalled()
  })

  it.each([
    ['a missing project', undefined, [], ADMIN, 'PROJECT_NOT_FOUND', 404],
    ['a second active junior', PROJECT, ['HR', 'JUNIOR'], ADMIN, 'PROJECT_HAS_ACTIVE_JUNIOR', 400],
    [
      "another manager's project",
      { ...PROJECT, managerId: 'mgr-2' },
      [],
      MANAGER,
      'MANAGER_PROJECT_OUT_OF_SCOPE',
      403,
    ],
    ['an archived project of his', ARCHIVED, [], MANAGER, 'PROJECT_ALREADY_ARCHIVED', 400],
  ])('%s: refused, no row', async (_label, project, members, actor, errorCode, status) => {
    const h = makeTx(project, members)
    await expect(joinJuniorProject(h.tx, 'junior-1', 'p-1', actor)).rejects.toMatchObject(
      code(errorCode, status),
    )
    expect(h.steps).not.toContainEqual(JOINED)
  })

  it.each([
    ['ADMIN, an archived project', ADMIN, ARCHIVED],
    ["ADMIN, another manager's project", ADMIN, { ...PROJECT, managerId: 'mgr-2' }],
    ['MANAGER, his own project', MANAGER, PROJECT],
  ])('%s: joins', async (_label, actor, project) => {
    const h = makeTx(project)
    await joinJuniorProject(h.tx, 'junior-1', 'p-1', actor)
    expect(h.steps).toContainEqual(JOINED)
  })

  it.each([
    ['his senior', { seniorIds: ['senior-1'], dropIds: [] }],
    ['his drop', { seniorIds: [], dropIds: ['drop-1'] }],
  ])(
    'HR: a project of %s is joined, the scope is read in the transaction',
    async (_label, scope) => {
      hrScope.mockResolvedValue(scope)
      const h = makeTx(ARCHIVED)
      await joinJuniorProject(h.tx, 'junior-1', 'p-1', HR)
      expect(hrScope.mock.calls).toEqual([[{ db: h.tx }, 'hr-1']])
      expect(h.steps).toContainEqual(JOINED)
    },
  )

  it('HR: a project outside his teams is refused', async () => {
    hrScope.mockResolvedValue({ seniorIds: ['senior-2'], dropIds: ['drop-2'] })
    const h = makeTx(PROJECT)
    await expect(joinJuniorProject(h.tx, 'junior-1', 'p-1', HR)).rejects.toMatchObject(
      code('PROJECT_NOT_IN_YOUR_TEAMS', 403),
    )
    expect(h.steps).not.toContainEqual(JOINED)
  })
})
