/**
 * Unit tests for the finance audit follow-ups (2026-06-28) that are cleanly
 * stub-testable WITHOUT a live DB:
 *
 *   #6  adminUpdateTransaction — reject money-field edits on a settled
 *       company-funded debit (SALARY / EXPENSE / SENIOR_INCOME, PAID,
 *       fundingSource=COMPANY_ACCOUNT). Metadata edits + non-company-funded /
 *       non-PAID rows stay editable.
 *   #7  createMonthlySalaries — resolve ANY admin as the `createdBy` author
 *       (no longer hardcoded to MAKSYM_ID); log + return when none exists.
 *   #11 paySalary (ADMIN_PERSONAL) — the PENDING→PAID flip is atomic; a lost race
 *       (0 rows updated) throws and does NOT fire a second invoice.
 *
 * BIZ-18-fix: adminUpdateTransaction — change-based guard (presence-based regression)
 *   The frontend then sent amount+currency in every PATCH body, even for receipt-only edits.
 *   It now sends only the changed fields; the API still accepts unchanged ones.
 *   Guard must block ONLY if a money-defining field actually CHANGES (new value ≠ stored value).
 *   Float-safe comparison: both sides rounded to 6 decimal places.
 *
 * The flows that need real transactional / FOR-UPDATE semantics (#3 cascade, #5
 * multi-project lock) are covered by the integration specs.
 */
import { BadRequestException, Logger } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { makeTransactionsService } from './__test-helpers__/make-transactions-service'
import { compileWhere } from './__test-helpers__/drizzle-where-introspection'
import { liveReceiptSelect } from './__test-helpers__/live-receipt-select'
import { pendingObligations, salaryMonthInitializations, transactions } from '../database/schema'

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

function admin(id = 'admin-1'): SessionUser {
  return {
    id,
    role: 'ADMIN',
    displayName: 'Admin',
    email: 'admin@test.com',
    avatarUrl: null,
    locale: 'uk',
    avatarDocumentId: null,
    seniorSharePercent: 26,
  }
}

// ── #6: adminUpdateTransaction settled-company-funded guard ───────────────────
describe('adminUpdateTransaction — #6: settled company-funded edit guard', () => {
  function makeSvc(row: Record<string, unknown>) {
    const findOne = vi.fn().mockResolvedValue({ id: row.id })
    // security-review PR #456 (MED-1): adminUpdateTransaction's UPDATE now
    // chains `.returning(...)` and checks the affected row count — `updateSpy`
    // must resolve a non-empty array when called as the `.where()` step.
    const updateSpy = vi.fn().mockReturnValue({
      returning: () => Promise.resolve([{ id: row.id, currency: row.currency }]),
    })
    const dbStub = {
      db: {
        query: {
          transactions: { findFirst: () => Promise.resolve(row) },
        },
        update: () => ({ set: () => ({ where: updateSpy }) }),
        // MED-F (security-review round 4): the row write + registry claim now
        // share ONE transaction; run the callback against an equivalent handle
        // so `updateSpy` still observes the write.
        transaction: (cb: (dbtx: unknown) => Promise<unknown>) =>
          cb({
            select: liveReceiptSelect,
            update: () => ({ set: () => ({ where: updateSpy }) }),
            insert: () => ({ values: () => Promise.resolve() }),
          }),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    // findOne is called at the end of the happy path; stub it so the allowed
    // edits resolve without touching the real read.
    ;(svc as unknown as { findOne: typeof findOne }).findOne = findOne
    return { svc, updateSpy }
  }

  const settledSalary = {
    id: 'tx-1',
    type: 'SALARY',
    status: 'PAID',
    fundingSource: 'COMPANY_ACCOUNT',
    amount: '500',
    currency: 'USD',
    payoutRequestId: null,
    receiverId: 'emp-1',
    receiptDocumentId: null,
    receiptExternalUrl: null,
  }

  it('rejects an amount edit on a PAID company-funded SALARY', async () => {
    const { svc } = makeSvc(settledSalary)
    await expect(
      svc.adminUpdateTransaction('tx-1', { amount: 999 }, admin()),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW', statusCode: 400 },
    })
  })

  it('rejects a currency edit on a PAID company-funded EXPENSE', async () => {
    const { svc } = makeSvc({ ...settledSalary, type: 'EXPENSE' })
    await expect(
      svc.adminUpdateTransaction('tx-1', { currency: 'EUR' }, admin()),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_CURRENCY_LOCKED', statusCode: 400 },
    })
  })

  it('rejects a salaryMonth edit on a PAID company-funded SENIOR_INCOME', async () => {
    const { svc } = makeSvc({ ...settledSalary, type: 'SENIOR_INCOME' })
    await expect(
      svc.adminUpdateTransaction('tx-1', { salaryMonth: '2026-01' }, admin()),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_SALARY_MONTH_LOCKED', statusCode: 400 },
    })
  })

  it('ALLOWS a notes-only edit on a PAID company-funded SALARY (metadata not locked)', async () => {
    const { svc, updateSpy } = makeSvc(settledSalary)
    await expect(
      svc.adminUpdateTransaction('tx-1', { notes: 'hi' }, admin()),
    ).resolves.toBeDefined()
    expect(updateSpy).toHaveBeenCalled()
  })

  it('ALLOWS an amount edit on a PENDING company-funded SALARY (not settled)', async () => {
    const { svc, updateSpy } = makeSvc({ ...settledSalary, status: 'PENDING' })
    await expect(
      svc.adminUpdateTransaction('tx-1', { amount: 999 }, admin()),
    ).resolves.toBeDefined()
    expect(updateSpy).toHaveBeenCalled()
  })

  // BIZ-18: AC3 broadened the guard — ALL PAID transactions are now immutable
  // for money-defining fields (amount/currency/salaryMonth), not just
  // company-funded ones. A PAID admin-personal SALARY has already cleared
  // cash; retroactive amount edits would desync the ledger.
  it('BLOCKS an amount edit on a PAID admin-personal SALARY (BIZ-18 broadened guard)', async () => {
    const { svc } = makeSvc({ ...settledSalary, fundingSource: 'ADMIN_PERSONAL' })
    await expect(
      svc.adminUpdateTransaction('tx-1', { amount: 999 }, admin()),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW', statusCode: 400 },
    })
  })
})

describe('adminUpdateTransaction — multipart salary marker migration', () => {
  const automaticSalary = {
    id: 'salary-cron-1',
    type: 'SALARY',
    status: 'PENDING',
    fundingSource: null,
    amount: '500',
    currency: 'USD',
    payoutRequestId: null,
    receiverId: 'emp-1',
    receiverLabel: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    salaryMonth: '2026-01',
    salaryOrigin: 'CRON',
    notes: null,
    deletedAt: null,
    settledAmount: null,
  }

  function makeSalaryMoveSvc(
    row: Record<string, unknown>,
    opts: {
      targetClaimed?: boolean
      oldAutomaticEvidence?: boolean
      sourceUpdateMatched?: boolean
    } = {},
  ) {
    const markerInsertValues: Record<string, unknown>[] = []
    const markerDeleteWhere: unknown[] = []
    const oldEvidenceWhere: unknown[] = []
    const reclassificationValues: Record<string, unknown>[] = []
    const sourceUpdateWhere: unknown[] = []
    let markerConflictArgs: Record<string, unknown> | undefined
    let markerReturningProjection: Record<string, unknown> | undefined
    let oldEvidenceSelectProjection: Record<string, unknown> | undefined
    const findOne = vi.fn().mockResolvedValue({ id: row['id'] })

    const dbtx = {
      update: (table: unknown) => ({
        set: (setArg: Record<string, unknown>) => ({
          where: (whereArg: unknown) => {
            if (table === transactions && setArg['salaryOrigin'] === 'ADJUSTED') {
              reclassificationValues.push(setArg)
              return Promise.resolve(undefined)
            }
            if (table === transactions) sourceUpdateWhere.push(whereArg)
            return {
              returning: () =>
                Promise.resolve(opts.sourceUpdateMatched === false ? [] : [{ id: row['id'] }]),
            }
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: (values: Record<string, unknown>) => {
          if (table === salaryMonthInitializations) {
            markerInsertValues.push(values)
            return {
              onConflictDoNothing: (args: Record<string, unknown>) => {
                markerConflictArgs = args
                return {
                  returning: (projection: Record<string, unknown>) => {
                    markerReturningProjection = projection
                    return Promise.resolve(
                      opts.targetClaimed === false ? [] : [{ id: 'new-marker' }],
                    )
                  },
                }
              },
            }
          }
          return Promise.resolve(undefined)
        },
      }),
      select: (projection: Record<string, unknown>) => {
        oldEvidenceSelectProjection = projection
        return {
          from: (table: unknown) => {
            if (table !== transactions) throw new Error('unexpected select table')
            return {
              where: (whereArg: unknown) => ({
                // The edited row, re-read under its lock.
                for: () => ({ limit: () => Promise.resolve([row]) }),
                limit: () => {
                  oldEvidenceWhere.push(whereArg)
                  return Promise.resolve(opts.oldAutomaticEvidence ? [{ id: 'old-auto' }] : [])
                },
              }),
            }
          },
        }
      },
      delete: (table: unknown) => {
        if (table !== salaryMonthInitializations) throw new Error('unexpected delete table')
        return {
          where: (whereArg: unknown) => {
            markerDeleteWhere.push(whereArg)
            return Promise.resolve(undefined)
          },
        }
      },
    }

    const dbStub = {
      db: {
        query: {
          transactions: { findFirst: () => Promise.resolve(row) },
        },
        transaction: (cb: (tx: typeof dbtx) => Promise<unknown>) => cb(dbtx),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    ;(svc as unknown as { findOne: typeof findOne }).findOne = findOne
    return {
      svc,
      markerInsertValues,
      markerDeleteWhere,
      oldEvidenceWhere,
      reclassificationValues,
      sourceUpdateWhere,
      getMarkerConflictArgs: () => markerConflictArgs,
      getMarkerReturningProjection: () => markerReturningProjection,
      getOldEvidenceSelectProjection: () => oldEvidenceSelectProjection,
    }
  }

  it('moves cron-marker ownership when a legacy/CRON salary is corrected to another month', async () => {
    const {
      svc,
      markerInsertValues,
      markerDeleteWhere,
      oldEvidenceWhere,
      reclassificationValues,
      sourceUpdateWhere,
      getMarkerConflictArgs,
      getMarkerReturningProjection,
      getOldEvidenceSelectProjection,
    } = makeSalaryMoveSvc(automaticSalary)

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(markerInsertValues).toEqual([
      {
        receiverId: 'emp-1',
        salaryMonth: '2026-02',
        initializedBy: 'real-admin',
      },
    ])
    expect(getMarkerConflictArgs()?.['target']).toEqual([
      salaryMonthInitializations.receiverId,
      salaryMonthInitializations.salaryMonth,
    ])
    expect(getMarkerReturningProjection()).toEqual({ id: salaryMonthInitializations.id })
    expect(reclassificationValues).toHaveLength(0)
    expect(sourceUpdateWhere).toHaveLength(1)
    const sourceWhere = compileWhere(sourceUpdateWhere[0])
    expect(sourceWhere.sql).toContain('"salary_month" IS NOT DISTINCT FROM')
    expect(sourceWhere.sql).toContain('"salary_origin" IS NOT DISTINCT FROM')
    expect(sourceWhere.params).toEqual(
      expect.arrayContaining(['salary-cron-1', 'PENDING', '2026-01', 'CRON']),
    )
    expect(oldEvidenceWhere).toHaveLength(1)
    expect(getOldEvidenceSelectProjection()).toEqual({ id: transactions.id })
    expect(compileWhere(oldEvidenceWhere[0]).params).toEqual(
      expect.arrayContaining(['SALARY', 'emp-1', '2026-01', 'CRON']),
    )
    expect(markerDeleteWhere).toHaveLength(1)
    expect(compileWhere(markerDeleteWhere[0]).params).toEqual(['emp-1', '2026-01'])
  })

  // SR-795-M-1 / owner decision D-3 (task-retro-salary-ledger-integrity).
  // Until this task a MANUAL part owned no marker, so moving one was required
  // to leave every marker alone — that is what PR #868 pinned here. D-3 makes
  // the FIRST manual part of a receiver/month claim the marker, so the move has
  // to carry the marker across or the source month stays claimed with no salary
  // in it and cron skips it forever. What a manual part still never does is
  // change its own origin: its idempotency key and persisted creation intent
  // describe a manual request, and moving its month does not retract that.
  it('moving a MANUAL salary part migrates the marker but never reclassifies the row', async () => {
    const { svc, markerInsertValues, markerDeleteWhere, oldEvidenceWhere, reclassificationValues } =
      makeSalaryMoveSvc({ ...automaticSalary, salaryOrigin: 'MANUAL' }, { targetClaimed: false })

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(markerInsertValues).toEqual([
      { receiverId: 'emp-1', salaryMonth: '2026-02', initializedBy: 'real-admin' },
    ])
    expect(oldEvidenceWhere).toHaveLength(1)
    expect(markerDeleteWhere).toHaveLength(1)
    expect(compileWhere(markerDeleteWhere[0]).params).toEqual(['emp-1', '2026-01'])
    // The destination month was free, so there is nothing to reclassify for
    // ANY origin here; the MANUAL-specific guarantee is the next case.
    expect(reclassificationValues).toHaveLength(0)
  })

  it('a MANUAL part moved into an already-claimed month keeps MANUAL (never ADJUSTED)', async () => {
    const { svc, markerInsertValues, reclassificationValues } = makeSalaryMoveSvc(
      { ...automaticSalary, salaryOrigin: 'MANUAL' },
      { targetClaimed: true },
    )

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(markerInsertValues).toHaveLength(1)
    // A CRON row in this exact situation IS reclassified (the case above this
    // describe block asserts that), which is what makes the emptiness here a
    // statement about MANUAL rather than about the branch being unreachable.
    expect(reclassificationValues).toHaveLength(0)
  })

  it('a MANUAL part keeps the source marker when a sibling part still accounts for the month', async () => {
    const { svc, markerDeleteWhere, oldEvidenceWhere } = makeSalaryMoveSvc(
      { ...automaticSalary, salaryOrigin: 'MANUAL' },
      { targetClaimed: false, oldAutomaticEvidence: true },
    )

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(oldEvidenceWhere).toHaveLength(1)
    // CR-795-M-7: the evidence predicate now binds MANUAL as well as CRON, so a
    // manual sibling left behind in 2026-01 holds that month's marker.
    expect(compileWhere(oldEvidenceWhere[0]).params).toEqual(
      expect.arrayContaining(['SALARY', 'emp-1', '2026-01', 'MANUAL', 'CRON']),
    )
    expect(markerDeleteWhere).toHaveLength(0)
  })

  it('moving an ADJUSTED salary part never changes cron initialization markers', async () => {
    const { svc, markerInsertValues, markerDeleteWhere, oldEvidenceWhere, reclassificationValues } =
      makeSalaryMoveSvc({ ...automaticSalary, salaryOrigin: 'ADJUSTED' })

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(markerInsertValues).toHaveLength(0)
    expect(markerDeleteWhere).toHaveLength(0)
    expect(oldEvidenceWhere).toHaveLength(0)
    expect(reclassificationValues).toHaveLength(0)
  })

  it('treats a legacy NULL salary origin as automatic marker ownership', async () => {
    const { svc, markerInsertValues, markerDeleteWhere } = makeSalaryMoveSvc({
      ...automaticSalary,
      salaryOrigin: null,
    })

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(markerInsertValues).toHaveLength(1)
    expect(markerDeleteWhere).toHaveLength(1)
  })

  it('does not bind salary month/origin snapshots when a salary month is unchanged', async () => {
    const { svc, sourceUpdateWhere, markerInsertValues } = makeSalaryMoveSvc(automaticSalary)

    await svc.adminUpdateTransaction(automaticSalary.id, { notes: 'metadata only' }, admin())

    expect(sourceUpdateWhere).toHaveLength(1)
    const sourceWhere = compileWhere(sourceUpdateWhere[0])
    expect(sourceWhere.sql).not.toContain('"salary_month" IS NOT DISTINCT FROM')
    expect(sourceWhere.sql).not.toContain('"salary_origin" IS NOT DISTINCT FROM')
    expect(sourceWhere.sql).toContain('"notes" IS NOT DISTINCT FROM')
    // The guard must bind EXACTLY the three state predicates and the note as read, nothing else.
    // Asserting only the ABSENCE of the two patterns above leaves the
    // empty-array fallback unobserved: any extra element spread into `and(...)`
    // renders as a trailing unconstrained `and $n` (measured against the real
    // dialect), which widens the WHERE without matching either pattern.
    expect(sourceWhere.params).toEqual(['salary-cron-1', 'PENDING', null, automaticSalary.notes])
    expect(markerInsertValues).toHaveLength(0)
  })

  it('does not bind salary snapshots when a non-salary row changes salaryMonth', async () => {
    const { svc, sourceUpdateWhere, markerInsertValues } = makeSalaryMoveSvc({
      ...automaticSalary,
      type: 'EXPENSE',
      salaryOrigin: null,
    })

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(sourceUpdateWhere).toHaveLength(1)
    const sourceWhere = compileWhere(sourceUpdateWhere[0])
    expect(sourceWhere.sql).not.toContain('"salary_month" IS NOT DISTINCT FROM')
    expect(sourceWhere.sql).not.toContain('"salary_origin" IS NOT DISTINCT FROM')
    expect(markerInsertValues).toHaveLength(0)
  })

  it('reclassifies the moved row as ADJUSTED when the destination month marker was already claimed', async () => {
    const { svc, reclassificationValues } = makeSalaryMoveSvc(automaticSalary, {
      targetClaimed: false,
    })

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(reclassificationValues).toEqual([{ salaryOrigin: 'ADJUSTED' }])
  })

  it('aborts before touching markers when a competing edit changed the source month/origin snapshot', async () => {
    const { svc, markerInsertValues, markerDeleteWhere, oldEvidenceWhere } = makeSalaryMoveSvc(
      automaticSalary,
      { sourceUpdateMatched: false },
    )

    await expect(
      svc.adminUpdateTransaction(
        automaticSalary.id,
        { salaryMonth: '2026-02' },
        admin('real-admin'),
      ),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })

    expect(markerInsertValues).toHaveLength(0)
    expect(markerDeleteWhere).toHaveLength(0)
    expect(oldEvidenceWhere).toHaveLength(0)
  })

  it('keeps the old marker when another legacy/CRON salary still proves that month was initialized', async () => {
    const { svc, markerDeleteWhere } = makeSalaryMoveSvc(automaticSalary, {
      oldAutomaticEvidence: true,
    })

    await svc.adminUpdateTransaction(
      automaticSalary.id,
      { salaryMonth: '2026-02' },
      admin('real-admin'),
    )

    expect(markerDeleteWhere).toHaveLength(0)
  })
})

// ── #7: createMonthlySalaries resolves ANY admin ──────────────────────────────
describe('createMonthlySalaries — #7: resolve any admin as author', () => {
  function makeSvc(opts: {
    employees: Array<{ id: string; monthlySalary: string | null }>
    juniors?: Array<{ id: string; monthlySalary: string | null }>
    admin: { id: string } | undefined
  }) {
    const insertValues = vi.fn()
    let findManyCall = 0
    let findFirstWhereArg: unknown
    let claimed: unknown
    const dbtx = {
      query: {
        transactions: { findFirst: () => Promise.resolve(undefined) },
        users: { findMany: async () => opts.employees.filter((e) => e.id === claimed) },
        userAuditLog: { findMany: () => Promise.resolve([]) },
      },
      insert: (table: unknown) => ({
        values: (v: unknown) => {
          if (table === salaryMonthInitializations) {
            claimed = (v as { receiverId: string }).receiverId
            return {
              onConflictDoNothing: () => ({
                returning: () => Promise.resolve([{ id: 'marker-1' }]),
              }),
            }
          }
          if (table === transactions) {
            insertValues(v)
            return { returning: () => Promise.resolve([{ id: 'salary-1' }]) }
          }
          throw new Error('unexpected insert table')
        },
      }),
    }
    const dbStub = {
      db: {
        query: {
          users: {
            // 1st findMany → HR employees; later findMany (juniors) → [].
            findMany: () => {
              findManyCall += 1
              return Promise.resolve(findManyCall === 1 ? opts.employees : (opts.juniors ?? []))
            },
            // security-review round 3 (mutation gate): CAPTURE the `where`
            // arg instead of ignoring it — a stub that always resolves
            // `opts.admin` regardless of what it was asked for cannot tell
            // `eq(users.role, 'ADMIN')` from `eq(users.role, '')` or from no
            // filter at all (`{}`). See the "queries by role=ADMIN..." test
            // below, which asserts the captured arg's compiled SQL/params.
            findFirst: (args: { where: unknown }) => {
              findFirstWhereArg = args?.where
              return Promise.resolve(opts.admin)
            },
          },
          projects: { findMany: () => Promise.resolve([]) },
          projectMembers: { findMany: () => Promise.resolve([]) },
          userAuditLog: { findMany: () => Promise.resolve([]) },
          projectAuditLog: { findMany: () => Promise.resolve([]) },
        },
        transaction: (cb: (tx: typeof dbtx) => Promise<unknown>) => cb(dbtx),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    return { svc, insertValues, getFindFirstWhereArg: () => findFirstWhereArg }
  }

  it('uses a NON-MAKSYM admin id as createdBy and still inserts salary reminders', async () => {
    const NON_MAKSYM = 'some-other-admin-uuid'
    const { svc, insertValues } = makeSvc({
      employees: [{ id: 'hr-1', monthlySalary: '1500' }],
      admin: { id: NON_MAKSYM },
    })
    await svc.createMonthlySalaries('2099-11')
    expect(insertValues).toHaveBeenCalledTimes(1)
    expect(insertValues.mock.calls[0]![0]).toMatchObject({
      type: 'SALARY',
      receiverId: 'hr-1',
      createdBy: NON_MAKSYM,
    })
  })

  // security-review round 3: the test above only proves the RESULT of
  // `findFirst` is used correctly — it says nothing about what `findFirst`
  // was actually ASKED for, because the stub used to ignore its argument
  // entirely. Killing `findFirst({})` (WHERE gone — matches ANY user) and
  // `eq(users.role, '')` (WHERE that matches no role at all) requires
  // capturing and compiling the real Drizzle `where` fragment.
  it('queries by role=ADMIN specifically — not "any user", not an empty/broken filter', async () => {
    const { svc, getFindFirstWhereArg } = makeSvc({
      employees: [{ id: 'hr-1', monthlySalary: '1500' }],
      admin: { id: 'admin-1' },
    })
    await svc.createMonthlySalaries('2099-11')
    const { sql, params } = compileWhere(getFindFirstWhereArg())
    expect(sql).toContain('"role" = $1')
    expect(params).toEqual(['ADMIN'])
  })

  it('no admin present → logs error and creates NOTHING (does not throw)', async () => {
    const loggerErrorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const { svc, insertValues } = makeSvc({
      employees: [{ id: 'hr-1', monthlySalary: '1500' }],
      admin: undefined,
    })
    await expect(svc.createMonthlySalaries('2099-11')).resolves.toBeUndefined()
    expect(insertValues).not.toHaveBeenCalled()
    // security-review round 3: pins the log MESSAGE text itself (was
    // asserted only by "did not throw" before — a blanked message string
    // survived, since nothing ever read it).
    expect(loggerErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('no ADMIN user found — cannot create salary reminders'),
    )
    loggerErrorSpy.mockRestore()
  })
})

// ── BIZ-18-fix: adminUpdateTransaction — change-based guard ───────────────────
//
// Regression: the BIZ-18 guard blocked ANY PATCH that included amount/currency
// in the payload, even when those values were IDENTICAL to what is already stored.
// The frontend edit form then sent its full state (amount+currency+notes+receipt),
// so metadata-only edits on PAID rows were falsely rejected with 400. It now sends
// only the changed fields; the API still accepts unchanged ones.
//
// Fix: block ONLY if a money-defining field CHANGES (stored ≠ incoming).
// Float-safe: both sides normalised to Number(…).toFixed(6) for comparison.

describe('BIZ-18-fix — adminUpdateTransaction: change-based guard (not presence-based)', () => {
  // DB amount is stored as a numeric string with trailing zeros e.g. '233304.560000'
  const STORED_AMOUNT_STR = '233304.560000'
  const SAME_AMOUNT_NUM = 233304.56

  // Receipt document stub — matches the receiverId of paidAdminIncome so that
  // assertReceiptDocumentBindable (called when receiptDocumentId changes) passes.
  const RECEIPT_DOC_ID = 'doc-new-uuid'
  const RECEIVER_ID = 'recv-1'
  const receiptDocStub = {
    id: RECEIPT_DOC_ID,
    category: 'RECEIPT',
    ownerId: RECEIVER_ID,
  }

  function makeSvc(row: Record<string, unknown>) {
    const findOne = vi.fn().mockResolvedValue({ id: row['id'] })
    // security-review PR #456 (MED-1): see the sibling stub above — the
    // `.where()` step now needs a `.returning()` resolving a non-empty array.
    const updateSpy = vi.fn().mockReturnValue({
      returning: () => Promise.resolve([{ id: row['id'], currency: row['currency'] }]),
    })
    const dbStub = {
      db: {
        query: {
          transactions: { findFirst: () => Promise.resolve(row) },
          // Required by assertReceiptDocumentBindable when receiptDocumentId changes.
          documents: { findFirst: () => Promise.resolve(receiptDocStub) },
        },
        update: () => ({ set: () => ({ where: updateSpy }) }),
        // MED-F (round 4): see the note on the sibling stub above.
        transaction: (cb: (dbtx: unknown) => Promise<unknown>) =>
          cb({
            select: liveReceiptSelect,
            update: () => ({ set: () => ({ where: updateSpy }) }),
            insert: () => ({ values: () => Promise.resolve() }),
          }),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    ;(svc as unknown as { findOne: typeof findOne }).findOne = findOne
    return { svc, updateSpy }
  }

  const paidAdminIncome = {
    id: 'tx-biz18-001',
    type: 'ADMIN_INCOME',
    status: 'PAID',
    fundingSource: null,
    amount: STORED_AMOUNT_STR,
    currency: 'USD',
    payoutRequestId: null,
    receiverId: RECEIVER_ID,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    salaryMonth: null,
    notes: null,
    sender: null,
    receiver: null,
    project: null,
    payoutRequest: null,
  }

  // AC1 (RED on current code): PAID ADMIN_INCOME — payload sends same amount+currency
  // + new receiptDocumentId → must SUCCEED (metadata-only change, no money diff).
  it('PAID ADMIN_INCOME — same amount+currency + new receiptDocumentId → 200 (not 400)', async () => {
    const { svc, updateSpy } = makeSvc(paidAdminIncome)
    await expect(
      svc.adminUpdateTransaction(
        'tx-biz18-001',
        {
          amount: SAME_AMOUNT_NUM,
          currency: 'USD',
          receiptDocumentId: 'doc-new-uuid',
        },
        admin(),
      ),
    ).resolves.toBeDefined()
    expect(updateSpy).toHaveBeenCalled()
  })

  // AC2: PAID + truly different amount → must BLOCK (400).
  it('PAID ADMIN_INCOME — different amount in payload → 400', async () => {
    const { svc } = makeSvc(paidAdminIncome)
    await expect(
      svc.adminUpdateTransaction('tx-biz18-001', { amount: 999, currency: 'USD' }, admin()),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_AMOUNT_EDIT_NEEDS_PREVIEW', statusCode: 400 },
    })
  })

  // AC3: PAID + different currency → must BLOCK (400).
  it('PAID ADMIN_INCOME — different currency in payload → 400', async () => {
    const { svc } = makeSvc(paidAdminIncome)
    await expect(
      svc.adminUpdateTransaction(
        'tx-biz18-001',
        { amount: SAME_AMOUNT_NUM, currency: 'EUR' },
        admin(),
      ),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_CURRENCY_LOCKED', statusCode: 400 },
    })
  })

  // AC4: PAID + different salaryMonth → must BLOCK (400).
  it('PAID ADMIN_INCOME — different salaryMonth in payload → 400', async () => {
    const { svc } = makeSvc({ ...paidAdminIncome, salaryMonth: '2026-01' })
    await expect(
      svc.adminUpdateTransaction('tx-biz18-001', { salaryMonth: '2026-02' }, admin()),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAID_ROW_SALARY_MONTH_LOCKED', statusCode: 400 },
    })
  })

  // AC5: PENDING (not PAID) + changed amount → must SUCCEED.
  it('PENDING tx — different amount in payload → 200 (not settled)', async () => {
    const { svc, updateSpy } = makeSvc({ ...paidAdminIncome, status: 'PENDING' })
    await expect(
      svc.adminUpdateTransaction('tx-biz18-001', { amount: 999, currency: 'USD' }, admin()),
    ).resolves.toBeDefined()
    expect(updateSpy).toHaveBeenCalled()
  })

  // AC6 (float edge): DB stores '233304.560000', frontend sends 233304.56
  // → numerically identical → must SUCCEED (not considered a change).
  it('float-safe: DB "233304.560000" vs incoming 233304.56 → NOT a change → 200', async () => {
    const { svc, updateSpy } = makeSvc(paidAdminIncome)
    await expect(
      svc.adminUpdateTransaction(
        'tx-biz18-001',
        { amount: SAME_AMOUNT_NUM, currency: 'USD', notes: 'just updating notes' },
        admin(),
      ),
    ).resolves.toBeDefined()
    expect(updateSpy).toHaveBeenCalled()
  })
})

// ── #11: paySalary ADMIN_PERSONAL atomic flip ─────────────────────────────────
describe('paySalary — #11: ADMIN_PERSONAL atomic flip (no duplicate invoice)', () => {
  function makeSvc(updateReturning: Array<{ id: string }>, txRow: Record<string, unknown> = {}) {
    const effectiveTxRow: Record<string, unknown> = {
      id: 'sal-1',
      type: 'SALARY',
      status: 'PENDING',
      amount: '500',
      currency: 'USD',
      receiverId: null,
      notes: null,
      txDate: null,
      createdAt: new Date('2020-01-01T00:00:00.000Z'),
      ...txRow,
    }
    const invoiceSpy = vi.fn().mockResolvedValue(undefined)
    const findOne = vi.fn().mockResolvedValue({ id: 'sal-1' })
    const whereArgs: unknown[] = []
    const setSpy = vi.fn((_values: Record<string, unknown>) => ({
      where: (whereArg: unknown) => {
        whereArgs.push(whereArg)
        return { returning: () => Promise.resolve(updateReturning) }
      },
    }))
    const dbStub = {
      db: {
        query: {
          transactions: {
            findFirst: () => Promise.resolve(effectiveTxRow),
          },
          users: {
            // payerAdmin resolution for ADMIN_PERSONAL.
            findFirst: () =>
              Promise.resolve({ id: 'admin-1', role: 'ADMIN', displayName: 'Admin' }),
          },
        },
        transaction: (cb: (tx: unknown) => Promise<unknown>) =>
          cb({
            select: liveReceiptSelect,
            update: () => ({ set: setSpy }),
            insert: () => ({ values: () => Promise.resolve() }),
          }),
        // CR-M-1: the post-claim re-read that names WHY the flip matched zero
        // rows. This describe's zero-row case is the documented "already PAID"
        // race, so that is what the row reads back as.
        select: () => ({
          from: () => ({
            where: () => Promise.resolve([{ status: 'PAID', deletedAt: null }]),
          }),
        }),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    ;(
      svc as unknown as { lifecycle: { safeAutoCreateInvoice: typeof invoiceSpy } }
    ).lifecycle.safeAutoCreateInvoice = invoiceSpy
    ;(svc as unknown as { findOne: typeof findOne }).findOne = findOne
    return { svc, invoiceSpy, setSpy, whereArgs }
  }

  const payData = {
    fundingSource: 'ADMIN_PERSONAL' as const,
    payerAdminId: 'admin-1',
    currency: 'USD' as const,
    // task-receipts-backend: pay-time proof mandatory (USD → file/url).
    receiptExternalUrl: 'https://drive.google.com/f/receipt',
  }

  // Mutation gate (i18n stage 4 Task 2): `makeSvc` always resolves a
  // SALARY/PENDING row for the PRE-check read, so paySalary's own
  // `!tx`/`type!=='SALARY'`/`status!=='PENDING'` guards (BEFORE the atomic
  // UPDATE the rest of this describe tests) never saw their FALSE branch —
  // distinct from "loser of the race" below, which exercises the POST-update
  // 0-rows-returned check instead.
  function makeSvcWithTx(tx: Record<string, unknown> | undefined) {
    const invoiceSpy = vi.fn().mockResolvedValue(undefined)
    const dbStub = {
      db: {
        query: {
          transactions: { findFirst: () => Promise.resolve(tx) },
          users: {
            findFirst: () =>
              Promise.resolve({ id: 'admin-1', role: 'ADMIN', displayName: 'Admin' }),
          },
        },
        update: () => ({
          set: () => ({ where: () => ({ returning: () => Promise.resolve([{ id: 'sal-1' }]) }) }),
        }),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    ;(
      svc as unknown as { lifecycle: { safeAutoCreateInvoice: typeof invoiceSpy } }
    ).lifecycle.safeAutoCreateInvoice = invoiceSpy
    return { svc, invoiceSpy }
  }

  it('transaction row not found (pre-check) → FINANCE_TRANSACTION_NOT_FOUND', async () => {
    const { svc } = makeSvcWithTx(undefined)
    await expect(svc.paySalary('missing-id', payData, admin())).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_FOUND', statusCode: 404 },
    })
  })

  it('non-SALARY type (pre-check) → FINANCE_PAY_SALARY_ONLY', async () => {
    const { svc } = makeSvcWithTx({ id: 'sal-1', type: 'EXPENSE', status: 'PENDING', notes: null })
    await expect(svc.paySalary('sal-1', payData, admin())).rejects.toMatchObject({
      response: { code: 'FINANCE_PAY_SALARY_ONLY', statusCode: 400 },
    })
  })

  it('non-PENDING status (pre-check) → FINANCE_TRANSACTION_NOT_PENDING', async () => {
    const { svc } = makeSvcWithTx({ id: 'sal-1', type: 'SALARY', status: 'PAID', notes: null })
    await expect(svc.paySalary('sal-1', payData, admin())).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING', statusCode: 400 },
    })
  })

  it('winner (1 row flipped) → fires exactly one invoice', async () => {
    const { svc, invoiceSpy, whereArgs } = makeSvc([{ id: 'sal-1' }], {
      id: 'sal-1',
      type: 'SALARY',
      status: 'PENDING',
      amount: '500.000000',
      currency: 'USD',
      receiverId: null,
      notes: 'copied note',
    })
    await expect(svc.paySalary('sal-1', payData, admin())).resolves.toBeDefined()
    expect(invoiceSpy).toHaveBeenCalledTimes(1)
    expect(invoiceSpy).toHaveBeenCalledWith('SALARY', 'sal-1')
    expect(whereArgs).toHaveLength(1)
    const { sql, params } = compileWhere(whereArgs[0])
    expect(sql).toContain('"amount" =')
    expect(sql).toContain('"currency" =')
    expect(sql).toContain('"notes" IS NOT DISTINCT FROM')
    expect(params).toEqual(
      expect.arrayContaining(['sal-1', 'PENDING', '500.000000', 'USD', 'copied note']),
    )
  })

  it('binds the old note when the payment brings its own, and writes both', async () => {
    const { svc, whereArgs, setSpy } = makeSvc([{ id: 'sal-1' }], {
      id: 'sal-1',
      type: 'SALARY',
      status: 'PENDING',
      amount: '500.000000',
      currency: 'USD',
      receiverId: null,
      notes: 'old note',
    })

    await svc.paySalary('sal-1', { ...payData, notes: 'new note' }, admin())

    const { sql, params } = compileWhere(whereArgs[0])
    expect(sql).toContain('"amount" =')
    expect(sql).toContain('"currency" =')
    expect(sql).toContain('"notes" IS NOT DISTINCT FROM')
    expect(params).toContain('old note')
    expect(setSpy.mock.calls[0]?.[0]).toMatchObject({ notes: 'old note / new note' })
  })

  it('stores a custom salary payout date on the PAID transaction', async () => {
    const { svc, setSpy } = makeSvc([{ id: 'sal-1' }], {
      id: 'sal-1',
      type: 'SALARY',
      status: 'PENDING',
      amount: '500',
      currency: 'USD',
      receiverId: null,
      notes: null,
      txDate: new Date('2026-10-01T00:00:00.000Z'),
      createdAt: new Date('2026-10-01T10:00:00.000Z'),
    })

    await svc.paySalary(
      'sal-1',
      { ...payData, txDate: '2026-10-04', backdateReason: 'late' },
      admin(),
    )

    const paidSet = setSpy.mock.calls[0]?.[0] as Record<string, unknown>
    expect((paidSet.txDate as Date).toISOString().slice(0, 10)).toBe('2026-10-04')
  })

  it('rejects a salary payout date before the salary transaction date', async () => {
    const { svc, setSpy } = makeSvc([{ id: 'sal-1' }], {
      id: 'sal-1',
      type: 'SALARY',
      status: 'PENDING',
      amount: '500',
      currency: 'USD',
      receiverId: null,
      notes: null,
      txDate: new Date('2026-10-03T00:00:00.000Z'),
      createdAt: new Date('2026-10-03T10:00:00.000Z'),
    })

    await expect(
      svc.paySalary('sal-1', { ...payData, txDate: '2026-10-02', backdateReason: 'late' }, admin()),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION', statusCode: 400 },
    })
    expect(setSpy).not.toHaveBeenCalled()
  })

  it('rejects an omitted salary payout date when today is before the salary transaction date', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-02T12:00:00.000Z'))
    try {
      const { svc, setSpy } = makeSvc([{ id: 'sal-1' }], {
        id: 'sal-1',
        type: 'SALARY',
        status: 'PENDING',
        amount: '500',
        currency: 'USD',
        receiverId: null,
        notes: null,
        txDate: new Date('2026-10-03T00:00:00.000Z'),
        createdAt: new Date('2026-10-03T10:00:00.000Z'),
      })

      await expect(svc.paySalary('sal-1', payData, admin())).rejects.toMatchObject({
        response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION', statusCode: 400 },
      })
      expect(setSpy).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('accepts a salary payout date equal to txDate even when createdAt is later', async () => {
    const { svc, setSpy } = makeSvc([{ id: 'sal-1' }], {
      id: 'sal-1',
      type: 'SALARY',
      status: 'PENDING',
      amount: '500',
      currency: 'USD',
      receiverId: null,
      notes: null,
      txDate: new Date('2026-10-03T00:00:00.000Z'),
      createdAt: new Date('2026-10-05T10:00:00.000Z'),
    })

    await expect(
      svc.paySalary('sal-1', { ...payData, txDate: '2026-10-03', backdateReason: 'late' }, admin()),
    ).resolves.toBeDefined()
    expect(setSpy).toHaveBeenCalled()
  })

  it('loser of the race (0 rows flipped — already PAID) → throws, NO invoice', async () => {
    const { svc, invoiceSpy } = makeSvc([])
    await expect(svc.paySalary('sal-1', payData, admin())).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING', statusCode: 400 },
    })
    expect(invoiceSpy).not.toHaveBeenCalled()
  })

  // fix-round 1 (mutation-gate closure): `payData` above always supplies
  // `receiptExternalUrl`, so `if (receiptErr) throw zodErrorBadRequest(receiptErr)`
  // — which runs AFTER the archived-receiver pre-check but BEFORE the atomic
  // flip this describe otherwise tests — had zero direct coverage.
  it('no receipt at all → 400 (receiptMandatoryError gate, before the atomic flip)', async () => {
    const { svc, invoiceSpy } = makeSvc([{ id: 'sal-1' }])
    const { receiptExternalUrl: _unused, ...payDataWithoutReceipt } = payData

    await expect(svc.paySalary('sal-1', payDataWithoutReceipt, admin())).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({ code: 'RECEIPT_REQUIRED', statusCode: 400 }),
    })
    expect(invoiceSpy).not.toHaveBeenCalled()
  })

  // security-review round 2 (MED-1, mutation gate): the `selfPayError`
  // defense-in-depth guard (senderId === tx.receiverId) is not reachable
  // through legitimate role data today — verified by reading (not assuming)
  // both role-mutation doors: `UsersService.changeRole` and
  // `.adminUpdateUser` BOTH unconditionally refuse `role === 'ADMIN'`, so a
  // SALARY receiver (never ADMIN by construction) can never become the same
  // row as an ADMIN payer. Engineer the collision directly through the mock
  // (tx.receiverId === the ADMIN_PERSONAL payer's own id) so the guard's OWN
  // logic is exercised and provably fires — this kills the
  // ConditionalExpression mutant on `if (paySalarySelfPayErr) throw ...`, not
  // a claim that the scenario is reachable in production.
  it('tx.receiverId === payerAdminId (engineered) → BadRequestException, NO update/invoice', async () => {
    const invoiceSpy = vi.fn().mockResolvedValue(undefined)
    const findOne = vi.fn().mockResolvedValue({ id: 'sal-1' })
    const updateSpy = vi.fn()
    const dbStub = {
      db: {
        query: {
          transactions: {
            findFirst: () =>
              Promise.resolve({
                id: 'sal-1',
                type: 'SALARY',
                status: 'PENDING',
                amount: '500',
                currency: 'USD',
                notes: null,
                txDate: null,
                createdAt: new Date('2020-01-01T00:00:00.000Z'),
                // Same id as the ADMIN_PERSONAL payer below — the collision.
                receiverId: 'admin-1',
              }),
          },
          users: {
            // Serves BOTH the archived-receiver check (receiverId='admin-1')
            // AND the ADMIN_PERSONAL payer resolution (payerAdminId='admin-1')
            // — same underlying row, on purpose (that IS the self-pay).
            findFirst: () =>
              Promise.resolve({
                id: 'admin-1',
                role: 'ADMIN',
                displayName: 'Admin',
                archivedAt: null,
              }),
          },
        },
        update: (..._args: unknown[]) => {
          updateSpy()
          return { set: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }) }
        },
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    ;(
      svc as unknown as { lifecycle: { safeAutoCreateInvoice: typeof invoiceSpy } }
    ).lifecycle.safeAutoCreateInvoice = invoiceSpy
    ;(svc as unknown as { findOne: typeof findOne }).findOne = findOne

    await expect(svc.paySalary('sal-1', payData, admin())).rejects.toBeInstanceOf(
      BadRequestException,
    )
    expect(updateSpy).not.toHaveBeenCalled()
    expect(invoiceSpy).not.toHaveBeenCalled()
  })
})

// ── task-fix-obligation-amount-divergence (backlog 181, L3 + L11) ─────────────
//
// Unit-level, mocked-DB coverage of the money-gate mutation-gate (AC6): the
// real-DB integration spec (obligation-amount-divergence.integration.spec.ts)
// proves end-to-end behaviour, but a mutation gate scoped to CHANGED lines
// only counts a mutant killed if a test observes it WITHOUT a live DB — the
// existing mocked describe blocks above call adminUpdateTransaction with a
// permissive `update: () => ({ set: () => ({ where: updateSpy }) })` stub that
// accepts ANY table/set/where unconditionally, so it cannot tell "the
// pending_obligations UPDATE ran with the right WHERE" from "it never ran at
// all" or "salaryMonth silently dropped out of the journal metadata". These
// tests capture the table object + compiled SQL/params/values Drizzle
// actually built, the same technique `compileWhere` already uses above for
// createMonthlySalaries's `where`.
describe('adminUpdateTransaction — L3/L11: pending_obligations sync + salaryMonth journal (unit, mocked DB)', () => {
  const OPEN_IOU = {
    id: 'tx-oblig-1',
    type: 'SENIOR_PENDING_PAYOUT',
    status: 'PENDING_PAYMENT',
    fundingSource: null,
    amount: '260.000000',
    currency: 'USDT',
    payoutRequestId: null,
    receiverId: 'senior-1',
    receiptDocumentId: null,
    receiptExternalUrl: null,
    salaryMonth: '2026-01',
    notes: null,
  }

  function makeSvc(row: Record<string, unknown>) {
    const findOne = vi.fn().mockResolvedValue({ id: row['id'] })
    const txUpdateReturning = vi.fn().mockReturnValue({
      returning: () => Promise.resolve([{ id: row['id'] }]),
    })
    const obligationCalls: Array<{ setArg: Record<string, unknown>; whereArg: unknown }> = []
    const auditInserts: Array<{ table: unknown; values: Record<string, unknown> }> = []
    const dbStub = {
      db: {
        query: {
          transactions: { findFirst: () => Promise.resolve(row) },
        },
        transaction: (cb: (dbtx: unknown) => Promise<unknown>) =>
          cb({
            // The edited row, re-read under its lock.
            select: () => ({
              from: () => ({
                where: () => ({ for: () => ({ limit: () => Promise.resolve([row]) }) }),
              }),
            }),
            // Distinguishes the `transactions` UPDATE from the
            // `pending_obligations` one by the actual table object Drizzle
            // was called with — a permissive stub that ignores its argument
            // (the pattern the OTHER describe blocks in this file use) would
            // make every mutant that touches WHICH table gets updated, or
            // whether it gets updated at all, invisible to this test.
            update: (table: unknown) => {
              if (table === pendingObligations) {
                return {
                  set: (setArg: Record<string, unknown>) => ({
                    where: (whereArg: unknown) => {
                      obligationCalls.push({ setArg, whereArg })
                      return { returning: () => Promise.resolve([]) }
                    },
                  }),
                }
              }
              return { set: () => ({ where: txUpdateReturning }) }
            },
            insert: (table: unknown) => ({
              values: (v: Record<string, unknown>) => {
                auditInserts.push({ table, values: v })
                return Promise.resolve()
              },
            }),
          }),
      },
    }
    const svc = makeTransactionsService({ db: dbStub as never })
    ;(svc as unknown as { findOne: typeof findOne }).findOne = findOne
    return { svc, obligationCalls, auditInserts }
  }

  // ── AC2: the sync itself ───────────────────────────────────────────────────
  it('amountChanged=true issues ONE pending_obligations UPDATE scoped to sourceTransactionId=id AND status=PENDING, set to the NEW amount', async () => {
    const { svc, obligationCalls } = makeSvc(OPEN_IOU)
    await svc.adminUpdateTransaction('tx-oblig-1', { amount: 777 }, admin())

    expect(obligationCalls).toHaveLength(1)
    expect(obligationCalls[0]!.setArg['amount']).toBe('777')
    const { sql, params } = compileWhere(obligationCalls[0]!.whereArg)
    expect(sql).toContain('"source_transaction_id" = $1')
    expect(sql).toContain('"status" = $2')
    expect(params).toEqual(['tx-oblig-1', 'PENDING'])
  })

  it('amountChanged=false (metadata-only edit) issues NO pending_obligations UPDATE', async () => {
    const { svc, obligationCalls } = makeSvc(OPEN_IOU)
    await svc.adminUpdateTransaction('tx-oblig-1', { notes: 'just a note' }, admin())
    expect(obligationCalls).toHaveLength(0)
  })

  // ── AC4: salaryMonth journalling ────────────────────────────────────────────
  it('salaryMonthChanged ALONE (no amount/currency/receiverLabel change) still writes a journal row, with ONLY salaryMonth in metadata', async () => {
    const { svc, auditInserts } = makeSvc(OPEN_IOU)
    await svc.adminUpdateTransaction('tx-oblig-1', { salaryMonth: '2026-02' }, admin())

    expect(auditInserts).toHaveLength(1)
    expect(auditInserts[0]!.values['action']).toBe('AMOUNT_OR_RECEIVER_CHANGE')
    // Exact shape (not just "truthy") — kills the spread-of-boolean mutants
    // (`...(true)` / `...(false)` / `...(x || {...})` all collapse a boolean
    // spread to a no-op, so only a full-shape assertion tells them apart from
    // the real `...(salaryMonthChanged && {...})`).
    expect(auditInserts[0]!.values['metadata']).toEqual({
      salaryMonth: { before: '2026-01', after: '2026-02' },
    })
  })

  it('a pure metadata-only edit (no money-defining field changed) writes NO journal row', async () => {
    const { svc, auditInserts } = makeSvc(OPEN_IOU)
    await svc.adminUpdateTransaction('tx-oblig-1', { notes: 'just a note' }, admin())
    expect(auditInserts).toHaveLength(0)
  })

  it('amountChanged ALONE still journals — and its metadata carries no salaryMonth key', async () => {
    const { svc, auditInserts } = makeSvc(OPEN_IOU)
    await svc.adminUpdateTransaction('tx-oblig-1', { amount: 777 }, admin())
    expect(auditInserts).toHaveLength(1)
    expect(auditInserts[0]!.values['metadata']).toEqual({
      amount: { before: '260.000000', after: '777' },
    })
  })
})
