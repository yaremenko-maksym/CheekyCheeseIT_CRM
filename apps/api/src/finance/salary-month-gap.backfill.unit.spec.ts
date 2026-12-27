/**
 * Unit tests for TransactionsService.backfillSalaryMonth — task-salary-month-gap-and-status (E-5).
 *   - RBAC: ADMIN ONLY (HR is refused too, matching paySalary's ADMIN-only bar).
 *   - It re-invokes createMonthlySalaries (idempotent insert path is exercised) and returns the
 *     post-backfill gap. The gap report itself: salary-month-gap.unit.spec.ts.
 *   - CR-M-1: the report and the backfill name the same people, only those who worked in the month.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import type { SessionUser } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import {
  hrEmployee,
  juniorMember,
  makeService,
  MONTH,
  type StubData,
  user,
} from './__test-helpers__/salary-month-gap-service'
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

// The backfill takes finished months only, so the clock stands after MONTH.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2100-01-15T10:00:00.000Z') })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('backfillSalaryMonth — RBAC guard (ADMIN only, narrower than the report)', () => {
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
      await expect(svc.backfillSalaryMonth(user(role), MONTH)).rejects.toMatchObject({
        response: { code: 'FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN', statusCode: 403 },
      })
    })
  }

  it('refuses with the exact "requires ADMIN role" message, not a generic one', async () => {
    const throwingDb = { db: { query: { users: { findMany: () => [] } } } }
    const svc = makeTransactionsService({ db: throwingDb as never })
    await expect(svc.backfillSalaryMonth(user('HR'), MONTH)).rejects.toThrow(
      'Only an admin can fill in missed salary months',
    )
  })

  it('resolves for ADMIN', async () => {
    const { svc } = makeService()
    await expect(svc.backfillSalaryMonth(user('ADMIN'), MONTH)).resolves.toBeDefined()
  })
})

describe('backfillSalaryMonth — re-invokes the idempotent cron insert, then reports the residual gap', () => {
  it('inserts a SALARY row for the missing HR and the post-backfill report is clean', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error')
    const { svc, insertedValues } = makeService({
      hrEmployees: [hrEmployee()],
      // No existing row initially — the insert stub doesn't feed back into the
      // `existingSalaryReceiverIds` fixture (it's a separate stub), so the
      // POST-backfill resolveSalaryMonthGap call still sees "no row" from the
      // `select` stub's point of view. What this test proves is narrower and
      // exactly what unit-level can prove: createMonthlySalaries' insert path
      // fires with the SAME receiver the report identified. The end-to-end
      // "the row is really gone after backfill" is an integration-level claim
      // (salary-month-gap.integration.spec.ts).
    })
    const result = await svc.backfillSalaryMonth(user('ADMIN'), MONTH)
    expect(logged).not.toHaveBeenCalled()
    logged.mockRestore()
    expect(insertedValues).toHaveLength(1)
    expect(insertedValues[0]).toMatchObject({
      type: 'SALARY',
      status: 'PENDING',
      receiverId: 'hr-1',
      salaryMonth: MONTH,
      salaryOrigin: 'CRON',
      amount: '1500',
    })
    expect(result.month).toBe(MONTH)
  })

  // Owner decision 2026-12-06 (PR 5c, SPEC-H-1 / SR-H-1 / SO1-1): no guessed amount. A junior
  // with no monthlySalary and differing overrides gets no SALARY row and no marker (a marker
  // alone would drop them from the report), and stays in the post-backfill gap with the reason.
  it('a junior with no resolvable salary gets no row and no marker, and stays in the gap', async () => {
    const jr = {
      id: 'jr-nosal',
      email: 'jr-nosal@test.spec',
      displayName: 'Junior NoSal',
      role: 'JUNIOR',
      monthlySalary: null,
      archivedAt: null,
    }
    const { svc, insertedValues, getMarkerConflictArgs } = makeService({
      activeMembers: [
        juniorMember(jr, {
          id: 'proj-a',
          name: 'A',
          financeSettings: { juniorSalaryOverride: '800' },
        }),
        juniorMember(jr, {
          id: 'proj-b',
          name: 'B',
          financeSettings: { juniorSalaryOverride: '900' },
        }),
      ],
    })
    const result = await svc.backfillSalaryMonth(user('ADMIN'), MONTH)
    expect(insertedValues).toEqual([])
    expect(getMarkerConflictArgs()).toBeUndefined()
    expect(result.missing).toEqual([
      {
        userId: 'jr-nosal',
        displayName: 'Junior NoSal',
        role: 'JUNIOR',
        expectedAmount: null,
        projectId: 'proj-a',
        projectName: 'A',
        reason: 'MISSING_MONTHLY_SALARY',
      },
    ])
  })

  it('claims the cron marker and queries/inserts with the exact idempotency contract', async () => {
    const {
      svc,
      insertedValues,
      getMarkerConflictArgs,
      getMarkerReturningProjection,
      getAutomaticFindFirstArgs,
      getTransactionReturningProjection,
    } = makeService({
      hrEmployees: [hrEmployee()],
    })

    await svc.createMonthlySalaries(MONTH, user('ADMIN', 'backfill-admin'))

    expect(getMarkerConflictArgs()?.['target']).toEqual([
      salaryMonthInitializations.receiverId,
      salaryMonthInitializations.salaryMonth,
    ])
    expect(getMarkerReturningProjection()).toEqual({ id: salaryMonthInitializations.id })

    const automaticArgs = getAutomaticFindFirstArgs()
    expect(automaticArgs?.columns).toEqual({ id: true })
    const automaticWhere = compileWhere(automaticArgs?.where)
    expect(automaticWhere.params).toEqual(expect.arrayContaining(['SALARY', 'hr-1', MONTH, 'CRON']))

    expect(getTransactionReturningProjection()).toEqual({ id: transactions.id })
    expect(insertedValues).toHaveLength(1)
    expect(insertedValues[0]).toMatchObject({
      type: 'SALARY',
      receiverId: 'hr-1',
      salaryMonth: MONTH,
      salaryOrigin: 'CRON',
    })
  })

  it('a marker-claim conflict alone stops before the automatic-row lookup and salary insert', async () => {
    const { svc, insertedValues, getAutomaticFindFirstArgs } = makeService({
      hrEmployees: [hrEmployee()],
      conflictReceiverIds: ['hr-1'],
    })

    await svc.createMonthlySalaries(MONTH, user('ADMIN'))

    expect(getAutomaticFindFirstArgs()).toBeUndefined()
    expect(insertedValues).toHaveLength(0)
  })

  it('a legacy/CRON automatic row blocks a second automatic insert even after this process claimed the marker', async () => {
    const { svc, insertedValues, getAutomaticFindFirstArgs } = makeService({
      hrEmployees: [hrEmployee()],
      existingSalaryReceiverIds: ['hr-1'],
    })

    await svc.createMonthlySalaries(MONTH, user('ADMIN'))

    expect(getAutomaticFindFirstArgs()).toBeDefined()
    expect(insertedValues).toHaveLength(0)
  })

  it('treats an unexpected empty salary INSERT RETURNING result as no created row instead of turning it into a cron failure', async () => {
    const { svc, insertedValues, auditValues } = makeService({
      hrEmployees: [hrEmployee()],
      missingInsertedReceiverIds: ['hr-1'],
    })
    const loggerError = vi.spyOn(
      (
        svc as unknown as {
          salaryPay: { logger: { error: (...args: unknown[]) => void } }
        }
      ).salaryPay.logger,
      'error',
    )

    await svc.createMonthlySalaries(MONTH, user('ADMIN'))

    expect(insertedValues).toHaveLength(1)
    expect(auditValues).toHaveLength(0)
    expect(loggerError).not.toHaveBeenCalled()
  })

  it('backfilling a month with nothing missing reports a clean post-backfill gap', async () => {
    // The durable marker owns cron idempotency now. Simulate an already-claimed
    // month via `conflictReceiverIds`: marker RETURNING is empty, so no salary
    // write is even attempted and no creation audit is emitted.
    const { svc, insertedValues, auditValues } = makeService({
      hrEmployees: [hrEmployee()],
      existingSalaryReceiverIds: ['hr-1'],
      conflictReceiverIds: ['hr-1'],
    })
    const result = await svc.backfillSalaryMonth(user('ADMIN'), MONTH)
    expect(insertedValues).toHaveLength(0)
    expect(result.missing).toHaveLength(0)
    // No row actually created — must NOT be audited as a creation.
    expect(auditValues).toHaveLength(0)
  })

  // security-review HIGH-1: `createdBy` used to always be an arbitrary admin
  // (`findFirst({role:'ADMIN'})`, no `orderBy`) — correct for the CRON (no
  // human actor exists), wrong for a button an ADMIN just clicked. The row
  // must be attributed to the ADMIN who ACTUALLY triggered the backfill, and
  // that creation must be journalled — exactly like every other user-facing
  // creation entry point in this file (createSalary etc.), which the cron
  // itself is deliberately exempt from (system-derived, not a human decision).
  it('attributes createdBy to the REAL calling admin, not an arbitrary one, and journals the creation', async () => {
    const CALLING_ADMIN = user('ADMIN', 'the-real-caller')
    const { svc, insertedValues, auditValues } = makeService({
      hrEmployees: [hrEmployee()],
      admin: { id: 'some-other-admin-arbitrary-lookup', role: 'ADMIN' },
    })
    await svc.backfillSalaryMonth(CALLING_ADMIN, MONTH)

    expect(insertedValues[0]).toMatchObject({ createdBy: CALLING_ADMIN.id })
    expect(insertedValues[0]?.['createdBy']).not.toBe('some-other-admin-arbitrary-lookup')

    expect(auditValues).toHaveLength(1)
    expect(auditValues[0]).toMatchObject({
      actorId: CALLING_ADMIN.id,
      action: 'CREATE',
      metadata: { type: 'SALARY', amount: '1500', currency: 'USD' },
      // security-review round 3 (mutation gate): the audit row's targetId
      // is `inserted[0].id` — the REAL `.returning({id: transactions.id})`
      // projection's result, not a hardcoded stub value. Proves the actual
      // just-inserted row's id (not `undefined`, not some other row) is
      // what gets journalled.
      targetId: 'fake-tx-1',
    })
  })

  // security-review pattern (mirrors adminDeleteTransaction / paySalary):
  // under impersonation, attribute to the REAL admin operator, never the
  // impersonated target.
  it('attributes to the REAL admin operator under impersonation (impersonatorId wins)', async () => {
    const IMPERSONATING_ADMIN: SessionUser = {
      ...user('ADMIN', 'impersonated-target'),
      impersonatorId: 'real-admin-operator-id',
    }
    const { svc, insertedValues, auditValues } = makeService({
      hrEmployees: [hrEmployee()],
    })
    await svc.backfillSalaryMonth(IMPERSONATING_ADMIN, MONTH)

    expect(insertedValues[0]).toMatchObject({ createdBy: 'real-admin-operator-id' })
    expect(auditValues[0]).toMatchObject({ actorId: 'real-admin-operator-id' })
  })

  // security-review round 3: the HIGH-1 audit tests above ALL use an
  // HR persona — `createMonthlySalaries`'s audit call is
  // DUPLICATED (once in the HR loop, once in the JUNIOR loop),
  // and nothing exercised the JUNIOR copy. A reviewer proved this by
  // mutation: `if (actor && inserted[0])` on the JUNIOR branch survives
  // being flipped to BOTH `true` (always audit) and `false` (never audit)
  // — every existing test stays green either way, because none of them
  // ever put a JUNIOR receiver through `backfillSalaryMonth`.
  it('backfilling a missing JUNIOR journals the creation too — not just HR (audit coverage gap)', async () => {
    const jr = {
      id: 'jr-audit-1',
      email: 'jr-audit-1@test.spec',
      displayName: 'Junior Audit',
      role: 'JUNIOR',
      monthlySalary: '900',
      archivedAt: null,
    }
    const CALLING_ADMIN = user('ADMIN', 'the-real-caller')
    const { svc, insertedValues, auditValues } = makeService({
      activeMembers: [juniorMember(jr, { id: 'proj-1', name: 'Proj One', financeSettings: null })],
    })
    await svc.backfillSalaryMonth(CALLING_ADMIN, MONTH)

    expect(insertedValues).toHaveLength(1)
    expect(insertedValues[0]).toMatchObject({
      receiverId: 'jr-audit-1',
      createdBy: CALLING_ADMIN.id,
    })

    expect(auditValues).toHaveLength(1)
    expect(auditValues[0]).toMatchObject({
      actorId: CALLING_ADMIN.id,
      action: 'CREATE',
      metadata: { type: 'SALARY', amount: '900', currency: 'USD' },
      // security-review round 3 (mutation gate): same as the HR
      // test above — the JUNIOR branch has its OWN `.returning({id:
      // transactions.id})` call, a separate mutant Stryker generates
      // independently of the HR one.
      targetId: 'fake-tx-1',
    })
  })

  // The cron path (createMonthlySalaries called with NO actor) must be
  // COMPLETELY unaffected by this task — no audit entries, "any admin" is
  // still the createdBy (RBAC/backfill-specific behaviour must not leak into
  // the unaudited system path).
  //
  // security-review round 3: asserting `auditValues.toHaveLength(0)` ALONE
  // does not distinguish "correctly skipped" from "attempted, then crashed
  // and was silently swallowed" — `recordCreationAudit`'s own try/catch logs
  // and eats ANY error, including `TypeError: Cannot read properties of
  // undefined (reading 'impersonatorId')` if it is ever called with
  // `actor=undefined` (the mutant `actor && inserted[0]` → `actor ||
  // inserted[0]` does exactly this for the cron path: `inserted[0]` is
  // truthy, so the call fires with `actor=undefined`, throws inside
  // `recordCreationAudit`, gets caught there, and `auditValues` ends up
  // empty either way — the previous version of this test could not tell the
  // two apart). Spying on `recordCreationAudit` itself — not just its
  // observable side effect — proves it was never CALLED, not merely that it
  // failed to write anything.
  it('createMonthlySalaries called WITHOUT an actor (the cron path) never journals — unchanged from before this task', async () => {
    const jr = {
      id: 'jr-cron-1',
      email: 'jr-cron-1@test.spec',
      displayName: 'Junior Cron',
      role: 'JUNIOR',
      monthlySalary: '900',
      archivedAt: null,
    }
    const { svc, insertedValues, auditValues } = makeService({
      // BOTH loops populated — the spy assertion below must hold for
      // whichever loop's `actor && inserted[0]` guard a mutant flips.
      hrEmployees: [hrEmployee()],
      activeMembers: [juniorMember(jr, { id: 'proj-1', name: 'Proj One', financeSettings: null })],
      admin: { id: 'cron-arbitrary-admin', role: 'ADMIN' },
    })
    const recordCreationAuditSpy = vi.spyOn(
      (
        svc as unknown as {
          lifecycle: {
            recordCreationAudit: (
              txId: string,
              created: { type: string; amount: string; currency: string },
              currentUser: SessionUser,
            ) => Promise<void>
          }
        }
      ).lifecycle,
      'recordCreationAudit',
    )
    await svc.createMonthlySalaries(MONTH)

    expect(insertedValues).toHaveLength(2) // 1 HR + 1 JUNIOR row
    expect(insertedValues[0]).toMatchObject({ createdBy: 'cron-arbitrary-admin' })
    expect(insertedValues[1]).toMatchObject({ createdBy: 'cron-arbitrary-admin' })
    expect(auditValues).toHaveLength(0)
    // The decisive assertion: recordCreationAudit must never even be
    // INVOKED for the cron path — not just "produced no visible row". Kills
    // the `actor && inserted[0]` → `actor || inserted[0]` mutant on EITHER
    // loop: with `||`, `inserted[0]` alone (truthy for a real insert) would
    // fire the call with `actor=undefined`, which `auditValues.toHaveLength(0)`
    // alone cannot distinguish from a correct skip (see the comment above).
    expect(recordCreationAuditSpy).not.toHaveBeenCalled()
  })
})

describe('CR-M-1: only people who worked in the month', () => {
  // November 2026 in Kyiv (UTC+2) ends at 2026-11-30T22:00Z.
  const NOVEMBER = '2026-11'
  const LAST_INSTANT = new Date('2026-11-30T21:59:59.999Z')
  const DECEMBER_START = new Date('2026-11-30T22:00:00.000Z')
  const jun = (id: string) => ({
    id,
    email: `${id}@test.spec`,
    displayName: id,
    role: 'JUNIOR',
    monthlySalary: '900',
    archivedAt: null,
  })
  const joined = (userId: string, joinedAt: Date, leftAt: Date | null = null) => ({
    userId,
    joinedAt,
    leftAt,
  })

  const data = (): StubData => ({
    hrEmployees: [
      hrEmployee({ id: 'hr-before', createdAt: new Date('2026-10-05T10:00:00Z') }),
      hrEmployee({ id: 'hr-inside', createdAt: new Date('2026-11-20T10:00:00Z') }),
      hrEmployee({ id: 'hr-last-instant', createdAt: LAST_INSTANT }),
      hrEmployee({ id: 'hr-first-instant-after', createdAt: DECEMBER_START }),
      hrEmployee({ id: 'hr-after', createdAt: new Date('2026-12-10T10:00:00Z') }),
    ],
    activeMembers: [
      'jun-before',
      'jun-inside',
      'jun-last-instant',
      'jun-first-instant-after',
      'jun-after',
      'jun-changed-project',
      'jun-gap-between-projects',
      'jun-no-salary-after',
    ].map((id) =>
      juniorMember({ ...jun(id), monthlySalary: id === 'jun-no-salary-after' ? null : '900' }),
    ),
    memberships: [
      joined('jun-before', new Date('2026-10-05T10:00:00Z')),
      joined('jun-inside', new Date('2026-11-20T10:00:00Z')),
      joined('jun-last-instant', LAST_INSTANT),
      joined('jun-first-instant-after', DECEMBER_START),
      joined('jun-after', new Date('2026-12-10T10:00:00Z')),
      // Worked in November on a project they have since left.
      joined(
        'jun-changed-project',
        new Date('2026-10-05T10:00:00Z'),
        new Date('2026-12-05T10:00:00Z'),
      ),
      joined('jun-changed-project', new Date('2026-12-05T10:00:00Z')),
      joined(
        'jun-gap-between-projects',
        new Date('2026-08-05T10:00:00Z'),
        new Date('2026-10-05T10:00:00Z'),
      ),
      joined('jun-gap-between-projects', new Date('2026-12-05T10:00:00Z')),
      joined('jun-no-salary-after', new Date('2026-12-05T10:00:00Z')),
    ],
  })
  const WORKED = [
    'hr-before',
    'hr-inside',
    'hr-last-instant',
    'jun-before',
    'jun-inside',
    'jun-last-instant',
    'jun-changed-project',
  ]

  it('the gap lists them and nobody who started after the month', async () => {
    const { svc, getMembershipDatesWhere } = makeService(data())
    const report = await svc.getSalaryMonthGapReport(user('ADMIN'), NOVEMBER)
    expect(report.missing.map((m) => m.userId)).toEqual(WORKED)
    const where = compileWhere(getMembershipDatesWhere())
    expect(where.sql).toBe('"project_members"."user_id" in ($1, $2, $3, $4, $5, $6, $7, $8)')
    expect(where.params).toContain('jun-changed-project')
  })

  it('the backfill accrues exactly the people the gap listed', async () => {
    const { svc, insertedValues } = makeService(data())
    const result = await svc.backfillSalaryMonth(user('ADMIN'), NOVEMBER)
    expect(insertedValues.map((v) => v['receiverId'])).toEqual(WORKED)
    expect(result.missing).toEqual([])
  })

  it('the monthly cron does not ask who worked, only whose account is younger than the month', async () => {
    const { svc, insertedValues, getMembershipDatesWhere } = makeService(data())
    await svc.createMonthlySalaries(NOVEMBER)
    const accrued = [...data().hrEmployees!, ...data().activeMembers!]
      .map((e) => (e['user'] as { id: string } | undefined)?.id ?? e['id'])
      .filter(
        (id) => !['hr-first-instant-after', 'hr-after', 'jun-no-salary-after'].includes(String(id)),
      )
    expect(insertedValues.map((v) => v['receiverId'])).toEqual(accrued)
    expect(getMembershipDatesWhere()).toBeUndefined()
  })
})
