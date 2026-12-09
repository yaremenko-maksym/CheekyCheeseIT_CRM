import { describe, expect, it } from 'vitest'
import { sameRateNbu } from './same-rate-nbu'

/**
 * The consumers cannot pin this contract: a reader whose per-day map comes back empty falls back
 * to the live rate, and the stub answers both with the same rates. So the contract is pinned here.
 */
describe('sameRateNbu', () => {
  const rates = { usdUah: '40.0000', date: '20260620' }

  it("answers today's read with the given rates", async () => {
    await expect(sameRateNbu(rates).getRates()).resolves.toBe(rates)
  })

  it('answers every asked day with the same rates, dated that day and not a stand-in', async () => {
    const byDay = await sameRateNbu(rates).getRatesForDays(['20260301', '20260531'])
    expect([...byDay]).toEqual([
      ['20260301', { usdUah: '40.0000', date: '20260301', stale: false }],
      ['20260531', { usdUah: '40.0000', date: '20260531', stale: false }],
    ])
  })
})
