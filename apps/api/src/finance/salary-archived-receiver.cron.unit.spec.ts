/**
 * task-finance-fix-wave1 / E-1 — the monthly cron gives no salary to an ARCHIVED employee. The rule
 * and why the WHERE clause is asserted as compiled SQL: salary-archived-receiver.unit.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'

import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { salaryMonthInitializations, transactions } from '../database/schema'

// Manager-role plan PR 5c: the junior manager snapshot reads tables this fake db does not
// model; it is pinned in junior-salary-attribution.util.spec.ts, so a no-manager double here.
vi.mock('./junior-salary-attribution.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./junior-salary-attribution.util')>()),
  resolveJuniorSalaryAttribution: vi.fn().mockResolvedValue({
    managerId: null,
    managerSharePercent: null,
    managerSharePercentSource: null,
  }),
}))

// ── AC1: the cron's own SELECT excludes archived employees ──────────────────

describe('createMonthlySalaries — AC1: the employee SELECT excludes archived users', () => {
  function makeCronService() {
    const usersFindMany = vi.fn().mockResolvedValue([])
    const projectMembersFindMany = vi.fn().mockResolvedValue([])
    const db = {
      db: {
        query: {
          users: {
            findMany: usersFindMany,
            // The cron resolves ANY admin as the `createdBy` author.
            findFirst: vi.fn().mockResolvedValue({ id: 'admin-1', role: 'ADMIN' }),
          },
          projectMembers: { findMany: projectMembersFindMany },
        },
        insert: vi.fn(),
      },
    } as never

    return { svc: makeTransactionsService({ db }), usersFindMany }
  }

  it('binds both salaried roles AND an "archived_at is null" term', async () => {
    const { svc, usersFindMany } = makeCronService()

    await svc.createMonthlySalaries('2099-12')

    expect(usersFindMany).toHaveBeenCalledTimes(1)
    const { sql, params } = compileWhere(usersFindMany.mock.calls[0]![0].where)

    // The archivedAt term is the fix. Asserted on the compiled SQL text, because
    // `IS NULL` binds no parameter there is nothing else to observe.
    expect(sql).toContain('"archived_at" is null')
    // The roles the cron is FOR must still be bound — a fix that narrowed the
    // query into selecting nobody would also "exclude archived employees".
    expect(params).toContain('HR')
  })
})

// ── MED-1 (round 2): the JUNIOR branch of the same cron ─────────────────────

describe('createMonthlySalaries — MED-1: an archived JUNIOR gets no salary either', () => {
  // The first version of the fix left this branch alone, on the theory that
  // archiving a junior sets `projectMembers.leftAt` and the query below already
  // filters on it. That holds only at the moment of archiving —
  // `ProjectsService` re-opens a membership without looking at `archivedAt`, so
  // a dismissed junior can be re-attached and start accruing again. Here the
  // membership is deliberately OPEN (`leftAt: null`) for both juniors: exactly
  // the state that theory could not cover.
  function makeCronService(members: unknown[]) {
    const insertedValues: Record<string, unknown>[] = []
    let txId = 0
    let claimed: unknown
    const dbtx = {
      query: {
        transactions: { findFirst: vi.fn().mockResolvedValue(undefined) },
        projectMembers: {
          findMany: async () =>
            members.filter((m) => (m as { user: { id: string } | null }).user?.id === claimed),
        },
      },
      insert: vi.fn((table: unknown) => ({
        values: vi.fn((values: Record<string, unknown>) => {
          if (table === salaryMonthInitializations) {
            claimed = values.receiverId
            return {
              onConflictDoNothing: () => ({ returning: async () => [{ id: 'marker-1' }] }),
            }
          }
          if (table === transactions) {
            insertedValues.push(values)
            return { returning: async () => [{ id: `salary-${++txId}` }] }
          }
          throw new Error('unexpected insert table')
        }),
      })),
    }

    const db = {
      db: {
        query: {
          users: {
            findMany: vi.fn().mockResolvedValue([]), // no HR in this fixture
            findFirst: vi.fn().mockResolvedValue({ id: 'admin-1', role: 'ADMIN' }),
          },
          projectMembers: { findMany: vi.fn().mockResolvedValue(members) },
          transactions: { findFirst: vi.fn().mockResolvedValue(undefined) }, // no notice to send
        },
        transaction: (cb: (tx: typeof dbtx) => Promise<unknown>) => cb(dbtx),
      },
    } as never

    return { svc: makeTransactionsService({ db }), insertedValues }
  }

  function makeMember(user: Record<string, unknown>) {
    return {
      leftAt: null,
      user,
      // SR-H-1 (task-project-draft-status): `resolveJuniorSalaryPopulation`
      // now also skips a non-ACTIVE project — this file tests the
      // ARCHIVAL axis specifically, so every fixture here means "a
      // confirmed, ordinary project" unless a test overrides it.
      project: { id: 'proj-1', status: 'ACTIVE', financeSettings: null },
    }
  }

  const ACTIVE_JUNIOR = {
    id: 'jr-active',
    role: 'JUNIOR' as const,
    email: 'jr-active@test.spec',
    monthlySalary: '900',
    archivedAt: null,
  }
  const ARCHIVED_JUNIOR = {
    id: 'jr-archived',
    role: 'JUNIOR' as const,
    email: 'jr-archived@test.spec',
    monthlySalary: '900',
    archivedAt: new Date('2026-03-31T00:00:00.000Z'),
  }

  const NON_JUNIOR_MEMBER = {
    id: 'senior-1',
    role: 'SENIOR' as const,
    email: 'senior@test.spec',
    monthlySalary: '5000',
    archivedAt: null,
  }

  it('accrues for the active junior and skips the archived one', async () => {
    const { svc, insertedValues } = makeCronService([
      makeMember(ACTIVE_JUNIOR),
      makeMember(ARCHIVED_JUNIOR),
    ])

    await svc.createMonthlySalaries('2099-12')

    // Asserted on the receivers actually written, not on a call count: the
    // point is WHICH junior got the row.
    expect(insertedValues.map((v) => v['receiverId'])).toEqual(['jr-active'])
    expect(insertedValues).toHaveLength(1)
    expect(insertedValues[0]).toMatchObject({
      type: 'SALARY',
      status: 'PENDING',
      amount: '900',
      salaryMonth: '2099-12',
    })
  })

  it('accrues only for JUNIORs — a SENIOR on the same project gets nothing here', async () => {
    // The role guard shares the line the archival term was added to, and until
    // this test existed nothing in the unit suite exercised it: the mutation
    // gate reported `user.role !== 'JUNIOR'` → `false` as a SURVIVOR. A senior's
    // money comes through project income and payouts, never through this loop
    // (which is also why their `monthlySalary` being set must not matter).
    const { svc, insertedValues } = makeCronService([
      makeMember(NON_JUNIOR_MEMBER),
      makeMember(ACTIVE_JUNIOR),
    ])

    await svc.createMonthlySalaries('2099-12')

    expect(insertedValues.map((v) => v['receiverId'])).toEqual(['jr-active'])
  })

  it('skips a membership whose user did not resolve, without crashing the run', async () => {
    // Same reason: the `!user` guard was uncovered, so weakening it survived.
    // A membership row pointing at a missing user must be skipped quietly — the
    // whole monthly run must not die on one broken row.
    const { svc, insertedValues } = makeCronService([
      {
        leftAt: null,
        user: null,
        project: { id: 'proj-1', status: 'ACTIVE', financeSettings: null },
      },
      makeMember(ACTIVE_JUNIOR),
    ])

    await expect(svc.createMonthlySalaries('2099-12')).resolves.toBeUndefined()
    expect(insertedValues.map((v) => v['receiverId'])).toEqual(['jr-active'])
  })

  // task-archive-pending-modal (AC9, owner decision 2026-08-19): archiving the
  // JUNIOR's SENIOR/DROP must NOT stop the JUNIOR's own salary. Composes two
  // independently-pinned facts into the one scenario AC9 asks to be shown
  // explicitly:
  //   (1) `UsersService.archive`'s SENIOR/DROP cascade no longer touches
  //       `project_members.leftAt` (pinned in users.archive.spec.ts /
  //       teams.archive.spec.ts) — so the membership below (`leftAt: null`,
  //       sitting on a `project.archivedAt` that IS set) is the REAL shape a
  //       junior's row has after that cascade, not a hypothetical fixture.
  //   (2) this loop's own filter is `isNull(projectMembers.leftAt)` PLUS
  //       `user.archivedAt` — it never reads `project.archivedAt` at all.
  // Together: a junior on a project whose SENIOR/DROP just got archived keeps
  // accruing "on general grounds" — no special-case code needed, because
  // nothing here was ever coupled to the project's own archival state.
  it('AC9: a JUNIOR on a project whose senior/drop was JUST archived still accrues', async () => {
    const JUNIOR_ON_ARCHIVED_SENIORS_PROJECT = {
      ...ACTIVE_JUNIOR,
      id: 'jr-survivor',
    }
    const { svc, insertedValues } = makeCronService([
      {
        leftAt: null, // AC9: cascade left this untouched.
        user: JUNIOR_ON_ARCHIVED_SENIORS_PROJECT,
        project: {
          id: 'proj-of-archived-senior',
          status: 'ACTIVE',
          // The project itself WAS archived by the SENIOR/DROP cascade —
          // the point of this test is that this field is irrelevant here.
          archivedAt: new Date('2026-08-19T00:00:00.000Z'),
          financeSettings: null,
        },
      },
    ])

    await svc.createMonthlySalaries('2099-12')

    expect(insertedValues.map((v) => v['receiverId'])).toEqual(['jr-survivor'])
    expect(insertedValues[0]).toMatchObject({ type: 'SALARY', status: 'PENDING' })
  })
})
