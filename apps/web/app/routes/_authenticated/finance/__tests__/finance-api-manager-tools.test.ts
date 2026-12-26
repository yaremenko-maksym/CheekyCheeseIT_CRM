/**
 * Backlog 504: the three ADMIN calls ask the right endpoints, and the two that answer with the gap
 * report refuse a body that is not the contract. The component specs mock `financeApi`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
const post = vi.fn()
const patch = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
    patch: (...args: unknown[]) => patch(...args),
  },
}))

import { financeApi } from '../api'

const REPORT = {
  month: '2026-11',
  missing: [
    {
      userId: '00000000-0000-4000-8000-000000000001',
      displayName: 'Junior One',
      role: 'JUNIOR',
      expectedAmount: null,
      projectId: null,
      projectName: null,
      reason: 'MISSING_MONTHLY_SALARY',
    },
  ],
}
const BROKEN = { ...REPORT, missing: [{ ...REPORT.missing[0], reason: 'SOMETHING_ELSE' }] }

beforeEach(() => {
  get.mockReset()
  post.mockReset()
  patch.mockReset()
})

describe('financeApi — manager attribution and the salary month gap', () => {
  it('sends the attribution to the row it is for', async () => {
    patch.mockResolvedValue({ data: { id: 'tx-1' } })
    const body = { managerId: '00000000-0000-4000-8000-000000000009', managerSharePercent: 26 }
    await expect(financeApi.setManagerAttribution('tx-1', body)).resolves.toEqual({ id: 'tx-1' })
    expect(patch).toHaveBeenCalledWith('/transactions/tx-1/manager-attribution', body)
  })

  it('reads the gap of one month, a null amount included', async () => {
    get.mockResolvedValue({ data: REPORT })
    await expect(financeApi.getSalaryMonthGap('2026-11')).resolves.toEqual(REPORT)
    expect(get).toHaveBeenCalledWith('/finance/salary-month-gap', { params: { month: '2026-11' } })
  })

  it('runs the accrual for one month and returns what is still missing', async () => {
    post.mockResolvedValue({ data: REPORT })
    await expect(financeApi.backfillSalaryMonth('2026-11')).resolves.toEqual(REPORT)
    expect(post).toHaveBeenCalledWith('/finance/salary-month-backfill', { month: '2026-11' })
  })

  it('refuses a report that is not the contract', async () => {
    get.mockResolvedValue({ data: BROKEN })
    post.mockResolvedValue({ data: BROKEN })
    await expect(financeApi.getSalaryMonthGap('2026-11')).rejects.toThrow()
    await expect(financeApi.backfillSalaryMonth('2026-11')).rejects.toThrow()
  })
})
