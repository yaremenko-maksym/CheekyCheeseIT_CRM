/**
 * Tests for the DROP-team primitives introduced in Phase 1 of the drop role:
 *  - TeamsService.createDropTeam — assertions on role validation and team_members.
 *  - TeamsService.archiveDropTeam — cascade: drop-projects archived, senior
 *    detached but not archived, HR/Acc detached.
 *  - TeamsService.rotateSenior — replaces current senior, rejects when new
 *    senior is in another active team, rejects on senior-team.
 *  - TeamsService.addSeniorToDropTeam — empty-slot enforcement.
 *
 * The fake DB models the same chainable surface UsersService.archive
 * already exercises elsewhere (see users.archive.spec.ts) but slimmer: we
 * only need to verify routing and validation messages.
 */
import { ForbiddenException, type HttpException } from '@nestjs/common'
import { getTableName, type SQL, type Table } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import type { Role, SessionUser } from '@crm/shared'
import { TeamsService } from './teams.service'
import { makeNotificationsStub } from '../notifications/__test-helpers__/notifications-stub'
import { makeJoinLock } from '../test/__test-helpers__/join-lock'
import { PgDialect } from 'drizzle-orm/pg-core'
import { markSeniorDirty } from '../job-sourcing/dirty-producers'
import { lockTiesOf } from '../users/archive-scope-lock.util'
// r5 4.6 S5: the roster dirty producers are proven in job-sourcing; here they are inert.
vi.mock('../job-sourcing/dirty-producers')
// The rows it locks are proven in users/archive-scope-lock.util.spec.
vi.mock('../users/archive-scope-lock.util', async (original) => ({
  ...(await original<typeof import('../users/archive-scope-lock.util')>()),
  lockTiesOf: vi.fn(),
}))

const adminUser: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@cc.com',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

interface FakeUser {
  id: string
  role: string
  displayName?: string
}

interface FakeTeamMember {
  id: string
  teamId: string
  userId: string
  leftAt: Date | null
}

interface FakeTeam {
  id: string
  name: string
  type: 'SENIOR' | 'DROP'
  archivedAt: Date | null
}

interface FakeProject {
  id: string
  seniorId: string
  dropId: string | null
  archivedAt: Date | null
}

function makeDb(store: {
  users: FakeUser[]
  teams: FakeTeam[]
  teamMembers: FakeTeamMember[]
  projects: FakeProject[]
}) {
  // Track latest "filter intent" set by callers — chainable helper interprets it.
  let lastTable = ''
  const filters: {
    userIds?: string[]
    teamIds?: string[]
    roles?: string[]
    activeOnly?: boolean
    dropIds?: string[]
  } = {}

  function chainSelect() {
    const obj: Record<string, unknown> = {
      from: (t: { _: { name: string } }) => {
        lastTable = t._?.name ?? ''
        return obj
      },
      innerJoin: () => obj,
      where: () => obj,
      limit: () => obj,
      then: (fn: (rows: unknown[]) => unknown) => {
        let rows: unknown[] = []
        if (lastTable === 'users') rows = store.users
        else if (lastTable === 'teams') rows = store.teams
        else if (lastTable === 'team_members') rows = store.teamMembers
        else if (lastTable === 'projects') rows = store.projects
        // Filtering is done by the test via fixture seeding; for archive flows
        // the service already iterates and writes back, so returning all rows
        // suffices for the routing assertions we care about.
        return Promise.resolve(fn(rows))
      },
    }
    return obj
  }

  const db = {
    select: vi.fn().mockImplementation(() => chainSelect()),
    insert: vi.fn().mockImplementation((t: { _: { name: string } }) => ({
      values: vi
        .fn()
        .mockImplementation((vals: Record<string, unknown> | Record<string, unknown>[]) => {
          const tableName = t._?.name ?? ''
          const items = Array.isArray(vals) ? vals : [vals]
          if (tableName === 'teams') {
            for (const v of items) {
              const t: FakeTeam = {
                id: (v.id as string) ?? `team-${store.teams.length + 1}`,
                name: v.name as string,
                type: (v.type as 'SENIOR' | 'DROP') ?? 'SENIOR',
                archivedAt: null,
              }
              store.teams.push(t)
            }
          } else if (tableName === 'team_members') {
            for (const v of items) {
              store.teamMembers.push({
                id: (v.id as string) ?? `tm-${store.teamMembers.length + 1}`,
                teamId: v.teamId as string,
                userId: v.userId as string,
                leftAt: null,
              })
            }
          }
          return {
            returning: vi
              .fn()
              .mockResolvedValue(
                tableName === 'teams' ? [store.teams[store.teams.length - 1]] : items,
              ),
          }
        }),
    })),
    update: vi.fn().mockImplementation((t: { _: { name: string } }) => {
      const tableName = t._?.name ?? ''
      return {
        set: vi.fn().mockImplementation((vals: Record<string, unknown>) => ({
          where: vi.fn().mockImplementation(async () => {
            // Lightweight: when the service updates a single team or member,
            // best-effort match by recent IDs from store state.
            if (tableName === 'teams') {
              for (const team of store.teams) {
                if (vals.archivedAt !== undefined) team.archivedAt = vals.archivedAt as Date
              }
            } else if (tableName === 'team_members') {
              if (vals.leftAt !== undefined) {
                for (const tm of store.teamMembers) {
                  if (tm.leftAt === null) tm.leftAt = vals.leftAt as Date
                }
              }
            } else if (tableName === 'projects') {
              if (vals.archivedAt !== undefined) {
                for (const p of store.projects) {
                  if (p.archivedAt === null) p.archivedAt = vals.archivedAt as Date
                }
              }
            }
            return { returning: vi.fn().mockResolvedValue([]) }
          }),
          returning: vi.fn().mockResolvedValue([store.teams[0]]),
        })),
      }
    }),
    query: {
      teams: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue(store.teams) },
      teamMembers: { findFirst: vi.fn(), findMany: vi.fn() },
      users: { findFirst: vi.fn() },
      projects: { findMany: vi.fn().mockResolvedValue(store.projects) },
    },
    transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => unknown) => fn(db)),
    _filters: filters,
  }
  return db
}

function service(store: Parameters<typeof makeDb>[0]) {
  const db = makeDb(store)
  // UsersService is needed for forwardRef wiring in tests; we don't exercise
  // any senior-team archive flow that calls back into it.
  const usersService = {
    archive: vi.fn(),
    unarchivePairTx: vi.fn(),
    getArchiveImpact: vi.fn(),
  } as never
  const svc = new TeamsService(
    { db } as never,
    usersService,
    { record: vi.fn() } as never,
    makeNotificationsStub(),
  )
  return { svc, db, store }
}

// ---------------------------------------------------------------------------
// createDropTeam
// ---------------------------------------------------------------------------

describe('TeamsService.createDropTeam', () => {
  it('rejects empty hrIds with 400', async () => {
    const { svc } = service({
      users: [{ id: 'drop-1', role: 'DROP' }],
      teams: [],
      teamMembers: [],
      projects: [],
    })
    await expect(svc.createDropTeam('drop-1', [])).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'HR_REQUIRED_MINIMUM_ONE', statusCode: 400 }),
    })
  })

  it('rejects when dropId user is not DROP', async () => {
    const { svc } = service({
      users: [
        { id: 'sn-1', role: 'SENIOR' },
        { id: 'hr-1', role: 'HR' },
      ],
      teams: [],
      teamMembers: [],
      projects: [],
    })
    await expect(svc.createDropTeam('sn-1', ['hr-1'])).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'USER_NOT_FOUND', statusCode: 400 }),
    })
  })

  it('rejects DROP_NOT_FOUND when the drop-user row vanishes between the role check and the name lookup', async () => {
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    const drop = { id: 'drop-1', role: 'DROP', displayName: 'Drop One' }
    const hr = { id: 'hr-1', role: 'HR' }
    // assertUserRole(drop) → [drop], assertUserRole(hr) → [hr], then the
    // dedicated dropUser-for-name-fetch → [] (race: row gone).
    const sequence: unknown[][] = [[drop], [hr], []]
    let call = 0
    db.select = vi.fn().mockImplementation(() => ({
      from: () => ({
        where: () => ({
          then: (fn: (rows: unknown[]) => unknown) => Promise.resolve(fn(sequence[call++] ?? [])),
        }),
      }),
    }))
    await expect(svc.createDropTeam('drop-1', ['hr-1'])).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'DROP_NOT_FOUND', statusCode: 400 }),
    })
  })

  // Bug-fix: accountant is OPTIONAL. A drop-team must be creatable with a null
  // accountant — no accountant role-assertion, and no accountant team member.
  it('creates a drop-team WITHOUT an accountant (accountantId=null)', async () => {
    const { svc, db } = service({
      users: [],
      teams: [],
      teamMembers: [],
      projects: [],
    })
    // The fake DB can't resolve select() by id, so feed the exact rows the
    // service looks up, in call order: assertUserRole(drop), assertUserRole(hr),
    // then the dropUser fetch. Note there is NO accountant lookup — if the fix
    // regressed and the accountant assertion fired, it would consume a 4th
    // select that returns [] and throw «не найден», failing this test.
    const drop = { id: 'drop-1', role: 'DROP', displayName: 'Drop One' }
    const hr = { id: 'hr-1', role: 'HR' }
    const sequence: unknown[][] = [[drop], [hr], [drop]]
    let call = 0
    const joinLock = makeJoinLock()
    joinLock.roles['drop-1'] = 'DROP'
    db.select = vi.fn().mockImplementation(() => ({
      from: () => ({
        where: (cond: SQL) => ({
          ...joinLock.where(cond),
          then: (fn: (rows: unknown[]) => unknown) => Promise.resolve(fn(sequence[call++] ?? [])),
        }),
      }),
    }))
    // Capture team-member inserts by payload shape (member rows carry `userId`),
    // independent of drizzle table-name resolution.
    const insertedMembers: string[] = []
    const teamRows: Record<string, unknown>[] = []
    db.insert = vi.fn().mockImplementation(() => ({
      // Member rows arrive as one multi-row insert (`addTeamMembers`, backlog 408).
      values: vi.fn().mockImplementation((vals: Record<string, unknown> | { userId: string }[]) => {
        if (Array.isArray(vals)) insertedMembers.push(...vals.map((v) => v.userId))
        else teamRows.push(vals)
        return {
          returning: vi
            .fn()
            .mockResolvedValue([{ id: 'team-1', name: 'Команда Drop One', type: 'DROP' }]),
        }
      }),
    }))

    const team = await svc.createDropTeam('drop-1', ['hr-1'])

    expect(team).toBeDefined()
    // Members = drop + hr only; the accountant is absent.
    expect(insertedMembers.sort()).toEqual(['drop-1', 'hr-1'])
    // An ADMIN's drop team has no manager; a MANAGER's is his (manager-role plan PR 3).
    expect(teamRows).toEqual([expect.objectContaining({ type: 'DROP', managerId: null })])
    call = 0
    teamRows.length = 0
    await svc.createDropTeam('drop-1', ['hr-1'], undefined, 'mgr-1')
    expect(teamRows).toEqual([expect.objectContaining({ type: 'DROP', managerId: 'mgr-1' })])

    // #1690 (SR-L-1): the drop and the HRs are locked first; one archived there → nothing written.
    expect(joinLock.locks.slice(-2)).toEqual([
      ['share', 'drop-1'],
      ['share', 'hr-1'],
    ])
    call = 0
    teamRows.length = 0
    joinLock.archivedAt = new Date()
    await expect(svc.createDropTeam('drop-1', ['hr-1'])).rejects.toMatchObject({
      response: { code: 'ARCHIVED_USER_CANNOT_JOIN_TEAM', statusCode: 400 },
    })
    expect(teamRows).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// archiveDropTeam
// ---------------------------------------------------------------------------

describe('TeamsService.archiveDropTeam', () => {
  it('rejects non-DROP team with 400', async () => {
    const { svc, db } = service({
      users: [],
      teams: [{ id: 'team-1', name: 'X', type: 'SENIOR', archivedAt: null }],
      teamMembers: [],
      projects: [],
    })
    // Force select().from(teams).where().for('update').then(rows=>rows[0]) to
    // return our SENIOR team. security-review PR #584 round 2 (MED-4):
    // archiveDropTeam's row-read now locks with `.for('update')` before the
    // type check below runs — the mock chain needs the extra link.
    db.select = vi.fn().mockImplementation(() => ({
      from: (table: Table) => ({
        where: () => ({
          orderBy() {
            return this
          },
          for: () => ({
            then: (fn: (rows: unknown[]) => unknown) =>
              Promise.resolve(
                fn(
                  getTableName(table) !== 'teams'
                    ? []
                    : [
                        {
                          id: 'team-1',
                          name: 'X',
                          type: 'SENIOR',
                          archivedAt: null,
                        },
                      ],
                ),
              ),
          }),
        }),
      }),
    }))
    await expect(svc.archiveDropTeam('team-1', db as never)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_DROP_TEAMS_ONLY', statusCode: 400 }),
    })
  })

  it('rejects a non-existent team with TEAM_NOT_FOUND', async () => {
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.select = vi.fn().mockImplementation(() => ({
      from: () => ({
        where: () => ({
          orderBy() {
            return this
          },
          for: () => ({
            then: (fn: (rows: unknown[]) => unknown) => Promise.resolve(fn([])),
          }),
        }),
      }),
    }))
    await expect(svc.archiveDropTeam('ghost-team', db as never)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('rejects an already-archived DROP team with TEAM_ALREADY_ARCHIVED', async () => {
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.select = vi.fn().mockImplementation(() => ({
      from: (table: Table) => ({
        where: () => ({
          orderBy() {
            return this
          },
          for: () => ({
            then: (fn: (rows: unknown[]) => unknown) =>
              Promise.resolve(
                fn(
                  getTableName(table) !== 'teams'
                    ? []
                    : [
                        {
                          id: 'team-1',
                          name: 'X',
                          type: 'DROP',
                          archivedAt: new Date(),
                        },
                      ],
                ),
              ),
          }),
        }),
      }),
    }))
    await expect(svc.archiveDropTeam('team-1', db as never)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_ALREADY_ARCHIVED', statusCode: 400 }),
    })
  })
})

// ---------------------------------------------------------------------------
// addSeniorToDropTeam
// ---------------------------------------------------------------------------

describe('TeamsService.addSeniorToDropTeam', () => {
  it('rejects when team is not type=DROP', async () => {
    const { svc, db } = service({
      users: [{ id: 'sn-1', role: 'SENIOR' }],
      teams: [{ id: 'team-1', name: 'X', type: 'SENIOR', archivedAt: null }],
      teamMembers: [],
      projects: [],
    })
    db.select = vi.fn().mockImplementation(() => ({
      from: () => ({
        where: () => ({
          then: (fn: (rows: unknown[]) => unknown) =>
            Promise.resolve(
              fn([
                {
                  id: 'team-1',
                  name: 'X',
                  type: 'SENIOR',
                  archivedAt: null,
                },
              ]),
            ),
        }),
      }),
    }))
    await expect(svc.addSeniorToDropTeam('team-1', 'sn-1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_DROP_TEAMS_ONLY', statusCode: 400 }),
    })
  })

  it('rejects when team is archived', async () => {
    const { svc, db } = service({
      users: [{ id: 'sn-1', role: 'SENIOR' }],
      teams: [],
      teamMembers: [],
      projects: [],
    })
    db.select = vi.fn().mockImplementation(() => ({
      from: () => ({
        where: () => ({
          then: (fn: (rows: unknown[]) => unknown) =>
            Promise.resolve(
              fn([
                {
                  id: 'team-1',
                  name: 'X',
                  type: 'DROP',
                  archivedAt: new Date(),
                },
              ]),
            ),
        }),
      }),
    }))
    await expect(svc.addSeniorToDropTeam('team-1', 'sn-1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_ALREADY_ARCHIVED', statusCode: 400 }),
    })
  })

  it('rejects TEAM_NOT_FOUND when the team row does not exist', async () => {
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.select = vi.fn().mockImplementation(() => ({
      from: () => ({
        where: () => ({
          then: (fn: (rows: unknown[]) => unknown) => Promise.resolve(fn([])),
        }),
      }),
    }))
    await expect(svc.addSeniorToDropTeam('ghost-team', 'sn-1')).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'TEAM_NOT_FOUND', statusCode: 404 }),
    })
  })

  it('succeeds for a non-archived DROP team with no existing senior (kills the archivedAt-always-throws mutant)', async () => {
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    // Call order: team lookup, assertUserRole(senior), existingSenior (via
    // innerJoin), otherMembership. Each empty/non-archived so every guard
    // in the method passes through to the final insert.
    const selectResults: unknown[][] = [
      [{ id: 'team-1', name: 'X', type: 'DROP', archivedAt: null }],
      [{ id: 'sn-1', role: 'SENIOR' }],
      [],
      [],
    ]
    let call = 0
    const joinLock = makeJoinLock()
    db.select = vi.fn().mockImplementation(() => ({
      from: () => ({
        where: (cond: SQL) => ({
          ...joinLock.where(cond),
          then: (fn: (rows: unknown[]) => unknown) =>
            Promise.resolve(fn(selectResults[call++] ?? [])),
        }),
        innerJoin: () => ({
          where: () => ({
            then: (fn: (rows: unknown[]) => unknown) =>
              Promise.resolve(fn(selectResults[call++] ?? [])),
          }),
        }),
      }),
    }))
    const inserted: unknown[] = []
    db.insert = vi.fn().mockImplementation(() => ({
      values: vi.fn().mockImplementation((rows: unknown) => {
        inserted.push(rows)
        return Promise.resolve()
      }),
    }))
    await expect(svc.addSeniorToDropTeam('team-1', 'sn-1')).resolves.toBeUndefined()
    // The one member write: the senior joins this team (backlog 408 helper, one multi-row insert).
    expect(inserted).toEqual([[{ teamId: 'team-1', userId: 'sn-1' }]])
    // r5 4.6 S5 (CR-M-2): the attached senior is marked dirty (this mock's transaction hands the
    // same object through, so the handle itself is proven by the real-DB services spec).
    expect(vi.mocked(markSeniorDirty)).toHaveBeenLastCalledWith(db, 'sn-1', 'senior.team')

    // #1690 (SR-L-1): the senior's row is locked before the write; archived there → no second write.
    expect(joinLock.locks).toEqual([['no key update', 'sn-1']])
    call = 0
    joinLock.archivedAt = new Date()
    await expect(svc.addSeniorToDropTeam('team-1', 'sn-1')).rejects.toMatchObject({
      response: { code: 'ARCHIVED_USER_CANNOT_JOIN_TEAM', statusCode: 400 },
    })
    expect(inserted).toHaveLength(1)

    // SR-H-1: the same for the team row, live on the first read and archived under its lock.
    expect(joinLock.teamLocks).toEqual([['no key update', 'team-1']])
    call = 0
    joinLock.archivedAt = null
    joinLock.teamArchivedAt = new Date()
    await expect(svc.addSeniorToDropTeam('team-1', 'sn-1')).rejects.toMatchObject({
      response: { code: 'TEAM_ALREADY_ARCHIVED', statusCode: 400 },
    })
    expect(inserted).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// rotateSenior
// ---------------------------------------------------------------------------

describe('TeamsService.rotateSenior', () => {
  const liveDrop = { type: 'DROP', archivedAt: null, managerId: 'mgr-1' }
  const manager: SessionUser = { ...adminUser, id: 'mgr-1', role: 'MANAGER' }
  const hr: SessionUser = { ...adminUser, id: 'hr-1', role: 'HR' }
  type Select = { cols: string[]; table: string; lock?: string }
  /** The first read: the team, unlocked, for the team and RBAC checks (SR-M-3, PR #1620). */
  const TEAM_READ = { cols: ['type', 'archivedAt', 'managerId'], table: 'teams' }
  /** The unlocked active-SENIOR read, the last one before any lock (SR-M-3, PR #1620). */
  const PRE_READ = { cols: ['role', 'archivedAt'], table: 'users' }
  /** The unlocked one-active-team read right after it, still before any lock (SR-L-4, PR #1620). */
  const MEMBER_READ = { cols: [], table: 'team_members' }
  /** The only locks, in the PR #1559 order (SR-L-1, PR #1620): the session user, the senior, the team. */
  const LOCKS = [
    { cols: ['role', 'archivedAt'], table: 'users', lock: 'share' },
    { cols: ['role', 'archivedAt'], table: 'users', lock: 'update' },
    { ...TEAM_READ, lock: 'no key update' },
  ]
  const locks = (selects: Select[]) => selects.filter((s) => s.lock !== undefined)
  const WRONG_ROLE = { code: 'TEAM_USER_NOT_FOUND_OR_WRONG_ROLE', statusCode: 400 }
  /** Past every RBAC gate: `rest.team_members` makes the locked one-active-team check refuse. */
  const PAST_RBAC = { code: 'TEAM_SENIOR_ALREADY_ON_ANOTHER_TEAM', statusCode: 400 }
  /** The tie is to `mgr-1`, so the MANAGER's `isExclusivelyMine` still passes on it. */
  const ON_A_TEAM = { team_members: [{ id: 'tm-1', managerId: 'mgr-1' }] }
  const ACTIVE_SENIOR = [{ role: 'SENIOR', archivedAt: null }]
  const NOT_A_SENIOR = [{ role: 'HR', archivedAt: null }]

  /**
   * Records every select (columns, table, lock mode). Answers: a `.for(...)` read of `teams` gets
   * `lockedTeam`; a plain read of `teams` gets `unlockedTeam` (default: `lockedTeam`); a `.for(...)`
   * read of `users` gets the role `lockedActorRole` (default: the session one) for the session user
   * and `lockedSenior` (default: the unlocked answer) for the senior; `limit` (the
   * `isExclusivelyMine` user read) gets the next of `limitReads`, then `limitRows`; a `team_members`
   * read after the unlocked senior read and before any lock gets `preLockMembers` (default `[]`);
   * any other read gets `rest[table]`, where `rest.users` defaults to one active SENIOR and every
   * other table to `[]`.
   */
  function harness(
    lockedTeam: Record<string, unknown> | undefined,
    opts: {
      unlockedTeam?: Record<string, unknown>
      limitRows?: unknown[]
      /** Answers to successive `isExclusivelyMine` user reads, before `limitRows` takes over. */
      limitReads?: unknown[][]
      /** The answer to the unlocked one-active-team read (SR-L-4). */
      preLockMembers?: unknown[]
      rest?: Record<string, unknown[]>
      lockedSenior?: unknown[]
      lockedActorRole?: Role
    } = {},
  ) {
    const limitReads = [...(opts.limitReads ?? [])]
    const rest: Record<string, unknown[]> = { users: ACTIVE_SENIOR, ...opts.rest }
    const unlockedTeam = 'unlockedTeam' in opts ? opts.unlockedTeam : lockedTeam
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    const selects: Select[] = []
    const preLock = (): boolean =>
      selects.some(
        (x) => x.table === 'users' && !x.lock && x.cols.join() === PRE_READ.cols.join(),
      ) && !selects.some((x) => x.lock !== undefined)
    db.select = vi.fn().mockImplementation((cols?: Record<string, unknown>) => {
      const s: Select = { cols: Object.keys(cols ?? {}), table: '' }
      selects.push(s)
      let where: SQL | undefined
      const chain = {
        from: (t: Table) => {
          s.table = getTableName(t)
          return chain
        },
        innerJoin: () => chain,
        where: (cond?: SQL) => {
          where = cond
          return chain
        },
        limit: () => Promise.resolve(limitReads.shift() ?? opts.limitRows ?? []),
        for: (mode: string) => {
          s.lock = mode
          if (s.table === 'users') {
            const id = new PgDialect().sqlToQuery(where!).params[0]
            const actor = [adminUser, manager].find((u) => u.id === id)
            if (!actor) return Promise.resolve(opts.lockedSenior ?? rest.users)
            return Promise.resolve([{ role: opts.lockedActorRole ?? actor.role, archivedAt: null }])
          }
          return Promise.resolve(s.table === 'teams' && lockedTeam ? [lockedTeam] : [])
        },
        then: (fn: (rows: unknown[]) => unknown) => {
          if (s.table === 'teams') return Promise.resolve(fn(unlockedTeam ? [unlockedTeam] : []))
          if (s.table === 'team_members' && preLock()) {
            return Promise.resolve(fn(opts.preLockMembers ?? []))
          }
          return Promise.resolve(fn(rest[s.table] ?? []))
        },
      }
      return chain
    })
    return { svc, selects, db }
  }

  it.each<[string, SessionUser, Parameters<typeof harness>[1]]>([
    ['ADMIN', adminUser, { rest: ON_A_TEAM }],
    [
      'the MANAGER',
      manager,
      { rest: ON_A_TEAM, limitRows: [{ role: 'SENIOR', createdById: 'mgr-1' }] },
    ],
  ])(
    '%s checks the team, the senior and his teams unlocked, then locks himself, the senior and the team',
    async (_who, actor, opts) => {
      const { svc, selects } = harness(liveDrop, opts)
      await expect(svc.rotateSenior('team-1', 'sn-2', actor)).rejects.toMatchObject({
        response: expect.objectContaining(PAST_RBAC),
      })
      expect(selects[0]).toEqual(TEAM_READ)
      expect(locks(selects)).toEqual(LOCKS)
      const first = selects.findIndex((s) => s.lock !== undefined)
      expect(selects.slice(first - 2, first + 3)).toEqual([PRE_READ, MEMBER_READ, ...LOCKS])
    },
  )

  // SR-L-4 (PR #1620): a senior already on an active team (this one's own senior included) is
  // refused before any lock, so the rotation never holds his row against a concurrent add to the
  // team, which notifies him under the team-row lock.
  it.each<[string, SessionUser, Parameters<typeof harness>[1]]>([
    ['ADMIN', adminUser, {}],
    ['the MANAGER', manager, { limitRows: [{ role: 'SENIOR', createdById: 'mgr-1' }] }],
  ])('%s naming a senior already on a team → 400 before any lock', async (_who, actor, opts) => {
    const { svc, selects } = harness(liveDrop, { ...opts, preLockMembers: [{ id: 'tm-1' }] })
    await expect(svc.rotateSenior('team-1', 'sn-2', actor)).rejects.toMatchObject({
      response: expect.objectContaining(PAST_RBAC),
    })
    expect(locks(selects)).toEqual([])
    expect(selects.slice(-2)).toEqual([PRE_READ, MEMBER_READ])
  })

  // SR-M-3 (PR #1620): a user who is not an active SENIOR is refused before any lock, so a rotation
  // naming another rotation's actor never holds that actor's row.
  it.each<[string, unknown[]]>([
    ['an unknown user', []],
    ['an HR (another rotation’s actor)', NOT_A_SENIOR],
    ['an archived SENIOR', [{ role: 'SENIOR', archivedAt: new Date() }]],
  ])('%s as the new senior → 400 before any lock', async (_who, users) => {
    const { svc, selects } = harness(liveDrop, { rest: { users } })
    await expect(svc.rotateSenior('team-1', 'hr-9', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining(WRONG_ROLE),
    })
    expect(locks(selects)).toEqual([])
    expect(selects.at(-1)).toEqual(PRE_READ)
  })

  // The team and RBAC checks come before the senior read: an out-of-scope caller gets the same 403
  // for any `newSeniorId`, so the answer says nothing about that user.
  it.each<[string, SessionUser, Record<string, unknown>]>([
    ['an HR member of the team', hr, liveDrop],
    ["a MANAGER on another manager's team", manager, { ...liveDrop, managerId: 'mgr-2' }],
  ])('%s naming a non-senior → 403, the user never read', async (_who, actor, team) => {
    const { svc, selects } = harness(team, {
      rest: { users: NOT_A_SENIOR, team_members: [{ id: 'tm-hr' }] },
    })
    await expect(svc.rotateSenior('team-1', 'hr-9', actor)).rejects.toMatchObject({
      response: expect.objectContaining({ statusCode: 403 }),
    })
    expect(selects.some((s) => s.table === 'users')).toBe(false)
  })

  it.each<[string, unknown[]]>([
    ['role changed to HR', NOT_A_SENIOR],
    ['archived', [{ role: 'SENIOR', archivedAt: new Date() }]],
    ['deleted', []],
  ])(
    'the new senior %s while waiting for the lock → 400, the team never locked',
    async (_what, lockedSenior) => {
      const { svc, selects } = harness(liveDrop, { lockedSenior })
      await expect(svc.rotateSenior('team-1', 'sn-2', adminUser)).rejects.toMatchObject({
        response: expect.objectContaining(WRONG_ROLE),
      })
      expect(locks(selects)).toEqual(LOCKS.slice(0, 2))
    },
  )

  it('an ADMIN who lost the role while waiting for the lock → the plain 403, the team never locked', async () => {
    const { svc, selects } = harness(liveDrop, { lockedActorRole: 'HR' })
    // The exact answer: a refusal with a code would differ.
    const answer = svc
      .rotateSenior('team-1', 'sn-2', adminUser)
      .catch((e: HttpException) => e.getResponse())
    await expect(answer).resolves.toEqual(new ForbiddenException().getResponse())
    expect(locks(selects)).toEqual(LOCKS.slice(0, 2))
  })

  it('a MANAGER’s senior tied to another manager by the time his ties are locked → 403', async () => {
    const seen: number[] = []
    const mine = [{ role: 'SENIOR', createdById: 'mgr-1' }]
    const { svc, selects, db } = harness(liveDrop, { limitReads: [mine], limitRows: [] })
    vi.mocked(lockTiesOf).mockReset()
    vi.mocked(lockTiesOf).mockImplementationOnce(async () => {
      seen.push(locks(selects).length, selects.length)
    })
    await expect(svc.rotateSenior('team-1', 'sn-2', manager)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'MANAGER_USER_NOT_EXCLUSIVE', statusCode: 403 }),
    })
    expect(vi.mocked(lockTiesOf).mock.calls).toEqual([[db, ['sn-2']]])
    // After the three locks, before the second exclusivity read.
    expect(seen).toEqual([3, selects.findIndex((s) => s.lock === 'no key update') + 1])
    expect(selects.length).toBeGreaterThan(seen[1]!)
  })

  it('an ADMIN locks no ties of the senior', async () => {
    const { svc } = harness(liveDrop, { rest: ON_A_TEAM })
    vi.mocked(lockTiesOf).mockReset()
    await expect(svc.rotateSenior('team-1', 'sn-2', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining(PAST_RBAC),
    })
    expect(lockTiesOf).not.toHaveBeenCalled()
  })

  it.each([
    ['ADMIN', adminUser],
    ['the MANAGER', manager],
  ])(
    '%s: a deadlock (40P01, also as `.cause`) on every attempt → 409, never 500',
    async (_w, by) => {
      const { svc, db } = harness(liveDrop)
      const deadlock = Object.assign(new Error('wrapped'), { cause: { code: '40P01' } })
      db.transaction = vi.fn().mockRejectedValue(deadlock)
      await expect(svc.rotateSenior('team-1', 'sn-2', by)).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING',
          statusCode: 409,
        }),
      })
      expect(db.transaction).toHaveBeenCalledTimes(3)
    },
  )

  it('past every check, the new senior joins the team as one member row', async () => {
    const { svc, db } = harness(liveDrop)
    const inserted: unknown[] = []
    // Stop right after the member insert: the team update and notifications are not under test.
    const stop = new Error('stop after the member insert')
    db.insert = vi.fn().mockImplementation(() => ({
      values: vi.fn().mockImplementation((rows: unknown) => {
        inserted.push(rows)
        return Promise.reject(stop)
      }),
    }))
    await expect(svc.rotateSenior('team-1', 'sn-2', adminUser)).rejects.toBe(stop)
    expect(inserted).toEqual([[{ teamId: 'team-1', userId: 'sn-2' }]])
  })

  it('any other transaction error is rethrown unchanged', async () => {
    const { svc, db } = harness(liveDrop)
    const other = Object.assign(new Error('unique'), { code: '23505' })
    db.transaction = vi.fn().mockRejectedValue(other)
    await expect(svc.rotateSenior('team-1', 'sn-2', adminUser)).rejects.toBe(other)
  })

  it('rejects an unknown role with 403, before any lock', async () => {
    const { svc, selects } = harness(liveDrop)
    const legacyRole: SessionUser = { ...adminUser, id: 'x-1', role: 'X' as SessionUser['role'] }
    await expect(svc.rotateSenior('team-1', 'sn-2', legacyRole)).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(selects).toEqual([TEAM_READ])
  })

  // Role matrix aligned with the owner decision of 2026-12-23: only ADMIN and MANAGER rotate. The
  // service refuses an HR on its own (the guard bypassed), even an active member of the team.
  it('rejects an HR member of the team with 403, before the senior read and any lock', async () => {
    const { svc, selects } = harness(liveDrop)
    await expect(svc.rotateSenior('team-1', 'sn-2', hr)).rejects.toBeInstanceOf(ForbiddenException)
    expect(selects).toEqual([TEAM_READ])
  })

  it.each([
    ['ADMIN', adminUser],
    ['the MANAGER', manager],
  ] as const)(
    '%s: TEAM_NOT_FOUND when the team read finds no row, before any lock',
    async (_who, actor) => {
      const { svc, selects } = harness(undefined)
      await expect(svc.rotateSenior('ghost-team', 'sn-2', actor)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'TEAM_NOT_FOUND', statusCode: 404 }),
      })
      expect(locks(selects)).toEqual([])
    },
  )

  // Every team check is repeated on the locked row: a change while the rotation waited answers as it
  // would have before it.
  it.each<[string, Record<string, unknown> | undefined, Record<string, unknown>]>([
    ['deleted', undefined, { code: 'TEAM_NOT_FOUND', statusCode: 404 }],
    [
      'a regular team',
      { ...liveDrop, type: 'SENIOR' },
      { code: 'TEAM_DROP_TEAMS_ONLY', statusCode: 400 },
    ],
    [
      'archived',
      { ...liveDrop, archivedAt: new Date() },
      { code: 'TEAM_ALREADY_ARCHIVED', statusCode: 400 },
    ],
  ])(
    'the team %s on the locked row → refused after the locks',
    async (_what, lockedTeam, error) => {
      const { svc, selects } = harness(lockedTeam, { unlockedTeam: liveDrop })
      await expect(svc.rotateSenior('team-1', 'sn-2', adminUser)).rejects.toMatchObject({
        response: expect.objectContaining(error),
      })
      expect(locks(selects)).toEqual(LOCKS)
    },
  )

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    [
      'a regular team',
      { ...liveDrop, type: 'SENIOR' },
      { code: 'TEAM_DROP_TEAMS_ONLY', statusCode: 400 },
    ],
    [
      'archived',
      { ...liveDrop, archivedAt: new Date() },
      { code: 'TEAM_ALREADY_ARCHIVED', statusCode: 400 },
    ],
  ])('the team %s on the unlocked read → refused before any lock', async (_what, team, error) => {
    const { svc, selects } = harness(liveDrop, { unlockedTeam: team })
    await expect(svc.rotateSenior('team-1', 'sn-2', adminUser)).rejects.toMatchObject({
      response: expect.objectContaining(error),
    })
    expect(locks(selects)).toEqual([])
  })

  // Issue #1615 group 4: a MANAGER rotates only on a live DROP team he manages, judged on the locked
  // team row, and only to a senior exclusively his.
  describe('MANAGER', () => {
    it("another manager's DROP team → 403 MANAGER_TEAM_OUT_OF_SCOPE, before any lock", async () => {
      const { svc, selects } = harness({ ...liveDrop, managerId: 'mgr-2' })
      await expect(svc.rotateSenior('team-1', 'sn-2', manager)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MANAGER_TEAM_OUT_OF_SCOPE', statusCode: 403 }),
      })
      expect(selects).toEqual([TEAM_READ])
    })

    it('his team handed to another manager while he waited → 403 after the locks', async () => {
      const { svc, selects } = harness(
        { ...liveDrop, managerId: 'mgr-2' },
        { unlockedTeam: liveDrop, limitRows: [{ role: 'SENIOR', createdById: 'mgr-1' }] },
      )
      await expect(svc.rotateSenior('team-1', 'sn-2', manager)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MANAGER_TEAM_OUT_OF_SCOPE', statusCode: 403 }),
      })
      expect(locks(selects)).toEqual(LOCKS)
    })

    // CR-L-3: the exclusivity check is repeated under the locks; a senior no longer exclusively his
    // after the wait is refused there, before any write.
    it('a senior exclusively his before the locks but not after → 403, no writes', async () => {
      const { svc, selects, db } = harness(liveDrop, {
        limitReads: [[{ role: 'SENIOR', createdById: 'mgr-1' }], []],
      })
      await expect(svc.rotateSenior('team-1', 'sn-2', manager)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MANAGER_USER_NOT_EXCLUSIVE', statusCode: 403 }),
      })
      expect(locks(selects)).toEqual(LOCKS)
      expect(db.insert).not.toHaveBeenCalled()
      expect(db.update).not.toHaveBeenCalled()
    })

    it('a DROP team with no manager → 403 MANAGER_TEAM_OUT_OF_SCOPE', async () => {
      const { svc } = harness({ ...liveDrop, managerId: null })
      await expect(svc.rotateSenior('team-1', 'sn-2', manager)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MANAGER_TEAM_OUT_OF_SCOPE', statusCode: 403 }),
      })
    })

    it('his DROP team, a senior not exclusively his → 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
      // `limit` answers [] → `isExclusivelyMine` finds no such user → not his
      const { svc } = harness(liveDrop)
      await expect(svc.rotateSenior('team-1', 'sn-2', manager)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MANAGER_USER_NOT_EXCLUSIVE', statusCode: 403 }),
      })
    })

    it('his DROP team, a senior tied to another manager → 403 MANAGER_USER_NOT_EXCLUSIVE', async () => {
      const { svc } = harness(liveDrop, {
        limitRows: [{ role: 'SENIOR', createdById: 'mgr-1' }],
        rest: { projects: [{ managerId: 'mgr-2' }] },
      })
      await expect(svc.rotateSenior('team-1', 'sn-2', manager)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'MANAGER_USER_NOT_EXCLUSIVE', statusCode: 403 }),
      })
    })
  })
})

// ---------------------------------------------------------------------------
// mapTeam early return — DROP type does not invoke the senior-team branch
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// findAll / findOne — DROP visibility (task-drop-1-backend AC1 + AC2)
//
// AC1: a DROP sees ONLY their own drop-team via findAll (never a foreign team,
//      never "all"). AC2: findOne on a foreign team → 403.
// ---------------------------------------------------------------------------

const dropViewer: SessionUser = {
  id: 'drop-A',
  role: 'DROP',
  displayName: 'Drop A',
  email: 'dropa@cc.com',
  avatarUrl: null,
  seniorSharePercent: 26,
  locale: 'uk',
}

// Build a DROP-team row in the shape `mapDropTeam` + the findAll filter expect:
// members carry `user` joins; `leftAt` controls active membership.
function dropTeamRow(
  id: string,
  members: Array<{ userId: string; role: string; leftAt?: Date | null }>,
) {
  return {
    id,
    name: `Drop team ${id}`,
    type: 'DROP' as const,
    notes: null,
    seniorSharePercentOverride: null,
    archivedAt: null,
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
    members: members.map((m, i) => ({
      id: `${id}-tm-${i}`,
      teamId: id,
      userId: m.userId,
      leftAt: m.leftAt ?? null,
      joinedAt: new Date('2026-01-01'),
      user: {
        id: m.userId,
        role: m.role,
        displayName: `User ${m.userId}`,
        email: `${m.userId}@cc.com`,
        avatarUrl: null,
        avatarDocumentId: null,
        techStack: null,
        phone: null,
        telegram: null,
      },
    })),
  }
}

describe('TeamsService.findAll — DROP visibility (AC1)', () => {
  it('returns ONLY the drop-team where the DROP is a current member', async () => {
    const own = dropTeamRow('team-own', [
      { userId: 'drop-A', role: 'DROP' },
      { userId: 'hr-1', role: 'HR' },
    ])
    const foreign = dropTeamRow('team-foreign', [
      { userId: 'drop-B', role: 'DROP' },
      { userId: 'hr-1', role: 'HR' },
    ])
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findMany = vi.fn().mockResolvedValue([own, foreign])
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    const result = (await svc.findAll(dropViewer)) as Array<{ id: string }>
    expect(result).toHaveLength(1)
    expect(result[0]!.id).toBe('team-own')
  })

  it('does NOT return a foreign drop-team (no cross-drop leak)', async () => {
    const foreign = dropTeamRow('team-foreign', [{ userId: 'drop-B', role: 'DROP' }])
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findMany = vi.fn().mockResolvedValue([foreign])
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    const result = (await svc.findAll(dropViewer)) as unknown[]
    expect(result).toHaveLength(0)
  })

  it('does NOT return "all teams" even when many exist', async () => {
    const own = dropTeamRow('team-own', [{ userId: 'drop-A', role: 'DROP' }])
    const f1 = dropTeamRow('f1', [{ userId: 'drop-B', role: 'DROP' }])
    const f2 = dropTeamRow('f2', [{ userId: 'drop-C', role: 'DROP' }])
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findMany = vi.fn().mockResolvedValue([own, f1, f2])
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    const result = (await svc.findAll(dropViewer)) as Array<{ id: string }>
    expect(result.map((t) => t.id)).toEqual(['team-own'])
  })

  it('ignores a team where the DROP membership is no longer active (leftAt set)', async () => {
    const leftTeam = dropTeamRow('team-left', [
      { userId: 'drop-A', role: 'DROP', leftAt: new Date('2026-02-01') },
    ])
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findMany = vi.fn().mockResolvedValue([leftTeam])
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    const result = (await svc.findAll(dropViewer)) as unknown[]
    // findAll filters teams by `archived` only at the DB layer; the DROP
    // branch matches on `members.some(userId === self)` regardless of leftAt,
    // BUT a member whose `leftAt` is set is still a row in `team.members`.
    // We assert the stricter active-only contract: the seed flow never leaves
    // a drop in a team they left, so a left membership must not surface the
    // team. If this fails, the findAll DROP filter needs `&& leftAt === null`.
    expect(result).toHaveLength(0)
  })
})

describe('TeamsService.findOne — DROP access (AC2)', () => {
  it('allows the DROP to read their own drop-team', async () => {
    const own = dropTeamRow('team-own', [
      { userId: 'drop-A', role: 'DROP' },
      { userId: 'hr-1', role: 'HR' },
    ])
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findFirst = vi.fn().mockResolvedValue(own)
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    const result = (await svc.findOne('team-own', dropViewer)) as { id: string }
    expect(result.id).toBe('team-own')
  })

  it('forbids the DROP from reading a foreign drop-team → 403', async () => {
    const foreign = dropTeamRow('team-foreign', [{ userId: 'drop-B', role: 'DROP' }])
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findFirst = vi.fn().mockResolvedValue(foreign)
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    await expect(svc.findOne('team-foreign', dropViewer)).rejects.toBeInstanceOf(ForbiddenException)
  })
})

describe('TeamsService.mapTeam — DROP branch isolation', () => {
  it('senior-team team unaffected by DROP type discrimination (regression)', async () => {
    // We use findAll which invokes mapTeam under the hood; this is an
    // integration check that adding the DROP branch did not break the
    // existing SENIOR path's shape. Mock minimal team_members + users.
    const store = {
      users: [],
      teams: [
        {
          id: 'team-1',
          name: 'Команда A',
          type: 'SENIOR' as const,
          archivedAt: null,
        },
      ],
      teamMembers: [],
      projects: [],
    }
    const { svc, db } = service(store)
    db.query.teams.findMany = vi.fn().mockResolvedValue([
      {
        id: 'team-1',
        name: 'Команда A',
        type: 'SENIOR',
        notes: null,
        archivedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        members: [
          {
            id: 'tm-1',
            teamId: 'team-1',
            userId: 'sn-1',
            leftAt: null,
            joinedAt: new Date(),
            user: {
              id: 'sn-1',
              role: 'SENIOR',
              displayName: 'Sen',
              email: 's@cc',
              avatarUrl: null,
              avatarDocumentId: null,
              techStack: null,
              phone: null,
              telegram: null,
            },
          },
        ],
      },
    ])
    db.query.projects.findMany = vi.fn().mockResolvedValue([])
    const result = await svc.findAll(adminUser)
    expect(result).toHaveLength(1)
    const team = result[0] as { type: string; members: Array<{ role: string }> }
    expect(team.type).toBe('SENIOR')
    expect(team.members).toHaveLength(1)
    expect(team.members[0]!.role).toBe('SENIOR')
  })
})

// manager-role plan PR 2 (AC 2/3): MANAGER has no team access in PR 2. Team membership is not a
// grant: `addTeamMember` now refuses a MANAGER target, but a member row can predate that check, so
// the read gates must refuse him even when he IS an active member. No explicit MANAGER branch does
// it: `assertAccess` returns on membership only for MEMBER_ROLES and `findAll` ends in a deny tail.
describe('TeamsService — MANAGER default deny (manager-role plan PR 2)', () => {
  const managerViewer: SessionUser = { ...dropViewer, id: 'mgr-A', role: 'MANAGER' }
  const withManager = () =>
    dropTeamRow('team-m', [
      { userId: 'mgr-A', role: 'MANAGER' },
      { userId: 'hr-1', role: 'HR' },
    ])

  it('findAll returns no team, even one he is an active member of', async () => {
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findMany = vi.fn().mockResolvedValue([withManager()])
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    expect(await svc.findAll(managerViewer)).toEqual([])
  })

  it('findOne answers 403, even for a team he is an active member of', async () => {
    const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
    db.query.teams.findFirst = vi.fn().mockResolvedValue(withManager())
    db.query.projects.findMany = vi.fn().mockResolvedValue([])

    await expect(svc.findOne('team-m', managerViewer)).rejects.toBeInstanceOf(ForbiddenException)
  })
})

// ---------------------------------------------------------------------------
// manager-role plan PR 2 (AC 3): every role, exhaustively. `Record<Role, …>` makes a new role
// fail typecheck here until its row is written; an unknown role reaches the deny tail.
// ---------------------------------------------------------------------------

/** What a viewer of each role gets when he is an ACTIVE member of the team. */
const AS_MEMBER: Record<Role, boolean> = {
  ADMIN: true,
  HR: true,
  DROP: true,
  SENIOR: true,
  JUNIOR: true,
  MANAGER: false,
}

/** What a viewer of each role gets when he is NOT a member (and no project links him). */
const AS_OUTSIDER: Record<Role, boolean> = {
  ADMIN: true,
  HR: false,
  DROP: false,
  SENIOR: false,
  JUNIOR: false,
  MANAGER: false,
}

function viewerOf(role: string): SessionUser {
  return { ...dropViewer, id: 'viewer-1', role } as unknown as SessionUser
}

async function sees(role: string, member: boolean) {
  const row = dropTeamRow('team-x', [
    ...(member ? [{ userId: 'viewer-1', role }] : []),
    { userId: 'senior-1', role: 'SENIOR' },
  ])
  const { svc, db } = service({ users: [], teams: [], teamMembers: [], projects: [] })
  db.query.teams.findMany = vi.fn().mockResolvedValue([row])
  db.query.teams.findFirst = vi.fn().mockResolvedValue(row)
  db.query.projects.findMany = vi.fn().mockResolvedValue([])
  const listed = ((await svc.findAll(viewerOf(role))) as unknown[]).length === 1
  const opened = await svc.findOne('team-x', viewerOf(role)).then(
    () => true,
    (e: unknown) => {
      expect(e).toBeInstanceOf(ForbiddenException)
      return false
    },
  )
  return { listed, opened }
}

describe('TeamsService.findAll / findOne — every role (exhaustive, deny tail)', () => {
  it.each(Object.entries(AS_MEMBER))(
    '%s as an active member: sees the team = %s',
    async (role, ok) => {
      expect(await sees(role, true)).toEqual({ listed: ok, opened: ok })
    },
  )

  it.each(Object.entries(AS_OUTSIDER))(
    '%s as an outsider: sees the team = %s',
    async (role, ok) => {
      expect(await sees(role, false)).toEqual({ listed: ok, opened: ok })
    },
  )

  it('an unknown role is denied even as an active member (list empty, open 403)', async () => {
    expect(await sees('GHOST', true)).toEqual({ listed: false, opened: false })
  })
})
