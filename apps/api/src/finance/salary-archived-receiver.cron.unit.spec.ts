/**
 * task-finance-fix-wave1 / E-1 — the monthly cron gives no salary to an ARCHIVED employee. The rule
 * and why the WHERE clause is asserted as compiled SQL: salary-archived-receiver.unit.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'

import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { makeService } from './__test-helpers__/salary-month-gap-service'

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
          userAuditLog: { findMany: vi.fn().mockResolvedValue([]) },
        },
        insert: vi.fn(),
      },
    } as never

    return { svc: makeTransactionsService({ db }), usersFindMany }
  }

  it('both reads, HR and JUNIOR, bind the role AND an "archived_at is null" term', async () => {
    const { svc, usersFindMany } = makeCronService()

    await svc.createMonthlySalaries('2099-12')

    const reads = usersFindMany.mock.calls.map(([args]) => compileWhere(args.where))

    // The archivedAt term is the fix. Asserted on the compiled SQL text, because
    // `IS NULL` binds no parameter there is nothing else to observe.
    for (const { sql } of reads) expect(sql).toContain('"archived_at" is null')
    // The roles the cron is FOR must still be bound — a fix that narrowed the
    // query into selecting nobody would also "exclude archived employees".
    expect(reads.map(({ params }) => params)).toEqual([['HR'], ['JUNIOR']])
  })

  // AC9 (owner decision 2026-08-19): the archive of the JUNIOR's SENIOR/DROP archives the project
  // and leaves `project_members.leftAt` empty (users.archive.spec.ts). It must not stop the
  // JUNIOR's own salary.
  it('AC9: a JUNIOR on a project whose senior/drop was JUST archived still accrues', async () => {
    const { svc, insertedValues } = makeService({
      activeMembers: [
        {
          user: {
            id: 'jr-survivor',
            email: 'jr@test.com',
            displayName: 'Junior',
            monthlySalary: '300.00',
            createdAt: new Date('2025-01-10T09:00:00Z'),
          },
          project: {
            id: 'proj-of-archived-senior',
            name: 'Alpha',
            status: 'ACTIVE',
            archivedAt: new Date('2026-08-19T00:00:00Z'),
            financeSettings: null,
          },
        },
      ],
    })

    await svc.createMonthlySalaries('2099-12')

    expect(insertedValues.map((v) => v['receiverId'])).toEqual(['jr-survivor'])
    expect(insertedValues[0]).toMatchObject({ type: 'SALARY', status: 'PENDING', amount: '300.00' })
  })
})
