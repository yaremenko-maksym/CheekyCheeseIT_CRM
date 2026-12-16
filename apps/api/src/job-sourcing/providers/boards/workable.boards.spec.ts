import { describe, expect, it } from 'vitest'
import { WORKABLE_BOARDS } from './workable.boards'

/**
 * The Workable watchlist, pinned where it can actually be READ.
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
describe('WORKABLE_BOARDS', () => {
  it('is exactly these boards, field for field', () => {
    expect(WORKABLE_BOARDS).toEqual([
      {
        token: 'huggingface',
        employer: 'Hugging Face',
        domain: null,
        timeZone: 'America/New_York',
        addedBy: 'manual',
        evidence: ['huggingface-account.json'],
      },
      {
        token: 'hirefellows',
        employer: 'Hire Fellows',
        domain: null,
        timeZone: 'Asia/Bahrain',
        addedBy: 'manual',
        evidence: ['hirefellows-account.json'],
      },
    ])
  })
})
