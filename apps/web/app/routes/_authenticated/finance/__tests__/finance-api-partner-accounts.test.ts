/**
 * Manager-role plan PR 9b — `partnerAccountsApi` and `financeApi.createManagerPayout` ask the right endpoint and REFUSES a body that
 * is not the contract. The component specs mock `partnerAccountsApi` wholesale, so nothing else
 * executes these methods' URLs or their `.parse()`.
 *
 * Mirrors `finance-api-salary-parts.test.ts`, including its static import: `vi.mock` is hoisted,
 * and a top-level dynamic import crashes Stryker's runner.
 */
import type { CreateManagerPayoutDto } from '@crm/shared'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
const post = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
  },
}))

import { CREATE_TIMEOUT_MS, financeApi, partnerAccountsApi } from '../api'

const ACCOUNT = {
  userId: '00000000-0000-4000-8000-000000000001',
  displayName: 'Kostya',
  legacy: 100,
  earned: 50,
  inHand: 30,
  balance: 120,
  negative: false,
  stale: false,
  archived: false,
  drilldown: [],
  legacyBreakdown: null,
}

beforeEach(() => {
  get.mockReset()
  post.mockReset()
})

describe('partnerAccountsApi.list', () => {
  it('reads the company-wide list and returns the parsed body', async () => {
    const body = { accounts: [ACCOUNT], owners: [], uncountedRows: [] }
    get.mockResolvedValue({ data: body })
    await expect(partnerAccountsApi.list()).resolves.toEqual(body)
    expect(get).toHaveBeenCalledWith('/finance/partner-accounts')
  })

  it('refuses a body that is not the contract', async () => {
    get.mockResolvedValue({ data: { accounts: 'nope' } })
    await expect(partnerAccountsApi.list()).rejects.toThrow()
  })
})

describe('partnerAccountsApi.managerSummary', () => {
  it("reads the manager's own summary and returns the parsed body", async () => {
    get.mockResolvedValue({ data: { partnerAccount: ACCOUNT } })
    await expect(partnerAccountsApi.managerSummary()).resolves.toEqual({ partnerAccount: ACCOUNT })
    expect(get).toHaveBeenCalledWith('/finance/summary')
  })

  it('refuses a body that is not the contract', async () => {
    get.mockResolvedValue({ data: {} })
    await expect(partnerAccountsApi.managerSummary()).rejects.toThrow()
  })
})

describe('financeApi.createManagerPayout', () => {
  it('posts the payout to its own endpoint and returns the created transaction', async () => {
    const body: CreateManagerPayoutDto = {
      idempotencyKey: '00000000-0000-4000-8000-0000000000aa',
      receiverId: ACCOUNT.userId,
      amount: 10,
      currency: 'USD',
    }
    post.mockResolvedValue({ data: { id: 'tx-1' } })
    await expect(financeApi.createManagerPayout(body)).resolves.toEqual({ id: 'tx-1' })
    expect(post).toHaveBeenCalledWith('/transactions/manager-payout', body, {
      timeout: CREATE_TIMEOUT_MS,
    })
  })

  // nginx may take 10 s to connect and 60 s to read: an answer it still gives must be heard.
  it('every create of the sheet ends by itself, later than the proxy does', async () => {
    expect(CREATE_TIMEOUT_MS).toBeGreaterThan(70_000)
    post.mockResolvedValue({ data: { id: 'tx-1' } })
    const creates = [
      financeApi.createAdminIncome,
      financeApi.createSeniorIncome,
      financeApi.createDropIncome,
      financeApi.declareUsdtProjectIncome,
      financeApi.createExpense,
      financeApi.createSalary,
      financeApi.createManagerPayout,
    ]
    for (const create of creates) expect(await create({} as never)).toEqual({ id: 'tx-1' })
    expect(post.mock.calls.map((call) => call[2])).toEqual(
      creates.map(() => ({ timeout: CREATE_TIMEOUT_MS })),
    )
  })
})
