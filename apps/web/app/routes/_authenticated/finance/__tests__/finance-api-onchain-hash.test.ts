/** Issue #1697 — the two on-chain hash calls ask the ADMIN endpoints with exactly these values. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
const post = vi.fn()
vi.mock('@/lib/axios', () => ({
  api: {
    get: (...args: unknown[]) => get(...args),
    post: (...args: unknown[]) => post(...args),
  },
}))

import { financeApi } from '../api'

const HASH = `0x${'a1'.repeat(32)}`

beforeEach(() => {
  vi.resetAllMocks()
})

describe('financeApi — on-chain hash', () => {
  it('inspectOnChainHash passes the hash as one query param and returns the body', async () => {
    const body = { txHash: HASH, claimed: false }
    get.mockResolvedValueOnce({ data: body })
    await expect(financeApi.inspectOnChainHash(HASH)).resolves.toBe(body)
    expect(get).toHaveBeenCalledExactlyOnceWith('/transactions/onchain-hash', {
      params: { txHash: HASH },
    })
  })

  it('releaseOnChainHash posts the hash and the reason and returns the body', async () => {
    const body = { heldBy: null }
    post.mockResolvedValueOnce({ data: body })
    await expect(financeApi.releaseOnChainHash({ txHash: HASH, reason: 'because' })).resolves.toBe(
      body,
    )
    expect(post).toHaveBeenCalledExactlyOnceWith('/transactions/onchain-hash/release', {
      txHash: HASH,
      reason: 'because',
    })
  })
})
