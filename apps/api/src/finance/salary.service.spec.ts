/**
 * Direct unit tests for SalaryService (T-L6): the db-only salary collaborator
 * extracted from TransactionsService. The flows through TransactionsService
 * stay covered by pay-salary* / salary-month-gap* / salary-archived-receiver*;
 * this file pins the extracted seams directly, with expected values taken from
 * literal rosters (never recomputed by the code under test).
 */
import { describe, expect, it, vi, type Mock } from 'vitest'
import type { SQL } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { DatabaseService } from '../database/database.service'
import { transactions } from '../database/schema'
import type { DrizzleTx } from '../database/types'
import { juniorRows } from './__test-helpers__/junior-rows'
import { SalaryService } from './salary.service'

type Row = Record<string, unknown>

function sessionUser(role: SessionUser['role']): SessionUser {
  return {
    id: `${role.toLowerCase()}-1`,
    role,
    displayName: `Test ${role}`,
    email: `${role.toLowerCase()}@test.com`,
    avatarUrl: null,
    avatarDocumentId: null,
    seniorSharePercent: 26,
  }
}

/** Everyone in these rosters joined long ago unless a case says otherwise. */
const HIRED = { createdAt: new Date('2025-01-10T09:00:00Z') }
/** 23:59:59 on May 31 in Kyiv, and one second later: June there, still May in UTC. */
const LAST_SECOND_OF_MAY = new Date('2026-05-31T20:59:59Z')
const FIRST_SECOND_OF_JUNE = new Date('2026-05-31T21:00:00Z')

function makeService(opts: {
  employees?: Row[]
  members?: Row[]
  markerReceiverIds?: string[]
  automaticReceiverIds?: string[]
  restores?: Row[]
}) {
  // First select() is the marker read, the second the automatic-rows read
  // (Promise.all order in resolveSalaryMonthGap).
  let call = 0
  const employees = (opts.employees ?? []).map((e) => ({ ...HIRED, ...e }))
  const juniors = juniorRows(
    (opts.members ?? []).map((m) => ({ ...m, user: { ...HIRED, ...(m['user'] as Row) } })),
  )
  const select = vi.fn(() => {
    const ids = call++ === 0 ? opts.markerReceiverIds : opts.automaticReceiverIds
    return {
      from: () => ({
        where: () => Promise.resolve((ids ?? []).map((receiverId) => ({ receiverId }))),
      }),
    }
  })
  const db = {
    db: {
      query: {
        users: {
          findMany: vi.fn(async (args: { with?: unknown }) => (args.with ? juniors : employees)),
        },
        userAuditLog: { findMany: vi.fn(async () => opts.restores ?? []) },
      },
      select,
    },
  } as unknown as DatabaseService
  return { svc: new SalaryService(db), db, select }
}

describe('SalaryService.resolveHrSalaryReceivers', () => {
  it('returns only employees with a monthlySalary, mapped to the receiver shape', async () => {
    const { svc } = makeService({
      employees: [
        { id: 'hr-1', email: 'hr@x.io', displayName: 'Hana', role: 'HR', monthlySalary: '1000.00' },
        {
          id: 'ac-1',
          email: 'ac@x.io',
          displayName: 'Ada',
          role: 'HR',
          monthlySalary: '1500.00',
        },
        { id: 'hr-2', email: 'nosal@x.io', displayName: 'Nina', role: 'HR', monthlySalary: null },
      ],
    })
    expect(await svc.resolveHrSalaryReceivers('2026-05')).toEqual([
      { id: 'hr-1', email: 'hr@x.io', displayName: 'Hana', role: 'HR', monthlySalary: '1000.00' },
      {
        id: 'ac-1',
        email: 'ac@x.io',
        displayName: 'Ada',
        role: 'HR',
        monthlySalary: '1500.00',
      },
    ])
  })
})

describe('SalaryService: a month before the account existed', () => {
  it('HR: created in the month is paid, created after it is not', async () => {
    const hr = { email: 'hr@x.io', displayName: 'Hana', role: 'HR', monthlySalary: '1000.00' }
    const { svc } = makeService({
      employees: [
        { ...hr, id: 'hr-may', createdAt: LAST_SECOND_OF_MAY },
        { ...hr, id: 'hr-june', createdAt: FIRST_SECOND_OF_JUNE },
      ],
    })
    const ids = async (month: string) =>
      (await svc.resolveHrSalaryReceivers(month)).map((r) => r.id)
    expect(await ids('2026-05')).toEqual(['hr-may'])
    expect(await ids('2026-06')).toEqual(['hr-may', 'hr-june'])
  })

  it('JUNIOR: created in the month is paid, created after it is not', async () => {
    const user = { email: 'j@x.io', displayName: 'Jun', role: 'JUNIOR', monthlySalary: '300.00' }
    const project = { id: 'p-1', name: 'Alpha', status: 'ACTIVE', financeSettings: null }
    const { svc } = makeService({
      members: [
        { user: { ...user, id: 'jr-may', createdAt: LAST_SECOND_OF_MAY }, project },
        { user: { ...user, id: 'jr-june', createdAt: FIRST_SECOND_OF_JUNE }, project },
      ],
    })
    const ids = async (month: string) =>
      (await svc.resolveJuniorSalaryPopulation(month)).receivers.map((r) => r.id)
    expect(await ids('2026-05')).toEqual(['jr-may'])
    expect(await ids('2026-06')).toEqual(['jr-may', 'jr-june'])
  })
})

describe('SalaryService: a month at whose end the person was archived', () => {
  const person = { email: 'p@x.io', displayName: 'Pat', monthlySalary: '300.00' }
  const restore = (targetId: string, before: unknown, createdAt: Date) => ({
    targetId,
    changes: { archivedAt: { before, after: null } },
    createdAt,
  })
  /** Archived in the last second of May (Kyiv). */
  const AWAY = LAST_SECOND_OF_MAY.toISOString()

  it('is left out for HR and JUNIOR; the months around it are not', async () => {
    const { svc } = makeService({
      employees: [{ ...person, id: 'hr-1', role: 'HR' }],
      members: [{ user: { ...person, id: 'jr-1', role: 'JUNIOR' }, project: null }],
      restores: [
        restore('hr-1', AWAY, new Date('2026-07-05T09:00:00Z')),
        restore('jr-1', AWAY, new Date('2026-07-05T09:00:00Z')),
      ],
    })
    const ids = async (month: string) => [
      ...(await svc.resolveHrSalaryReceivers(month)).map((r) => r.id),
      ...(await svc.resolveJuniorSalaryPopulation(month)).receivers.map((r) => r.id),
    ]
    expect(await ids('2026-04')).toEqual(['hr-1', 'jr-1'])
    expect(await ids('2026-05')).toEqual([])
    expect(await ids('2026-06')).toEqual([])
    expect(await ids('2026-07')).toEqual(['hr-1', 'jr-1'])
  })

  it('counts by Kyiv month: back before the month ended is paid, one second later is not', async () => {
    const back = async (createdAt: Date) => {
      const { svc } = makeService({
        members: [{ user: { ...person, id: 'jr-1', role: 'JUNIOR' }, project: null }],
        restores: [restore('jr-1', '2026-05-02T09:00:00.000Z', createdAt)],
      })
      return (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers.length
    }
    expect(await back(LAST_SECOND_OF_MAY)).toBe(1)
    expect(await back(FIRST_SECOND_OF_JUNE)).toBe(0)
  })

  it('a log row without an archive time leaves nobody out', async () => {
    const { svc } = makeService({
      members: [{ user: { ...person, id: 'jr-1', role: 'JUNIOR' }, project: null }],
      restores: [
        restore('jr-1', null, FIRST_SECOND_OF_JUNE),
        { targetId: 'jr-1', changes: {}, createdAt: FIRST_SECOND_OF_JUNE },
      ],
    })
    expect((await svc.resolveJuniorSalaryPopulation('2026-05')).receivers).toHaveLength(1)
  })

  it('reads the restores of everybody, or of the one receiver on their transaction', async () => {
    const { svc, db } = makeService({})
    const tx = makeService({}).db.db as unknown as DrizzleTx
    await svc.resolveHrSalaryReceivers('2026-05')
    await svc.resolveHrSalaryReceivers('2026-05', { dbtx: tx, receiverId: 'person-1' })
    const read = (conn: unknown) => {
      const { calls } = vi.mocked(
        (conn as DrizzleTx).query.userAuditLog.findMany as unknown as Mock,
      ).mock
      expect(calls).toHaveLength(1)
      const { where, columns } = calls[0]![0] as { where: SQL; columns: unknown }
      expect(columns).toEqual({ targetId: true, changes: true, createdAt: true })
      return new PgDialect().sqlToQuery(where).params
    }
    expect(read(db.db)).toEqual(['user_unarchived'])
    expect(read(tx)).toEqual(['user_unarchived', 'person-1'])
  })
})

describe('SalaryService.resolveJuniorSalaryPopulation (receivers)', () => {
  const junior = (over: Row = {}) => ({
    id: 'jr-1',
    email: 'jr@x.io',
    displayName: 'Jun',
    role: 'JUNIOR',
    archivedAt: null,
    monthlySalary: '300.00',
    ...over,
  })
  const project = (over: Row = {}) => ({
    id: 'p-1',
    name: 'Alpha',
    status: 'ACTIVE',
    financeSettings: null,
    ...over,
  })

  it('maps an active junior; a project override beats the user default', async () => {
    const { svc } = makeService({
      members: [
        {
          user: junior(),
          project: project({ financeSettings: { juniorSalaryOverride: '450.00' } }),
        },
      ],
    })
    expect((await svc.resolveJuniorSalaryPopulation('2026-05')).receivers).toEqual([
      {
        id: 'jr-1',
        email: 'jr@x.io',
        displayName: 'Jun',
        monthlySalary: '450.00',
        projectId: 'p-1',
        projectName: 'Alpha',
        salaryOverrideConflict: false,
      },
    ])
  })

  // Owner decision 2026-12-27: the same rule as for HR, projects do not decide who is paid.
  it.each(['DRAFT', 'REJECTED'])('a junior only on a %s project is paid', async (status) => {
    const { svc } = makeService({ members: [{ user: junior(), project: project({ status }) }] })
    const out = (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers
    // Booked on no project: only an ACTIVE one carries the cost.
    expect(out.map((r) => [r.id, r.monthlySalary, r.projectId])).toEqual([['jr-1', '300.00', null]])
  })

  it('a junior on no project is paid, with no project named', async () => {
    const { svc } = makeService({ members: [{ user: junior(), project: null }] })
    expect((await svc.resolveJuniorSalaryPopulation('2026-05')).receivers).toEqual([
      {
        id: 'jr-1',
        email: 'jr@x.io',
        displayName: 'Jun',
        monthlySalary: '300.00',
        projectId: null,
        projectName: null,
        salaryOverrideConflict: false,
      },
    ])
  })

  it('a junior with no amount is listed, not paid, on a project or not', async () => {
    const { svc } = makeService({
      members: [
        { user: junior({ id: 'jr-2', monthlySalary: null }), project: project() },
        { user: junior({ id: 'jr-3', monthlySalary: null }), project: null },
      ],
    })
    expect(await svc.resolveJuniorSalaryPopulation('2026-05')).toEqual({
      receivers: [],
      withoutSalary: [
        { id: 'jr-2', displayName: 'Jun', projectId: 'p-1', projectName: 'Alpha' },
        { id: 'jr-3', displayName: 'Jun', projectId: null, projectName: null },
      ],
    })
  })

  it('reads JUNIORs who are not archived, with the memberships that have not ended', async () => {
    const { svc, db } = makeService({})
    await svc.resolveJuniorSalaryPopulation('2026-05')
    const args = vi.mocked(db.db.query.users.findMany as unknown as Mock).mock.calls[0]![0] as {
      where: SQL
      with: { projectMemberships: { where: SQL; with: unknown } }
    }
    const compile = (where: SQL) => new PgDialect().sqlToQuery(where)
    expect(compile(args.where)).toMatchObject({
      sql: '("users"."role" = $1 and "users"."archived_at" is null)',
      params: ['JUNIOR'],
    })
    const { where, ...rest } = args.with.projectMemberships
    expect(compile(where).sql).toBe('"project_members"."left_at" is null')
    expect(rest).toEqual({ with: { project: { with: { financeSettings: true } } } })
  })

  it('counts a junior on two projects once — the first membership wins', async () => {
    const { svc } = makeService({
      members: [
        { user: junior(), project: project() },
        { user: junior(), project: project({ id: 'p-2', name: 'Beta' }) },
      ],
    })
    const out = (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers
    expect(out.map((r) => r.projectId)).toEqual(['p-1'])
  })

  // Manager-role plan PR 5c, AC 2.
  const override = (juniorSalaryOverride: string | null) => ({
    financeSettings: { juniorSalaryOverride },
  })

  it('two projects carrying the same override -> the override, not flagged', async () => {
    const { svc } = makeService({
      members: [
        { user: junior(), project: project(override('450.00')) },
        { user: junior(), project: project({ id: 'p-2', ...override('450') }) },
      ],
    })
    const out = (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers
    expect(out.map((r) => [r.monthlySalary, r.salaryOverrideConflict])).toEqual([['450.00', false]])
  })

  it('two projects with differing overrides -> monthlySalary, flagged for ADMIN', async () => {
    const { svc } = makeService({
      members: [
        { user: junior(), project: project(override('450.00')) },
        { user: junior(), project: project({ id: 'p-2', ...override(null) }) },
      ],
    })
    const out = (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers
    expect(out.map((r) => [r.monthlySalary, r.salaryOverrideConflict, r.projectId])).toEqual([
      ['300.00', true, 'p-1'],
    ])
  })

  it('a non-ACTIVE project does not count towards the override comparison', async () => {
    const { svc } = makeService({
      members: [
        { user: junior(), project: project(override('450.00')) },
        { user: junior(), project: project({ id: 'p-2', status: 'DRAFT', ...override('9') }) },
      ],
    })
    const out = (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers
    expect(out.map((r) => [r.monthlySalary, r.salaryOverrideConflict])).toEqual([['450.00', false]])
  })

  it('differing overrides and no monthlySalary -> no receiver (no guessed amount)', async () => {
    const { svc } = makeService({
      members: [
        { user: junior({ monthlySalary: null }), project: project(override('450.00')) },
        {
          user: junior({ monthlySalary: null }),
          project: project({ id: 'p-2', ...override('500.00') }),
        },
      ],
    })
    expect((await svc.resolveJuniorSalaryPopulation('2026-05')).receivers).toEqual([])
  })

  it('keeps the order of first appearance across juniors', async () => {
    const { svc } = makeService({
      members: [
        { user: junior({ id: 'jr-b' }), project: project() },
        { user: junior({ id: 'jr-a' }), project: project() },
        { user: junior({ id: 'jr-b' }), project: project({ id: 'p-2' }) },
      ],
    })
    const out = (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers
    expect(out.map((r) => r.id)).toEqual(['jr-b', 'jr-a'])
  })

  // The archive of the SENIOR leaves the membership open on an archived project.
  it.each([
    ['DRAFT', { status: 'DRAFT' }],
    ['REJECTED', { status: 'REJECTED' }],
    ['archived', { archivedAt: new Date('2026-05-02T09:00:00Z') }],
  ])('the override of a project that is %s is not used', async (_name, over) => {
    const { svc } = makeService({
      members: [{ user: junior(), project: project({ ...over, ...override('450.00') }) }],
    })
    const out = (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers
    expect(out.map((r) => [r.monthlySalary, r.salaryOverrideConflict, r.projectId])).toEqual([
      ['300.00', false, null],
    ])
  })

  it('a month before the junior joined the project: their own amount, no project', async () => {
    const { svc } = makeService({
      members: [
        {
          user: junior(),
          project: project(override('450.00')),
          joinedAt: FIRST_SECOND_OF_JUNE,
        },
      ],
    })
    const booked = async (month: string) =>
      (await svc.resolveJuniorSalaryPopulation(month)).receivers.map((r) => [
        r.monthlySalary,
        r.projectId,
      ])
    expect(await booked('2026-05')).toEqual([['300.00', null]])
    expect(await booked('2026-06')).toEqual([['450.00', 'p-1']])
  })
})

describe('SalaryService: one receiver, on the transaction that books the salary (backlog 505)', () => {
  it('reads that person only, and on that transaction', async () => {
    const pool = makeService({})
    const tx = makeService({}).db.db as unknown as DrizzleTx
    const one = { dbtx: tx, receiverId: 'person-1' }
    await pool.svc.resolveHrSalaryReceivers('2026-05', one)
    await pool.svc.resolveJuniorSalaryPopulation('2026-05', one)

    const reads = vi.mocked(tx.query.users.findMany as unknown as Mock).mock.calls
    expect(
      reads.map(([args]) => new PgDialect().sqlToQuery((args as Row)['where'] as SQL).params),
    ).toEqual([
      ['HR', 'person-1'],
      ['JUNIOR', 'person-1'],
    ])
    expect(pool.db.db.query.users.findMany).not.toHaveBeenCalled()
  })
})

describe('SalaryService.assertSalaryReceiverNotArchived', () => {
  const dbWith = (user: Row | undefined) =>
    ({ query: { users: { findFirst: vi.fn(async () => user) } } }) as never

  it('does not touch the db for a null receiver', async () => {
    const { svc } = makeService({})
    const db = dbWith(undefined)
    await expect(svc.assertSalaryReceiverNotArchived(db, null)).resolves.toBeUndefined()
    expect(
      (db as never as { query: { users: { findFirst: unknown } } }).query.users.findFirst,
    ).not.toHaveBeenCalled()
  })

  it('rejects an archived receiver with the stable error code', async () => {
    const { svc } = makeService({})
    await expect(
      svc.assertSalaryReceiverNotArchived(dbWith({ id: 'u', archivedAt: new Date() }), 'u'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINANCE_SALARY_PAYOUT_RECEIVER_ARCHIVED' }),
      status: 400,
    })
  })

  it('passes for an active receiver and for a missing one', async () => {
    const { svc } = makeService({})
    await expect(
      svc.assertSalaryReceiverNotArchived(dbWith({ id: 'u', archivedAt: null }), 'u'),
    ).resolves.toBeUndefined()
    await expect(
      svc.assertSalaryReceiverNotArchived(dbWith(undefined), 'u'),
    ).resolves.toBeUndefined()
  })
})

describe('SalaryService.salaryReceiverNotArchivedFilter', () => {
  it('compiles to a NOT EXISTS correlated sub-select on archived users', () => {
    const { svc } = makeService({})
    const { sql } = new PgDialect().sqlToQuery(svc.salaryReceiverNotArchivedFilter())
    expect(sql).toMatch(/not exists \(select "id" from "users" where/i)
    expect(sql).toContain('"users"."id" = "transactions"."receiver_id"')
    expect(sql).toContain('"users"."archived_at" is not null')
  })
})

describe('SalaryService.resolveSalaryMonthGap', () => {
  it('returns an empty report without reading evidence when nobody is expected', async () => {
    const { svc, select } = makeService({})
    expect(await svc.resolveSalaryMonthGap('2026-09')).toEqual({ month: '2026-09', missing: [] })
    expect(select).not.toHaveBeenCalled()
  })

  it('reports expected receivers minus those with a marker or an automatic row', async () => {
    const { svc } = makeService({
      employees: [
        { id: 'hr-1', email: 'a', displayName: 'A', role: 'HR', monthlySalary: '100.00' },
        { id: 'hr-2', email: 'b', displayName: 'B', role: 'HR', monthlySalary: '200.50' },
      ],
      members: [
        {
          user: {
            id: 'jr-1',
            email: 'd',
            displayName: 'D',
            role: 'JUNIOR',
            archivedAt: null,
            monthlySalary: '50.00',
          },
          project: { id: 'p-1', name: 'Alpha', status: 'ACTIVE', financeSettings: null },
        },
      ],
      markerReceiverIds: ['hr-1'],
      automaticReceiverIds: ['ac-1'],
    })
    expect(await svc.resolveSalaryMonthGap('2026-09')).toEqual({
      month: '2026-09',
      missing: [
        {
          userId: 'hr-2',
          displayName: 'B',
          role: 'HR',
          expectedAmount: 200.5,
          projectId: null,
          projectName: null,
          reason: null,
        },
        {
          userId: 'jr-1',
          displayName: 'D',
          role: 'JUNIOR',
          expectedAmount: 50,
          projectId: 'p-1',
          projectName: 'Alpha',
          reason: null,
        },
      ],
    })
  })

  // Manager-role plan PR 5c, owner decision 2026-12-06 ("every junior MUST have a salary field",
  // SPEC-H-1 / SR-H-1 / SO1-1): a junior the AC 2 rule finds no amount for is never accrued and
  // never silent — listed with no amount and reason MISSING_MONTHLY_SALARY.
  const jrNoSalary = {
    id: 'jr-9',
    email: 'n',
    displayName: 'N',
    role: 'JUNIOR',
    archivedAt: null,
    monthlySalary: null,
  }
  const activeProject = (id: string, juniorSalaryOverride: string | null) => ({
    id,
    name: `Name ${id}`,
    status: 'ACTIVE',
    financeSettings: { juniorSalaryOverride },
  })
  const missingSalaryEntry = {
    userId: 'jr-9',
    displayName: 'N',
    role: 'JUNIOR',
    expectedAmount: null,
    projectId: 'p-a',
    projectName: 'Name p-a',
    reason: 'MISSING_MONTHLY_SALARY',
  }

  it.each([
    ['differing overrides', '800.00', '900.00'],
    ['a partial override', '800.00', null],
    ['a partial override, unset project first', null, '800.00'],
    ['no override at all', null, null],
  ])(
    'no monthlySalary and %s -> listed with reason MISSING_MONTHLY_SALARY, never accrued',
    async (_case, first, second) => {
      const { svc } = makeService({
        members: [
          { user: jrNoSalary, project: activeProject('p-a', first) },
          { user: jrNoSalary, project: activeProject('p-b', second) },
        ],
      })
      expect((await svc.resolveJuniorSalaryPopulation('2026-05')).receivers).toEqual([])
      expect(await svc.resolveSalaryMonthGap('2026-12')).toEqual({
        month: '2026-12',
        missing: [missingSalaryEntry],
      })
    },
  )

  it('no monthlySalary but every active project agrees -> accrued at the override, reason null', async () => {
    const { svc } = makeService({
      members: [
        { user: jrNoSalary, project: activeProject('p-a', '800.00') },
        { user: jrNoSalary, project: activeProject('p-b', '800') },
      ],
    })
    expect(
      (await svc.resolveJuniorSalaryPopulation('2026-05')).receivers.map((r) => r.monthlySalary),
    ).toEqual(['800.00'])
    expect(await svc.resolveSalaryMonthGap('2026-12')).toEqual({
      month: '2026-12',
      missing: [{ ...missingSalaryEntry, expectedAmount: 800, reason: null }],
    })
  })

  it('a salary-less junior with a marker (a manual part this month) is not missing', async () => {
    const { svc } = makeService({
      members: [{ user: jrNoSalary, project: activeProject('p-a', null) }],
      markerReceiverIds: ['jr-9'],
    })
    expect(await svc.resolveSalaryMonthGap('2026-12')).toEqual({ month: '2026-12', missing: [] })
  })

  const hrNoSalary = {
    id: 'hr-9',
    email: 'h',
    displayName: 'H',
    role: 'HR',
    archivedAt: null,
    monthlySalary: null,
  }

  it('an HR without a monthlySalary is listed with the reason, and never accrued or a cron failure', async () => {
    const { svc } = makeService({ employees: [hrNoSalary] })
    expect(await svc.resolveSalaryMonthGap('2026-12')).toEqual({
      month: '2026-12',
      missing: [
        {
          userId: 'hr-9',
          displayName: 'H',
          role: 'HR',
          expectedAmount: null,
          projectId: null,
          projectName: null,
          reason: 'MISSING_MONTHLY_SALARY',
        },
      ],
    })
    expect(await svc.resolveHrSalaryReceivers('2026-12')).toEqual([])
    vi.spyOn(svc, 'movedSalaryReceiverIds').mockResolvedValue(new Set())
    expect(await svc.resolveFailedSalaryReceiverIds('2026-12', new Date())).toEqual([])
  })

  it.each([
    ['with a marker (a manual part this month)', {}, ['hr-9']],
    [
      'whose account is younger than the month',
      { createdAt: new Date('2027-01-05T09:00:00Z') },
      [],
    ],
  ])('a salary-less HR %s is not missing', async (_case, over, markerReceiverIds) => {
    const { svc } = makeService({ employees: [{ ...hrNoSalary, ...over }], markerReceiverIds })
    expect(await svc.resolveSalaryMonthGap('2026-12')).toEqual({ month: '2026-12', missing: [] })
  })
})

describe('SalaryService.getSalaryMonthGapReport — RBAC guard', () => {
  it.each(['SENIOR', 'JUNIOR', 'HR', 'DROP'] as const)(
    'refuses %s before any db access',
    async (role) => {
      const { svc, db } = makeService({})
      await expect(svc.getSalaryMonthGapReport(sessionUser(role), '2026-09')).rejects.toMatchObject(
        {
          status: 403,
          response: expect.objectContaining({ code: 'FINANCE_SALARY_MONTH_GAP_FORBIDDEN' }),
        },
      )
      expect(db.db.query.users.findMany).not.toHaveBeenCalled()
    },
  )

  it.each(['ADMIN'] as const)('lets %s read the requested month', async (role) => {
    const { svc } = makeService({})
    expect(await svc.getSalaryMonthGapReport(sessionUser(role), '2026-08')).toEqual({
      month: '2026-08',
      missing: [],
    })
  })

  it('defaults to the previous calendar month for a fixed clock', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-15T12:00:00Z'))
    try {
      const { svc } = makeService({})
      const report = await svc.getSalaryMonthGapReport(sessionUser('ADMIN'))
      expect(report.month).toBe('2026-09')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('SalaryService: who the salary cron left without a salary', () => {
  const SINCE = new Date('2027-01-01T00:00:00.000Z')

  it('movedSalaryReceiverIds joins the edit journal and filters by month, day and origin', async () => {
    let on: unknown
    let where: unknown
    const select = vi.fn(() => ({
      from: () => ({
        innerJoin: (_table: unknown, condition: unknown) => {
          on = condition
          return {
            where: async (condition: unknown) => {
              where = condition
              return [{ receiverId: 'u-1' }, { receiverId: 'u-1' }]
            },
          }
        },
      }),
    }))
    const { svc } = makeService({})
    expect(await svc.movedSalaryReceiverIds({ select } as never, '2026-12', SINCE)).toEqual(
      new Set(['u-1']),
    )
    expect(select).toHaveBeenCalledWith({ receiverId: transactions.receiverId })
    const dialect = new PgDialect()
    expect(dialect.sqlToQuery(on as never).sql).toBe(
      '"transaction_audit_log"."target_id" = "transactions"."id"',
    )
    const query = dialect.sqlToQuery(where as never)
    expect(query.sql).toBe(
      `("transactions"."type" = $1 and "transactions"."salary_origin" <> $2 and "transactions"."created_at" >= $3 and "transaction_audit_log"."metadata" #>> '{salaryMonth,before}' = $4)`,
    )
    expect(query.params).toEqual(['SALARY', 'MANUAL', SINCE.toISOString(), '2026-12'])
  })

  it('resolveFailedSalaryReceiverIds drops juniors without an amount and moved salaries', async () => {
    const { svc, db } = makeService({})
    const row = (userId: string, reason: 'MISSING_MONTHLY_SALARY' | null) => ({ userId, reason })
    const gap = vi.spyOn(svc, 'resolveSalaryMonthGap').mockResolvedValue({
      month: '2026-12',
      missing: [
        row('failed', null),
        row('moved', null),
        row('no-amount', 'MISSING_MONTHLY_SALARY'),
      ],
    } as never)
    const moved = vi.spyOn(svc, 'movedSalaryReceiverIds').mockResolvedValue(new Set(['moved']))

    expect(await svc.resolveFailedSalaryReceiverIds('2026-12', SINCE)).toEqual(['failed'])
    // CR-M-1: the cron's own population, not the narrower one of the ADMIN gap list.
    expect(gap).toHaveBeenCalledWith('2026-12')
    expect(moved).toHaveBeenCalledWith(db.db, '2026-12', SINCE)
  })
})
