import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Logger } from '@nestjs/common'
import { NbuCurrencyService } from './nbu-currency.service'

/**
 * BIZ-10 resilience tests for NbuCurrencyService.getRates
 *
 * AC3 — NBU silent fallback:
 *   - Any hardcoded fallback (complete API failure OR per-field `??`) MUST log
 *     an error/warn and mark the result with `stale: true` so callers can detect it
 *   - fetch() must abort after a timeout (AbortController)
 *   - usdtUah must NOT unconditionally equal usdUah (though today they happen to be
 *     equal via the NBU peg); the peg should be explicit in code, not an accident
 *   - Last-known-good rates are cached in-memory and returned on next API failure
 *     instead of the blind hardcoded constant
 */

function makeService(): NbuCurrencyService {
  return new NbuCurrencyService()
}

function mockNbuResponse(rates: Array<{ cc: string; rate: number }>, ok = true, status = 200) {
  // @ts-expect-error — test stub for global fetch
  globalThis.fetch = vi.fn().mockImplementation((url: string) =>
    Promise.resolve({
      ok,
      status,
      json: () =>
        Promise.resolve(
          rates.map((r) => ({
            r030: 0,
            txt: r.cc,
            rate: r.rate,
            cc: r.cc,
            // Dated the day asked, as the live feed answers (today is date-checked too, round 4).
            exchangedate: ymdToDotted(requestedDateOf(url) ?? '20260703'),
          })),
        ),
    }),
  )
}

function mockNbuEmpty() {
  // 200-OK with empty body → per-currency ?? fallback triggers
  // @ts-expect-error — test stub
  globalThis.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve([]), // no USD, no EUR rows
  })
}

function mockNbuNetworkError() {
  // @ts-expect-error — test stub
  globalThis.fetch = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'))
}

function mockNbuTimeout() {
  // @ts-expect-error — test stub
  globalThis.fetch = vi
    .fn()
    .mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'))
}

/**
 * Pulls the requested day out of an NBU URL, normalised to `YYYYMMDD`.
 * Handles BOTH date dialects the service speaks: `date=20260301`
 * (statdirectory / exchange_site) and `date=01.03.2026` (open_data).
 */
function requestedDateOf(url: string): string | null {
  const m = /[?&]date=([^&]+)/.exec(url)
  if (m === null) return null
  const raw = m[1] as string
  if (/^\d{8}$/.test(raw)) return raw
  const dotted = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw)
  return dotted === null ? null : `${dotted[3]}${dotted[2]}${dotted[1]}`
}

/**
 * URL-AWARE NBU mock — keyed on WHICH DAY the request asks for, never on how
 * many requests have been made.
 *
 * This matters: the service now tries several NBU services per day, so a mock
 * keyed on call ORDER ("1st call = today, 2nd = previous day") silently stops
 * describing reality the moment the source list changes — it would answer the
 * SECOND source for the SAME day as though it were the previous day, and the
 * test would then be asserting the mock's shape rather than the service's
 * behaviour. Keyed on the date, the mock states a fact about the world ("NBU
 * has no data for 01.03, but does for 28.02") that stays true however many
 * endpoints are consulted, and stays false for a mutant that asks for the
 * wrong day.
 *
 * A day absent from `byDate` responds 200 with an empty array — the same way
 * the live feed answers for a day it has no record for (verified against
 * tomorrow's date, 2026-08-18).
 */
/** `20260301` → `01.03.2026`, the format the live feed actually publishes. */
function ymdToDotted(ymd: string): string {
  return `${ymd.slice(6, 8)}.${ymd.slice(4, 6)}.${ymd.slice(0, 4)}`
}

function mockNbuByDate(
  byDate: Record<string, Array<{ cc: string; rate: number }> | 'network-error'>,
): void {
  // @ts-expect-error — test stub
  globalThis.fetch = vi.fn().mockImplementation((url: string) => {
    const day = requestedDateOf(url)
    const entry = day === null ? undefined : byDate[day]
    if (entry === 'network-error') return Promise.reject(new Error('ECONNREFUSED'))
    const rows = entry ?? []
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve(
          rows.map((r) => ({
            r030: 0,
            txt: r.cc,
            rate: r.rate,
            cc: r.cc,
            // The live feed publishes DD.MM.YYYY here, never YYYYMMDD. Today
            // only the field's PRESENCE is read, so the difference is inert —
            // but a mock that drifts from the real payload is precisely the
            // failure mode these specs were rewritten to remove.
            exchangedate: day === null ? '' : ymdToDotted(day),
          })),
        ),
    })
  })
}

describe('AC3: NbuCurrencyService.getRates — stale detection & logging', () => {
  let svc: NbuCurrencyService
  // NestJS Logger writes to process.stdout/stderr — NOT through console.error/warn.
  // Spy on Logger.prototype.error and Logger.prototype.warn instead.
  let loggerErrorSpy: ReturnType<typeof vi.spyOn>
  let loggerWarnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    svc = makeService()
    loggerErrorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {})
    loggerWarnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    // Tests that pin the clock (the freshness gate is calendar-dependent)
    // must not leak a frozen Date into the next test.
    vi.useRealTimers()
  })

  it('happy path — real rates returned, stale=false', async () => {
    mockNbuResponse([
      { cc: 'USD', rate: 41.2 },
      { cc: 'EUR', rate: 44.5 },
    ])

    const result = await svc.getRates()

    expect(parseFloat(result.usdUah)).toBeCloseTo(41.2, 4)
    expect(parseFloat(result.eurUah)).toBeCloseTo(44.5, 4)
    expect(result.stale).toBe(false)
    // owner addendum (2026-08): an exact-match, non-stale fetch is a REAL
    // dated source — rateDate equals the (requested) date, not omitted.
    expect(result.rateDate).toBe(result.date)
  })

  it('AC3: 200-OK with empty body → stale=true + error/warn logged', async () => {
    // Both today + prev-day calls return empty — fetch is called twice
    mockNbuEmpty()

    const result = await svc.getRates()

    // Must be marked stale — not silently returning hardcoded value
    expect(result.stale).toBe(true)
    // Must log error or warn — no silent fallback
    const logged = loggerErrorSpy.mock.calls.length > 0 || loggerWarnSpy.mock.calls.length > 0
    expect(logged).toBe(true)
  })

  it('AC3: network failure → stale=true + error logged', async () => {
    // Both attempts (today + prev-day) fail with network error
    mockNbuNetworkError()

    const result = await svc.getRates()

    expect(result.stale).toBe(true)
    expect(loggerErrorSpy.mock.calls.length + loggerWarnSpy.mock.calls.length).toBeGreaterThan(0)
  })

  it('AC3: fetch timeout → stale=true (not silent hardcode)', async () => {
    mockNbuTimeout()

    const result = await svc.getRates()

    expect(result.stale).toBe(true)
  })

  it('AC3: stale result returns cached last-known-good rates (not blind 41.5 constant)', async () => {
    // First call: successful with known rates
    mockNbuResponse([
      { cc: 'USD', rate: 39.8 },
      { cc: 'EUR', rate: 43.1 },
    ])
    const good = await svc.getRates()
    expect(good.stale).toBe(false)
    expect(parseFloat(good.usdUah)).toBeCloseTo(39.8, 4)

    // Second call: API fails
    mockNbuNetworkError()
    const stale = await svc.getRates()

    // Must return the cached 39.8, NOT the hardcoded 41.5
    expect(stale.stale).toBe(true)
    expect(parseFloat(stale.usdUah)).toBeCloseTo(39.8, 4)
    expect(parseFloat(stale.eurUah)).toBeCloseTo(43.1, 4)
  })

  it('AC3: usdtUah equals usdUah (USDT peg) but is set explicitly', async () => {
    mockNbuResponse([
      { cc: 'USD', rate: 42.0 },
      { cc: 'EUR', rate: 45.0 },
    ])

    const result = await svc.getRates()

    // USDT is pegged to USD — the values must be equal
    expect(result.usdtUah).toBe(result.usdUah)
    // Both must equal the real rate (not a hardcoded constant)
    expect(parseFloat(result.usdtUah)).toBeCloseTo(42.0, 4)
  })

  it('AC3: no cached rates on first failure → stale=true with safe hardcoded fallback but LOGGED', async () => {
    // Fresh service instance — no prior successful call
    mockNbuNetworkError()
    const fresh = makeService()

    const result = await fresh.getRates()

    // Can return hardcoded fallback AS LONG AS stale=true and it's logged
    expect(result.stale).toBe(true)
    // The fallback must have sensible, non-zero values for UAH pairs
    expect(parseFloat(result.usdUah)).toBeGreaterThan(0)
    expect(parseFloat(result.eurUah)).toBeGreaterThan(0)
    // Logging required
    const logged = loggerErrorSpy.mock.calls.length > 0 || loggerWarnSpy.mock.calls.length > 0
    expect(logged).toBe(true)
    // owner addendum (2026-08): a genuine outage (cache/hardcoded, no real
    // dated source at all) never claims a rateDate — this is exactly the
    // signal `PendingSettlementService`'s date-of-record resolution uses to
    // distinguish "refuse" from "accept a graceful, dated fallback".
    expect(result.rateDate).toBeUndefined()
  })
  // security-review PR #521 round 3 (MED): `lastKnownGood` backs EVERY
  // OTHER `getRates()` caller's outage fallback (balances, summaries — any
  // no-date call). Before the date-of-record feature, every call here was
  // implicitly "today", so a cache write was always safe. Now a HISTORICAL
  // request (a DROP settle dated last March, or the dialog's own preview
  // fetch for that date) can legitimately succeed against NBU — caching
  // that would silently overwrite the shared "current" rate with a
  // months-old one, handed to every OTHER caller on the next genuine outage.
  it('MED (round 3): a HISTORICAL date request does NOT poison the shared cache — a later "today" outage still serves the last GENUINE today rate, not the historical one', async () => {
    // Establish a known-good "today" cache entry first. Its rates must differ from
    // HARDCODED_FALLBACK (41.50 / 44.80), which an empty cache would serve.
    mockNbuResponse([
      { cc: 'USD', rate: 42.3 },
      { cc: 'EUR', rate: 45.6 },
    ])
    const todayResult = await svc.getRates()
    expect(todayResult.stale).toBe(false)
    expect(parseFloat(todayResult.usdUah)).toBeCloseTo(42.3, 4)

    // A HISTORICAL request succeeds with WILDLY different rates (e.g. March).
    // @ts-expect-error — test stub
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve([
          { r030: 0, txt: 'USD', rate: 38.0, cc: 'USD', exchangedate: '01.03.2026' },
          { r030: 0, txt: 'EUR', rate: 41.0, cc: 'EUR', exchangedate: '01.03.2026' },
        ]),
    })
    const historicalResult = await svc.getRates('20260301')
    // The historical request itself is answered correctly …
    expect(historicalResult.stale).toBe(false)
    expect(parseFloat(historicalResult.usdUah)).toBeCloseTo(38.0, 4)

    // … but a SUBSEQUENT total-outage "today" call must NOT see 38.0 — the
    // cache must still hold the ORIGINAL today rate (42.3), proving the
    // historical fetch above never touched `lastKnownGood`.
    mockNbuNetworkError()
    const fallbackResult = await svc.getRates()
    expect(fallbackResult.stale).toBe(true)
    expect(parseFloat(fallbackResult.usdUah)).toBeCloseTo(42.3, 4)
  })

  it('MED (round 3): a "today" request DOES refresh the shared cache (contrast case)', async () => {
    mockNbuResponse([
      { cc: 'USD', rate: 41.5 },
      { cc: 'EUR', rate: 44.8 },
    ])
    await svc.getRates()

    // A NEW "today" fetch with updated rates …
    mockNbuResponse([
      { cc: 'USD', rate: 43.0 },
      { cc: 'EUR', rate: 46.0 },
    ])
    const refreshed = await svc.getRates()
    expect(parseFloat(refreshed.usdUah)).toBeCloseTo(43.0, 4)

    // … DOES propagate into the cache the outage fallback serves.
    mockNbuNetworkError()
    const fallbackResult = await svc.getRates()
    expect(fallbackResult.stale).toBe(true)
    expect(parseFloat(fallbackResult.usdUah)).toBeCloseTo(43.0, 4)
  })

  // A historical request whose EXACT date is unavailable still falls back
  // to the day before it (both historical) — that prev-day success must
  // ALSO stay out of the shared cache, not just the exact-date path.
  it('MED (round 3): a historical prev-day FALLBACK also does not poison the shared cache', async () => {
    mockNbuResponse([
      { cc: 'USD', rate: 42.3 },
      { cc: 'EUR', rate: 45.6 },
    ])
    await svc.getRates() // seed the cache with a genuine today rate, not the hardcoded 41.50 / 44.80

    // Historical exact-date request: NBU has no record for 01.03 on any of its
    // services → falls back to the day before, which succeeds with a DIFFERENT
    // historical rate.
    //
    // THE DATES ARE NOT ARBITRARY — do not "modernise" them (security-review
    // #574, LOW). 01.03.2026 is a SUNDAY and 28.02.2026 the SATURDAY before it,
    // so the prev-day hop crosses no new NBU rate and `noNewRateSince` lets the
    // result stay dated. Move this fixture onto a weekday and the assertions
    // below change for a reason that has nothing to do with cache poisoning —
    // the prev-day gate (MED-1) would refuse to date it — which reads like an
    // unrelated regression and sends the next reader hunting a bug that is not
    // there. Any replacement pair must also be Sat→Sun (or same-day).
    mockNbuByDate({
      '20260301': [],
      '20260228': [
        { cc: 'USD', rate: 37.0 },
        { cc: 'EUR', rate: 40.0 },
      ],
    })
    const historicalResult = await svc.getRates('20260301')
    expect(historicalResult.stale).toBe(true) // prev-day fallback is marked stale
    expect(parseFloat(historicalResult.usdUah)).toBeCloseTo(37.0, 4)

    mockNbuNetworkError()
    const fallbackResult = await svc.getRates()
    expect(parseFloat(fallbackResult.usdUah)).toBeCloseTo(42.3, 4) // still the ORIGINAL today rate
  })

  it('MED: prev-day fallback result is cached — next failure uses cache not hardcoded', async () => {
    // Today fails (no record on any service), prev-day succeeds with known
    // rates. Verifies the prev-day success is stored in lastKnownGood so a
    // subsequent total failure returns the cached rate, not the hardcoded 41.5.
    //
    // The clock is PINNED to Tuesday 07.07.2026 on purpose. The freshness gate
    // added for MED-6 is calendar-dependent — a cached rate survives into the
    // next day only across a weekend — so leaving "today" to be whatever day
    // CI happens to run would make the final assertion pass Mon–Fri and fail
    // on Sunday. Tuesday fixes the interesting case: the cached rate applies
    // to Monday, and Tuesday has its own official NBU rate, so the cache is
    // correctly NOT fit to price money.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-07T09:00:00Z'))

    mockNbuByDate({
      '20260707': [], // Tue — no record anywhere → fall back a day
      '20260706': [
        // Mon — real publication
        { cc: 'USD', rate: 38.5 },
        { cc: 'EUR', rate: 42.0 },
      ],
    })

    const r1 = await svc.getRates()
    expect(r1.stale).toBe(true) // prev-day result = stale
    expect(parseFloat(r1.usdUah)).toBeCloseTo(38.5, 4)
    // MED-1 (security-review PR #574): a prev-day fallback is a real
    // publication, but that alone no longer makes it payable for the
    // requested day. Here Monday's rate is being used to price TUESDAY, and
    // Tuesday has its own official NBU rate — so it is display-only, exactly
    // as the same situation reached through the cache already was. `date`
    // still echoes the ORIGINALLY REQUESTED day for every consumer that
    // assumes date===requested. The weekend case that IS payable is covered
    // in nbu-rate-freshness.spec.ts.
    expect(r1.date).toBe('20260707')
    expect(r1.rateDate).toBeUndefined()

    // Call 2: total network failure — must return cached 38.5, NOT hardcoded 41.5
    mockNbuNetworkError()
    const r2 = await svc.getRates()
    expect(r2.stale).toBe(true)
    expect(parseFloat(r2.usdUah)).toBeCloseTo(38.5, 4)
    expect(parseFloat(r2.eurUah)).toBeCloseTo(42.0, 4)
    // MED-6: the cached numbers apply to Monday 06.07, but we are pricing
    // Tuesday 07.07 — a day that has its own official NBU rate. So the cache
    // is served for DISPLAY (the 38.5/42.0 asserted above) but carries no
    // `rateDate`, which is the signal every money path refuses on. Note this
    // is NOT "cache means outage" any more: the same cache priced on the same
    // day it applies to IS accepted — see the freshness-gate spec.
    expect(r2.rateDate).toBeUndefined()
  })
})

describe('AC3: AbortController timeout on NBU fetch', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetch carries an AbortController signal (10s timeout)', async () => {
    let capturedSignal: AbortSignal | null = null
    // @ts-expect-error — test stub
    globalThis.fetch = vi.fn().mockImplementation((_url: string, opts?: RequestInit) => {
      capturedSignal = opts?.signal ?? null
      // Simulate slow response that resolves
      return Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve([
            { r030: 0, txt: 'USD', rate: 41.5, cc: 'USD', exchangedate: '03.07.2026' },
            { r030: 0, txt: 'EUR', rate: 44.8, cc: 'EUR', exchangedate: '03.07.2026' },
          ]),
      })
    })

    const svc = makeService()
    await svc.getRates()

    // The fetch call must carry an AbortSignal (timeout guard)
    expect(capturedSignal).not.toBeNull()
    expect(capturedSignal instanceof AbortSignal).toBe(true)
  })
})
