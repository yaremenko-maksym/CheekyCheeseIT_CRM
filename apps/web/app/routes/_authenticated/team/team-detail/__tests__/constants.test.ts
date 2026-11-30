import { describe, expect, it } from 'vitest'
import { container, isAddMemberCandidate, item } from '../constants'

// The team card's role badge map is `ROLE_VARIANT` of `components/users/constants` (one map for
// every MANAGER badge, manual QA round 4 QA-L-2); its pin lives in that file's test.

describe('motion variants', () => {
  it('container fades in and staggers children by 0.1s', () => {
    expect(container).toEqual({
      hidden: { opacity: 0 },
      show: { opacity: 1, transition: { staggerChildren: 0.1 } },
    })
  })

  it('item slides up 16px over 0.35s with the standard ease curve', () => {
    expect(item).toEqual({
      hidden: { opacity: 0, y: 16 },
      show: { opacity: 1, y: 0, transition: { duration: 0.35, ease: [0.25, 0.1, 0.25, 1] } },
    })
  })
})

describe('isAddMemberCandidate (QA-L-3)', () => {
  it('an HR viewer is not offered a MANAGER', () => {
    expect(isAddMemberCandidate('MANAGER', 'HR')).toBe(false)
  })

  it('a viewer with no known role is not offered a MANAGER', () => {
    expect(isAddMemberCandidate('MANAGER', undefined)).toBe(false)
  })

  it('an ADMIN viewer is offered a MANAGER', () => {
    expect(isAddMemberCandidate('MANAGER', 'ADMIN')).toBe(true)
  })

  it('an ADMIN is never offered, even to an ADMIN viewer', () => {
    expect(isAddMemberCandidate('ADMIN', 'ADMIN')).toBe(false)
  })

  it('an HR viewer is still offered seniors, juniors and HR', () => {
    expect(isAddMemberCandidate('SENIOR', 'HR')).toBe(true)
    expect(isAddMemberCandidate('JUNIOR', 'HR')).toBe(true)
    expect(isAddMemberCandidate('HR', 'HR')).toBe(true)
  })
})
