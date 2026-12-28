import { describe, expect, it } from 'vitest'
import { dayRateStaleTime, todayRateStaleTime, type ExchangeRates } from '../constants'

const MINUTE = 60_000
const query = (data?: Partial<ExchangeRates>) => ({
  state: { data: data as ExchangeRates | undefined },
})

describe('how long a loaded exchange rate is used again', () => {
  it('keeps the real rate of a day for 24 hours and the rate of now for one hour', () => {
    expect(dayRateStaleTime(query({ rateDate: '20260901' }))).toBe(24 * 60 * MINUTE)
    expect(todayRateStaleTime(query({ rateDate: '20260901' }))).toBe(60 * MINUTE)
    expect(dayRateStaleTime(query())).toBe(24 * 60 * MINUTE)
  })

  it('keeps a stand-in for five minutes only, so the real rate replaces it', () => {
    expect(dayRateStaleTime(query({ stale: true }))).toBe(5 * MINUTE)
    expect(todayRateStaleTime(query({ stale: true, rateDate: '20260901' }))).toBe(5 * MINUTE)
  })

  // Reads the sources as text, and Stryker rewrites them.
  it.skipIf('__stryker__' in globalThis)('is what every query of the shared rate key uses', () => {
    const sources = import.meta.glob<string>('/app/**/*.{ts,tsx}', {
      query: '?raw',
      import: 'default',
      eager: true,
    })
    const queries = Object.entries(sources)
      .filter(([file]) => !file.includes('__tests__'))
      .flatMap(([file, text]) =>
        text
          .split("queryKey: ['exchange-rate',")
          .slice(1)
          .map((rest) => ({ file, options: rest.slice(0, rest.indexOf('\n  })')) })),
      )

    // One per place that reads the rate: a changed key must not make this check empty.
    expect(queries).toHaveLength(11)
    expect(
      queries.filter(({ options }) => !/staleTime: (?:day|today)RateStaleTime,/.test(options)),
    ).toEqual([])
  })
})
