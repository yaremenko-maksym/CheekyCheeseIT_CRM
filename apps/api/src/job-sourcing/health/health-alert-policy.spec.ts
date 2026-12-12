import { describe, expect, it } from 'vitest'
import {
  alertStateOf,
  emailBudgetLeft,
  FAILURE_STREAK_ALERT_THRESHOLD,
  isAlertEntry,
  MAX_ALERT_EMAILS_PER_KYIV_DAY,
} from './health-alert-policy'

describe('alertStateOf (ADR section 11: which states alert)', () => {
  it.each(['CAPPED', 'BLOCKED', 'EMPTY', 'PAUSED'])('%s alerts', (state) => {
    expect(alertStateOf({ state, reason: null })).toBe(state)
  })

  it('FAILING alerts only at the second consecutive failure: one failure is noise, the streak is the signal', () => {
    expect(FAILURE_STREAK_ALERT_THRESHOLD).toBe(2)
    expect(alertStateOf({ state: 'FAILING', reason: null, failures: 1 })).toBeNull()
    expect(alertStateOf({ state: 'FAILING', reason: null, failures: 2 })).toBe('FAILING')
    expect(alertStateOf({ state: 'FAILING', reason: null })).toBeNull()
  })

  it('DEGRADED alerts only with SCHEMA_DRIFT, or PAYLOAD_GROWTH near the cap', () => {
    expect(alertStateOf({ state: 'DEGRADED', reason: 'SCHEMA_DRIFT' })).toBe('DEGRADED')
    expect(alertStateOf({ state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true })).toBe(
      'DEGRADED',
    )
    // Growth over the median alone is recorded, not alerted (payload headroom, 2026-12-12).
    expect(alertStateOf({ state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: false })).toBeNull()
    expect(alertStateOf({ state: 'DEGRADED', reason: 'PAYLOAD_GROWTH' })).toBeNull()
    expect(alertStateOf({ state: 'DEGRADED', reason: 'SCHEMA_DRIFT', nearCap: false })).toBe(
      'DEGRADED',
    )
    expect(alertStateOf({ state: 'DEGRADED', reason: 'SLOW' })).toBeNull()
    expect(alertStateOf({ state: 'DEGRADED', reason: null })).toBeNull()
  })

  it.each(['HEALTHY', 'SILENT'])('%s does not alert', (state) => {
    expect(alertStateOf({ state, reason: null })).toBeNull()
  })

  it('a first-ever event has no state and does not alert', () => {
    expect(alertStateOf({ state: null, reason: null })).toBeNull()
  })
})

describe('isAlertEntry (one alert per transition)', () => {
  it('HEALTHY to FAILING at the second consecutive failure enters FAILING', () => {
    expect(
      isAlertEntry(
        { state: 'HEALTHY', reason: null },
        { state: 'FAILING', reason: null, failures: 2 },
      ),
    ).toBe('FAILING')
  })

  it('HEALTHY to FAILING on a single failure is not an entry; recovery then one failure stays silent', () => {
    const failingOnce = { state: 'FAILING', reason: null, failures: 1 }
    expect(isAlertEntry({ state: 'HEALTHY', reason: null }, failingOnce)).toBeNull()
    expect(
      isAlertEntry(
        { state: 'FAILING', reason: null, failures: 2 },
        { state: 'HEALTHY', reason: null },
      ),
    ).toBeNull()
  })

  it('FAILING(1) to FAILING(2) enters: the streak reached the threshold with no new state', () => {
    expect(
      isAlertEntry(
        { state: 'FAILING', reason: null, failures: 1 },
        { state: 'FAILING', reason: null, failures: 2 },
      ),
    ).toBe('FAILING')
  })

  it('FAILING(1) to FAILING(2) with a new reason enters: the reason flip is the second failure', () => {
    expect(
      isAlertEntry(
        { state: 'FAILING', reason: null, failures: 1 },
        { state: 'FAILING', reason: 'ACCESS_CHANGED', failures: 2 },
      ),
    ).toBe('FAILING')
  })

  it('FAILING(2) to FAILING(3) is CAPPED, not a second FAILING alert', () => {
    expect(
      isAlertEntry(
        { state: 'FAILING', reason: null, failures: 2 },
        { state: 'CAPPED', reason: null, failures: 3 },
      ),
    ).toBe('CAPPED')
  })

  it('the very first event straight into a bad state is an entry', () => {
    expect(isAlertEntry({ state: null, reason: null }, { state: 'EMPTY', reason: null })).toBe(
      'EMPTY',
    )
  })

  it('FAILING to FAILING with a new reason is NOT a new entry', () => {
    expect(
      isAlertEntry(
        { state: 'FAILING', reason: null },
        { state: 'FAILING', reason: 'ACCESS_CHANGED' },
      ),
    ).toBeNull()
  })

  it('FAILING to CAPPED enters CAPPED', () => {
    expect(
      isAlertEntry({ state: 'FAILING', reason: null }, { state: 'CAPPED', reason: null }),
    ).toBe('CAPPED')
  })

  it('recovery is not an alert', () => {
    expect(
      isAlertEntry({ state: 'FAILING', reason: null }, { state: 'HEALTHY', reason: null }),
    ).toBeNull()
  })

  it('DEGRADED(SLOW) to DEGRADED(SCHEMA_DRIFT) enters; the reverse does not', () => {
    expect(
      isAlertEntry(
        { state: 'DEGRADED', reason: 'SLOW' },
        { state: 'DEGRADED', reason: 'SCHEMA_DRIFT' },
      ),
    ).toBe('DEGRADED')
    expect(
      isAlertEntry(
        { state: 'DEGRADED', reason: 'SCHEMA_DRIFT' },
        { state: 'DEGRADED', reason: 'SLOW' },
      ),
    ).toBeNull()
  })

  it('a change between the two alerting DEGRADED reasons is an entry, both ways (R3-1)', () => {
    const drift = { state: 'DEGRADED', reason: 'SCHEMA_DRIFT' }
    const growth = { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true }
    expect(isAlertEntry(drift, growth)).toBe('DEGRADED')
    expect(isAlertEntry(growth, drift)).toBe('DEGRADED')
    expect(isAlertEntry(drift, drift)).toBeNull()
    expect(isAlertEntry(growth, { state: 'DEGRADED', reason: 'SLOW' })).toBeNull()
  })

  it('DEGRADED(SLOW) to DEGRADED(PAYLOAD_GROWTH) enters; staying in PAYLOAD_GROWTH does not', () => {
    expect(
      isAlertEntry(
        { state: 'DEGRADED', reason: 'SLOW' },
        { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true },
      ),
    ).toBe('DEGRADED')
    expect(
      isAlertEntry(
        { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true },
        { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: true },
      ),
    ).toBeNull()
  })

  it('PAYLOAD_GROWTH below the cap never enters; reaching the cap later does', () => {
    const healthy = { state: 'HEALTHY', reason: null }
    const growth = { state: 'DEGRADED', reason: 'PAYLOAD_GROWTH', nearCap: false }
    expect(isAlertEntry(healthy, growth)).toBeNull()
    // The log carries no nearCap, so the state before reads as below the cap: the repeat-pass
    // alert of a source that then reaches the cap is an entry.
    expect(
      isAlertEntry({ state: 'DEGRADED', reason: 'PAYLOAD_GROWTH' }, { ...growth, nearCap: true }),
    ).toBe('DEGRADED')
  })

  it('a non-alerting target never enters', () => {
    expect(
      isAlertEntry({ state: 'HEALTHY', reason: null }, { state: 'SILENT', reason: 'NO_NEW_ITEMS' }),
    ).toBeNull()
  })
})

describe('emailBudgetLeft (at most 3 alert emails per source per Kyiv day)', () => {
  it('the cap is 3', () => {
    expect(MAX_ALERT_EMAILS_PER_KYIV_DAY).toBe(3)
  })

  it.each([
    [0, true],
    [1, true],
    [2, true],
    [3, false],
    [4, false],
  ])('%i earlier alerts today -> email %s', (earlier, expected) => {
    expect(emailBudgetLeft(earlier)).toBe(expected)
  })
})
