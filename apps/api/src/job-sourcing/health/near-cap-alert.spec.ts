import { describe, expect, it } from 'vitest'
import type { FetchProfile } from '../scheduling/next-slot'
import { cadenceMsOf, isAlertingNearCap } from './near-cap-alert'
import type { HealthSnapshot, RunFact } from './types'

const HOUR = 3_600_000
const NOW = new Date('2026-01-15T12:00:00.000Z')
const CAP = 10_000

function run(hoursAgo: number, over: Partial<RunFact> = {}): RunFact {
  const startedAt = new Date(NOW.getTime() - hoursAgo * HOUR)
  return {
    runId: `run-${hoursAgo}`,
    startedAt,
    endedAt: new Date(startedAt.getTime() + 2_000),
    outcome: 'SUCCEEDED',
    received: 50,
    created: 0,
    invalid: 0,
    bytesRead: 8_000,
    requestCount: 1,
    lastHttpStatus: 200,
    newestItemPublishedAt: null,
    envelopeFingerprint: null,
    errorCode: null,
    adapterVersion: 'reporting-1',
    configVersion: 1,
    ...over,
  }
}

const notModified = (hoursAgo: number) => run(hoursAgo, { lastHttpStatus: 304, bytesRead: 0 })

function snap(runs: readonly RunFact[]): HealthSnapshot {
  return {
    now: NOW,
    runs,
    isEmployerBoard: false,
    freshnessMaxAgeMs: null,
    policyDeadline: null,
    declaredCapBytes: CAP,
  }
}

const profile = (over: Partial<FetchProfile> = {}): FetchProfile => ({
  intervalMinutes: 60,
  offIntervalMinutes: null,
  window: null,
  ...over,
})

describe('isAlertingNearCap (#1638: a stale run after a long 304 streak)', () => {
  it('a near-cap run inside one cadence alerts', () => {
    expect(isAlertingNearCap(snap([notModified(0.5), run(1)]), HOUR)).toBe(true)
  })

  it('a near-cap run older than one cadence behind a 304 streak does not', () => {
    const streak = [1, 2, 3, 4, 5].map(notModified)
    expect(isAlertingNearCap(snap([...streak, run(48)]), HOUR)).toBe(false)
  })

  it('exactly one cadence old still alerts; one ms more does not', () => {
    const exact = run(0, { startedAt: new Date(NOW.getTime() - HOUR) })
    const over = run(0, { startedAt: new Date(NOW.getTime() - HOUR - 1) })
    expect(isAlertingNearCap(snap([exact]), HOUR)).toBe(true)
    expect(isAlertingNearCap(snap([over]), HOUR)).toBe(false)
  })

  it('without a known cadence the age is not judged (the previous behaviour)', () => {
    expect(isAlertingNearCap(snap([notModified(1), run(48)]), null)).toBe(true)
  })

  it('a fresh run below the cap never alerts', () => {
    expect(isAlertingNearCap(snap([run(0.5, { bytesRead: 7_000 })]), HOUR)).toBe(false)
  })
})

describe('cadenceMsOf', () => {
  it('the longest of interval, off-window interval and provider floor', () => {
    expect(cadenceMsOf({ fetchProfile: profile(), floorHours: 0 })).toBe(HOUR)
    expect(cadenceMsOf({ fetchProfile: profile({ offIntervalMinutes: 180 }), floorHours: 0 })).toBe(
      3 * HOUR,
    )
    expect(cadenceMsOf({ fetchProfile: profile(), floorHours: 6 })).toBe(6 * HOUR)
  })

  it('no cadence for an entry the catalog does not hold or a source with no profile', () => {
    expect(cadenceMsOf(undefined)).toBeNull()
    expect(cadenceMsOf({ fetchProfile: null, floorHours: 6 })).toBeNull()
  })
})
