import { describe, expect, it } from 'vitest'
import { container, item } from '../constants'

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
