/**
 * Manager-role plan PR 5c, SO2-1 / SR-L-3 (PR #1598 round 2): the cron writes no SALARY row for
 * a junior with no resolvable amount (owner decision 2026-12-06) and must not drop them silently.
 * One warning per such junior: user id, month and reason; no name or e-mail (logs are not a PII
 * sink). Kept out of `salary-payment.service.spec.ts` (over 800 lines; split is backlog 508).
 */
import { Logger } from '@nestjs/common'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SalaryPaymentService } from './salary-payment.service'

function make(withoutSalary: Array<Record<string, unknown>>) {
  const transaction = vi.fn()
  const db = {
    db: {
      query: { users: { findFirst: vi.fn(async () => ({ id: 'admin-1', role: 'ADMIN' })) } },
      transaction,
    },
  }
  const salary = {
    resolveHrAccountantSalaryReceivers: vi.fn(async () => []),
    resolveJuniorSalaryPopulation: vi.fn(async () => ({ receivers: [], withoutSalary })),
  }
  const svc = new SalaryPaymentService(db as never, salary as never, {} as never)
  return { svc, transaction }
}

describe('SalaryPaymentService.createMonthlySalaries — junior without a salary', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('logs one MISSING_MONTHLY_SALARY warning per junior, ids only, and writes no row', async () => {
    const h = make([
      { id: 'jr-1', displayName: 'Secret Name', projectId: 'p-1', projectName: 'P' },
      { id: 'jr-2', displayName: 'Other Name', projectId: 'p-2', projectName: 'Q' },
    ])
    await h.svc.createMonthlySalaries('2026-12')
    expect(warnSpy.mock.calls).toEqual([
      [
        'createMonthlySalaries: no resolvable monthly salary for junior jr-1 month=2026-12 — MISSING_MONTHLY_SALARY',
      ],
      [
        'createMonthlySalaries: no resolvable monthly salary for junior jr-2 month=2026-12 — MISSING_MONTHLY_SALARY',
      ],
    ])
    expect(h.transaction).not.toHaveBeenCalled()
  })

  it('logs nothing when every junior has a salary', async () => {
    const h = make([])
    await h.svc.createMonthlySalaries('2026-12')
    expect(warnSpy).not.toHaveBeenCalled()
  })
})
