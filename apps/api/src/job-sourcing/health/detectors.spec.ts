/**
 * Source-fetch-strategy U4 AC 1 — one unit test per detector (a seeded run history that triggers
 * it and one that does not), plus boundary cases that pin the thresholds and guards exactly (the
 * mutation gate requires each operator to be observable). Pure; no database.
 */
import { describe, expect, it } from 'vitest'
import {
  answered,
  fetched,
  detectAccessChange,
  detectBoardGone,
  detectDeadlineNear,
  detectEmptyResponse,
  detectFormatDrift,
  detectSilence,
  detectSlowdownGrowth,
  isNearCap,
  detectStaleFeed,
  detectVolumeDrop,
  durationMs,
  median,
  receivedPerDay,
  runDetectors,
} from './detectors'
import { classifyHealth } from './classify-health'
import { alertStateOf } from './health-alert-policy'
import type { HealthSnapshot, RunFact } from './types'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = new Date('2026-01-15T12:00:00.000Z') // a Thursday (2026-01-01 is a Thursday)

function run(overrides: Partial<RunFact> & { startedAt: Date }): RunFact {
  return {
    runId: `run-${overrides.startedAt.toISOString()}-${Math.random().toString(36).slice(2, 8)}`,
    endedAt: new Date(overrides.startedAt.getTime() + 2_000),
    outcome: 'SUCCEEDED',
    received: 50,
    created: 0,
    invalid: 0,
    bytesRead: 1_000,
    requestCount: 1,
    lastHttpStatus: 200,
    newestItemPublishedAt: null,
    envelopeFingerprint: null,
    errorCode: null,
    adapterVersion: 'reporting-1',
    configVersion: 1,
    ...overrides,
  }
}

function snap(runs: readonly RunFact[], extra: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return {
    now: NOW,
    runs,
    isEmployerBoard: false,
    freshnessMaxAgeMs: null,
    policyDeadline: null,
    ...extra,
  }
}

/** One run per day for `days` days back from NOW, newest first. */
function daily(days: number, overridesFor: (dayIndex: number) => Partial<RunFact> = () => ({})) {
  return Array.from({ length: days }, (_, i) =>
    run({ startedAt: new Date(NOW.getTime() - i * DAY_MS), ...overridesFor(i) }),
  )
}

describe('median', () => {
  it('is null for an empty list and the value for a singleton', () => {
    expect(median([])).toBeNull()
    expect(median([7])).toBe(7)
  })

  it('averages the two middle values when the count is even', () => {
    expect(median([1, 3])).toBe(2)
    expect(median([2, 4])).toBe(3)
  })

  it('takes the middle value when the count is odd, after sorting', () => {
    expect(median([10, 1, 2])).toBe(2)
    expect(median([5, 1, 3])).toBe(3)
  })
})

describe('fetched', () => {
  it('counts both a clean success and a PARTIAL success, and nothing else', () => {
    const succeeded = run({ startedAt: NOW, outcome: 'SUCCEEDED' })
    const partial = run({ startedAt: NOW, outcome: 'PARTIAL' })
    const failed = run({ startedAt: NOW, outcome: 'FAILED' })
    const cancelled = run({ startedAt: NOW, outcome: 'CANCELLED' })
    expect(fetched([succeeded, partial, failed, cancelled])).toEqual([succeeded, partial])
  })

  it('a PARTIAL run alone still counts as a fetch', () => {
    const partial = run({ startedAt: NOW, outcome: 'PARTIAL' })
    expect(fetched([partial])).toEqual([partial])
  })
})

describe('durationMs', () => {
  it('is null while the run is unfinished', () => {
    expect(durationMs(run({ startedAt: NOW, endedAt: null }))).toBeNull()
  })

  it('is ended − started for a finished run', () => {
    const startedAt = new Date(NOW.getTime() - 5_000)
    expect(durationMs(run({ startedAt, endedAt: NOW }))).toBe(5_000)
  })
})

describe('answered', () => {
  it('keeps only finished runs', () => {
    const finished = run({ startedAt: NOW })
    const running = run({ startedAt: new Date(NOW.getTime() - DAY_MS), endedAt: null })
    const result = answered(snap([finished, running]))
    expect(result).toHaveLength(1)
    expect(result[0]).toBe(finished)
  })
})

describe('detectVolumeDrop', () => {
  it('fires when 24h received is below 30% of the same-weekday 14-day median', () => {
    const runs = daily(14, (i) => ({ received: i === 0 ? 10 : 100 }))
    expect(detectVolumeDrop(snap(runs))).toContain('VOLUME_DROP')
  })

  it('does not fire when today is in line with the same-weekday baseline', () => {
    const runs = daily(14, () => ({ received: 100 }))
    expect(detectVolumeDrop(snap(runs))).toEqual([])
  })

  it('is exactly at the 30% boundary: 29 of 100 fires, 30 does not', () => {
    const below = daily(14, (i) => ({ received: i === 0 ? 29 : 100 }))
    const at = daily(14, (i) => ({ received: i === 0 ? 30 : 100 }))
    expect(detectVolumeDrop(snap(below))).toContain('VOLUME_DROP')
    expect(detectVolumeDrop(snap(at))).toEqual([])
  })

  it('needs at least 7 distinct days of history: 6 days never fires, 7 can', () => {
    // 6 distinct days, a steep drop today — still no fire (not enough history).
    const sixDays = Array.from({ length: 6 }, (_, i) =>
      run({ startedAt: new Date(NOW.getTime() - i * 7 * DAY_MS), received: i === 0 ? 1 : 100 }),
    )
    expect(detectVolumeDrop(snap(sixDays))).toEqual([])
    // 7 Thursdays (same weekday as NOW), today dropped — fires.
    const sevenThursdays = Array.from({ length: 7 }, (_, i) =>
      run({ startedAt: new Date(NOW.getTime() - i * 7 * DAY_MS), received: i === 0 ? 1 : 100 }),
    )
    expect(detectVolumeDrop(snap(sevenThursdays))).toContain('VOLUME_DROP')
  })

  it('does not fire when there is no same-weekday history to baseline against', () => {
    // 7 distinct prior days, none a Thursday (offsets skip 7, which would land on a Thursday), so
    // today (Thursday) has no same-weekday peer → no baseline → no fire even on a steep drop.
    const noWeekdayPeer = [1, 2, 3, 4, 5, 6, 8].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), received: 100 }),
    )
    expect(
      detectVolumeDrop(snap([run({ startedAt: NOW, received: 1 }), ...noWeekdayPeer])),
    ).toEqual([])
  })

  it('counts only the last 24h toward today, not the day before', () => {
    // Yesterday was healthy (100); today is a steep drop. Only today must count.
    const runs = daily(14, (i) => ({ received: i === 0 ? 5 : 100 }))
    expect(detectVolumeDrop(snap(runs))).toContain('VOLUME_DROP')
  })

  it('counts a run in the 24 h window of its age; exactly 24 h old opens the next one', () => {
    const at = (ageMs: number, received: number) =>
      run({ startedAt: new Date(NOW.getTime() - ageMs), received })
    const runs = [
      at(0, 1),
      at(DAY_MS - 1, 2),
      at(DAY_MS, 4),
      at(2 * DAY_MS - 1, 8),
      at(7 * DAY_MS, 16),
    ]
    expect([...receivedPerDay(runs, NOW)]).toEqual([
      [0, 3],
      [1, 12],
      [7, 16],
    ])
  })

  it('compares the last 24 h with the same hours a week ago, whatever the calendar day', () => {
    // A source with a quiet Sunday, one run every 6 h. At 03:00 on a Monday the last 24 h are the
    // Sunday: they are compared with the last Sunday, not with the full Monday before.
    const monday = new Date('2026-01-19T03:00:00.000Z')
    const history = (lastSunday: number) =>
      Array.from({ length: 14 * 4 }, (_, i) => {
        const startedAt = new Date(monday.getTime() - i * 6 * 60 * 60 * 1000 - 1)
        const received = startedAt.getUTCDay() === 0 ? 10 : 100
        return run({ startedAt, received: i < 4 ? lastSunday : received })
      })
    expect(detectVolumeDrop({ ...snap(history(10)), now: monday })).toEqual([])
    expect(detectVolumeDrop({ ...snap(history(2)), now: monday })).toEqual(['VOLUME_DROP'])
  })
})

describe('detectSilence', () => {
  it('fires when no new items for 4x the median gap while still receiving', () => {
    const newItemRuns = [10, 11, 12, 13].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 3, received: 50 }),
    )
    const recentReceiving = [1, 2, 3].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 0, received: 40 }),
    )
    expect(detectSilence(snap([...recentReceiving, ...newItemRuns]))).toContain('NO_NEW_ITEMS')
  })

  it('does not fire when new items are recent', () => {
    const runs = [2, 3, 4].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 3, received: 50 }),
    )
    expect(detectSilence(snap(runs))).toEqual([])
  })

  it('needs at least two new-item runs to measure a gap', () => {
    const one = [
      run({ startedAt: new Date(NOW.getTime() - 10 * DAY_MS), created: 3, received: 50 }),
    ]
    expect(detectSilence(snap(one))).toEqual([])
  })

  it('does not fire when nothing is being received (silence without traffic is not this)', () => {
    const gappy = [10, 11].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 3, received: 0 }),
    )
    expect(detectSilence(snap(gappy))).toEqual([])
  })

  it('is at the 4x boundary: just under does not fire, well over does', () => {
    // median gap 1 day; last new item 3 days ago → 3 < 4 → no fire.
    const under = [3, 4, 5].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 3, received: 40 }),
    )
    expect(detectSilence(snap(under))).toEqual([])
  })
})

describe('detectEmptyResponse', () => {
  it('fires on two consecutive empty (non-304) runs when the median is above 0', () => {
    const runs = [
      run({ startedAt: new Date(NOW.getTime() - 1 * DAY_MS), received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 0 }),
      ...daily(5).map((r) => ({ ...r, startedAt: new Date(r.startedAt.getTime() - 3 * DAY_MS) })),
    ]
    expect(detectEmptyResponse(snap(runs))).toContain('EMPTY_RESPONSE')
  })

  it('does not fire when only the most recent run is empty', () => {
    const runs = [
      run({ startedAt: new Date(NOW.getTime() - 1 * DAY_MS), received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 50 }),
      run({ startedAt: new Date(NOW.getTime() - 3 * DAY_MS), received: 50 }),
    ]
    expect(detectEmptyResponse(snap(runs))).toEqual([])
  })

  it('does not fire when the 14-day median is itself 0 (a feed that never returns items)', () => {
    const runs = [
      run({ startedAt: new Date(NOW.getTime() - 1 * DAY_MS), received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - 3 * DAY_MS), received: 0 }),
    ]
    expect(detectEmptyResponse(snap(runs))).toEqual([])
  })

  it('needs two runs: a single empty run does not fire', () => {
    expect(detectEmptyResponse(snap([run({ startedAt: NOW, received: 0 })]))).toEqual([])
  })

  it('does not count 304 runs toward EMPTY_RESPONSE (AC 4)', () => {
    const runs = [
      run({ startedAt: new Date(NOW.getTime() - 1 * DAY_MS), received: 0, lastHttpStatus: 304 }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 0, lastHttpStatus: 304 }),
      run({ startedAt: new Date(NOW.getTime() - 3 * DAY_MS), received: 50 }),
      run({ startedAt: new Date(NOW.getTime() - 4 * DAY_MS), received: 50 }),
    ]
    expect(detectEmptyResponse(snap(runs))).toEqual([])
  })
})

describe('detectFormatDrift', () => {
  it('fires on a PARSE_DRIFT ending', () => {
    const runs = [run({ startedAt: NOW, errorCode: 'PARSE_DRIFT', outcome: 'FAILED' })]
    expect(detectFormatDrift(snap(runs))).toContain('SCHEMA_DRIFT')
  })

  it('fires when invalid/received exceeds 10%, and not at exactly 10%', () => {
    expect(
      detectFormatDrift(snap([run({ startedAt: NOW, received: 100, invalid: 11 })])),
    ).toContain('SCHEMA_DRIFT')
    expect(detectFormatDrift(snap([run({ startedAt: NOW, received: 100, invalid: 10 })]))).toEqual(
      [],
    )
  })

  it('fires when the envelope fingerprint changed between the two latest runs', () => {
    const changed = [
      run({ startedAt: NOW, envelopeFingerprint: 'a'.repeat(64) }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), envelopeFingerprint: 'b'.repeat(64) }),
    ]
    expect(detectFormatDrift(snap(changed))).toContain('SCHEMA_DRIFT')
  })

  it('does not fire on a stable fingerprint, nor on a single fingerprinted run', () => {
    const stable = [
      run({ startedAt: NOW, envelopeFingerprint: 'a'.repeat(64) }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), envelopeFingerprint: 'a'.repeat(64) }),
    ]
    expect(detectFormatDrift(snap(stable))).toEqual([])
    expect(
      detectFormatDrift(snap([run({ startedAt: NOW, envelopeFingerprint: 'a'.repeat(64) })])),
    ).toEqual([])
  })

  it('compares only the fingerprinted runs: a null-fingerprint run between two equal ones is skipped', () => {
    // Without the `!== null` filter the leading null would read as a change against 'a'.
    const runs = [
      run({ startedAt: NOW, envelopeFingerprint: null }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), envelopeFingerprint: 'a'.repeat(64) }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), envelopeFingerprint: 'a'.repeat(64) }),
    ]
    expect(detectFormatDrift(snap(runs))).toEqual([])
  })

  it('XML envelope (feed0003): the first new XML fingerprint after a legacy one is silent; two new ones that differ still fire', () => {
    // Literal fingerprints: `feed0003` + 56 hex (XML envelope), against a legacy (untagged) one.
    const xmlA = `feed0003${'1'.repeat(56)}`
    const xmlB = `feed0003${'2'.repeat(56)}`
    const day = (n: number) => new Date(NOW.getTime() - n * DAY_MS)
    const firstAfterDeploy = [
      run({ startedAt: NOW, envelopeFingerprint: xmlA }),
      run({ startedAt: day(1), envelopeFingerprint: 'a'.repeat(64) }),
    ]
    expect(detectFormatDrift(snap(firstAfterDeploy))).toEqual([])
    const realChange = [
      run({ startedAt: NOW, envelopeFingerprint: xmlB }),
      run({ startedAt: day(1), envelopeFingerprint: xmlA }),
    ]
    expect(detectFormatDrift(snap(realChange))).toContain('SCHEMA_DRIFT')
  })

  it('compares only fingerprints of the same algorithm: the first top-level run after a legacy one is silent (no deploy burst)', () => {
    // Literal JSON top-level fingerprints (tag `feed0002`) against a legacy (untagged) one.
    const newA = `feed0002${'1'.repeat(56)}`
    const newB = `feed0002${'2'.repeat(56)}`
    const day = (n: number) => new Date(NOW.getTime() - n * DAY_MS)
    const firstAfterDeploy = [
      run({ startedAt: NOW, envelopeFingerprint: newA }),
      run({ startedAt: day(1), envelopeFingerprint: 'a'.repeat(64) }),
      run({ startedAt: day(2), envelopeFingerprint: 'b'.repeat(64) }),
    ]
    expect(detectFormatDrift(snap(firstAfterDeploy))).toEqual([])
    // Two top-level runs that differ still fire, across a legacy run between them.
    const realChange = [
      run({ startedAt: NOW, envelopeFingerprint: newB }),
      run({ startedAt: day(1), envelopeFingerprint: 'a'.repeat(64) }),
      run({ startedAt: day(2), envelopeFingerprint: newA }),
    ]
    expect(detectFormatDrift(snap(realChange))).toContain('SCHEMA_DRIFT')
    const stable = [
      run({ startedAt: NOW, envelopeFingerprint: newA }),
      run({ startedAt: day(1), envelopeFingerprint: newA }),
    ]
    expect(detectFormatDrift(snap(stable))).toEqual([])
  })

  it('does not fire on a clean run, and does not fire with no runs', () => {
    expect(detectFormatDrift(snap([run({ startedAt: NOW, received: 100, invalid: 2 })]))).toEqual(
      [],
    )
    expect(detectFormatDrift(snap([]))).toEqual([])
  })
})

describe('detectAccessChange', () => {
  it.each([401, 403, 451])('reports ACCESS_CHANGED on %i', (status) => {
    expect(detectAccessChange(snap([run({ startedAt: NOW, lastHttpStatus: status })]))).toEqual([
      'ACCESS_CHANGED',
    ])
  })

  it('reports THROTTLED on 429', () => {
    expect(detectAccessChange(snap([run({ startedAt: NOW, lastHttpStatus: 429 })]))).toEqual([
      'THROTTLED',
    ])
  })

  it('does not fire on 200 or 500', () => {
    expect(detectAccessChange(snap([run({ startedAt: NOW, lastHttpStatus: 200 })]))).toEqual([])
    expect(detectAccessChange(snap([run({ startedAt: NOW, lastHttpStatus: 500 })]))).toEqual([])
  })

  it('reads the latest run that carried a status, skipping null-status runs', () => {
    const runs = [
      run({ startedAt: NOW, lastHttpStatus: null }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), lastHttpStatus: 403 }),
    ]
    expect(detectAccessChange(snap(runs))).toEqual(['ACCESS_CHANGED'])
  })
})

describe('detectSlowdownGrowth', () => {
  const steady = (overrides: (i: number) => Partial<RunFact> = () => ({})) =>
    daily(10).map((r, i) => ({
      ...r,
      endedAt: new Date(r.startedAt.getTime() + 1_000),
      ...overrides(i),
    }))

  it('reports SLOW when the latest duration is over 3x the median, not at 3x', () => {
    const base = steady()
    const over = [run({ startedAt: NOW, endedAt: new Date(NOW.getTime() + 3_001) }), ...base]
    const at = [run({ startedAt: NOW, endedAt: new Date(NOW.getTime() + 3_000) }), ...base]
    expect(detectSlowdownGrowth(snap(over))).toContain('SLOW')
    expect(detectSlowdownGrowth(snap(at))).not.toContain('SLOW')
  })

  it('a history of fast 304 runs does not make a normal 200 run SLOW (304s are not the baseline)', () => {
    // Ten 1 ms 304s and two 2 s 200s. Counting the 304s the median is 1 ms and the 2 s 200 looks
    // slow; excluded, the 200 baseline is 2 s and the latest 2 s run is not over 3x.
    const fast304 = daily(10).map((r) => ({
      ...r,
      lastHttpStatus: 304,
      bytesRead: 0,
      endedAt: new Date(r.startedAt.getTime() + 1),
    }))
    const normal200 = daily(2).map((r) => ({
      ...r,
      endedAt: new Date(r.startedAt.getTime() + 2_000),
    }))
    const latest = run({ startedAt: NOW, endedAt: new Date(NOW.getTime() + 2_000) })
    expect(detectSlowdownGrowth(snap([latest, ...normal200, ...fast304]))).not.toContain('SLOW')
  })

  it('a latest 304 run never raises SLOW, however long it took', () => {
    const base = steady()
    const notModified = run({
      startedAt: NOW,
      endedAt: new Date(NOW.getTime() + 60_000),
      lastHttpStatus: 304,
      bytesRead: 0,
    })
    expect(detectSlowdownGrowth(snap([notModified, ...base]))).not.toContain('SLOW')
  })

  it('reports PAYLOAD_GROWTH when the latest bytes are over 3x the median, not at 3x', () => {
    const base = steady(() => ({ bytesRead: 1_000 }))
    const over = [run({ startedAt: NOW, bytesRead: 3_001 }), ...base]
    const at = [run({ startedAt: NOW, bytesRead: 3_000 }), ...base]
    expect(detectSlowdownGrowth(snap(over))).toContain('PAYLOAD_GROWTH')
    expect(detectSlowdownGrowth(snap(at))).not.toContain('PAYLOAD_GROWTH')
  })

  it('ignores zero-byte runs (a 304/empty read) when taking the bytes median', () => {
    // Most runs read 0 bytes; one real run read 1000. Latest reads 1500 — not >3x of 1000, so no
    // growth. If zero-byte runs counted, the median would be ~0 and 1500 would falsely fire.
    const base = daily(8).map((r) => ({ ...r, bytesRead: 0 }))
    const real = run({ startedAt: new Date(NOW.getTime() - 9 * DAY_MS), bytesRead: 1_000 })
    const latest = run({ startedAt: NOW, bytesRead: 1_500 })
    expect(detectSlowdownGrowth(snap([latest, real, ...base]))).not.toContain('PAYLOAD_GROWTH')
  })

  it('does not fire on steady runs, nor with no runs', () => {
    expect(detectSlowdownGrowth(snap(steady(() => ({ bytesRead: 1_000 }))))).toEqual([])
    expect(detectSlowdownGrowth(snap([]))).toEqual([])
  })

  it('does not fire when there is no finished history to compare against', () => {
    // A single finished run: its own duration is the median, so nothing is 3x anything.
    expect(
      detectSlowdownGrowth(
        snap([run({ startedAt: NOW, endedAt: new Date(NOW.getTime() + 9_000) })]),
      ),
    ).toEqual([])
  })

  // Sources-10 SO-1 / N2, end to end through the pure chain: a run that is both slow (over 3x the
  // median duration) and near the declared cap reports PAYLOAD_GROWTH and alerts. Red against the
  // old precedence, where SLOW won and the alert was lost.
  it('a run both slow and near the cap reports PAYLOAD_GROWTH and alerts', () => {
    const base = steady(() => ({ bytesRead: 7_500 }))
    const latest = run({
      startedAt: NOW,
      endedAt: new Date(NOW.getTime() + 3_001),
      bytesRead: 8_000,
    })
    const reasons = runDetectors(snap([latest, ...base], { declaredCapBytes: 10_000 }))
    expect(reasons).toEqual(expect.arrayContaining(['SLOW', 'PAYLOAD_GROWTH']))
    const verdict = classifyHealth({
      adminState: 'ACTIVE',
      blocked: false,
      atFailureCap: false,
      hostPaused: false,
      consecutiveFailures: 0,
      reasons,
    })
    expect(verdict).toEqual({ state: 'DEGRADED', reasonCode: 'PAYLOAD_GROWTH' })
    const snapshot = snap([latest, ...base], { declaredCapBytes: 10_000 })
    expect(isNearCap(snapshot)).toBe(true)
    expect(alertStateOf({ state: verdict.state, reason: verdict.reasonCode, nearCap: true })).toBe(
      'DEGRADED',
    )
  })

  it('reports PAYLOAD_GROWTH when the latest run is at or above 75% of declaredCapBytes (early warning)', () => {
    // Steady runs of 7,000 bytes (median is 7,000, 3x median is 21,000 — medianOver will not trigger)
    const base = steady(() => ({ bytesRead: 7_000 }))
    const cap = 10_000

    // AT 75% (7,500 of 10,000): fires PAYLOAD_GROWTH
    const at75 = [run({ startedAt: NOW, bytesRead: 7_500 }), ...base]
    expect(detectSlowdownGrowth(snap(at75, { declaredCapBytes: cap }))).toEqual(['PAYLOAD_GROWTH'])
    expect(isNearCap(snap(at75, { declaredCapBytes: cap }))).toBe(true)

    // ABOVE 75% (7,501 of 10,000): fires PAYLOAD_GROWTH
    const above75 = [run({ startedAt: NOW, bytesRead: 7_501 }), ...base]
    expect(detectSlowdownGrowth(snap(above75, { declaredCapBytes: cap }))).toEqual([
      'PAYLOAD_GROWTH',
    ])

    // BELOW 75% (7,499 of 10,000): does NOT fire PAYLOAD_GROWTH
    const below75 = [run({ startedAt: NOW, bytesRead: 7_499 }), ...base]
    expect(detectSlowdownGrowth(snap(below75, { declaredCapBytes: cap }))).toEqual([])
    expect(isNearCap(snap(below75, { declaredCapBytes: cap }))).toBe(false)

    // Without declaredCapBytes (null or undefined): 7,500 bytes does not trigger nearCap
    expect(detectSlowdownGrowth(snap(at75, { declaredCapBytes: null }))).toEqual([])
    expect(detectSlowdownGrowth(snap(at75, { declaredCapBytes: undefined as never }))).toEqual([])
    expect(isNearCap(snap(at75, { declaredCapBytes: null }))).toBe(false)
    expect(isNearCap(snap([], { declaredCapBytes: cap }))).toBe(false)

    // A 304 (0 bytes) after a near-cap answer: the latest real answer still decides, so the state
    // does not flip on a 200 -> 304 -> 200 cycle; a 304 alone is not near the cap.
    const notModified = run({ startedAt: NOW, bytesRead: 0, lastHttpStatus: 304 })
    const shifted = at75.map((r) => ({ ...r, startedAt: new Date(r.startedAt.getTime() - 1000) }))
    expect(isNearCap(snap([notModified, ...shifted], { declaredCapBytes: cap }))).toBe(true)
    expect(
      detectSlowdownGrowth(snap([notModified, ...shifted], { declaredCapBytes: cap })),
    ).toEqual(['PAYLOAD_GROWTH'])
    expect(isNearCap(snap([notModified], { declaredCapBytes: cap }))).toBe(false)

    // When latest run has null bytesRead: nearCap does not fire
    const nullLatest = [run({ startedAt: NOW, bytesRead: null }), ...base]
    expect(detectSlowdownGrowth(snap(nullLatest, { declaredCapBytes: cap }))).toEqual([])
  })

  it('Arbeitnow 24 MiB cap: 2026-11-19 page 1 (9.57 MB) gives no warning; >= 75% (18.87 MB) gives early warning', () => {
    const arbeitnowCap = 24 * 1024 * 1024 // 25,165,824 bytes
    const base = steady(() => ({ bytesRead: 9_000_000 }))

    // 2026-11-19 measurement: 9,569,670 bytes (< 75% of 24 MiB)
    const measuredRun = [run({ startedAt: NOW, bytesRead: 9_569_670 }), ...base]
    expect(detectSlowdownGrowth(snap(measuredRun, { declaredCapBytes: arbeitnowCap }))).toEqual([])

    // Near cap threshold: 75% of 24 MiB = 18,874,368 bytes exactly
    const nearCapRun = [run({ startedAt: NOW, bytesRead: 18_874_368 }), ...base]
    expect(detectSlowdownGrowth(snap(nearCapRun, { declaredCapBytes: arbeitnowCap }))).toEqual([
      'PAYLOAD_GROWTH',
    ])
    const justBelow = [run({ startedAt: NOW, bytesRead: 18_874_367 }), ...base]
    expect(detectSlowdownGrowth(snap(justBelow, { declaredCapBytes: arbeitnowCap }))).toEqual([])
  })

  it('H1: a multi-page run whose TOTAL is past 75% of the per-page cap, every page below it, gives no signal', () => {
    const arbeitnowCap = 24 * 1024 * 1024
    // Five pages, ~4.6 MB each on average: 23 000 000 bytes total (> 75% of 24 MiB), no page near the cap.
    const base = steady(() => ({ bytesRead: 22_000_000, requestCount: 5 }))
    const multiPage = [run({ startedAt: NOW, bytesRead: 23_000_000, requestCount: 5 }), ...base]
    expect(detectSlowdownGrowth(snap(multiPage, { declaredCapBytes: arbeitnowCap }))).toEqual([])
  })

  it('H1: the near-cap check reads the run average page (bytes_read / request_count)', () => {
    const cap = 10_000
    const base = steady(() => ({ bytesRead: 14_000, requestCount: 2 }))
    // 2 pages, 15 000 bytes: average 7 500 = exactly 75% of the cap -> signal
    const at75 = [run({ startedAt: NOW, bytesRead: 15_000, requestCount: 2 }), ...base]
    expect(detectSlowdownGrowth(snap(at75, { declaredCapBytes: cap }))).toEqual(['PAYLOAD_GROWTH'])
    // 2 pages, 14 998 bytes: average 7 499 -> no signal
    const below = [run({ startedAt: NOW, bytesRead: 14_998, requestCount: 2 }), ...base]
    expect(detectSlowdownGrowth(snap(below, { declaredCapBytes: cap }))).toEqual([])
    // No request recorded (null or 0): no page to average, no signal
    for (const requestCount of [null, 0]) {
      const none = [run({ startedAt: NOW, bytesRead: 16_000, requestCount }), ...base]
      expect(detectSlowdownGrowth(snap(none, { declaredCapBytes: cap }))).toEqual([])
    }
  })
})

describe('detectStaleFeed', () => {
  it('does not fire when the provider declares no freshness allowance', () => {
    const runs = [
      run({ startedAt: NOW, newestItemPublishedAt: new Date(NOW.getTime() - 9 * DAY_MS) }),
    ]
    expect(detectStaleFeed(snap(runs, { freshnessMaxAgeMs: null }))).toEqual([])
  })

  it('fires when the freshest item is older than the allowance, not at exactly the allowance', () => {
    const over = [
      run({ startedAt: NOW, newestItemPublishedAt: new Date(NOW.getTime() - DAY_MS - 1) }),
    ]
    const at = [run({ startedAt: NOW, newestItemPublishedAt: new Date(NOW.getTime() - DAY_MS) })]
    expect(detectStaleFeed(snap(over, { freshnessMaxAgeMs: DAY_MS }))).toContain('STALE_FEED')
    expect(detectStaleFeed(snap(at, { freshnessMaxAgeMs: DAY_MS }))).toEqual([])
  })

  it('uses the freshest item across runs, not the latest run only', () => {
    // The latest run saw an old item; an earlier run saw a fresh one. The fresh one wins → no stale.
    const runs = [
      run({ startedAt: NOW, newestItemPublishedAt: new Date(NOW.getTime() - 10 * DAY_MS) }),
      run({
        startedAt: new Date(NOW.getTime() - DAY_MS),
        newestItemPublishedAt: new Date(NOW.getTime() - 3_600_000),
      }),
    ]
    expect(detectStaleFeed(snap(runs, { freshnessMaxAgeMs: DAY_MS }))).toEqual([])
  })

  it('does not fire when no run recorded a newest item', () => {
    const runs = [run({ startedAt: NOW, newestItemPublishedAt: null })]
    expect(detectStaleFeed(snap(runs, { freshnessMaxAgeMs: DAY_MS }))).toEqual([])
  })

  it('finds the true maximum even when it sits in the middle of the run list', () => {
    // The freshest item (1 day old) is neither first nor last; with a 2-day allowance it is fresh,
    // so no stale. Picking the first, the last, or the minimum instead would all read as stale.
    const runs = [
      run({ startedAt: NOW, newestItemPublishedAt: new Date(NOW.getTime() - 5 * DAY_MS) }),
      run({
        startedAt: new Date(NOW.getTime() - DAY_MS),
        newestItemPublishedAt: new Date(NOW.getTime() - 1 * DAY_MS),
      }),
      run({
        startedAt: new Date(NOW.getTime() - 2 * DAY_MS),
        newestItemPublishedAt: new Date(NOW.getTime() - 3 * DAY_MS),
      }),
    ]
    expect(detectStaleFeed(snap(runs, { freshnessMaxAgeMs: 2 * DAY_MS }))).toEqual([])
  })
})

describe('detectBoardGone', () => {
  // backlog 342b: a list 410 ended the latest run (UPSTREAM_GONE) -- the provider says it is gone.
  it('fires on an UPSTREAM_GONE latest run for any source, with no history needed', () => {
    const gone = run({
      startedAt: NOW,
      received: 0,
      lastHttpStatus: 410,
      errorCode: 'UPSTREAM_GONE',
      outcome: 'FAILED',
    })
    expect(detectBoardGone(snap([gone], { isEmployerBoard: true }))).toEqual(['BOARD_GONE'])
    expect(detectBoardGone(snap([gone], { isEmployerBoard: false }))).toEqual(['BOARD_GONE'])
  })

  it('does not fire when UPSTREAM_GONE is an older run, not the latest', () => {
    const runs = [
      run({ startedAt: NOW, received: 4 }),
      run({
        startedAt: new Date(NOW.getTime() - DAY_MS),
        errorCode: 'UPSTREAM_GONE',
        outcome: 'FAILED',
      }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toEqual([])
  })

  it('does not fire on a generic UPSTREAM failure of a non-board feed', () => {
    const failed = run({ startedAt: NOW, errorCode: 'UPSTREAM', outcome: 'FAILED' })
    expect(detectBoardGone(snap([failed], { isEmployerBoard: false }))).toEqual([])
  })

  it('does not fire for a non-board feed', () => {
    const runs = [
      run({ startedAt: NOW, received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 12 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: false }))).toEqual([])
  })

  it('fires when an employer board returns zero now after having had some', () => {
    const runs = [
      run({ startedAt: NOW, received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 12 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toContain('BOARD_GONE')
  })

  it('fires on a 404 now even when that run still reported some received (404 OR zero, not AND)', () => {
    const runs = [
      run({ startedAt: NOW, received: 3, lastHttpStatus: 404 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 12 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toContain('BOARD_GONE')
  })

  it('reads prior runs (not the latest) for "had some": latest-only history does not count', () => {
    // Latest 404 but with received > 0; every PRIOR run had zero → never had some → no board-gone.
    const runs = [
      run({ startedAt: NOW, received: 5, lastHttpStatus: 404 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 0 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toEqual([])
  })

  it('fires when some (not every) prior run had jobs', () => {
    const runs = [
      run({ startedAt: NOW, received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 7 }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 0 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toContain('BOARD_GONE')
  })

  it('does not fire when the board still returns jobs now', () => {
    const runs = [
      run({ startedAt: NOW, received: 8 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 12 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toEqual([])
  })

  it('does not fire for a board that never had any jobs (zero throughout)', () => {
    const runs = [
      run({ startedAt: NOW, received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 0 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toEqual([])
  })

  it('does not fire with no runs', () => {
    expect(detectBoardGone(snap([], { isEmployerBoard: true }))).toEqual([])
  })
})

describe('detectDeadlineNear', () => {
  it('fires when a policy deadline is under 30 days away', () => {
    expect(
      detectDeadlineNear(snap([], { policyDeadline: new Date(NOW.getTime() + 10 * DAY_MS) })),
    ).toContain('DEADLINE_NEAR')
  })

  it('does not fire for a far-off deadline (30 days exactly does not fire)', () => {
    expect(
      detectDeadlineNear(snap([], { policyDeadline: new Date(NOW.getTime() + 30 * DAY_MS) })),
    ).toEqual([])
    expect(
      detectDeadlineNear(snap([], { policyDeadline: new Date(NOW.getTime() + 60 * DAY_MS) })),
    ).toEqual([])
  })

  it('does not fire for a passed deadline (that is a BLOCKED cause, not a reason)', () => {
    expect(
      detectDeadlineNear(snap([], { policyDeadline: new Date(NOW.getTime() - DAY_MS) })),
    ).toEqual([])
  })

  it('does not fire when there is no deadline', () => {
    expect(detectDeadlineNear(snap([], { policyDeadline: null }))).toEqual([])
  })
})

describe('detector boundaries and guards', () => {
  it('volume drop counts a run from 23h ago toward today (the 24h window), excluding 25h ago', () => {
    // Baseline 100 (past Thursdays). Today: a small run now + a big run 23h ago. Both are inside
    // 24h, so the volume is high and it must NOT fire. If the 24h window shrank, the 23h run would
    // drop out and it would falsely fire.
    const pastThursdays = Array.from({ length: 10 }, (_, i) =>
      run({ startedAt: new Date(NOW.getTime() - (i + 1) * DAY_MS), received: 100 }),
    )
    const today = run({ startedAt: NOW, received: 5 })
    const bigWithin24h = run({
      startedAt: new Date(NOW.getTime() - 23 * 3_600_000),
      received: 1_000,
    })
    expect(detectVolumeDrop(snap([today, bigWithin24h, ...pastThursdays]))).toEqual([])
  })

  it('silence does not fire when the median gap between new items is zero', () => {
    // Two new-item runs at the SAME instant → gap 0 → not a measurable cadence.
    const sameInstant = new Date(NOW.getTime() - 5 * DAY_MS)
    const runs = [
      run({ startedAt: sameInstant, created: 2, received: 40 }),
      run({ startedAt: sameInstant, created: 2, received: 40 }),
    ]
    expect(detectSilence(snap(runs))).toEqual([])
  })

  it('silence fires even when one recent run received nothing (some, not every, must receive)', () => {
    const newItemRuns = [10, 11, 12].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 3, received: 50 }),
    )
    const recent = [
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), created: 0, received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), created: 0, received: 40 }),
    ]
    expect(detectSilence(snap([...recent, ...newItemRuns]))).toContain('NO_NEW_ITEMS')
  })

  it('slowdown does not fire when no run has a positive duration', () => {
    const instant = daily(6).map((r) => ({ ...r, endedAt: r.startedAt, bytesRead: 1_000 }))
    expect(detectSlowdownGrowth(snap(instant))).not.toContain('SLOW')
  })

  it('stale fires on the freshest of several old items, not only the latest run', () => {
    // Two runs, both older than the allowance; the newer-of-the-two still breaches it → stale.
    const runs = [
      run({ startedAt: NOW, newestItemPublishedAt: new Date(NOW.getTime() - 5 * DAY_MS) }),
      run({
        startedAt: new Date(NOW.getTime() - DAY_MS),
        newestItemPublishedAt: new Date(NOW.getTime() - 3 * DAY_MS),
      }),
    ]
    expect(detectStaleFeed(snap(runs, { freshnessMaxAgeMs: DAY_MS }))).toContain('STALE_FEED')
  })

  it('format drift does not divide by zero: a zero-received run with invalids does not fire', () => {
    // Without the `received > 0` guard this would be Infinity > 0.1 and fire falsely.
    expect(detectFormatDrift(snap([run({ startedAt: NOW, received: 0, invalid: 5 })]))).toEqual([])
  })

  it('silence is exactly at the 4x boundary: 4x does not fire, just over does', () => {
    // Median gap 1 day; last new item exactly 4 days ago → 4 is not > 4 → no fire.
    const atFourX = [4, 5, 6].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 3, received: 40 }),
    )
    expect(detectSilence(snap(atFourX))).toEqual([])
    const justOver = [4.001, 5, 6].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), created: 3, received: 40 }),
    )
    expect(detectSilence(snap(justOver))).toContain('NO_NEW_ITEMS')
  })

  it('silence fires with exactly two new-item runs spaced far apart', () => {
    const runs = [
      run({ startedAt: new Date(NOW.getTime() - 10 * DAY_MS), created: 2, received: 40 }),
      run({ startedAt: new Date(NOW.getTime() - 12 * DAY_MS), created: 2, received: 40 }),
    ]
    expect(detectSilence(snap(runs))).toContain('NO_NEW_ITEMS')
  })

  it('access change does not throw when no run carried a status', () => {
    expect(detectAccessChange(snap([run({ startedAt: NOW, lastHttpStatus: null })]))).toEqual([])
  })

  it('payload growth needs a byte history: a latest with bytes but no prior byte reading does not fire', () => {
    const noByteHistory = daily(5).map((r) => ({ ...r, bytesRead: null }))
    const latest = run({ startedAt: NOW, bytesRead: 5_000 })
    expect(detectSlowdownGrowth(snap([latest, ...noByteHistory]))).not.toContain('PAYLOAD_GROWTH')
  })

  it('slowdown excludes zero-duration runs from the median (they are not a faster baseline)', () => {
    // One real 1000ms run, several instant runs, latest 2500ms. Against the real baseline (1000)
    // 2500 is not > 3x, so no SLOW. If instant runs counted, the median would collapse and it would fire.
    const instant = daily(6).map((r) => ({ ...r, endedAt: r.startedAt }))
    const real = run({
      startedAt: new Date(NOW.getTime() - 7 * DAY_MS),
      endedAt: new Date(NOW.getTime() - 7 * DAY_MS + 1_000),
    })
    const latest = run({ startedAt: NOW, endedAt: new Date(NOW.getTime() + 2_500) })
    expect(detectSlowdownGrowth(snap([latest, real, ...instant]))).not.toContain('SLOW')
  })

  it('deadline exactly now does not fire (remaining must be strictly positive)', () => {
    expect(detectDeadlineNear(snap([], { policyDeadline: new Date(NOW.getTime()) }))).toEqual([])
  })

  it('empty answer fires on the two most recent empties over a non-empty median', () => {
    const runs = [
      run({ startedAt: NOW, received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 0 }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 80 }),
      run({ startedAt: new Date(NOW.getTime() - 3 * DAY_MS), received: 80 }),
      run({ startedAt: new Date(NOW.getTime() - 4 * DAY_MS), received: 80 }),
    ]
    expect(detectEmptyResponse(snap(runs))).toContain('EMPTY_RESPONSE')
  })
})

describe('CR-M-1: failed runs are not volume, not empty answers, not board-gone', () => {
  it('EMPTY_RESPONSE ignores FAILED runs — only a clean success with received 0 counts', () => {
    // The two most recent runs FAILED with received 0; the successful history is non-empty.
    const runs = [
      run({ startedAt: new Date(NOW.getTime() - 1 * DAY_MS), received: 0, outcome: 'FAILED' }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 0, outcome: 'FAILED' }),
      run({ startedAt: new Date(NOW.getTime() - 3 * DAY_MS), received: 50 }),
      run({ startedAt: new Date(NOW.getTime() - 4 * DAY_MS), received: 50 }),
      run({ startedAt: new Date(NOW.getTime() - 5 * DAY_MS), received: 50 }),
    ]
    expect(detectEmptyResponse(snap(runs))).toEqual([])
  })

  it('EMPTY_RESPONSE still fires on two clean successes with received 0', () => {
    const runs = [
      run({ startedAt: new Date(NOW.getTime() - 1 * DAY_MS), received: 0, outcome: 'SUCCEEDED' }),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 0, outcome: 'SUCCEEDED' }),
      run({ startedAt: new Date(NOW.getTime() - 3 * DAY_MS), received: 50 }),
      run({ startedAt: new Date(NOW.getTime() - 4 * DAY_MS), received: 50 }),
    ]
    expect(detectEmptyResponse(snap(runs))).toContain('EMPTY_RESPONSE')
  })

  it('BOARD_GONE does not fire on a FAILED latest run (a transient error is not a board going quiet)', () => {
    const runs = [
      run({ startedAt: NOW, received: 0, outcome: 'FAILED' }),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 12 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toEqual([])
  })

  it('the volume baseline excludes failed runs rather than letting their zeros deflate it', () => {
    // Seven same-weekday successes (100) and seven same-weekday failed-only days (received 0).
    // With failures excluded the baseline is 100, so today's 25 is a drop; if the zeros counted the
    // baseline would be ~50 and 25 would not read as a drop.
    const history: ReturnType<typeof run>[] = []
    for (let w = 1; w <= 7; w++) {
      history.push(run({ startedAt: new Date(NOW.getTime() - w * 7 * DAY_MS), received: 100 }))
    }
    for (let w = 8; w <= 14; w++) {
      // Further-back Thursdays (same weekday as NOW) whose only run FAILED with received 0.
      history.push(
        run({
          startedAt: new Date(NOW.getTime() - w * 7 * DAY_MS),
          received: 0,
          outcome: 'FAILED',
        }),
      )
    }
    const today = run({ startedAt: NOW, received: 25 })
    expect(detectVolumeDrop(snap([today, ...history]))).toContain('VOLUME_DROP')
  })
})

describe('runDetectors', () => {
  it('returns the distinct union of fired reasons', () => {
    const runs = [
      run({ startedAt: NOW, lastHttpStatus: 403, errorCode: 'PARSE_DRIFT', outcome: 'FAILED' }),
    ]
    const reasons = runDetectors(snap(runs))
    expect(reasons).toContain('ACCESS_CHANGED')
    expect(reasons).toContain('SCHEMA_DRIFT')
    expect(new Set(reasons).size).toBe(reasons.length)
  })

  it('returns [] when nothing is wrong', () => {
    expect(runDetectors(snap([run({ startedAt: NOW, received: 50 })]))).toEqual([])
  })
})

describe('U6b: a 304 run trips no detector (CR-H-1, SPEC-L-1)', () => {
  const notModified = (startedAt: Date) =>
    run({ startedAt, received: 0, lastHttpStatus: 304, bytesRead: 0 })

  it('BOARD_GONE: the first 304 of an employer board is not a board going quiet', () => {
    const runs = [
      notModified(NOW),
      run({ startedAt: new Date(NOW.getTime() - DAY_MS), received: 12 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toEqual([])
  })

  it('BOARD_GONE: a genuine zero still fires beside the 304 guard', () => {
    const runs = [
      run({ startedAt: NOW, received: 0 }),
      notModified(new Date(NOW.getTime() - DAY_MS)),
      run({ startedAt: new Date(NOW.getTime() - 2 * DAY_MS), received: 12 }),
    ]
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toContain('BOARD_GONE')
  })

  it('VOLUME_DROP: a window of 304 runs is not a drop', () => {
    const runs = daily(14, (i) =>
      i === 0 ? { received: 0, lastHttpStatus: 304, bytesRead: 0 } : { received: 100 },
    )
    expect(detectVolumeDrop(snap(runs))).toEqual([])
  })

  it('VOLUME_DROP: 304 runs do not drag the same-weekday baseline down', () => {
    // Thursdays are i = 0 (today, low), 7 and 14 (both 304s) and 21 (a real 100). Counting the
    // 304s the same-weekday median is 0 and nothing could fire; excluded, the one real Thursday
    // sets the baseline at 100 and 10 is a drop.
    const runs = daily(28, (i) => {
      if (i === 0) return { received: 10 }
      if (i === 7 || i === 14) return { received: 0, lastHttpStatus: 304, bytesRead: 0 }
      return { received: 100 }
    })
    expect(detectVolumeDrop(snap(runs))).toContain('VOLUME_DROP')
  })

  it('VOLUME_DROP: a silent window (no run at all in 24 h) still fires; only an all-304 window is exempt', () => {
    const noRunToday = daily(15).slice(1)
    expect(detectVolumeDrop(snap(noRunToday))).toContain('VOLUME_DROP')
  })

  it('VOLUME_DROP: a real low run beside a 304 in the window still fires', () => {
    const base = daily(14, (i) => ({ received: i === 0 ? 10 : 100 }))
    const withNotModified = [notModified(new Date(NOW.getTime() - 1_000)), ...base]
    expect(detectVolumeDrop(snap(withNotModified))).toContain('VOLUME_DROP')
  })

  it('a 304 run after healthy history trips none of EMPTY_RESPONSE / BOARD_GONE / VOLUME_DROP', () => {
    const runs = daily(14, (i) =>
      i < 2 ? { received: 0, lastHttpStatus: 304, bytesRead: 0 } : { received: 100 },
    )
    const reasons = runDetectors(snap(runs, { isEmployerBoard: true }))
    expect(reasons).not.toContain('EMPTY_RESPONSE')
    expect(reasons).not.toContain('BOARD_GONE')
    expect(reasons).not.toContain('VOLUME_DROP')
  })
})

describe('sources-09: a never-created source whose items are all quarantined', () => {
  // Backlog 471: quarantine has its own column and counts in `received` but never in `invalid`, so
  // such a source's runs read `received 3, invalid 0` (quarantined 3). No detector may fire on that
  // steady state: drift reads `invalid / received`, and a feed that answers is not empty or gone.
  it('reports nothing: no SCHEMA_DRIFT, no NO_NEW_ITEMS, no EMPTY_RESPONSE, no BOARD_GONE', () => {
    const runs = [0, 1, 2].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), received: 3, invalid: 0, created: 0 }),
    )
    expect(detectFormatDrift(snap(runs))).toEqual([])
    expect(detectSilence(snap(runs))).toEqual([])
    expect(detectEmptyResponse(snap(runs))).toEqual([])
    expect(detectBoardGone(snap(runs, { isEmployerBoard: true }))).toEqual([])
  })

  // The pre-471 shape (`received 0`, quarantine counted nowhere) stays quiet too: rows written
  // before the column existed must not raise a new alert after the deploy.
  it('the pre-471 rows (received 0, invalid 0) report nothing either', () => {
    const runs = [0, 1, 2].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), received: 0, invalid: 0, created: 0 }),
    )
    expect(detectFormatDrift(snap(runs))).toEqual([])
    expect(detectSilence(snap(runs))).toEqual([])
    expect(detectEmptyResponse(snap(runs))).toEqual([])
  })

  // The same source once its items are schema-invalid rather than quarantined: those are counted
  // (invalid = received), so drift fires as intended, and the silence and empty-answer detectors
  // still stay quiet because nothing was ever created and `received` has no baseline to drop from.
  it('a schema-invalid, never-created source reports SCHEMA_DRIFT; silence and empty-answer stay quiet', () => {
    const runs = [0, 1, 2].map((d) =>
      run({ startedAt: new Date(NOW.getTime() - d * DAY_MS), received: 3, invalid: 3, created: 0 }),
    )
    expect(detectFormatDrift(snap(runs))).toEqual(['SCHEMA_DRIFT'])
    expect(detectSilence(snap(runs))).toEqual([])
    expect(detectEmptyResponse(snap(runs))).toEqual([])
  })
})
