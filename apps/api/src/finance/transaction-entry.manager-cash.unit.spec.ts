/**
 * Manager-role plan PR 7b (AC 4, 6, 7) at the TransactionEntryService seam: a MANAGER books a
 * PROJECT expense of his own snapshot on a live project, and (owner 2026-12-20) a post-cutoff SALARY
 * row of any active JUNIOR or HR but himself, whoever the month's profit is attributed to. Everything
 * else on these paths stays ADMIN only. The real-DB proof is
 * `manager-cash-expense.rbac.integration.spec.ts` and
 * `manager-any-employee-salary.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { SessionUser } from '@crm/shared'
import { TransactionEntryService } from './transaction-entry.service'

const expenseAttributionMock = vi.hoisted(() => vi.fn())
const salaryAttributionMock = vi.hoisted(() => vi.fn())
vi.mock('./expense-attribution.util', () => ({ resolveExpenseAttribution: expenseAttributionMock }))
vi.mock('./junior-salary-attribution.util', () => ({
  resolveJuniorSalaryAttribution: salaryAttributionMock,
}))

const ADMIN: SessionUser = {
  id: 'admin-1',
  role: 'ADMIN',
  displayName: 'Admin',
  email: 'admin@x.com',
  avatarUrl: null,
  locale: 'uk',
  seniorSharePercent: 0,
}
const MANAGER: SessionUser = { ...ADMIN, id: 'manager-1', role: 'MANAGER' }
const RECEIPT = { receiptExternalUrl: 'https://drive.google.com/file/x' }
const kyivMonth = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Kyiv' }).slice(0, 7)

const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }
const ADMIN_ONLY = { response: { code: 'FINANCE_MANAGER_CASH_ADMIN_ONLY' }, status: 403 }
const NOT_ALLOWED = { response: { code: 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED' }, status: 403 }
const PAYER_MUST_BE_SELF = { response: { code: 'FINANCE_EXPENSE_PAYER_MUST_BE_SELF' }, status: 403 }
const INTENT_MISMATCH = { response: { reason: 'INTENT_MISMATCH' }, status: 409 }

/**
 * `partyRows`: what the D-ASSERT allowed-party read on the write transaction returns.
 * `stored`: the row an earlier create wrote under the same idempotency key.
 * `receiverOk`: whether the salary receiver read finds him, before the write and again inside it.
 */
function make(
  opts: {
    project?: unknown
    user?: unknown
    partyRows?: unknown[]
    stored?: unknown
    receiverOk?: [before: boolean, inside: boolean]
  } = {},
) {
  const [okBefore, okInside] = opts.receiverOk ?? [true, true]
  const receiverSelect = (ok: boolean) => ({
    from: () => ({ where: () => ({ limit: async () => (ok ? [{ id: 'junior-1' }] : []) }) }),
  })
  const inserted: Record<string, unknown>[] = []
  const insertChain = (row: Record<string, unknown>) => {
    inserted.push(row)
    const returning = async () => [{ id: 'tx-1', ...row }]
    return { returning, onConflictDoNothing: () => ({ returning }) }
  }
  const projectsFindFirst = vi.fn(async () =>
    'project' in opts ? opts.project : { archivedAt: null },
  )
  const partySelect = vi.fn((_fields: { allowed: SQL }) => ({
    from: () => ({ where: () => ({ limit: async () => opts.partyRows ?? [{ allowed: true }] }) }),
  }))
  // `lockUserRowsFirst`: the only read on the write transaction that takes a row lock.
  const lockParty = vi.fn(async (_party: SQL, _mode: string) => [
    { role: 'JUNIOR', archivedAt: null },
  ])
  const dbtx = {
    insert: () => ({ values: insertChain }),
    query: { projects: { findFirst: projectsFindFirst } },
    select: (fields: { allowed: SQL }) =>
      'allowed' in fields
        ? partySelect(fields)
        : {
            from: () => ({
              where: (party: SQL) => ({
                ...receiverSelect(okInside).from().where(),
                for: (mode: string) => lockParty(party, mode),
              }),
            }),
          },
  }
  const db = {
    db: {
      select: () => receiverSelect(okBefore),
      transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(dbtx)),
      query: {
        transactions: { findFirst: vi.fn(async () => opts.stored) },
        users: {
          findFirst: vi.fn(async () =>
            'user' in opts
              ? opts.user
              : { id: 'junior-1', role: 'JUNIOR', archivedAt: null, monthlySalaryCurrency: 'USD' },
          ),
        },
      },
    },
  }
  const lifecycle = { afterTransactionCreated: vi.fn(async () => undefined) }
  const svc = new TransactionEntryService(db as never, lifecycle as never)
  // Only the SALARY / EXPENSE rows; the salary month marker is the other insert.
  const rows = () => inserted.filter((r) => r['type'] !== undefined)
  return { svc, rows, projectsFindFirst, lifecycle, partySelect, lockParty }
}

/** The bound parameters of the allowed-party predicate the service asked about. */
const partyParams = (h: ReturnType<typeof make>) =>
  new PgDialect().sqlToQuery(h.partySelect.mock.calls[0]![0].allowed).params

const settlementAttribution = (managerId: string) => ({
  expenseScope: 'MANAGER_SETTLEMENT',
  projectId: null,
  managerId,
  managerSharePercent: 50,
  managerSharePercentSource: 'USER_DEFAULT',
})

const projectAttribution = (managerId: string | null) => ({
  expenseScope: 'PROJECT',
  projectId: 'p-1',
  managerId,
  managerSharePercent: managerId ? 50 : null,
  managerSharePercentSource: managerId ? 'USER_DEFAULT' : null,
})

beforeEach(() => {
  expenseAttributionMock.mockReset()
  salaryAttributionMock.mockReset()
})

describe('TransactionEntryService.createExpense — MANAGER (PR 7b)', () => {
  const expense = {
    idempotencyKey: 'k-1',
    amount: 50,
    currency: 'USD',
    category: 'Hosting',
    ...RECEIPT,
  }
  const project = { ...expense, expenseScope: 'PROJECT' as const, projectId: 'p-1' }

  it('books a PROJECT expense of his own snapshot on a live project, paid by himself', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(projectAttribution(MANAGER.id))
    await expect(h.svc.createExpense(project, MANAGER)).resolves.toEqual({ id: 'tx-1' })
    expect(h.projectsFindFirst).toHaveBeenCalledTimes(1)
    expect(h.rows()).toHaveLength(1)
    expect(h.rows()[0]).toMatchObject({
      type: 'EXPENSE',
      senderId: MANAGER.id,
      managerId: MANAGER.id,
      periodMonth: kyivMonth,
      fundingSource: null,
    })
  })

  it.each([
    ['no scope (GENERAL by default)', { ...expense }],
    ['a GENERAL scope', { ...expense, expenseScope: 'GENERAL' as const }],
    // Naming himself as the manager makes only a MANAGER_SETTLEMENT his (D4).
    ['no scope naming himself', { ...expense, managerId: MANAGER.id }],
    [
      'a GENERAL scope naming himself',
      { ...expense, expenseScope: 'GENERAL' as const, managerId: MANAGER.id },
    ],
    [
      "another manager's MANAGER_SETTLEMENT",
      { ...expense, expenseScope: 'MANAGER_SETTLEMENT' as const, managerId: 'manager-2' },
    ],
    [
      'a MANAGER_SETTLEMENT with no manager',
      { ...expense, expenseScope: 'MANAGER_SETTLEMENT' as const },
    ],
  ])('refuses %s before any read (ADMIN only)', async (_label, data) => {
    const h = make()
    await expect(h.svc.createExpense(data, MANAGER)).rejects.toMatchObject(ADMIN_ONLY)
    expect(expenseAttributionMock).not.toHaveBeenCalled()
    expect(h.rows()).toHaveLength(0)
  })

  // S2 (company-account removal): Zod refuses COMPANY_ACCOUNT over HTTP; a stale value that
  // reaches the service no longer selects a company path, so his own expense books personally.
  it.each([
    ['his own PROJECT', project, projectAttribution(MANAGER.id)],
    [
      'his own MANAGER_SETTLEMENT',
      { ...expense, expenseScope: 'MANAGER_SETTLEMENT' as const, managerId: MANAGER.id },
      settlementAttribution(MANAGER.id),
    ],
  ])(
    'a stale company funding on %s books him as the payer, never the company',
    async (_l, data, attribution) => {
      const h = make()
      expenseAttributionMock.mockResolvedValue(attribution)
      await expect(
        h.svc.createExpense({ ...data, fundingSource: 'COMPANY_ACCOUNT' as never }, MANAGER),
      ).resolves.toEqual({ id: 'tx-1' })
      expect(h.rows()).toHaveLength(1)
      expect(h.rows()[0]).toMatchObject({
        senderId: MANAGER.id,
        senderLabel: null,
        fundingSource: null,
      })
    },
  )

  it.each([
    ['another manager', projectAttribution('manager-2'), { archivedAt: null }],
    ['no manager on the project', projectAttribution(null), { archivedAt: null }],
    ['an archived project', projectAttribution(MANAGER.id), { archivedAt: new Date() }],
  ])('refuses a PROJECT expense of %s and writes nothing', async (_label, attribution, row) => {
    const h = make({ project: row })
    expenseAttributionMock.mockResolvedValue(attribution)
    await expect(h.svc.createExpense(project, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.rows()).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('refuses an unknown project with the scope 403, before resolving the attribution', async () => {
    const h = make({ project: undefined })
    await expect(h.svc.createExpense(project, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.projectsFindFirst).toHaveBeenCalledTimes(1)
    expect(expenseAttributionMock).not.toHaveBeenCalled()
    expect(h.rows()).toHaveLength(0)
  })

  it('never reads the project for ADMIN, whoever the snapshot names', async () => {
    const h = make({ project: undefined })
    expenseAttributionMock.mockResolvedValue(projectAttribution('manager-2'))
    await h.svc.createExpense(project, ADMIN)
    expect(h.projectsFindFirst).not.toHaveBeenCalled()
    expect(h.rows()).toHaveLength(1)
  })
})

describe('TransactionEntryService.createExpense — settlement and named payer (D-EXP)', () => {
  const expense = {
    idempotencyKey: 'k-1',
    amount: 50,
    currency: 'USD',
    category: 'Hosting',
    ...RECEIPT,
  }
  const project = { ...expense, expenseScope: 'PROJECT' as const, projectId: 'p-1' }
  const settlement = { ...expense, expenseScope: 'MANAGER_SETTLEMENT' as const }

  it('a MANAGER books a MANAGER_SETTLEMENT naming himself, with no project read', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(settlementAttribution(MANAGER.id))
    await expect(
      h.svc.createExpense({ ...settlement, managerId: MANAGER.id }, MANAGER),
    ).resolves.toEqual({ id: 'tx-1' })
    expect(h.projectsFindFirst).not.toHaveBeenCalled()
    expect(h.partySelect).not.toHaveBeenCalled()
    expect(h.rows()[0]).toMatchObject({
      senderId: MANAGER.id,
      expenseScope: 'MANAGER_SETTLEMENT',
      managerId: MANAGER.id,
    })
  })

  it('a MANAGER PROJECT expense paid by an allowed ADMIN records that ADMIN as sender', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(projectAttribution(MANAGER.id))
    await h.svc.createExpense({ ...project, payerAdminId: 'admin-2' }, MANAGER)
    expect(h.partySelect).toHaveBeenCalledTimes(1)
    expect(partyParams(h)).toEqual(expect.arrayContaining([MANAGER.id, 'admin-2']))
    // His row is held before the check reads it.
    const [party, mode] = h.lockParty.mock.calls[0]!
    expect([new PgDialect().sqlToQuery(party).params, mode]).toEqual([['admin-2'], 'share'])
    expect(h.lockParty.mock.invocationCallOrder[0]).toBeLessThan(
      h.partySelect.mock.invocationCallOrder[0]!,
    )
    expect(h.rows()[0]).toMatchObject({ senderId: 'admin-2', createdBy: MANAGER.id })
  })

  it.each([
    ['an archived ADMIN', [{ allowed: false }]],
    ['a former (demoted) ADMIN', [{ allowed: false }]],
    ['a SENIOR', [{ allowed: false }]],
    ['an unknown user', []],
  ])('refuses %s as the payer with 403 NOT_ALLOWED and writes nothing', async (_l, partyRows) => {
    const h = make({ partyRows })
    expenseAttributionMock.mockResolvedValue(projectAttribution(MANAGER.id))
    await expect(
      h.svc.createExpense({ ...project, payerAdminId: 'party-x' }, MANAGER),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.rows()).toHaveLength(0)
    expect(h.lifecycle.afterTransactionCreated).not.toHaveBeenCalled()
  })

  it('an ADMIN expense without a payer stays paid by himself, with no party read', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(projectAttribution(null))
    await h.svc.createExpense({ ...expense, expenseScope: 'GENERAL' as const }, ADMIN)
    expect(h.partySelect).not.toHaveBeenCalled()
    expect(h.rows()[0]).toMatchObject({ senderId: ADMIN.id })
  })

  // SP-5 (owner decision 2026-12-15): a named payer is MANAGER-only; an ADMIN pays from himself.
  it.each([
    ['another active ADMIN', 'admin-2'],
    ['the MANAGER', MANAGER.id],
  ])('an ADMIN naming %s as payer gets 403 before any read', async (_l, payerAdminId) => {
    const h = make()
    await expect(h.svc.createExpense({ ...expense, payerAdminId }, ADMIN)).rejects.toMatchObject(
      PAYER_MUST_BE_SELF,
    )
    expect(h.partySelect).not.toHaveBeenCalled()
    expect(expenseAttributionMock).not.toHaveBeenCalled()
    expect(h.rows()).toHaveLength(0)
  })

  it('an ADMIN naming himself as payer is booked as if he named no one', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(projectAttribution(null))
    await expect(
      h.svc.createExpense(
        { ...expense, expenseScope: 'GENERAL' as const, payerAdminId: ADMIN.id },
        ADMIN,
      ),
    ).resolves.toEqual({ id: 'tx-1' })
    expect(h.rows()[0]).toMatchObject({ senderId: ADMIN.id, createdBy: ADMIN.id })
  })

  // SO2-1 (fix round 2): Zod `.uuid()` admits upper case; the session id is the stored lower case.
  it('a MANAGER naming himself in upper case still books his own MANAGER_SETTLEMENT', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(settlementAttribution(MANAGER.id))
    await expect(
      h.svc.createExpense({ ...settlement, managerId: MANAGER.id.toUpperCase() }, MANAGER),
    ).resolves.toEqual({ id: 'tx-1' })
    expect(h.rows()[0]).toMatchObject({ senderId: MANAGER.id, expenseScope: 'MANAGER_SETTLEMENT' })
  })

  it('an ADMIN naming himself in upper case as payer is booked, not the payer 403', async () => {
    const h = make()
    expenseAttributionMock.mockResolvedValue(projectAttribution(null))
    await expect(
      h.svc.createExpense(
        { ...expense, expenseScope: 'GENERAL' as const, payerAdminId: ADMIN.id.toUpperCase() },
        ADMIN,
      ),
    ).resolves.toEqual({ id: 'tx-1' })
    expect(h.rows()[0]).toMatchObject({ createdBy: ADMIN.id })
  })

  it('a replay never masks the refusal: an ADMIN key with a stored row still gets 403', async () => {
    const h = make({ stored: { id: 'tx-old', createdBy: ADMIN.id, deletedAt: null } })
    await expect(
      h.svc.createExpense({ ...expense, payerAdminId: 'admin-2' }, ADMIN),
    ).rejects.toMatchObject(PAYER_MUST_BE_SELF)
  })
})

// SR-M-1 / CR-M-1: the payer is part of the intent a key names, like the other compared columns.
describe('TransactionEntryService.createExpense — a key that comes back with another payer', () => {
  const sent = {
    idempotencyKey: 'k-1',
    amount: 50,
    currency: 'USD',
    category: 'Hosting',
    ...RECEIPT,
    expenseScope: 'MANAGER_SETTLEMENT' as const,
    managerId: MANAGER.id,
  }
  const storedBy = (senderId: string | null) => ({
    id: 'tx-old',
    createdBy: MANAGER.id,
    deletedAt: null,
    amount: '50.000000',
    currency: 'USD',
    receiverLabel: 'Hosting',
    fundingSource: null,
    expenseCategory: 'OTHER',
    expenseScope: 'MANAGER_SETTLEMENT',
    projectId: null,
    managerId: MANAGER.id,
    notes: null,
    receiptDocumentId: null,
    receiptExternalUrl: RECEIPT.receiptExternalUrl,
    senderId,
  })

  it.each([
    ['himself, now an ADMIN', MANAGER.id, { payerAdminId: ADMIN.id }],
    ['an ADMIN, now the payer dropped', ADMIN.id, {}],
    ['an ADMIN, now another ADMIN', ADMIN.id, { payerAdminId: 'admin-2' }],
  ])('stored paid by %s: 409 INTENT_MISMATCH, nothing written', async (_l, storedSender, extra) => {
    const h = make({ stored: storedBy(storedSender) })
    await expect(h.svc.createExpense({ ...sent, ...extra }, MANAGER)).rejects.toMatchObject(
      INTENT_MISMATCH,
    )
    expect(h.rows()).toHaveLength(0)
  })

  it.each([
    ['himself, retried without a payer', MANAGER.id, {}],
    ['an ADMIN, retried with the same ADMIN', ADMIN.id, { payerAdminId: ADMIN.id }],
  ])('stored paid by %s: replays the original row', async (_l, storedSender, extra) => {
    const h = make({ stored: storedBy(storedSender) })
    await expect(h.svc.createExpense({ ...sent, ...extra }, MANAGER)).resolves.toEqual({
      id: 'tx-old',
    })
    expect(h.rows()).toHaveLength(0)
  })
})

describe('TransactionEntryService.createSalary — MANAGER (PR 7b)', () => {
  const salary = {
    receiverId: 'junior-1',
    amount: 900,
    currency: 'USD',
    salaryMonth: '2026-12',
    idempotencyKey: 'key-1',
  }

  // The snapshot says whose profit the salary lowers, never who may record it.
  it.each([
    ['him', MANAGER.id],
    ['another manager', 'manager-2'],
    ['no manager', null],
  ])('records the salary of an employee attributed to %s', async (_label, managerId) => {
    const h = make()
    salaryAttributionMock.mockResolvedValue({ managerId })
    await expect(h.svc.createSalary(salary, MANAGER)).resolves.toEqual({ id: 'tx-1' })
    expect(h.rows()).toHaveLength(1)
    expect(h.rows()[0]).toMatchObject({
      type: 'SALARY',
      receiverId: 'junior-1',
      managerId,
      createdBy: MANAGER.id,
    })
  })

  it('refuses a legacy month and writes no row', async () => {
    const h = make()
    salaryAttributionMock.mockResolvedValue({ managerId: MANAGER.id })
    await expect(
      h.svc.createSalary({ ...salary, salaryMonth: '2026-11' }, MANAGER),
    ).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.rows()).toHaveLength(0)
  })

  it.each([
    ['an unknown receiver', undefined],
    ['an ADMIN receiver', { id: 'admin-2', role: 'ADMIN', archivedAt: null }],
    ['an archived junior', { id: 'junior-1', role: 'JUNIOR', archivedAt: new Date() }],
  ])('answers %s outside his scope with the scope 403 first', async (_label, user) => {
    const h = make({ user, receiverOk: [false, false] })
    await expect(h.svc.createSalary(salary, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.rows()).toHaveLength(0)
    expect(salaryAttributionMock).not.toHaveBeenCalled()
  })

  it('asks again inside the write: a receiver archived in between leaves no row', async () => {
    const h = make({ receiverOk: [true, false] })
    salaryAttributionMock.mockResolvedValue({ managerId: MANAGER.id })
    await expect(h.svc.createSalary(salary, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.rows()).toHaveLength(0)
  })

  // The row is a reminder: an ADMIN may date it ahead (D-2), a MANAGER may not.
  it('takes a future date from an ADMIN and refuses it from a MANAGER', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T10:00:00.000Z') })
    try {
      salaryAttributionMock.mockResolvedValue({ managerId: null })
      const ahead = { ...salary, txDate: '2026-12-31' }
      const admin = make()
      await admin.svc.createSalary(ahead, ADMIN)
      expect(admin.rows()[0]).toMatchObject({ txDate: new Date('2026-12-31T00:00:00.000Z') })
      const manager = make()
      await expect(manager.svc.createSalary(ahead, MANAGER)).rejects.toMatchObject({
        response: { code: 'FINANCE_TX_DATE_IN_FUTURE' },
        status: 400,
      })
      expect(manager.rows()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('asks nothing of the kind for an ADMIN', async () => {
    const h = make({ receiverOk: [false, false] })
    salaryAttributionMock.mockResolvedValue({ managerId: null })
    await expect(h.svc.createSalary(salary, ADMIN)).resolves.toEqual({ id: 'tx-1' })
  })

  it('keeps the not-found answer for an ADMIN', async () => {
    const h = make({ user: undefined })
    await expect(h.svc.createSalary(salary, ADMIN)).rejects.toMatchObject({
      response: { code: 'USER_NOT_FOUND' },
      status: 404,
    })
    expect(salaryAttributionMock).not.toHaveBeenCalled()
  })
})
