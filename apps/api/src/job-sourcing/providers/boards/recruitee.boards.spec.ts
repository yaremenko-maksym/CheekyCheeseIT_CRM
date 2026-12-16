import { describe, expect, it } from 'vitest'
import { RECRUITEE_BOARDS } from './recruitee.boards'

/**
 * The Recruitee watchlist, pinned where it can actually be READ.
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
describe('RECRUITEE_BOARDS', () => {
  it('is exactly these boards, field for field', () => {
    expect(RECRUITEE_BOARDS).toEqual([
      {
        token: 'bunq',
        employer: 'bunq',
        domain: null,
        timeZone: 'Europe/Amsterdam',
        addedBy: 'manual',
        evidence: ['bunq-offers.json'],
      },
    ])
  })
})
