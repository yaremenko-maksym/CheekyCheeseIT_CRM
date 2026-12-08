/**
 * Manager-role plan PR 7b (AC 6, 8) at the SalaryPaymentService seam: a MANAGER pays a SALARY
 * of his own post-cutoff snapshot from his own pocket, and his PENDING→PAID claim also matches
 * his snapshot so a racing re-snapshot loses him the row. The real-DB proof is
 * `manager-cash-salary.rbac.integration.spec.ts`; this file is what the mutation gate sees.
 */
import { PgDialect } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@crm/shared'
import { SalaryPaymentService } from './salary-payment.service'

const NOW = new Date('2026-12-10T10:00:00.000Z')
const base = { displayName: 'U', email: 'u@x.com', avatarUrl: null, seniorSharePercent: 0 }
const ADMIN: SessionUser = { ...base, id: 'admin-1', role: 'ADMIN' }
const MANAGER: SessionUser = { ...base, id: 'manager-1', role: 'MANAGER' }
const OUT_OF_SCOPE = { response: { code: 'FINANCE_MANAGER_CASH_OUT_OF_SCOPE' }, status: 403 }
const personal = {
  fundingSource: 'ADMIN_PERSONAL' as const,
  currency: 'USD' as const,
  receiptExternalUrl: 'https://x.io/r',
}

function make(
  over: Record<string, unknown> | null,
  payer: Record<string, unknown>,
  project: { archivedAt: Date | null } | undefined = undefined,
  reads: { facts?: Record<string, unknown>; fresh?: Record<string, unknown>; flip?: boolean } = {},
) {
  const updateWheres: unknown[] = []
  const audit: Array<Record<string, unknown>> = []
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
  const rows = (r: unknown) =>
    Object.assign(Promise.resolve(r ? [r] : []), { limit: async () => (r ? [r] : []) })
  // Only the facts read joins; the re-read selects the bare row.
  const chain = (joined = false): Record<string, unknown> => ({
    from: () => chain(joined),
    leftJoin: () => chain(true),
    where: () => rows(joined ? reads.facts : reads.fresh),
  })
  const db = {
    db: {
      query: {
        transactions: { findFirst: vi.fn(async () => (over === null ? undefined : tx)) },
        // D-PAY-SCOPE: the MANAGER gate reads no receiver; the one users read is the payer.
        users: { findFirst: vi.fn(async () => payer) },
        projects: { findFirst: vi.fn(async () => project) },
      },
      update: () => ({
        set: () => ({
          where: (w: unknown) => {
            updateWheres.push(w)
            return { returning: async () => (reads.flip === false ? [] : [{ id: 'salary-1' }]) }
          },
        }),
      }),
      insert: () => ({ values: async (v: Record<string, unknown>) => void audit.push(v) }),
      select: (cols: unknown) => (selected.push(cols), chain()),
    },
  }
  const salary = {
    assertSalaryReceiverNotArchived: vi.fn(async () => undefined),
    salaryReceiverNotArchivedFilter: vi.fn(() => sql`true`),
  }
  const lifecycle = { safeAutoCreateInvoice: vi.fn(async () => undefined) }
  const svc = new SalaryPaymentService(db as never, salary as never, lifecycle as never)
  return { svc, updateWheres, audit, selected }
}

const claimParams = (where: unknown) => new PgDialect().sqlToQuery(where as never)

beforeEach(() => {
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

  // The receipt guard's read scope also names him, but inside an OR with his party rows; the claim
  // needs its own snapshot conjunct, so a row he only sent or received is never his to pay.
  it('claims his snapshot as its own conjunct, not only inside the read scope', async () => {
    const h = make({}, { id: MANAGER.id, role: 'MANAGER', displayName: 'M' })
    await h.svc.paySalary('salary-1', personal, MANAGER)
    expect(claimParams(h.updateWheres[0]).sql).toMatch(
      /"transactions"\."manager_id" = \$\d+ and "transactions"\."period_month" > \$\d+ and not exists/,
    )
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

  it('claims any snapshot without a manager predicate', async () => {
    const h = make({ managerId: 'manager-2' }, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await h.svc.paySalary('salary-1', personal, ADMIN)
    const claim = claimParams(h.updateWheres[0])
    expect(claim.sql).not.toContain('"manager_id"')
    expect(claim.sql).not.toContain('"period_month" > ')
    expect(claim.params).not.toContain('manager-2')
    // No receipt compare-and-set either: exactly the snapshot he read, nothing appended.
    expect(claim.params).toEqual(['salary-1', 'PENDING', '100.000000', 'USD', null])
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

describe('paySalary — a receipt already on the row (fix round 6, SO-6)', () => {
  const M = { id: MANAGER.id, role: 'MANAGER', displayName: 'M' }
  const facts = (over: Record<string, unknown>) => ({
    type: 'SALARY',
    status: 'PENDING',
    createdBy: ADMIN.id,
    receiptDocumentId: null,
    receiptExternalUrl: null,
    receiptUploadedBy: null,
    receiptAttachActorId: null,
    ...over,
  })
  const adminLink = { receiptExternalUrl: 'https://admin.test/r' }
  const hisFile = { receiptDocumentId: 'doc-his' }

  it.each([
    ['an ADMIN link', adminLink, facts({ ...adminLink, receiptAttachActorId: ADMIN.id })],
    [
      'an ADMIN file',
      { receiptDocumentId: 'doc-a' },
      facts({ receiptDocumentId: 'doc-a', receiptUploadedBy: ADMIN.id }),
    ],
    ['a row that left his scope', adminLink, undefined],
    [
      'a receipt that changed between the reads',
      hisFile,
      facts({ receiptDocumentId: 'doc-new', receiptUploadedBy: MANAGER.id }),
    ],
  ])('a MANAGER never pays over %s: scope 403, no write', async (_l, row, read) => {
    const h = make(row, M, undefined, { facts: read })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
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

  it('a MANAGER claim lost to a receipt an ADMIN attached meanwhile answers the scope 403', async () => {
    const h = make({}, M, undefined, {
      flip: false,
      fresh: { status: 'PENDING', deletedAt: null, ...adminLink },
    })
    await expect(h.svc.paySalary('salary-1', personal, MANAGER)).rejects.toMatchObject(OUT_OF_SCOPE)
  })

  it('a MANAGER who sends no receipt gets the 400 and the row keeps its receipt', async () => {
    const h = make(adminLink, M)
    await expect(
      h.svc.paySalary('salary-1', { ...personal, receiptExternalUrl: undefined }, MANAGER),
    ).rejects.toMatchObject({ status: 400 })
    expect(h.updateWheres).toHaveLength(0)
  })

  it('an ADMIN pays over any receipt: no facts read, no receipt compare', async () => {
    const h = make(adminLink, { id: ADMIN.id, role: 'ADMIN', displayName: 'A' })
    await h.svc.paySalary('salary-1', personal, ADMIN)
    expect(h.selected).toHaveLength(0)
    expect(claimParams(h.updateWheres[0]).sql).not.toContain('"receipt_external_url"')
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

  it('the PAY entry records the receipt it wrote (SO-4)', async () => {
    const h = make({}, M)
    await h.svc.paySalary('salary-1', personal, MANAGER)
    expect(h.audit[0]?.metadata).toMatchObject({ newDocId: null, newExtUrl: 'https://x.io/r' })
  })
})
