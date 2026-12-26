/**
 * SalaryPaymentService — the monthly accrual claim and its per-receiver failure isolation
 * (createMonthlySalaries), and the ADMIN backfill that re-runs it. Harness and mocks as in
 * salary-payment.service.spec.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import { salaryMonthInitializations, transactions } from '../database/schema'
import {
  ADMIN,
  dialect,
  errorSpy,
  type Harness,
  IMPERSONATED,
  installSalaryPaymentHooks,
  make,
  paramsOf,
  SENIOR,
  TX_DATE,
} from './__test-helpers__/salary-payment-harness'

const assertBindableMock = vi.hoisted(() => vi.fn())
const txDateMock = vi.hoisted(() => vi.fn())
const attributionMock = vi.hoisted(() => vi.fn())
const consumeTxHashMock = vi.hoisted(() => vi.fn())

vi.mock('./receipt.util', async (orig) => ({
  ...(await orig<typeof import('./receipt.util')>()),
  assertReceiptDocumentBindable: assertBindableMock,
}))
vi.mock('./onchain-tx', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
}))
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: attributionMock,
}))
vi.mock('./transaction-date.util', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./transaction-date.util')>()),
  resolveTransactionDate: txDateMock,
}))

installSalaryPaymentHooks({
  assertBindableMock,
  txDateMock,
  attributionMock,
  consumeTxHashMock,
})

describe('SalaryPaymentService.backfillSalaryMonth', () => {
  it('refuses non-ADMIN callers with the backfill-specific code, running nothing', async () => {
    const h = make()
    await expect(h.svc.backfillSalaryMonth(SENIOR, '2026-09')).rejects.toMatchObject({
      response: { code: 'FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN' },
      status: 403,
    })
    expect(h.salary.resolveHrAccountantSalaryReceivers).not.toHaveBeenCalled()
    expect(h.salary.resolveSalaryMonthGap).not.toHaveBeenCalled()
  })

  it('re-runs the accrual attributed to the real actor, then returns the post-backfill gap', async () => {
    const h = make({
      hr: [{ id: 'hr-1', email: 'hr@x', monthlySalary: '300' }],
      insertedSalaryIds: ['sal-1'],
    })
    const gap = await h.svc.backfillSalaryMonth(IMPERSONATED, '2026-09')

    expect(gap).toEqual({ month: '2026-09', gap: true })
    expect(h.salary.resolveSalaryMonthGap).toHaveBeenCalledWith('2026-09')
    expect(h.inserts.find((i) => 'initializedBy' in i.row)?.row).toMatchObject({
      initializedBy: 'real-admin',
      salaryMonth: '2026-09',
    })
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledWith(
      'sal-1',
      { type: 'SALARY', amount: '300', currency: 'USD' },
      IMPERSONATED,
    )
    expect(h.usersFindFirst).not.toHaveBeenCalled()
  })

  // Kyiv is UTC+2 in winter and UTC+3 in summer: the month there turns before the UTC one.
  it.each([
    ['the present month', '2026-10-22T10:00:00.000Z', '2026-10'],
    ['the next month', '2026-10-22T10:00:00.000Z', '2026-11'],
    ['a month of a later year', '2026-10-22T10:00:00.000Z', '2027-01'],
    ['the month in its last instant in Kyiv', '2026-11-30T21:59:59.999Z', '2026-11'],
    [
      'the month Kyiv has just entered, UTC being a month behind',
      '2026-11-30T22:00:00.000Z',
      '2026-12',
    ],
    [
      'January, entered in Kyiv while UTC is in the old year',
      '2026-12-31T22:00:00.000Z',
      '2027-01',
    ],
    ['a summer month Kyiv has just entered', '2026-07-31T21:00:00.000Z', '2026-08'],
  ])('refuses %s, reading and writing nothing', async (_name, now, month) => {
    vi.setSystemTime(new Date(now))
    const h = make({
      hr: [{ id: 'hr-1', email: 'hr@x', monthlySalary: '300' }],
      insertedSalaryIds: ['sal-1'],
    })
    await expect(h.svc.backfillSalaryMonth(ADMIN, month)).rejects.toMatchObject({
      response: { code: 'FINANCE_SALARY_MONTH_NOT_FINISHED' },
      status: 400,
    })
    expect(h.salary.resolveHrAccountantSalaryReceivers).not.toHaveBeenCalled()
    expect(h.salary.resolveSalaryMonthGap).not.toHaveBeenCalled()
    expect(h.inserts).toEqual([])
  })

  it.each([
    ['the last finished month', '2026-10-22T10:00:00.000Z', '2026-09'],
    [
      'the month that has just ended in Kyiv, UTC still being in it',
      '2026-11-30T22:00:00.000Z',
      '2026-11',
    ],
    [
      'December from January, UTC still being in the old year',
      '2026-12-31T22:00:00.000Z',
      '2026-12',
    ],
    ['a summer month that has just ended in Kyiv', '2026-07-31T21:00:00.000Z', '2026-07'],
  ])('fills in %s', async (_name, now, month) => {
    vi.setSystemTime(new Date(now))
    const h = make({
      hr: [{ id: 'hr-1', email: 'hr@x', monthlySalary: '300' }],
      insertedSalaryIds: ['sal-1'],
    })
    await expect(h.svc.backfillSalaryMonth(ADMIN, month)).resolves.toEqual({ month, gap: true })
    expect(h.inserts.find((i) => 'initializedBy' in i.row)?.row).toMatchObject({
      salaryMonth: month,
    })
  })

  it('checks the role before the month', async () => {
    const h = make()
    await expect(h.svc.backfillSalaryMonth(SENIOR, '2027-01')).rejects.toMatchObject({
      response: { code: 'FINANCE_SALARY_MONTH_BACKFILL_FORBIDDEN' },
      status: 403,
    })
  })
})

describe('SalaryPaymentService.createMonthlySalaries', () => {
  const hr = [{ id: 'hr-1', email: 'hr@x', monthlySalary: '300' }]
  const jr = [
    {
      id: 'jr-1',
      email: 'jr@x',
      monthlySalary: '120',
      projectId: 'proj-1',
      salaryOverrideConflict: true,
    },
  ]

  it('cron path: logs and stops when no ADMIN exists', async () => {
    const h = make({ hr, admin: undefined })
    await expect(h.svc.createMonthlySalaries('2026-10')).resolves.toBeUndefined()
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: no ADMIN user found — cannot create salary reminders (skipping)',
    )
    expect(h.transaction).not.toHaveBeenCalled()
    expect(h.salary.resolveJuniorSalaryPopulation).not.toHaveBeenCalled()
  })

  it('cron path: attributes to any admin, mints PENDING rows and passes a null actor to the hook', async () => {
    const h = make({
      admin: { id: 'some-admin' },
      hr,
      junior: jr,
      insertedSalaryIds: ['sal-hr', 'sal-jr'],
    })
    await h.svc.createMonthlySalaries('2026-10')
    // SR-H-1 (PR #1158): the cron rows used to be written with NULL tx_date. They now carry
    // `resolveTransactionDate(null)` — the Kyiv business day of the run (mocked here to
    // TX_DATE; its Kyiv semantics are covered by transaction-date.util.spec.ts).
    expect(txDateMock).toHaveBeenCalledWith(null)
    const kyivDay = TX_DATE

    const claims = h.inserts.filter((i) => 'initializedBy' in i.row).map((i) => i.row)
    expect(claims).toEqual([
      { receiverId: 'hr-1', salaryMonth: '2026-10', initializedBy: 'some-admin' },
      { receiverId: 'jr-1', salaryMonth: '2026-10', initializedBy: 'some-admin' },
    ])
    const rows = h.inserts.filter((i) => !('initializedBy' in i.row)).map((i) => i.row)
    expect(rows).toEqual([
      {
        type: 'SALARY',
        status: 'PENDING',
        amount: '300',
        currency: 'USD',
        senderId: null,
        senderLabel: 'CheekyCheeseIT',
        receiverId: 'hr-1',
        salaryMonth: '2026-10',
        salaryOrigin: 'CRON',
        fundingSource: null,
        createdBy: 'some-admin',
        txDate: kyivDay,
        // PR 5c: HR is never attributed and never carries the AC 2 flag.
        managerId: null,
        managerSharePercent: null,
        managerSharePercentSource: null,
        salaryOverrideConflict: null,
        periodMonth: '2026-10',
      },
      {
        type: 'SALARY',
        status: 'PENDING',
        amount: '120',
        currency: 'USD',
        senderId: null,
        senderLabel: 'CheekyCheeseIT',
        receiverId: 'jr-1',
        projectId: 'proj-1',
        salaryMonth: '2026-10',
        salaryOrigin: 'CRON',
        fundingSource: null,
        createdBy: 'some-admin',
        txDate: kyivDay,
        managerId: 'mgr-1',
        managerSharePercent: 15,
        managerSharePercentSource: 'USER_DEFAULT',
        salaryOverrideConflict: true,
        periodMonth: '2026-10',
      },
    ])
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenNthCalledWith(
      1,
      'sal-hr',
      { type: 'SALARY', amount: '300', currency: 'USD' },
      null,
    )
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenNthCalledWith(
      2,
      'sal-jr',
      { type: 'SALARY', amount: '120', currency: 'USD' },
      null,
    )
  })

  it('PR 5c: reads the attribution on the insert transaction, for the cron month', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, insertedSalaryIds: ['s1', 's2'] })
    await h.svc.createMonthlySalaries('2026-12')
    expect(attributionMock.mock.calls).toEqual([
      [h.dbtx, 'hr-1', '2026-12'],
      [h.dbtx, 'jr-1', '2026-12'],
    ])
  })

  it('PR 5c: no attribution read for a month already claimed', async () => {
    const h = make({ admin: { id: 'a' }, hr, claims: [[]] })
    await h.svc.createMonthlySalaries('2026-12')
    expect(attributionMock).not.toHaveBeenCalled()
  })

  it('attributes to the real operator when an actor is passed (and never looks up an admin)', async () => {
    const h = make({ hr, insertedSalaryIds: ['sal-1'] })
    await h.svc.createMonthlySalaries('2026-10', ADMIN)
    expect(h.usersFindFirst).not.toHaveBeenCalled()
    expect(h.inserts[0]!.row).toMatchObject({ initializedBy: ADMIN.id })
    expect(h.inserts[1]!.row).toMatchObject({ createdBy: ADMIN.id })

    const imp = make({ hr, insertedSalaryIds: ['sal-1'] })
    await imp.svc.createMonthlySalaries('2026-10', IMPERSONATED)
    expect(imp.inserts[1]!.row).toMatchObject({ createdBy: 'real-admin' })
  })

  it('is idempotent: an already-claimed month inserts nothing and fires no hook', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, claims: [[], []] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.inserts.filter((i) => !('initializedBy' in i.row))).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('does not resurrect a legacy / cron salary that already exists for the receiver and month', async () => {
    const h = make({ admin: { id: 'a' }, hr, existingAutomatic: [{ id: 'old' }] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.inserts.filter((i) => !('initializedBy' in i.row))).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('fires no hook when the insert returns no row', async () => {
    const h = make({ admin: { id: 'a' }, hr, insertedSalaryIds: [undefined] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    // An empty RETURNING is a normal outcome, not a failure to log.
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('claims the month on the receiver and month pair and reads back only the marker id', async () => {
    const h = make({ admin: { id: 'a' }, hr })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.claimArgs).toEqual([
      {
        conflict: {
          target: [salaryMonthInitializations.receiverId, salaryMonthInitializations.salaryMonth],
        },
        returning: { id: salaryMonthInitializations.id },
      },
    ])
  })

  it('looks for an existing automatic SALARY of that receiver and month, id only', async () => {
    const h = make({ admin: { id: 'a' }, hr })
    await h.svc.createMonthlySalaries('2026-10')
    expect(h.automaticFindFirst).toHaveBeenCalledTimes(1)
    const query = h.automaticFindFirst.mock.calls[0]![0] as { where: never; columns: unknown }
    const { sql, params } = dialect.sqlToQuery(query.where)
    expect(params.slice(0, 3)).toEqual(['SALARY', 'hr-1', '2026-10'])
    expect(sql).toContain(`"${transactions.type.name}" = $1`)
    expect(query.columns).toEqual({ id: true })
  })

  it('writes no project key for a receiver without a project', async () => {
    const h = make({ admin: { id: 'a' }, hr })
    await h.svc.createMonthlySalaries('2026-10')
    const row = h.inserts.find((i) => !('initializedBy' in i.row))!.row
    expect(row).not.toHaveProperty('projectId')
  })

  it('selects only the id of the inserted salary row', async () => {
    const h = make({ admin: { id: 'a' }, hr, insertedSalaryIds: ['s1'] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(Object.keys(h.returningArgs[0] as object)).toEqual(['id'])
  })

  it('isolates a per-receiver failure: logs it, continues, then logs the aggregate', async () => {
    const hrTwo = [
      { id: 'hr-1', email: 'hr1@x', monthlySalary: '300' },
      { id: 'hr-2', email: 'hr2@x', monthlySalary: '310' },
    ]
    const h = make({
      admin: { id: 'a' },
      hr: hrTwo,
      junior: jr,
      insertedSalaryIds: ['s1', 's2', 's3'],
    })
    h.lifecycle.afterTransactionCreated
      .mockRejectedValueOnce(new Error('hook boom'))
      .mockRejectedValueOnce(new Error('hook boom 2'))
    await h.svc.createMonthlySalaries('2026-10')

    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledTimes(3)
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: failed for employee hr-1 month=2026-10',
      expect.stringContaining('hook boom'),
    )
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: 2 HR salary(ies) failed for month=2026-10. Failed employee ids: hr-1, hr-2',
    )
  })

  it('isolates a junior failure and aggregates it with the project in the per-row message', async () => {
    const jrTwo = [...jr, { id: 'jr-2', email: 'jr2@x', monthlySalary: '130', projectId: 'proj-2' }]
    const h = make({ admin: { id: 'a' }, junior: jrTwo, insertedSalaryIds: ['s1', 's2'] })
    h.lifecycle.afterTransactionCreated
      .mockRejectedValueOnce('plain string')
      .mockRejectedValueOnce('second')
    await h.svc.createMonthlySalaries('2026-10')

    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: failed for junior jr-1 project=proj-1 month=2026-10',
      'plain string',
    )
    expect(errorSpy).toHaveBeenCalledWith(
      'createMonthlySalaries: 2 JUNIOR salary(ies) failed for month=2026-10. Failed employee ids: jr-1, jr-2',
    )
  })

  it('names the database error in both per-receiver logs, without the bound values', async () => {
    const dbError = () =>
      Object.assign(new Error('Failed query: insert\nparams: 300'), {
        query: 'insert into "transactions" values ($1)',
        params: ['300'],
        cause: Object.assign(new Error('permission denied for table transactions'), {
          severity: 'ERROR',
          code: '42501',
        }),
      })
    const h = make({
      admin: { id: 'a' },
      hr: [{ id: 'hr-1', email: 'hr1@x', monthlySalary: '300' }],
      junior: jr,
      insertedSalaryIds: ['s1', 's2'],
    })
    h.lifecycle.afterTransactionCreated
      .mockRejectedValueOnce(dbError())
      .mockRejectedValueOnce(dbError())
    await h.svc.createMonthlySalaries('2026-10')

    const messages = errorSpy.mock.calls.map((call: unknown[]) => String(call[0]))
    for (const receiver of ['employee hr-1', 'junior jr-1 project=proj-1']) {
      expect(messages).toContainEqual(
        expect.stringMatching(
          new RegExp(
            `^createMonthlySalaries: failed for ${receiver} month=2026-10 db_error db_state=42501 `,
          ),
        ),
      )
    }
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('params: 300')
    // The error object itself carries the values in `params`, so no argument may be an object.
    expect(errorSpy.mock.calls.flat().filter((arg: unknown) => typeof arg !== 'string')).toEqual([])
  })

  const CRON_DAY = new Date(2026, 10, 1)
  const salaryRows = (h: Harness) => h.inserts.filter(({ row }) => !('initializedBy' in row))

  it('a cron tick releases its claim and creates nothing for a salary an ADMIN moved away', async () => {
    const h = make({
      admin: { id: 'a' },
      hr,
      junior: jr,
      claims: [[{ id: 'claim-hr' }], [{ id: 'claim-jr' }]],
      moved: [hr[0]!.id],
    })
    await h.svc.createMonthlySalaries('2026-10', undefined, CRON_DAY)

    expect(salaryRows(h).map(({ row }) => row['receiverId'])).toEqual([jr[0]!.id])
    expect(h.deletes).toHaveLength(1)
    expect(h.deletes[0]!.table).toBe(salaryMonthInitializations)
    expect(paramsOf(h.deletes[0]!.where)).toEqual(['claim-hr'])
    expect(h.salary.movedSalaryReceiverIds).toHaveBeenCalledWith(h.dbtx, '2026-10', CRON_DAY)
    expect(h.lifecycle.afterTransactionCreated).toHaveBeenCalledTimes(1)
  })

  it('books what the receiver has when the transaction runs, not what the list said', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, insertedSalaryIds: ['s-hr', 's-jr'] })
    const list = {
      hr: [{ ...hr[0]!, monthlySalary: '1' }],
      jr: [{ ...jr[0]!, monthlySalary: '1' }],
    }
    h.salary.resolveHrAccountantSalaryReceivers.mockResolvedValueOnce(list.hr)
    h.salary.resolveJuniorSalaryPopulation.mockResolvedValueOnce({
      receivers: list.jr,
      withoutSalary: [],
    })
    await h.svc.createMonthlySalaries('2026-10')

    const { monthlySalary: hrNow } = hr[0]!
    const { monthlySalary: jrNow } = jr[0]!
    expect(salaryRows(h).map(({ row }) => row['amount'])).toEqual([hrNow, jrNow])
    expect(
      h.lifecycle.afterTransactionCreated.mock.calls.map(
        ([, tx]) => (tx as { amount: string }).amount,
      ),
    ).toEqual([hrNow, jrNow])
    expect(h.salary.resolveHrAccountantSalaryReceivers).toHaveBeenLastCalledWith('2026-10', {
      dbtx: h.dbtx,
      receiverId: 'hr-1',
    })
    expect(h.salary.resolveJuniorSalaryPopulation).toHaveBeenLastCalledWith(
      '2026-10',
      { dbtx: h.dbtx, receiverId: 'jr-1' },
      false,
    )
  })

  it('creates nothing and gives the month back for a person who left since the list was read', async () => {
    const h = make({ admin: { id: 'a' }, claims: [[{ id: 'claim-hr' }], [{ id: 'claim-jr' }]] })
    h.salary.resolveHrAccountantSalaryReceivers.mockResolvedValueOnce(hr)
    h.salary.resolveJuniorSalaryPopulation.mockResolvedValueOnce({
      receivers: jr,
      withoutSalary: [],
    })
    await h.svc.createMonthlySalaries('2026-10')

    expect(salaryRows(h)).toEqual([])
    expect(h.deletes.map(({ where }) => paramsOf(where))).toEqual([['claim-hr'], ['claim-jr']])
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('a cron tick notifies the receivers an earlier tick failed to notify', async () => {
    const h = make({ admin: { id: 'a' }, unnotified: [{ id: 'tx-1' }, { id: 'tx-2' }] })
    await h.svc.createMonthlySalaries('2026-10', undefined, CRON_DAY)

    expect(h.lifecycle.notifyTransactionAdded.mock.calls).toEqual([
      ['tx-1', null],
      ['tx-2', null],
    ])
    expect(paramsOf(h.sweepWheres[0])).toEqual([
      'SALARY',
      '2026-10',
      'CRON',
      'PENDING',
      'TRANSACTION_ADDED',
    ])
  })

  it('an ADMIN backfill does not search for missed notifications', async () => {
    const h = make({ admin: { id: 'a' }, unnotified: [{ id: 'tx-1' }] })
    await h.svc.createMonthlySalaries('2026-10', ADMIN)
    expect(h.sweepWheres).toEqual([])
    expect(h.lifecycle.notifyTransactionAdded).not.toHaveBeenCalled()
  })

  it('without the cron day (ADMIN backfill) a moved salary does not block the month', async () => {
    const h = make({ admin: { id: 'a' }, hr, moved: [hr[0]!.id] })
    await h.svc.createMonthlySalaries('2026-10', ADMIN)

    expect(h.salary.movedSalaryReceiverIds).not.toHaveBeenCalled()
    expect(h.deletes).toEqual([])
    expect(salaryRows(h)).toHaveLength(1)
  })

  it('logs no aggregate error when nothing failed', async () => {
    const h = make({ admin: { id: 'a' }, hr, junior: jr, insertedSalaryIds: ['s1', 's2'] })
    await h.svc.createMonthlySalaries('2026-10')
    expect(errorSpy).not.toHaveBeenCalled()
  })
})
