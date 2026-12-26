/**
 * Unit tests for TransactionsService.getSalaryMonthGapReport —
 * task-salary-month-gap-and-status (E-5). Siblings over the same double:
 * salary-month-gap.backfill.unit.spec.ts (backfillSalaryMonth) and
 * salary-month-gap.parts.unit.spec.ts (getSalaryParts).
 *
 * Before this task neither the report nor the backfill existed (`git show origin/main:apps/api/src/
 * finance/transactions.service.ts | grep -c getSalaryMonthGapReport` → 0) —
 * `createMonthlySalaries` (the cron) was the ONLY way to see who has a salary
 * this month, and it only ever wrote, never reported. That IS the RED state
 * these tests prove GREEN against: a missed/failed cron month had no way to
 * be observed.
 *
 * The population math (who is "expected") is deterministic JS over rows read
 * via the Drizzle relational-query API, the SAME shape income-compliance.unit
 * .spec.ts / senior-summary.unit.spec.ts already unit-test at — no Postgres
 * needed. What "existing" means (a real non-deleted SALARY row) is exercised
 * against Postgres separately in salary-month-gap.integration.spec.ts.
 *
 * mutation-gate (AC6): a stub whose `findMany`/`where` executor ignores the
 * arguments it was called with and just returns canned rows regardless is
 * blind to THAT query's own shape (same limitation documented in
 * income-compliance.unit.spec.ts / drizzle-where-introspection.ts). Where the
 * gate found that blind spot here — the JUNIOR relational `with` shape, the
 * existing-rows `select` projection, and the `receiverIds` actually bound
 * into the `where` — `makeService` (__test-helpers__/salary-month-gap-service.ts)
 * CAPTURES the real argument (a real
 * Drizzle AST/plain object, only the executor is stubbed) and the relevant
 * `it` asserts on it directly, via `compileWhere`/`collectParamValues`.
 *
 * Covers:
 *   - RBAC: getSalaryMonthGapReport → ADMIN only, 403 for everyone
 *     else BEFORE any DB access (with the exact refusal message pinned, not
 *     just instanceof).
 *   - AC5 positive: HR with monthlySalary set and no row this
 *     month → appears in `missing`.
 *   - AC5 positive: JUNIOR on an active membership with a resolved salary
 *     (override or default) and no row → appears in `missing`, carrying
 *     projectId/projectName.
 *   - AC5 negative: HR with monthlySalary set but an EXISTING row
 *     → excluded.
 *   - No monthlySalary configured (HR or JUNIOR) → listed with a reason.
 *   - AC5 negative ("law says they shouldn't be there"): archived JUNIOR →
 *     excluded. Non-eligible role on a project membership (e.g. SENIOR) →
 *     excluded.
 *   - The empty-population early return (nobody eligible at all this month).
 */
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import {
  hrEmployee,
  juniorMember,
  makeService,
  MONTH,
  user,
} from './__test-helpers__/salary-month-gap-service'

describe('getSalaryMonthGapReport — RBAC guard', () => {
  const forbiddenRoles: SessionUser['role'][] = ['SENIOR', 'JUNIOR', 'HR', 'DROP']

  for (const role of forbiddenRoles) {
    it(`throws ForbiddenException for ${role} (before any DB access)`, async () => {
      const throwingDb = {
        db: {
          query: {
            users: {
              findMany: () => {
                throw new Error('DB must not be queried for forbidden roles')
              },
            },
          },
        },
      }
      const svc = makeTransactionsService({ db: throwingDb as never })
      await expect(svc.getSalaryMonthGapReport(user(role), MONTH)).rejects.toMatchObject({
        response: { code: 'FINANCE_SALARY_MONTH_GAP_FORBIDDEN', statusCode: 403 },
      })
    })
  }

  it('refuses with the exact "ADMIN" message, not a generic one', async () => {
    const throwingDb = { db: { query: { users: { findMany: () => [] } } } }
    const svc = makeTransactionsService({ db: throwingDb as never })
    await expect(svc.getSalaryMonthGapReport(user('SENIOR'), MONTH)).rejects.toThrow(
      'Only an admin can see the missed salary months report',
    )
  })

  it('resolves for ADMIN', async () => {
    const { svc } = makeService()
    await expect(svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)).resolves.toBeDefined()
  })
})

describe('getSalaryMonthGapReport — AC5: exactly the configured-and-missing, never who legitimately has none', () => {
  it('nobody eligible at all this month → { month, missing: [] } WITHOUT querying existing rows (the early-return branch)', async () => {
    const { svc, getSelectCallCount } = makeService({
      hrAccountantEmployees: [],
      activeMembers: [],
    })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report).toEqual({ month: MONTH, missing: [] })
    // With nobody expected, `[].filter(...)` would ALSO end up `[]` even if
    // the early return were removed — a stub whose `.where()` ignores its
    // argument can't tell "queried with an empty receiverIds list" from
    // "never queried at all". Asserting the call count is what actually pins
    // the early return (kills `if (expected.length === 0)` → `if (false)`).
    expect(getSelectCallCount()).toBe(0)
  })

  it('an HR with monthlySalary set and no row this month is missing', async () => {
    const { svc } = makeService({ hrAccountantEmployees: [hrEmployee()] })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.month).toBe(MONTH)
    expect(report.missing).toHaveLength(1)
    expect(report.missing[0]).toMatchObject({
      userId: 'hr-1',
      displayName: 'HR One',
      role: 'HR',
      expectedAmount: 1500,
      projectId: null,
      projectName: null,
    })
  })

  it('an HR with monthlySalary set but an EXISTING row this month is NOT missing', async () => {
    const { svc } = makeService({
      hrAccountantEmployees: [hrEmployee()],
      existingSalaryReceiverIds: ['hr-1'],
    })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.missing).toHaveLength(0)
  })

  // Backlog 504: flipped. Before, an HR without a salary was left out silently, unlike a junior.
  it('an HR WITHOUT monthlySalary configured is missing with reason MISSING_MONTHLY_SALARY', async () => {
    const { svc } = makeService({
      hrAccountantEmployees: [hrEmployee({ id: 'hr-2', monthlySalary: null })],
    })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.missing).toEqual([
      expect.objectContaining({
        userId: 'hr-2',
        role: 'HR',
        expectedAmount: null,
        reason: 'MISSING_MONTHLY_SALARY',
      }),
    ])
  })

  it('a JUNIOR on an active project with a resolved salary and no row is missing, with project context', async () => {
    const jr = {
      id: 'jr-1',
      email: 'jr-1@test.spec',
      displayName: 'Junior One',
      role: 'JUNIOR',
      monthlySalary: '900',
      archivedAt: null,
    }
    const { svc } = makeService({
      activeMembers: [juniorMember(jr, { id: 'proj-1', name: 'Proj One', financeSettings: null })],
    })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.missing).toEqual([
      {
        userId: 'jr-1',
        displayName: 'Junior One',
        role: 'JUNIOR',
        expectedAmount: 900,
        projectId: 'proj-1',
        projectName: 'Proj One',
        reason: null,
      },
    ])
  })

  it('a JUNIOR project override wins over the user default', async () => {
    const jr = {
      id: 'jr-2',
      email: 'jr-2@test.spec',
      displayName: 'Junior Two',
      role: 'JUNIOR',
      monthlySalary: '900',
      archivedAt: null,
    }
    const { svc } = makeService({
      activeMembers: [
        juniorMember(jr, {
          id: 'proj-2',
          name: 'Proj Two',
          financeSettings: { juniorSalaryOverride: '1234' },
        }),
      ],
    })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.missing[0]?.expectedAmount).toBe(1234)
  })

  // security-review round 3 (mutation gate): MED-2's dedup guard
  // (`seenReceiverIds`) previously had ONLY integration-level coverage
  // (salary-month-gap.integration.spec.ts, real Postgres) — invisible to
  // the mutation gate, which never runs integration specs. Mutating
  // `seenReceiverIds.has(user.id)` to `false` (never skip an already-seen
  // receiver) survived every unit test in this file. Pinned directly here:
  // a JUNIOR on TWO active project memberships must appear exactly ONCE in
  // `missing`, carrying ONE resolved amount (PR 5c AC 2) — matching
  // what the unique index would let the cron actually write (measured +21%
  // inflation on real data before this fix).
  it('MED-2: a JUNIOR on TWO active project memberships is counted exactly ONCE, not twice', async () => {
    const jr = {
      id: 'jr-multi',
      email: 'jr-multi@test.spec',
      displayName: 'Junior Multi',
      role: 'JUNIOR',
      monthlySalary: '900',
      archivedAt: null,
    }
    const { svc } = makeService({
      activeMembers: [
        juniorMember(jr, {
          id: 'proj-multi-a',
          name: 'Proj Multi A',
          financeSettings: { juniorSalaryOverride: '1234' },
        }),
        juniorMember(jr, {
          id: 'proj-multi-b',
          name: 'Proj Multi B',
          financeSettings: { juniorSalaryOverride: '5678' },
        }),
      ],
    })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    const entries = report.missing.filter((m) => m.userId === 'jr-multi')
    expect(entries).toHaveLength(1)
    // Manager-role plan PR 5c, AC 2: the overrides differ, so the amount is the
    // junior's monthlySalary (900) — never 1234 / 5678 alone and never their sum.
    // The project stays the first membership in iteration order.
    expect(entries[0]?.expectedAmount).toBe(900)
    expect(entries[0]?.projectId).toBe('proj-multi-a')
  })

  it('an ARCHIVED junior is NEVER missing (legitimately absent — a re-opened membership must not count)', async () => {
    const jr = {
      id: 'jr-archived',
      email: 'jr-archived@test.spec',
      displayName: 'Junior Archived',
      role: 'JUNIOR',
      monthlySalary: '900',
      archivedAt: new Date('2026-01-01T00:00:00.000Z'),
    }
    const { svc } = makeService({ activeMembers: [juniorMember(jr)] })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.missing).toHaveLength(0)
  })

  // Owner decision 2026-12-06 (PR 5c, SPEC-H-1 / SR-H-1): flipped. Before, a junior with no
  // override and no user default was skipped silently; now no row is written and the junior is
  // listed with no amount and reason MISSING_MONTHLY_SALARY ("every junior MUST have a salary").
  it('a JUNIOR with no resolved salary (no override, no user default) is missing with reason MISSING_MONTHLY_SALARY', async () => {
    const jr = {
      id: 'jr-nosalary',
      email: 'jr-nosalary@test.spec',
      displayName: 'Junior NoSalary',
      role: 'JUNIOR',
      monthlySalary: null,
      archivedAt: null,
    }
    const { svc } = makeService({ activeMembers: [juniorMember(jr)] })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.missing).toEqual([
      {
        userId: 'jr-nosalary',
        displayName: 'Junior NoSalary',
        role: 'JUNIOR',
        expectedAmount: null,
        projectId: 'proj-1',
        projectName: 'Proj One',
        reason: 'MISSING_MONTHLY_SALARY',
      },
    ])
  })

  it('a non-JUNIOR on a project membership (e.g. SENIOR) is NEVER counted here', async () => {
    const senior = {
      id: 'sr-1',
      email: 'sr-1@test.spec',
      displayName: 'Senior One',
      role: 'SENIOR',
      monthlySalary: '5000',
      archivedAt: null,
    }
    const { svc } = makeService({ activeMembers: [juniorMember(senior)] })
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(report.missing).toHaveLength(0)
  })

  // security-review HIGH-2: this test used to pin a HARD-CODED "current UTC
  // month" default — which was ITSELF the bug (the cron never touches the
  // current month; see salary-month.util.ts), so the test PINNED the
  // regression instead of catching it. Rewritten to assert MATCH-TO-CRON via
  // the SAME shared resolver `SalaryCronService` uses, so a future shift in
  // what the cron targets and a drift in the report's default can never
  // silently diverge again — changing the cron's month resolver would move
  // BOTH sides of this assertion together, keeping the test green for the
  // RIGHT reason instead of the wrong one.
  // security-review round 3: the PREVIOUS version of this test compared
  // `report.month` against a SECOND, independent call to
  // `previousSalaryMonthKey()` — a tautology mutation testing caught
  // (`salary-month.util.ts` mutation score 0.00%, survives `BlockStatement
  // → {}`: gut the function to always return `undefined`, and
  // `expect(undefined).toBe(undefined)` still passes). A test must pin a
  // VALUE, not the equality of two calls to the same function. Fixed by
  // fixing the system clock to a literal, hardcoded date and asserting a
  // literal, hardcoded month string — no call to `previousSalaryMonthKey()`
  // anywhere in this test.
  it('defaults `month` to a LITERAL previous-month string for a fixed clock (not a second call to previousSalaryMonthKey)', async () => {
    vi.useFakeTimers()
    try {
      // 2026-08-15 (any day in August) → the cron/report both target July.
      vi.setSystemTime(new Date(2026, 7, 15))
      const { svc } = makeService({ hrAccountantEmployees: [hrEmployee()] })
      const report = await svc.getSalaryMonthGapReport(user('ADMIN'))
      expect(report.month).toBe('2026-07')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the default month is NEVER the current calendar month (the cron has not touched it yet) — literal fixed-clock proof', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 7, 15))
      const { svc } = makeService({ hrAccountantEmployees: [hrEmployee()] })
      const report = await svc.getSalaryMonthGapReport(user('ADMIN'))
      expect(report.month).not.toBe('2026-08')
      expect(report.month).toBe('2026-07')
    } finally {
      vi.useRealTimers()
    }
  })

  // security-review round 3 (bidirectional-invariant gap): the two tests
  // above only prove the REPORT tracks previousSalaryMonthKey() — they say
  // NOTHING about whether the CRON's real handler does too. A reviewer
  // proved this gap by hand: diverging `SalaryCronService.handleMonthlySalaries`
  // from the shared resolver left this file's OWN idempotency spec
  // (salary-cron-idempotency.integration.spec.ts, which calls
  // `createMonthlySalaries(MONTH)` directly, bypassing the handler) 100%
  // green — the "cannot drift apart" guarantee rested entirely on both call
  // sites importing the same function, not on any test enforcing it. The
  // CRON side of this invariant is pinned in `salary-cron-error-handling.spec.ts`
  // ("handleMonthlySalaries computes the previous month...") — that test
  // drives the REAL `handleMonthlySalaries()` handler (not a direct
  // `createMonthlySalaries(month)` call) and pins the literal month it
  // computes and passes on.

  // mutation-gate: pins the JUNIOR resolver's relational-query SHAPE itself —
  // a stub that ignores `findMany`'s arguments and returns canned rows
  // regardless cannot tell an emptied `with` from the real one.
  it('resolveJuniorSalaryPopulation requests the isNull(leftAt) filter and the user+project(+financeSettings) relational shape', async () => {
    const { svc, getProjectMembersArgs } = makeService({ activeMembers: [] })
    await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    const args = getProjectMembersArgs()
    expect(args).toBeDefined()
    const { sql } = compileWhere(args!.where)
    expect(sql).toContain('"left_at" is null')
    expect(args!.with).toEqual({ user: true, project: { with: { financeSettings: true } } })
  })

  // mutation-gate: pins that the "existing SALARY rows" read actually scopes
  // by type/month/receiverIds AND projects only `receiverId` — a stub whose
  // `.where()` ignores its argument cannot tell `receiverIds.map(() =>
  // undefined)` from the real ids, or `eq(type, 'SALARY')` from `eq(type,
  // '')`, or `.select({})` from `.select({ receiverId: ... })`.
  it('the existing-rows reads select only receiverId and scope both marker + automatic evidence to the expected month/receivers', async () => {
    const {
      svc,
      getSelectColumns,
      getExistingRowsWhere,
      getMarkerSelectColumns,
      getMarkerRowsWhere,
    } = makeService({
      hrAccountantEmployees: [hrEmployee(), hrEmployee({ id: 'hr-2', displayName: 'HR Two' })],
    })
    await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)

    expect(Object.keys(getSelectColumns() ?? {})).toEqual(['receiverId'])
    expect(Object.keys(getMarkerSelectColumns() ?? {})).toEqual(['receiverId'])

    const { sql, params } = compileWhere(getExistingRowsWhere())
    expect(sql).toContain('"type" = $1')
    expect(sql).toContain('"salary_month" = $2')
    expect(params).toContain('SALARY')
    expect(params).toContain(MONTH)
    expect(params).toContain('CRON')
    // The REAL receiver ids the resolver computed, not `undefined`×2 (kills
    // `expected.map(() => undefined)`). `compileWhere`'s own params list is
    // used here (not the generic `collectParamValues` walker) — that walker
    // recurses into `nonDeletedTransactions`' aliased-column proxies and
    // blows the call stack; `PgDialect().sqlToQuery()` handles the same view
    // correctly since it is the REAL code path that builds runnable SQL.
    expect(params).toEqual(expect.arrayContaining(['hr-1', 'hr-2']))

    const marker = compileWhere(getMarkerRowsWhere())
    expect(marker.params).toContain(MONTH)
    expect(marker.params).toEqual(expect.arrayContaining(['hr-1', 'hr-2']))
  })

  it('a durable initialization marker by itself excludes that receiver from the gap', async () => {
    const { svc } = makeService({
      hrAccountantEmployees: [hrEmployee()],
      conflictReceiverIds: ['hr-1'],
    })

    const result = await svc.getSalaryMonthGapReport(user('ADMIN'), MONTH)
    expect(result.missing).toEqual([])
  })
})
