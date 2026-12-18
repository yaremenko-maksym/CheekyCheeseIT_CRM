import { describe, expect, it } from 'vitest'
import { showsTriageBadge } from '../triage-badge'

describe('showsTriageBadge (backlog 414)', () => {
  it('is true only for a TRIAGE vacancy that is not excluded', () => {
    expect(showsTriageBadge({ eligibility: 'TRIAGE' })).toBe(true)
    expect(showsTriageBadge({ eligibility: 'TRIAGE', excluded: true })).toBe(false)
    expect(showsTriageBadge({ eligibility: 'TRIAGE', noMatchReason: 'EXCLUDED' })).toBe(false)
    expect(showsTriageBadge({ eligibility: 'TRIAGE', noMatchReason: 'TRIAGE' })).toBe(true)
    expect(showsTriageBadge({ eligibility: 'LEAD' })).toBe(false)
  })
})
