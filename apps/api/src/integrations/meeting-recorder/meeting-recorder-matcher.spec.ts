import type { MeetingRecorderRecordingInput } from '@crm/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DrizzleTx } from '../../database/types'
import {
  canonicalizeGoogleMeetUrl,
  googleMeetCodeFromUrl,
  meetingRecorderAutoMatchEnabled,
  MEETING_RECORDER_MATCH_WINDOW_MS,
  MEETING_RECORDER_UNMATCHABLE_STAGES,
  meetingRecorderCallStartOnOurClock,
  meetingRecorderMatchKeys,
  MeetingRecorderMatcher,
} from './meeting-recorder-matcher'

/** Our (database) clock at receipt of the first event that delivered the recording. */
const RECEIVED_AT = new Date('2026-10-07T13:00:00.000Z')

describe('meetingRecorderCallStartOnOurClock (backlog 291)', () => {
  it('uses receipt minus duration when the provider clock runs ahead', () => {
    // Provider clock is 2 h ahead of ours: only end - start (42 min) may be used.
    expect(
      meetingRecorderCallStartOnOurClock(
        { startedAt: '2026-10-07T15:00:00.000Z', endedAt: '2026-10-07T15:42:00.000Z' },
        RECEIVED_AT,
      ),
    ).toEqual(new Date('2026-10-07T12:18:00.000Z'))
  })

  it("uses the provider's start when it is the earlier one (late delivery, or its clock runs behind)", () => {
    expect(
      meetingRecorderCallStartOnOurClock(
        { startedAt: '2026-10-07T12:00:00.000Z', endedAt: '2026-10-07T12:42:00.000Z' },
        RECEIVED_AT,
      ),
    ).toEqual(new Date('2026-10-07T12:00:00.000Z'))
  })

  // SR-M-1 (PR #1698): the call ran 12:00-12:42 UTC, the callUrl was written during or after it.
  it.each([
    { key: '2026-10-07T12:30:00.000Z', received: '2026-10-07T12:42:05.000Z' },
    { key: '2026-10-07T12:30:00.000Z', received: '2026-10-07T13:15:00.000Z' },
    { key: '2026-10-07T12:47:00.000Z', received: '2026-10-07T13:42:00.000Z' },
  ])(
    'places the start before a key written at $key, received at $received',
    ({ key, received }) => {
      const start = meetingRecorderCallStartOnOurClock(
        { startedAt: '2026-10-07T12:00:00.000Z', endedAt: '2026-10-07T12:42:00.000Z' },
        new Date(received),
      )
      expect(start!.getTime()).toBeLessThan(Date.parse(key))
    },
  )

  it('handles provider timestamps in a non-UTC offset', () => {
    expect(
      meetingRecorderCallStartOnOurClock(
        { startedAt: '2026-10-07T15:00:00+02:00', endedAt: '2026-10-07T13:10:00.000Z' },
        RECEIVED_AT,
      ),
    ).toEqual(new Date('2026-10-07T12:50:00.000Z'))
  })

  it('is unknown without an end time', () => {
    expect(
      meetingRecorderCallStartOnOurClock({ startedAt: '2026-10-07T15:00:00.000Z' }, RECEIVED_AT),
    ).toBeNull()
  })

  it('is unknown when start or end is unusable', () => {
    for (const times of [
      { startedAt: 'not-a-date', endedAt: '2026-10-07T15:42:00.000Z' },
      { startedAt: '2026-10-07T15:00:00.000Z', endedAt: 'not-a-date' },
      // An end before the start is no duration at all, and neither is an end equal to it.
      { startedAt: '2026-10-07T15:42:00.000Z', endedAt: '2026-10-07T15:00:00.000Z' },
      { startedAt: '2026-10-07T15:00:00.000Z', endedAt: '2026-10-07T15:00:00.000Z' },
    ]) {
      expect(meetingRecorderCallStartOnOurClock(times, RECEIVED_AT)).toBeNull()
    }
  })
})

/**
 * Pure normalization + the short-circuits that must not query at all. Matching
 * behaviour against real rows (window, stage, ambiguity, SQL/JS code parity) lives
 * in `meeting-recorder-matcher.integration.spec.ts` — a mocked query chain cannot
 * tell whether the SQL selects the right interview (CR-865-H-3).
 */

/**
 * A transaction stub that answers one lookup with `rows` and the card lock with `locked`,
 * ignoring the predicate.
 *
 * It exists only so the mutation gate — which cannot execute an
 * `*.integration.spec.ts` (see `.claude/rules/common/mutation-gate-integration-specs.md`)
 * — can reach the branch where a match IS returned. It deliberately proves
 * nothing about the WHERE clause: the window, stage, key-time and ambiguity
 * predicates are verified against real Postgres in
 * `meeting-recorder-matcher.integration.spec.ts`.
 */
function txAnswering(
  rows: Array<{ id: string; stage: string }>,
  locked: Array<{ id: string; stage: string }> = [],
) {
  const limit = vi.fn(async (_max: number) => rows)
  const lock = vi.fn(async (_strength: string, _options: unknown) => locked)
  const tx = {
    select: () => ({ from: () => ({ where: () => ({ limit, for: lock }) }) }),
  } as unknown as DrizzleTx
  return { tx, limit, lock }
}

/** A transaction that fails the test if the matcher reaches the database. */
const noQueryTx = new Proxy(
  {},
  {
    get() {
      throw new Error('the matcher must not query for this recording')
    },
  },
) as DrizzleTx

function recording(source: MeetingRecorderRecordingInput['source']): MeetingRecorderRecordingInput {
  return {
    id: 'recording-1',
    title: 'Contract interview',
    startedAt: '2026-10-07T12:00:00.000Z',
    endedAt: '2026-10-07T12:40:00.000Z',
    source,
  }
}

describe('MeetingRecorderMatcher', () => {
  it('canonicalizes only Google Meet HTTPS URLs and extracts a case-insensitive meeting code', () => {
    expect(
      canonicalizeGoogleMeetUrl('https://meet.google.com/AbC-DeFg-HiJ/?authuser=1#fragment'),
    ).toBe('https://meet.google.com/AbC-DeFg-HiJ')
    expect(googleMeetCodeFromUrl('https://meet.google.com/AbC-DeFg-HiJ/?authuser=1')).toBe(
      'abc-defg-hij',
    )
    expect(canonicalizeGoogleMeetUrl('http://meet.google.com/abc-defg-hij')).toBeNull()
    expect(canonicalizeGoogleMeetUrl('https://example.com/abc-defg-hij')).toBeNull()
    expect(canonicalizeGoogleMeetUrl('https://meet.google.com:444/abc-defg-hij')).toBeNull()
    expect(canonicalizeGoogleMeetUrl('https://user@meet.google.com/abc-defg-hij')).toBeNull()
    expect(canonicalizeGoogleMeetUrl('https://user:pass@meet.google.com/abc-defg-hij')).toBeNull()
    expect(canonicalizeGoogleMeetUrl('https://:pass@meet.google.com/abc-defg-hij')).toBeNull()
    expect(canonicalizeGoogleMeetUrl('https://meet.google.com/abc-defg-hij///')).toBe(
      'https://meet.google.com/abc-defg-hij',
    )
    expect(canonicalizeGoogleMeetUrl('https://meet.google.com/')).toBeNull()
    expect(canonicalizeGoogleMeetUrl('not a URL')).toBeNull()
    expect(googleMeetCodeFromUrl('not a URL')).toBeNull()
    expect(googleMeetCodeFromUrl('https://meet.google.com/prefix/AbC-DeFg-HiJ')).toBe(
      'abc-defg-hij',
    )
  })

  it('does not query for a non-Google-Meet recording', async () => {
    await expect(
      new MeetingRecorderMatcher().findExactMatch(
        noQueryTx,
        recording({
          kind: 'meeting',
          provider: 'zoom',
          meetingId: 'abc-defg-hij',
          meetingUrl: 'https://meet.google.com/abc-defg-hij',
        }),
        RECEIVED_AT,
      ),
    ).resolves.toBeNull()
  })

  it('does not query when the recording carries no usable Meet code', async () => {
    const matcher = new MeetingRecorderMatcher()
    await expect(
      matcher.findExactMatch(
        noQueryTx,
        recording({
          kind: 'meeting',
          provider: 'google-meet',
          meetingUrl: 'https://example.com/not-a-meet-room',
        }),
        RECEIVED_AT,
      ),
    ).resolves.toBeNull()
    await expect(
      matcher.findExactMatch(
        noQueryTx,
        recording({ kind: 'meeting', provider: 'google-meet' }),
        RECEIVED_AT,
      ),
    ).resolves.toBeNull()
  })

  describe('meetingRecorderAutoMatchEnabled', () => {
    const KEY = 'MEETING_RECORDER_AUTO_MATCH_ENABLED'
    const original = process.env[KEY]

    afterEach(() => {
      if (original === undefined) delete process.env[KEY]
      else process.env[KEY] = original
    })

    it('is off when unset — the production default while no UI writes scheduledAt', () => {
      delete process.env[KEY]
      expect(meetingRecorderAutoMatchEnabled()).toBe(false)
    })

    it('is on only for the string "true", case-insensitively', () => {
      for (const value of ['true', 'TRUE', 'True']) {
        process.env[KEY] = value
        expect(meetingRecorderAutoMatchEnabled()).toBe(true)
      }
    })

    it('is off for anything else, including values that merely look truthy', () => {
      for (const value of ['false', '1', 'yes', 'on', '', ' true']) {
        process.env[KEY] = value
        expect(meetingRecorderAutoMatchEnabled()).toBe(false)
      }
    })
  })

  // Owner decision D-1: ±30 minutes. The expected value is hand-computed
  // (30 min × 60 s × 1000 ms = 1 800 000) rather than re-derived from the same
  // expression, so this cannot agree with the code by construction.
  it('pins the auto-match window to 30 minutes expressed in milliseconds', () => {
    expect(MEETING_RECORDER_MATCH_WINDOW_MS).toBe(1_800_000)
  })

  it('pins the stages that never receive an automatic link', () => {
    expect([...MEETING_RECORDER_UNMATCHABLE_STAGES]).toEqual(['HIRED', 'REJECTED', 'ARCHIVED'])
  })

  describe('meetingRecorderMatchKeys', () => {
    it('prefers the meeting id and adds the URL code only when it differs', () => {
      expect(
        meetingRecorderMatchKeys({
          kind: 'meeting',
          provider: 'google-meet',
          meetingId: 'ABC-DEFG-HIJ',
          meetingUrl: 'https://meet.google.com/zzz-zzzz-zzz',
        }),
      ).toEqual([
        { code: 'abc-defg-hij', matchedBy: 'meeting-id' },
        { code: 'zzz-zzzz-zzz', matchedBy: 'meeting-url' },
      ])
    })

    it('de-duplicates when the id and the URL carry the same code', () => {
      expect(
        meetingRecorderMatchKeys({
          kind: 'meeting',
          provider: 'google-meet',
          meetingId: 'abc-defg-hij',
          meetingUrl: 'https://meet.google.com/ABC-DEFG-HIJ?authuser=1',
        }),
      ).toEqual([{ code: 'abc-defg-hij', matchedBy: 'meeting-id' }])
    })

    it('yields the single available code, or none at all', () => {
      expect(
        meetingRecorderMatchKeys({
          kind: 'meeting',
          provider: 'google-meet',
          meetingId: 'Only-Id',
        }),
      ).toEqual([{ code: 'only-id', matchedBy: 'meeting-id' }])
      expect(
        meetingRecorderMatchKeys({
          kind: 'meeting',
          provider: 'google-meet',
          meetingUrl: 'https://meet.google.com/only-url',
        }),
      ).toEqual([{ code: 'only-url', matchedBy: 'meeting-url' }])
      expect(meetingRecorderMatchKeys({ kind: 'meeting', provider: 'google-meet' })).toEqual([])
      expect(
        meetingRecorderMatchKeys({
          kind: 'meeting',
          provider: 'google-meet',
          meetingUrl: 'https://example.com/not-a-meet-room',
        }),
      ).toEqual([])
    })

    it('yields nothing for a non-Google-Meet provider', () => {
      expect(
        meetingRecorderMatchKeys({
          kind: 'meeting',
          provider: 'zoom',
          meetingId: 'abc-defg-hij',
          meetingUrl: 'https://meet.google.com/abc-defg-hij',
        }),
      ).toEqual([])
    })
  })

  it('does not query when the recording start time is not a date', async () => {
    await expect(
      new MeetingRecorderMatcher().findExactMatch(
        noQueryTx,
        {
          ...recording({ kind: 'meeting', provider: 'google-meet', meetingId: 'abc-defg-hij' }),
          startedAt: 'not-a-date',
        },
        RECEIVED_AT,
      ),
    ).resolves.toBeNull()
  })

  it('does not query for a recording without an end time', async () => {
    const { endedAt: _endedAt, ...withoutEnd } = recording({
      kind: 'meeting',
      provider: 'google-meet',
      meetingId: 'abc-defg-hij',
    })
    await expect(
      new MeetingRecorderMatcher().findExactMatch(noQueryTx, withoutEnd, RECEIVED_AT),
    ).resolves.toBeNull()
  })

  it('returns the single candidate as the card lock read it, carrying its stage', async () => {
    const { tx, limit, lock } = txAnswering(
      [{ id: 'interview-1', stage: 'HR_SCREEN' }],
      [{ id: 'interview-1', stage: 'TECH_INTERVIEW' }],
    )
    await expect(
      new MeetingRecorderMatcher().findExactMatch(
        tx,
        recording({ kind: 'meeting', provider: 'google-meet', meetingId: 'abc-defg-hij' }),
        RECEIVED_AT,
      ),
    ).resolves.toEqual({
      interviewId: 'interview-1',
      stageAtLink: 'TECH_INTERVIEW',
      matchedBy: 'meeting-id',
    })
    expect(limit).toHaveBeenCalledExactlyOnceWith(2)
    expect(lock).toHaveBeenCalledExactlyOnceWith('key share', { skipLocked: true })
  })

  // CR-H-3 (PR #1698): the card is being deleted, or stopped matching after the lookup.
  it('links nothing when the card lock answers no row, and does not try the next key', async () => {
    const { tx, limit, lock } = txAnswering([{ id: 'interview-1', stage: 'TECH_INTERVIEW' }])
    await expect(
      new MeetingRecorderMatcher().findExactMatch(
        tx,
        recording({
          kind: 'meeting',
          provider: 'google-meet',
          meetingId: 'abc-defg-hij',
          meetingUrl: 'https://meet.google.com/zzz-zzzz-zzz',
        }),
        RECEIVED_AT,
      ),
    ).resolves.toBeNull()
    expect(limit).toHaveBeenCalledOnce()
    expect(lock).toHaveBeenCalledOnce()
  })

  it('refuses an ambiguous answer of two candidates without locking either', async () => {
    const { tx, lock } = txAnswering([
      { id: 'interview-1', stage: 'TECH_INTERVIEW' },
      { id: 'interview-2', stage: 'TECH_INTERVIEW' },
    ])
    await expect(
      new MeetingRecorderMatcher().findExactMatch(
        tx,
        recording({ kind: 'meeting', provider: 'google-meet', meetingId: 'abc-defg-hij' }),
        RECEIVED_AT,
      ),
    ).resolves.toBeNull()
    expect(lock).not.toHaveBeenCalled()
  })
})
