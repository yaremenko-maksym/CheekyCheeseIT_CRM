/**
 * Manager finance parity (D-API): `financeApi.getCashParties` asks the right endpoint and
 * REFUSES a body that is not the contract. The component specs mock `financeApi` wholesale, so
 * nothing else executes this method's URL or its `.parse()`.
 *
 * Mirrors `finance-api-partner-accounts.test.ts`, including its static import: `vi.mock` is
 * hoisted, and a top-level dynamic import crashes Stryker's runner.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: { get: (...args: unknown[]) => get(...args) },
}))

import { financeApi } from '../api'

const PARTIES = [
  { id: '00000000-0000-4000-8000-000000000001', displayName: 'Максим' },
  { id: '00000000-0000-4000-8000-000000000002', displayName: 'Олег' },
]

beforeEach(() => {
  get.mockReset()
})

describe('financeApi.getCashParties', () => {
  it('reads /finance/cash-parties and returns the parsed body', async () => {
    get.mockResolvedValue({ data: PARTIES })
    await expect(financeApi.getCashParties()).resolves.toEqual(PARTIES)
    expect(get).toHaveBeenCalledWith('/finance/cash-parties')
  })

  it('drops keys outside the contract', async () => {
    get.mockResolvedValue({ data: [{ ...PARTIES[0], email: 'x@y.z' }] })
    await expect(financeApi.getCashParties()).resolves.toEqual([PARTIES[0]])
  })

  it('refuses a body that is not the contract', async () => {
    get.mockResolvedValue({ data: [{ id: 'not-a-uuid', displayName: 'Максим' }] })
    await expect(financeApi.getCashParties()).rejects.toThrow()
  })
})
