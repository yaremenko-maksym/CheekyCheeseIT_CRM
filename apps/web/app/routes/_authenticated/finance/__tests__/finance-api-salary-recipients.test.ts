/**
 * Owner 2026-12-20: `financeApi.getSalaryRecipients` asks the right endpoint and REFUSES a body
 * that is not the contract. The component specs mock the query wholesale, so nothing else executes
 * this method's URL or its `.parse()`. Same shape as `finance-api-cash-parties.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => get(...args) },
}))

import { financeApi } from '../api'

const RECIPIENTS = [
  { id: '00000000-0000-4000-8000-000000000001', displayName: 'Junior One', role: 'JUNIOR' },
  { id: '00000000-0000-4000-8000-000000000002', displayName: 'HR One', role: 'HR' },
]

beforeEach(() => {
  get.mockReset()
})

describe('financeApi.getSalaryRecipients', () => {
  it('reads /finance/salary-recipients and returns the parsed body', async () => {
    get.mockResolvedValue({ data: RECIPIENTS })
    await expect(financeApi.getSalaryRecipients()).resolves.toEqual(RECIPIENTS)
    expect(get).toHaveBeenCalledWith('/finance/salary-recipients')
  })

  it('refuses a body that is not the contract', async () => {
    get.mockResolvedValue({ data: [{ ...RECIPIENTS[0], role: 'SENIOR' }] })
    await expect(financeApi.getSalaryRecipients()).rejects.toThrow()
  })
})
