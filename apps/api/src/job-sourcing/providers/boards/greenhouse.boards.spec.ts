import { describe, expect, it } from 'vitest'
import { GREENHOUSE_BOARDS } from './greenhouse.boards'

/**
 * The Greenhouse watchlist, pinned where it can actually be READ.
 *
 * `manifest.boards.spec.ts` asserts what the generator makes of these lines, and that is the
 * behavioural check - but it cannot report a change to the lines themselves. Board lines are
 * validated at module load (`manifest.definitions.ts` calls `boardEntries` at module scope), so a
 * line that is no longer valid throws while that spec is still being COLLECTED, and a spec that
 * never collected reports no failing test (the SmartRecruiters case, item 465/469).
 *
 * This spec imports the board lines and NOTHING else, so it collects whatever value they take and
 * fails as a test instead of as a crash.
 */
describe('GREENHOUSE_BOARDS', () => {
  it('is exactly these boards, field for field', () => {
    expect(GREENHOUSE_BOARDS).toEqual([
      {
        token: 'stripe',
        employer: 'Stripe',
        domain: 'stripe.com',
        timeZone: 'America/Los_Angeles',
        addedBy: 'manual',
        evidence: ['stripe-board.json'],
      },
      {
        token: 'airbnb',
        employer: 'Airbnb',
        domain: null,
        timeZone: 'America/Los_Angeles',
        addedBy: 'manual',
        evidence: ['airbnb-board.json'],
      },
      {
        token: 'cloudflare',
        employer: 'Cloudflare',
        domain: null,
        timeZone: 'America/Los_Angeles',
        addedBy: 'manual',
        evidence: ['cloudflare-board.json'],
      },
    ])
  })
})
