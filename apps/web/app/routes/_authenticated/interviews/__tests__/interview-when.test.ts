import { describe, expect, it } from 'vitest'
import { formatInterviewWhen } from '../interview-when'

// Local-time instants, so the expected text holds in any timezone the suite runs in.
const scheduled = new Date(2026, 10, 18, 14, 0).toISOString()
const created = new Date(2026, 10, 14, 12, 0).toISOString()

describe('formatInterviewWhen', () => {
  // Catches: the row showing the creation day while a call is scheduled, or dropping the time.
  it('shows the scheduled call as day.month, hour:minute', () => {
    expect(formatInterviewWhen({ scheduledAt: scheduled, createdAt: created }, 'uk')).toBe(
      '18.11, 14:00',
    )
  })

  // Catches: an English reader getting the US month-first order (11/18) or no text at all.
  it('shows the scheduled call day first for an English reader', () => {
    expect(formatInterviewWhen({ scheduledAt: scheduled, createdAt: created }, 'en')).toBe(
      '18/11, 14:00',
    )
  })

  // Catches: an empty date track (or "Invalid Date") on a card with no scheduled call.
  it('falls back to the creation day with a four-digit year', () => {
    expect(formatInterviewWhen({ scheduledAt: null, createdAt: created }, 'uk')).toBe('14.11.2026')
    expect(formatInterviewWhen({ scheduledAt: undefined, createdAt: created }, 'uk')).toBe(
      '14.11.2026',
    )
  })
})
