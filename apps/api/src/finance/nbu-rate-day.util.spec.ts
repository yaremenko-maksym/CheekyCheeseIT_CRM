import { afterEach, describe, expect, it, vi } from 'vitest'
import { dayDiff, isCalendarYmd, noNewRateSince, prevDayStr, todayStr } from './nbu-rate-day.util'

afterEach(() => vi.useRealTimers())

describe('todayStr', () => {
  it.each([
    ['2026-08-17T20:59:59Z', '20260817'],
    ['2026-08-17T21:00:00Z', '20260818'],
    ['2026-12-31T21:59:59Z', '20261231'],
    ['2026-12-31T22:00:00Z', '20270101'],
  ])('at %s the Kyiv day is %s', (now, day) => {
    vi.useFakeTimers({ now: new Date(now) })
    expect(todayStr()).toBe(day)
  })
})

describe('isCalendarYmd', () => {
  it.each(['20260817', '20240229', '20261231'])('accepts %s', (day) => {
    expect(isCalendarYmd(day)).toBe(true)
  })

  it.each([
    '20260230',
    '20250229',
    '20261301',
    '20260800',
    '2026-08-17',
    '2026081',
    '202608170',
    'x20260817',
    '20260817x',
  ])('refuses %s', (day) => {
    expect(isCalendarYmd(day)).toBe(false)
  })
})

describe('dayDiff and prevDayStr', () => {
  it('counts whole days across a month, a year and the clock changes, negative backwards', () => {
    expect(dayDiff('20260817', '20260817')).toBe(0)
    expect(dayDiff('20260831', '20260901')).toBe(1)
    expect(dayDiff('20251231', '20260102')).toBe(2)
    expect(dayDiff('20261024', '20261026')).toBe(2)
    expect(dayDiff('20260818', '20260817')).toBe(-1)
  })

  it.each([
    ['20260301', '20260228'],
    ['20240301', '20240229'],
    ['20260101', '20251231'],
    ['20261026', '20261025'],
    ['20231030', '20231029'],
  ])('the day before %s is %s', (day, previous) => {
    expect(prevDayStr(day)).toBe(previous)
  })
})

// 14.08.2026 is a Friday.
describe('noNewRateSince', () => {
  it.each([
    ['20260814', '20260814', 'the same day'],
    ['20260814', '20260815', 'Friday on Saturday'],
    ['20260814', '20260816', 'Friday on Sunday'],
    ['20260815', '20260816', 'Saturday on Sunday'],
  ])('a rate of %s still applies on %s: %s', (cached, priced) => {
    expect(noNewRateSince(cached, priced)).toBe(true)
  })

  it.each([
    ['20260813', '20260814', 'Thursday on Friday'],
    ['20260814', '20260817', 'Friday on Monday'],
    ['20260815', '20260817', 'Saturday on Monday'],
    ['20260816', '20260817', 'Sunday on Monday'],
    ['20260817', '20260818', 'Monday on Tuesday'],
    ['20260807', '20260815', 'last week'],
    ['20260815', '20260814', 'newer than the priced day'],
  ])('a rate of %s does not apply on %s: %s', (cached, priced) => {
    expect(noNewRateSince(cached, priced)).toBe(false)
  })
})
