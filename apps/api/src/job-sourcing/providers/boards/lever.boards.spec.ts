import { describe, expect, it } from 'vitest'
import { LEVER_BOARDS } from './lever.boards'

/**
 * The Lever watchlist, pinned where it can actually be READ.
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
describe('LEVER_BOARDS', () => {
  it('is exactly these boards, field for field', () => {
    expect(LEVER_BOARDS).toEqual([
      {
        token: 'spotify',
        employer: 'Spotify',
        domain: null,
        timeZone: 'Europe/Stockholm',
        addedBy: 'manual',
        evidence: ['spotify-page1.json', 'spotify-page2.json'],
      },
      {
        token: 'siteimprove',
        employer: 'Siteimprove',
        domain: null,
        timeZone: 'Europe/Copenhagen',
        region: 'eu',
        addedBy: 'manual',
        evidence: ['siteimprove-eu-board.json'],
      },
      {
        token: 'quantco-',
        employer: 'QuantCo',
        domain: null,
        timeZone: 'Europe/Berlin',
        addedBy: 'manual',
        evidence: ['quantco-trailing-hyphen-board.json'],
      },
    ])
  })
})
