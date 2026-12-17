import { describe, expect, it } from 'vitest'
import { PERSONIO_BOARDS } from './personio.boards'

/**
 * The Personio watchlist, pinned where it can actually be READ.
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
describe('PERSONIO_BOARDS', () => {
  it('is exactly these boards, field for field', () => {
    expect(PERSONIO_BOARDS).toEqual([
      {
        token: 'westwing',
        employer: 'Westwing',
        domain: null,
        timeZone: 'Europe/Berlin',
        language: 'en',
        addedBy: 'manual',
        evidence: ['westwing-en.xml'],
      },
      {
        token: 'personio',
        employer: 'Personio',
        domain: null,
        timeZone: 'Europe/Berlin',
        language: 'en',
        addedBy: 'manual',
        evidence: ['personio-en.xml'],
      },
    ])
  })
})
