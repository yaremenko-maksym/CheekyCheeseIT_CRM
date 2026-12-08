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
) {
  const updateWheres: unknown[] = []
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
    ...over,
  }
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
            return { returning: async () => [{ id: 'salary-1' }] }
          },
        }),
      }),
      insert: () => ({ values: async () => undefined }),
    },
  }
  const salary = {
    assertSalaryReceiverNotArchived: vi.fn(async () => undefined),
    salaryReceiverNotArchivedFilter: vi.fn(() => sql`true`),
  }
  const lifecycle = { safeAutoCreateInvoice: vi.fn(async () => undefined) }
  const svc = new SalaryPaymentService(db as never, salary as never, lifecycle as never)
  return { svc, updateWheres }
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
