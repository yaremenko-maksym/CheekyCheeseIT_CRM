/**
 * Manager-role plan PR 7b (AC 6, 8) at the SalaryPaymentService seam: a MANAGER pays a post-cutoff
 * SALARY of his own snapshot, or of any active JUNIOR or HR but himself (owner 2026-12-20), from his
 * own pocket or an active ADMIN's (D-PAYER). His PENDING→PAID claim repeats that scope, so he loses a
 * row that leaves it in between. The real-DB proofs are `manager-cash-salary` and
 * `manager-any-employee-salary` (`.rbac.integration.spec.ts`); this file is what the mutation gate sees.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { managerPayableSalaryScope, managerReadScope } from './manager-money-scope.util'
import { SalaryPaymentService } from './salary-payment.service'

const consumeTxHashMock = vi.hoisted(() =>
  vi.fn(async (_conn: unknown, _claim: { txHash: string }) => ({ reclaimedAfterRelease: false })),
)
vi.mock('./onchain-tx', async (orig) => ({
  ...(await orig<typeof import('./onchain-tx')>()),
  consumeTxHash: consumeTxHashMock,
}))

const NOW = new Date('2026-12-10T10:00:00.000Z')
const base = {
  displayName: 'U',
  email: 'u@x.com',
  avatarUrl: null,
  locale: 'uk' as const,
  seniorSharePercent: 0,
}
const ADMIN: SessionUser = { ...base, id: 'admin-1', role: 'ADMIN' }
const MANAGER: SessionUser = { ...base, id: 'manager-1', role: 'MANAGER' }
const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }
// Fix round 9 (CPY-M-2): a claim lost to a receipt change names that cause.
const RECEIPT_CHANGED = { response: { code: 'FINANCE_MANAGER_RECEIPT_CHANGED' }, status: 409 }
const personal = {
  fundingSource: 'ADMIN_PERSONAL' as const,
  currency: 'USD' as const,
  receiptExternalUrl: 'https://x.io/r',
}

function make(
  over: Record<string, unknown> | null,
  payer: Record<string, unknown>,
  project: { archivedAt: Date | null } | undefined = undefined,
  reads: {
    facts?: Record<string, unknown>
    fresh?: Record<string, unknown>
    flip?: boolean
    auditFails?: boolean
    writeError?: Error
    // D-ASSERT: each allowed-party read answers the next value (the last one repeats); default allowed.
    partyAllowed?: boolean[]
  } = {},
) {
  const updateWheres: unknown[] = []
  const sets: Array<Record<string, unknown>> = []
  const audit: Array<Record<string, unknown>> = []
  // Owner decision 2026-12-08: whether each PAY entry was written inside a `transaction` callback.
  const auditInTx: boolean[] = []
  let inTx = false
  const tx = {
    id: 'salary-1',
    type: 'SALARY',
    status: 'PENDING',
    amount: '100.000000',
    currency: 'USD',
    receiverId: 'jr-1',
    notes: null,
    periodMonth: '2026-12',
    managerId: MANAGER.id,
    projectId: null,
    createdBy: ADMIN.id,
    senderId: null,
    txDate: new Date('2026-12-02T00:00:00.000Z'),
    createdAt: new Date('2026-12-02T00:00:00.000Z'),
    deletedAt: null,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    ...over,
  }
  // SO-6: `loadManagerRowFacts` (select…limit) and the claim-failure re-read (select…where).
  const selected: unknown[] = []
  const payerLocks: unknown[] = []
  const rows = (r: unknown) =>
    Object.assign(Promise.resolve(r ? [r] : []), { limit: async () => (r ? [r] : []) })
  // Only the facts read joins; the re-read selects the bare row.
  const chain = (joined = false): Record<string, unknown> => ({
    from: () => chain(joined),
    leftJoin: () => chain(true),
    where: () => rows(joined ? reads.facts : reads.fresh),
  })
  // D-ASSERT: `assertCashPartyAllowed` selects `{ allowed }` from the party's row.
  const partyReads: Array<{ cols: unknown; where: unknown }> = []
  const answers = [...(reads.partyAllowed ?? [true])]
  const partyChain = (cols: unknown): Record<string, unknown> => ({
    from: () => partyChain(cols),
    where: (where: unknown) => ({
      limit: async () => {
        partyReads.push({ cols, where })
        const allowed = answers.length > 1 ? answers.shift() : answers[0]
        return [{ allowed }]
      },
    }),
  })
  const conn = {
    query: {
      transactions: {
        findFirst: vi.fn(async (_query: { extras?: Record<string, unknown>; with?: unknown }) =>
          over === null ? undefined : tx,
        ),
      },
      // D-PAY-SCOPE: the MANAGER gate reads no receiver; the one users read is the payer.
      users: { findFirst: vi.fn(async () => payer) },
      projects: { findFirst: vi.fn(async () => project) },
    },
    update: () => ({
      set: (v: Record<string, unknown>) => (
        sets.push(v),
        {
          where: (w: unknown) => {
            updateWheres.push(w)
            return {
              returning: async () => {
                if (reads.writeError) throw reads.writeError
                return reads.flip === false ? [] : [{ id: 'salary-1' }]
              },
            }
          },
        }
      ),
    }),
    insert: () => ({
      values: async (v: Record<string, unknown>) => {
        if (reads.auditFails) throw new Error('journal down')
        audit.push(v)
        auditInTx.push(inTx)
      },
    }),
    select: (cols: unknown) =>
      cols && typeof cols === 'object' && 'allowed' in cols
        ? partyChain(cols)
        : cols && typeof cols === 'object' && 'receiptExternalUrl' in cols && !('status' in cols)
          ? // `lockStoredReceipt`: the receipt the flip finds on the row.
            { from: () => ({ where: () => ({ for: async () => [tx] }) }) }
          : cols && typeof cols === 'object' && 'role' in cols
            ? // `lockActiveAdminPayer`: the payer an ADMIN names, under lock.
              {
                from: () => ({
                  where: () => ({ for: async () => (payerLocks.push(cols), [payer]) }),
                }),
              }
            : (selected.push(cols), chain()),
    transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => {
      inTx = true
      try {
        return await fn(conn)
      } finally {
        inTx = false
      }
    }),
  }
  const db = { db: conn }
  const salary = {
    assertSalaryReceiverNotArchived: vi.fn(async () => undefined),
    salaryReceiverNotArchivedFilter: vi.fn(() => sql`true`),
  }
  const lifecycle = { safeAutoCreateInvoice: vi.fn(async () => undefined) }
  const svc = new SalaryPaymentService(db as never, salary as never, lifecycle as never)
  return {
    svc,
    updateWheres,
    sets,
    audit,
    auditInTx,
    selected,
    payerLocks,
    partyReads,
    transaction: conn.transaction,
    findTx: conn.query.transactions.findFirst,
  }
}

const claimParams = (where: unknown) => new PgDialect().sqlToQuery(where as never)

beforeEach(() => {
  consumeTxHashMock.mockClear()
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
})

describe('paySalary — MANAGER (PR 7b)', () => {
  it('pays a salary of his own snapshot, claiming only a row still his', async () => {
    const h = make({}, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).resolves.toEqual({
      id: 'salary-1',
    })
    const claim = claimParams(h.updateWheres[0])
    expect(claim.params).toContain(MANAGER.id)
    expect(claim.sql).toContain('"manager_id" = ')
  })

  // Only an ADMIN may pay a planned salary ahead of its day (D-2).
  it('refuses to pay a planned salary ahead, even on its own day', async () => {
    const h = make(
      { txDate: new Date('2026-12-31T00:00:00.000Z') },
      { id: MANAGER.id, role: 'MANAGER', displayName: 'M' },
    )
    await expect(
      h.svc.paySalary('salary-1', { ...personal, txDate: '2026-12-31' }, MANAGER),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_TX_DATE_IN_FUTURE' }, status: 400 })
    // Nor on the real day: his floor stays the salary's own day.
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYOUT_DATE_BEFORE_OBLIGATION' },
      status: 400,
    })
    expect(h.sets).toHaveLength(0)
  })

  // He reads `notes: null` on a salary, so neither a refusal nor its limit may speak of the note.
  it.each([
    { was: 900, sent: 97, row: `${'a'.repeat(900)} / ${'b'.repeat(97)}`, journal: undefined },
    { was: 900, sent: 98, row: 'a'.repeat(900), journal: 'b'.repeat(98) },
    { was: 1000, sent: 1000, row: 'a'.repeat(1000), journal: 'b'.repeat(1000) },
  ])('salary note of $was, his of $sent: both are kept', async ({ was, sent, row, journal }) => {
    const h = make(
      { notes: 'a'.repeat(was) },
      { id: MANAGER.id, role: 'MANAGER', displayName: 'M' },
    )
    await h.svc.paySalary('salary-1', { ...personal, notes: 'b'.repeat(sent) }, MANAGER)
    expect(h.sets[0]).toMatchObject({ notes: row })
    expect((h.audit[0]!.metadata as { paymentNote?: string }).paymentNote).toBe(journal)
    expect(h.auditInTx).toEqual([true])
  })

  it('claims only a row still after the cutoff (CR-H-2)', async () => {
    const h = make({}, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await h.svc.paySalary('salary-1', personal, MANAGER)
    const claim = claimParams(h.updateWheres[0])
    expect(claim.sql).toContain('"period_month" > ')
    expect(claim.params).toContain('2026-11')
  })

  it.each([
    ['an unknown id', null],
    ['another manager, already paid', { managerId: 'manager-2', status: 'PAID' }],
    ['another manager, not a salary', { managerId: 'manager-2', type: 'EXPENSE' }],
    ['a legacy month, already paid', { periodMonth: '2026-11', status: 'PAID' }],
  ])('answers the scope 403 first for %s (SR-M-2)', async (_label, over) => {
    const h = make(over, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.updateWheres).toHaveLength(0)
  })

  it.each([
    ['another manager', { managerId: 'manager-2' }],
    ['no manager', { managerId: null }],
    ['a legacy month', { periodMonth: '2026-11' }],
  ])('refuses a salary of %s and writes nothing', async (_label, over) => {
    const h = make(over, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.updateWheres).toHaveLength(0)
  })

  // Item 3 (fix round 2): the read-back is `findOne`, which hides an archived project's row from
  // him; the write must refuse first, never commit and then answer 403.
  it.each([
    ['an archived project', { archivedAt: new Date('2026-12-05T00:00:00.000Z') }],
    ['a project that is gone', undefined],
  ])('refuses a cron salary row of %s and writes nothing', async (_label, project) => {
    const h = make(
      { projectId: 'project-1' },
      { id: MANAGER.id, role: 'MANAGER', displayName: 'M' },
      project,
    )
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.updateWheres).toHaveLength(0)
  })

  // Owner D-PAY-SCOPE (2026-12-08): any receiver in his scope but himself; the pay path and his
  // DTO's payee name share `isManagerSalaryRow`.
  it.each([
    ['an HR receiver', 'hr-1'],
    ['an ACCOUNTANT receiver', 'acc-1'],
    ['a SENIOR receiver', 'sr-1'],
  ])('pays a salary of %s', async (_label, receiverId) => {
    const h = make({ receiverId }, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).resolves.toEqual({
      id: 'salary-1',
    })
  })

  it.each([
    ['his own salary', MANAGER.id],
    ['no receiver', null],
  ])('refuses %s with the scope 403 and writes nothing', async (_label, receiverId) => {
    const h = make({ receiverId }, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.updateWheres).toHaveLength(0)
  })

  it('claims only a row whose project is still live (fix round 5, SO-4)', async () => {
    const h = make({}, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await h.svc.paySalary('salary-1', personal, MANAGER)
    expect(claimParams(h.updateWheres[0]).sql).toContain('ap.archived_at is not null')
  })

  it('keeps the 400 for his own row that is not a salary', async () => {
    const h = make({ type: 'EXPENSE' }, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject({
      response: { code: 'FINANCE_PAY_SALARY_ONLY' },
    })
  })

  it('pays a cron salary row of a live project', async () => {
    const h = make(
      { projectId: 'project-1' },
      { id: MANAGER.id, role: 'MANAGER', displayName: 'M' },
      { archivedAt: null },
    )
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).resolves.toEqual({
      id: 'salary-1',
    })
  })
})

// Owner 2026-12-20 ("any employee"): a PENDING post-cutoff salary of a JUNIOR or an HR is his to pay
// whatever snapshot it carries. The row facts come with the row: its receiver's role and the pay scope.
describe('paySalary — MANAGER pays any employee’s salary (owner 2026-12-20)', () => {
  const me = { id: MANAGER.id, role: 'MANAGER', displayName: 'M' }
  const employee = {
    managerId: null,
    payableSalaryInScope: true,
    receiver: { role: 'JUNIOR' },
  }
  // Paid, no snapshot of his, and still in his list: the salary he paid himself.
  const paid = { ...employee, status: 'PAID', payableSalaryInScope: false, inManagerReads: true }

  it('reads the pay scope with the row for a MANAGER only, and the receiver’s role', async () => {
    const h = make(employee, me)
    await h.svc.paySalary('salary-1', personal, MANAGER)
    const arg = h.findTx.mock.calls[0]![0]
    expect(arg.with).toEqual({ receiver: { columns: { role: true } } })
    expect(Object.keys(arg.extras ?? {})).toEqual(['payableSalaryInScope', 'inManagerReads'])
    // The driver selects each extra under its SQL alias; an empty one is a zero-length identifier.
    expect(arg.extras).toMatchObject({
      payableSalaryInScope: { fieldAlias: 'payable_salary_in_scope' },
      inManagerReads: { fieldAlias: 'in_manager_reads' },
    })
    // Fix round 1, SR-M-1: the early gate reads the same predicate the claim uses. The not-pending
    // answer reads the scope of his own list, never the former partner's wider one.
    for (const [extra, predicate] of [
      ['payableSalaryInScope', managerPayableSalaryScope(MANAGER.id)],
      ['inManagerReads', managerReadScope(MANAGER.id, false)],
    ] as const) {
      const scope = claimParams((arg.extras![extra] as { sql: unknown }).sql)
      const rule = claimParams(predicate)
      expect(scope.sql).toBe(`(${rule.sql})`)
      expect(scope.params).toEqual(rule.params)
    }
    const a = make({}, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await a.svc.paySalary('salary-1', personal, ADMIN)
    expect(a.findTx.mock.calls[0]![0].extras).toBeUndefined()
  })

  it.each([
    ['a junior with no snapshot', { ...employee }],
    ['a junior with another manager’s snapshot', { ...employee, managerId: 'manager-2' }],
    ['an HR with no snapshot', { ...employee, receiver: { role: 'HR' } }],
  ])('pays %s and leaves the snapshot alone', async (_label, over) => {
    const h = make(over, me)
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).resolves.toEqual({
      id: 'salary-1',
    })
    expect(h.sets[0]).not.toHaveProperty('managerId')
    expect(h.sets[0]).not.toHaveProperty('managerSharePercent')
  })

  // The receipt guard carries the scope too, beside his own rows; the claim needs it as its own
  // conjunct, so a guard change never drops it and a row he only sent is never his to pay.
  it('claims the pay scope as its own conjunct, besides the receipt guard’s copy', async () => {
    const h = make(employee, me)
    await h.svc.paySalary('salary-1', personal, MANAGER)
    const claim = claimParams(h.updateWheres[0])
    expect(claim.sql.match(/re\.role in \(/g)).toHaveLength(2)
    expect(claim.params).toEqual(
      expect.arrayContaining([MANAGER.id, 'SALARY', 'PENDING', '2026-11', 'JUNIOR', 'HR']),
    )
  })

  it.each([
    ['a SENIOR without his snapshot', { ...employee, receiver: { role: 'SENIOR' } }],
    ['a DROP without his snapshot', { ...employee, receiver: { role: 'DROP' } }],
    ['an ADMIN', { ...employee, receiver: { role: 'ADMIN' } }],
    ['a receiver whose role was not read', { ...employee, receiver: null }],
    ['himself', { ...employee, receiverId: MANAGER.id }],
    ['a pre-cutoff junior salary', { ...employee, periodMonth: '2026-11' }],
    // Fix round 1, SR-M-1: outside the pay scope the 403 comes first, never the 400.
    ['a row the ADMIN already paid', { ...paid, inManagerReads: false }],
    ['a paid row whose read scope was not read', { ...paid, inManagerReads: undefined }],
    ['a row he paid, deleted since', { ...paid, deletedAt: new Date() }],
    ['a paid row that is no salary', { ...paid, type: 'EXPENSE' }],
    ['a pending row he reads but may not pay', { ...paid, status: 'PENDING' }],
    ['a deleted row', { ...employee, deletedAt: new Date(), payableSalaryInScope: false }],
    ['a row whose receiver is archived', { ...employee, payableSalaryInScope: false }],
    ['a row whose scope was not read', { ...employee, payableSalaryInScope: undefined }],
  ])('refuses %s with the scope 403 and writes nothing', async (_label, over) => {
    const h = make(over, me)
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.updateWheres).toHaveLength(0)
  })

  it('tells him that a salary he can still read is already paid, and writes nothing', async () => {
    const h = make(paid, me)
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
      status: 400,
    })
    expect(h.updateWheres).toHaveLength(0)
  })

  it('refuses a junior’s salary of an archived row project before any write', async () => {
    const h = make({ ...employee, projectId: 'project-1' }, me, { archivedAt: new Date() })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
    expect(h.updateWheres).toHaveLength(0)
  })
})

describe('paySalary — ADMIN keeps his rules (PR 7b)', () => {
  it('pays a salary row of an archived project, to any receiver', async () => {
    const h = make(
      { projectId: 'project-1' },
      { id: ADMIN.id, role: 'ADMIN', displayName: 'A' },
      { archivedAt: new Date('2026-12-05T00:00:00.000Z') },
    )
    await expect(h.svc.paySalary('salary-1', personal, ADMIN)).resolves.toEqual({
      id: 'salary-1',
    })
  })

  it('a file receipt bound to another transaction answers 409, anything else rethrows', async () => {
    const payer = { id: ADMIN.id, role: 'ADMIN', displayName: 'A' }
    const violation = (constraint: string) =>
      Object.assign(new Error('duplicate key'), { code: '23505', constraint })
    const bound = make({}, payer, undefined, {
      writeError: violation('uq_transactions_receipt_document_id'),
    })
    await expect(bound.svc.paySalary('salary-1', personal, ADMIN)).rejects.toMatchObject({
      status: 409,
      response: { code: 'FINANCE_RECEIPT_DOCUMENT_ALREADY_BOUND' },
    })
    const other = violation('uq_something_else')
    const h = make({}, payer, undefined, { writeError: other })
    await expect(h.svc.paySalary('salary-1', personal, ADMIN)).rejects.toBe(other)
  })

  it('claims any snapshot without a manager predicate', async () => {
    const h = make({ managerId: 'manager-2' }, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await h.svc.paySalary('salary-1', personal, ADMIN)
    const claim = claimParams(h.updateWheres[0])
    expect(claim.sql).not.toContain('"manager_id"')
    expect(claim.sql).not.toContain('"period_month" > ')
    expect(claim.params).not.toContain('manager-2')
    // No receipt compare-and-set either: exactly the snapshot he read, nothing appended.
    expect(claim.params).toEqual([
      'salary-1',
      'PENDING',
      '100.000000',
      'USD',
      '2026-12-02T00:00:00.000Z',
      null,
    ])
  })

  it('still answers 404 for an unknown id', async () => {
    const h = make(null, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await expect(h.svc.paySalary('salary-1', personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_FOUND' },
      status: 404,
    })
  })

  it('still refuses a non-ADMIN payer', async () => {
    const h = make({}, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await expect(
      h.svc.paySalary('salary-1', { ...personal, payerAdminId: MANAGER.id }, ADMIN),
    ).rejects.toMatchObject({ response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN' } })
    expect(h.updateWheres).toHaveLength(0)
  })
})

describe('paySalary — a receipt already on the row (fix round 6, SO-6; fix round 7, SO-1)', () => {
  const M = { id: MANAGER.id, role: 'MANAGER', displayName: 'M' }
  const facts = (over: Record<string, unknown>) => ({
    type: 'SALARY',
    status: 'PENDING',
    deletedAt: null,
    createdBy: ADMIN.id,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    receiptUploadedBy: null,
    receiptAttachActorId: null,
    ...over,
  })
  const adminLink = { receiptExternalUrl: 'https://admin.test/r' }
  const hisFile = { receiptDocumentId: 'doc-his' }

  // Fix round 10 (CPY-L-1): a row in his scope refused for its receipt state is the 409 (his dialog
  // is stale), or the not-pending 400 once the row left PENDING; only a row out of scope is the 403.
  const CHANGED = { response: { code: 'FINANCE_MANAGER_RECEIPT_CHANGED' }, status: 409 }
  const NOT_PENDING = { response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' }, status: 400 }
  it.each([
    ['an ADMIN link', adminLink, facts({ ...adminLink, receiptAttachActorId: ADMIN.id }), CHANGED],
    [
      'an ADMIN file',
      { receiptDocumentId: 'doc-a' },
      facts({ receiptDocumentId: 'doc-a', receiptUploadedBy: ADMIN.id }),
      CHANGED,
    ],
    ['a row that left his scope', adminLink, undefined, OUT_OF_SCOPE],
    [
      'a receipt that changed between the reads',
      hisFile,
      facts({ receiptDocumentId: 'doc-new', receiptUploadedBy: MANAGER.id }),
      CHANGED,
    ],
    [
      'a row paid between the reads',
      hisFile,
      facts({ ...hisFile, receiptUploadedBy: MANAGER.id, status: 'PAID' }),
      NOT_PENDING,
    ],
  ])('a MANAGER never pays over %s, no write', async (_l, row, read, expected) => {
    const h = make(row, M, undefined, read ? { facts: read } : {})
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(expected)
    expect(h.updateWheres).toHaveLength(0)
  })

  it('a MANAGER pays over his own file; the claim re-asserts it (compare-and-set)', async () => {
    const h = make(hisFile, M, undefined, {
      facts: facts({ ...hisFile, receiptUploadedBy: MANAGER.id }),
    })
    await h.svc.paySalary('salary-1', personal, MANAGER)
    const claim = claimParams(h.updateWheres[0])
    expect(claim.sql).toContain('"receipt_document_id" = ')
    expect(claim.params).toContain('doc-his')
    expect(claim.sql).toContain('"receipt_external_url" is null')
  })

  it('a MANAGER pay of a row with no receipt reads no facts and claims a row still without one', async () => {
    const h = make({}, M)
    await h.svc.paySalary('salary-1', personal, MANAGER)
    expect(h.selected).toHaveLength(0)
    const claim = claimParams(h.updateWheres[0]).sql
    expect(claim).toContain('"receipt_document_id" is null')
    expect(claim).toContain('"receipt_external_url" is null')
  })

  it('a MANAGER claim lost to a receipt an ADMIN attached meanwhile answers the 409', async () => {
    const h = make({}, M, undefined, {
      flip: false,
      fresh: { status: 'PENDING', deletedAt: null, ...adminLink },
    })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(
      RECEIPT_CHANGED,
    )
  })

  // Owner decision 2026-12-08 (fix round 7, SO-1 = QA-MED-7): his pay of a row carrying a receipt
  // he did not bind sends none and keeps it.
  const none = { ...personal, receiptExternalUrl: undefined }
  it.each([
    [
      'an ADMIN link',
      adminLink,
      facts({ ...adminLink, receiptAttachActorId: ADMIN.id }),
      'https://admin.test/r',
    ],
    [
      'an ADMIN file',
      { receiptDocumentId: 'doc-a' },
      facts({ receiptDocumentId: 'doc-a', receiptUploadedBy: ADMIN.id }),
      'doc-a',
    ],
  ])(
    'a MANAGER pays over %s with no receipt: kept, re-asserted, no receipt journaled as his',
    async (_l, row, read, kept) => {
      const h = make(row, M, undefined, read ? { facts: read } : {})
      await expect(h.svc.paySalary('salary-1', none, MANAGER)).resolves.toEqual({ id: 'salary-1' })
      expect(h.sets[0]).toMatchObject({ status: 'PAID', senderId: MANAGER.id })
      expect(h.sets[0]).not.toHaveProperty('receiptDocumentId')
      expect(h.sets[0]).not.toHaveProperty('receiptExternalUrl')
      expect(claimParams(h.updateWheres[0]).params).toContain(kept)
      // The PAY entry commits with the flip and records no receipt, so the kept one never reads as his.
      expect(h.transaction).toHaveBeenCalledTimes(1)
      expect(h.audit).toHaveLength(1)
      expect(h.auditInTx).toEqual([true])
      expect(h.audit[0]).toMatchObject({ action: 'PAY', targetId: 'salary-1', actorId: MANAGER.id })
      expect(h.audit[0]?.metadata).toMatchObject({
        oldDocId: null,
        oldExtUrl: null,
        newDocId: null,
        newExtUrl: null,
      })
    },
  )

  // Issue #1697: the kept link is the evidence, so its hash is claimed; a legacy malformed one is
  // not his to fix and claims nothing.
  it.each([
    ['a valid hash', `https://etherscan.io/tx/0x${'a'.repeat(64)}`, `0x${'a'.repeat(64)}`],
    ['a malformed hash', `https://etherscan.io/tx/0x${'a'.repeat(63)}`, null],
  ])('a kept link with %s decides the stored hash', async (_l, receiptExternalUrl, txHash) => {
    const link = { receiptExternalUrl }
    const h = make(link, M, undefined, {
      facts: facts({ ...link, receiptAttachActorId: ADMIN.id }),
    })
    await h.svc.paySalary('salary-1', none, MANAGER)
    expect(h.sets[0]).toMatchObject({ status: 'PAID', txHash })
    expect(consumeTxHashMock.mock.calls.map(([, claim]) => claim.txHash)).toEqual(
      txHash ? [txHash] : [],
    )
  })

  it('a kept-receipt pay fails when its PAY entry cannot be written (it commits with the flip)', async () => {
    const h = make(adminLink, M, undefined, {
      facts: facts({ ...adminLink, receiptAttachActorId: ADMIN.id }),
      auditFails: true,
    })
    await expect(h.svc.paySalary('salary-1', none, MANAGER)).rejects.toThrow('journal down')
    expect(h.transaction).toHaveBeenCalledTimes(1)
  })

  it('a kept-receipt claim lost to a receipt change answers the 409 and journals nothing', async () => {
    const h = make(adminLink, M, undefined, {
      facts: facts({ ...adminLink, receiptAttachActorId: ADMIN.id }),
      flip: false,
      fresh: {
        status: 'PENDING',
        deletedAt: null,
        receiptDocumentId: null,
        receiptExternalUrl: 'https://other/r',
      },
    })
    await expect(h.svc.paySalary('salary-1', none, MANAGER)).rejects.toMatchObject(RECEIPT_CHANGED)
    expect(h.audit).toHaveLength(0)
  })

  it.each([
    ['his own file', hisFile, facts({ ...hisFile, receiptUploadedBy: MANAGER.id })],
    ['no receipt', {}, undefined],
  ])(
    'a MANAGER who sends no receipt over %s still gets the mandatory-receipt 400, no write',
    async (_l, row, read) => {
      const h = make(row, M, undefined, read ? { facts: read } : {})
      await expect(h.svc.paySalary('salary-1', none, MANAGER)).rejects.toMatchObject({
        status: 400,
      })
      expect(h.updateWheres).toHaveLength(0)
    },
  )

  it('an ADMIN who sends no receipt over an ADMIN link still gets the 400 (ADMIN unchanged)', async () => {
    const h = make(adminLink, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await expect(h.svc.paySalary('salary-1', none, ADMIN)).rejects.toMatchObject({ status: 400 })
    expect(h.updateWheres).toHaveLength(0)
  })

  // D-AUDIT: a MANAGER pay that writes its own receipt journals inside the flip's transaction too.
  it('a MANAGER pay that writes its own receipt journals inside the flip', async () => {
    const h = make({}, M)
    await h.svc.paySalary('salary-1', personal, MANAGER)
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(h.auditInTx).toEqual([true])
    expect(h.sets[0]).toMatchObject({
      receiptDocumentId: null,
      receiptExternalUrl: 'https://x.io/r',
    })
  })

  it('an ADMIN pay flips and journals in one transaction, with no payingManagerId', async () => {
    const h = make({}, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await h.svc.paySalary('salary-1', personal, ADMIN)
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(h.auditInTx).toEqual([true])
    expect(h.audit[0]?.metadata).not.toHaveProperty('payingManagerId')
    expect(h.partyReads).toHaveLength(0)
    expect(h.payerLocks).toHaveLength(1)
  })

  it('an ADMIN pays over any receipt: no facts read, no receipt compare', async () => {
    const h = make(adminLink, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await h.svc.paySalary('salary-1', personal, ADMIN)
    expect(h.selected).toHaveLength(0)
    expect(claimParams(h.updateWheres[0]).sql).not.toContain('"receipt_external_url"')
    expect(h.audit[0]?.metadata).toMatchObject({
      oldDocId: null,
      oldExtUrl: adminLink.receiptExternalUrl,
    })
  })

  it('an ADMIN claim lost while still PENDING keeps FINANCE_ROW_STATE_CHANGED_WHILE_EDITING', async () => {
    const h = make({}, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' }, undefined, {
      flip: false,
      fresh: { status: 'PENDING', deletedAt: null, ...adminLink },
    })
    await expect(h.svc.paySalary('salary-1', personal, ADMIN)).rejects.toMatchObject({
      response: { code: 'FINANCE_ROW_STATE_CHANGED_WHILE_EDITING' },
    })
  })

  it('the PAY entry records the receipt it replaced and the one it wrote (SO-4)', async () => {
    const h = make(hisFile, M, undefined, {
      facts: facts({ ...hisFile, receiptUploadedBy: MANAGER.id }),
    })
    await h.svc.paySalary('salary-1', personal, MANAGER)
    expect(h.audit[0]?.metadata).toMatchObject({
      oldDocId: hisFile.receiptDocumentId,
      oldExtUrl: null,
      newDocId: null,
      newExtUrl: 'https://x.io/r',
    })
  })
})

// D-PAYER / D-CLAIM / D-AUDIT: a MANAGER may name himself or an active ADMIN as the payer.
describe('paySalary — MANAGER names an allowed payer (D-PAYER)', () => {
  const NOT_ALLOWED = {
    response: { code: 'FINANCE_MANAGER_CASH_PARTY_NOT_ALLOWED' },
    status: 403,
  }
  const A = { id: ADMIN.id, role: 'ADMIN', displayName: 'A' }
  const viaAdmin = { ...personal, payerAdminId: ADMIN.id }

  it('pays from an active ADMIN: sender is the ADMIN, the PAY entry commits in the flip', async () => {
    const h = make({}, A)
    await expect(h.svc.paySalary('salary-1', viaAdmin, MANAGER)).resolves.toEqual({
      id: 'salary-1',
    })
    expect(h.sets[0]).toMatchObject({ status: 'PAID', senderId: ADMIN.id, senderLabel: 'A' })
    expect(h.transaction).toHaveBeenCalledTimes(1)
    expect(h.auditInTx).toEqual([true])
    expect(h.audit[0]).toMatchObject({ action: 'PAY', actorId: MANAGER.id })
    expect(h.audit[0]?.metadata).toMatchObject({
      payingManagerId: MANAGER.id,
      newDocId: null,
      newExtUrl: 'https://x.io/r',
    })
  })

  it('checks the party with the allowed-party predicate, actor = him, party = the payer', async () => {
    const h = make({}, A)
    await h.svc.paySalary('salary-1', viaAdmin, MANAGER)
    expect(h.partyReads).toHaveLength(1)
    const read = new PgDialect().sqlToQuery((h.partyReads[0]?.cols as { allowed: never }).allowed)
    expect(read.sql).toContain(
      "cp.role = 'ADMIN' and cp.archived_at is null and cp.admin_until is null",
    )
    expect(read.params).toEqual([ADMIN.id, MANAGER.id])
  })

  it('re-asserts the party in the claim (D-CLAIM)', async () => {
    const h = make({}, A)
    await h.svc.paySalary('salary-1', viaAdmin, MANAGER)
    const claim = claimParams(h.updateWheres[0])
    expect(claim.sql).toContain('exists (select 1 from "users" cp where cp.id = ')
    expect(claim.params).toEqual(expect.arrayContaining([ADMIN.id, MANAGER.id]))
  })

  it('keeps his own id as the payer under impersonation; the actor is the impersonator', async () => {
    const h = make({}, A)
    await h.svc.paySalary('salary-1', viaAdmin, { ...MANAGER, impersonatorId: 'imp-1' })
    expect(h.audit[0]).toMatchObject({ actorId: 'imp-1' })
    expect(h.audit[0]?.metadata).toMatchObject({ payingManagerId: MANAGER.id })
  })

  it('still pays from his own pocket (self payer)', async () => {
    const h = make({}, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await h.svc.paySalary('salary-1', { ...personal, payerAdminId: MANAGER.id }, MANAGER)
    expect(h.sets[0]).toMatchObject({ senderId: MANAGER.id })
    expect(
      new PgDialect().sqlToQuery((h.partyReads[0]?.cols as { allowed: never }).allowed).params,
    ).toEqual([MANAGER.id, MANAGER.id])
    expect(h.audit[0]?.metadata).toMatchObject({ payingManagerId: MANAGER.id })
  })

  it('QA-LOW-2: the archived-payer refusal is ADMIN-actor only; a MANAGER stays on his party check', async () => {
    const h = make({}, { ...A, archivedAt: new Date() })
    await h.svc.paySalary('salary-1', viaAdmin, MANAGER)
    expect(h.sets[0]).toMatchObject({ senderId: A.id })
  })

  // The predicate refuses each of these (`allowedCashPartySql`); the real-DB proof is the RBAC spec.
  it.each([
    ['an archived ADMIN', { ...A, archivedAt: new Date() }],
    ['a former partner (admin_until set)', { ...A, adminUntil: new Date() }],
    ['a SENIOR', { id: 'senior-1', role: 'SENIOR', displayName: 'S' }],
    ['an unknown id', undefined],
  ])('refuses %s as the payer with the 403, no write', async (_l, payer) => {
    const h = make({}, payer as never, undefined, { partyAllowed: [false] })
    await expect(
      h.svc.paySalary('salary-1', { ...personal, payerAdminId: 'other-1' }, MANAGER),
    ).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.updateWheres).toHaveLength(0)
    expect(h.audit).toHaveLength(0)
  })

  it('a claim lost to the payer leaving the allowed set answers the 403, journals nothing', async () => {
    const h = make({}, A, undefined, {
      flip: false,
      partyAllowed: [true, false],
      fresh: {
        status: 'PENDING',
        deletedAt: null,
        receiptDocumentId: null,
        receiptExternalUrl: null,
      },
    })
    await expect(h.svc.paySalary('salary-1', viaAdmin, MANAGER)).rejects.toMatchObject(NOT_ALLOWED)
    expect(h.partyReads).toHaveLength(2)
    // CR-H-1 (fix round 1): the explainer re-reads exactly { actorId: him, partyId: the payer }.
    const reread = h.partyReads[1]!
    expect(claimParams((reread.cols as { allowed: never }).allowed).params).toEqual([
      ADMIN.id,
      MANAGER.id,
    ])
    expect(claimParams(reread.where).params).toEqual([ADMIN.id])
    expect(h.audit).toHaveLength(0)
  })

  it('a claim lost while the payer is still allowed keeps the other explanations', async () => {
    const h = make({}, A, undefined, {
      flip: false,
      fresh: { status: 'PAID', deletedAt: null, receiptDocumentId: null, receiptExternalUrl: null },
    })
    await expect(h.svc.paySalary('salary-1', viaAdmin, MANAGER)).rejects.toMatchObject({
      response: { code: 'FINANCE_TRANSACTION_NOT_PENDING' },
    })
  })

  it('an allowed party whose payer row is gone still answers the 400, no write', async () => {
    const h = make({}, undefined as never)
    await expect(h.svc.paySalary('salary-1', viaAdmin, MANAGER)).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN' },
      status: 400,
    })
    expect(h.updateWheres).toHaveLength(0)
  })

  it('an ADMIN actor still gets the 400 for a SENIOR payer, and reads no party', async () => {
    const h = make({}, { id: 'senior-1', role: 'SENIOR', displayName: 'S' })
    await expect(
      h.svc.paySalary('salary-1', { ...personal, payerAdminId: 'senior-1' }, ADMIN),
    ).rejects.toMatchObject({
      response: { code: 'FINANCE_PAYER_ACCOUNT_MUST_BE_ADMIN' },
      status: 400,
    })
    expect(h.partyReads).toHaveLength(0)
    expect(h.updateWheres).toHaveLength(0)
  })
})
