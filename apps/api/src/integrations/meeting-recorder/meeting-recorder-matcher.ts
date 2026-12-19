import { Injectable } from '@nestjs/common'
import { and, eq, gte, lt, lte, notInArray } from 'drizzle-orm'
import type { MeetingRecorderRecordingInput } from '@crm/shared'

import type { DrizzleTx } from '../../database/types'
import { interviews, type Interview } from '../../database/schema'

export type MeetingRecorderAutomaticMatch = {
  interviewId: string
  stageAtLink: Interview['stage']
  matchedBy: 'meeting-id' | 'meeting-url'
}

export function canonicalizeGoogleMeetUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (
      url.protocol !== 'https:' ||
      url.hostname.toLowerCase() !== 'meet.google.com' ||
      url.port !== '' ||
      url.username !== '' ||
      url.password !== ''
    ) {
      return null
    }

    const pathname = url.pathname.replace(/\/+$/, '')
    if (pathname.length === 0) return null
    return `https://meet.google.com${pathname}`
  } catch {
    return null
  }
}

export function googleMeetCodeFromUrl(value: string): string | null {
  const canonical = canonicalizeGoogleMeetUrl(value)
  if (!canonical) return null
  const url = new URL(canonical)
  const code = url.pathname.split('/').at(-1)
  return code ? code.toLowerCase() : null
}

/**
 * Owner decision D-1 (2026-10-22): a recording auto-matches an interview only when
 * it started within this distance of the interview's `scheduledAt`.
 */
export const MEETING_RECORDER_MATCH_WINDOW_MS = 30 * 60 * 1000

/** Stages that never receive an automatic link: terminal (HIRED, REJECTED) or archived. */
export const MEETING_RECORDER_UNMATCHABLE_STAGES = [
  'HIRED',
  'REJECTED',
  'ARCHIVED',
] as const satisfies readonly Interview['stage'][]

/**
 * Is automatic linking of a recording to an interview switched on?
 *
 * **Default false.** Declared, documented and boot-validated as
 * `MEETING_RECORDER_AUTO_MATCH_ENABLED` in `config/env.ts` — read here from the
 * environment directly so that gating costs `MeetingRecorderService` no new
 * constructor dependency (its collaborators are assembled by hand in several
 * specs). Parsing matches env.ts: the string "true", case-insensitive, and
 * nothing else.
 *
 * Why it exists and what turning it on requires: see the env.ts entry
 * (retro review of PR #865 — SR-M-1 / SPEC-M-1).
 */
export function meetingRecorderAutoMatchEnabled(): boolean {
  return process.env['MEETING_RECORDER_AUTO_MATCH_ENABLED']?.toLowerCase() === 'true'
}

/** The only columns the matcher needs from a candidate interview. */
// Stryker disable next-line ObjectLiteral: emptying the projection is only observable through a real query — the unit stub in the sibling spec answers the lookup without reading it, and the gate cannot run the integration spec that does (.claude/rules/common/mutation-gate-integration-specs.md)
const MATCH_CANDIDATE_COLUMNS = { id: interviews.id, stage: interviews.stage }

/**
 * The Meet codes to look an interview up by, most trusted first, de-duplicated.
 *
 * Pure and exported so the ordering and the de-duplication are unit-testable:
 * inside `findExactMatch` they would only be observable as a redundant SQL
 * round-trip, which no assertion short of counting queries could see.
 */
export function meetingRecorderMatchKeys(
  source: MeetingRecorderRecordingInput['source'],
): Array<{ code: string; matchedBy: MeetingRecorderAutomaticMatch['matchedBy'] }> {
  if (source.provider !== 'google-meet') return []

  const idCode = source.meetingId ? source.meetingId.toLowerCase() : null
  const urlCode = source.meetingUrl ? googleMeetCodeFromUrl(source.meetingUrl) : null

  const keys: Array<{ code: string; matchedBy: MeetingRecorderAutomaticMatch['matchedBy'] }> = []
  if (idCode) keys.push({ code: idCode, matchedBy: 'meeting-id' })
  if (urlCode && urlCode !== idCode) keys.push({ code: urlCode, matchedBy: 'meeting-url' })
  return keys
}

/**
 * Our best estimate of when the call started, on OUR clock (backlog 291). Not an upper bound: the
 * residuals below name the cases where it is too late.
 *
 * The "match key changed before the call started" guard orders a key write against the call.
 * The key write (`interviews.matchKeyChangedAt`) is on the database clock, and so is
 * `receivedAt`, the receipt row's `now()` for the webhook event that first delivered this
 * recording (auto-match runs only then). Two estimates of the call start are available and each
 * can only be too late in a way the other is not (SR-M-1, PR #1698), so the EARLIER one counts:
 *
 *  - `receivedAt` minus the provider-side duration `endedAt - startedAt`. A difference of two
 *    readings of one clock carries no offset, but a late delivery moves it later.
 *  - the provider's own `startedAt`. The delivery does not move it, but a provider clock that
 *    runs ahead of ours does.
 *
 * Null when the event carries no usable duration (no end, or an end that is not after the
 * start): the caller then links nothing and the recording goes to the ADMIN's unmatched queue.
 *
 * Residuals (accepted):
 *
 *  - a late delivery AND a provider clock that runs ahead, both at once, leave the estimate too
 *    late by the smaller of the two;
 *  - a recorder that was started late in the call: both estimates are the start of the RECORDING,
 *    so a key written between the two starts passes the guard (SR-L-3);
 *  - a provider clock that ran ahead and was corrected during the recording: `startedAt` is too
 *    late and the duration too short by that correction, so both estimates are too late (SR-L-3);
 *  - a provider clock that runs behind can refuse a legitimate key, which only costs an ADMIN a
 *    manual link;
 *  - `now()` is the transaction start, so a key write that waited on a lock is stamped early.
 */
export function meetingRecorderCallStartOnOurClock(
  recording: Pick<MeetingRecorderRecordingInput, 'startedAt' | 'endedAt'>,
  receivedAt: Date,
): Date | null {
  const start = Date.parse(recording.startedAt)
  const end = new Date(recording.endedAt ?? Number.NaN).getTime()
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null
  return new Date(Math.min(start, receivedAt.getTime() - (end - start)))
}

@Injectable()
export class MeetingRecorderMatcher {
  /**
   * The single interview a new recording belongs to, or null.
   *
   * SR-865-H-1: `callUrl` is user-writable (SENIOR/HR), so a code match alone would
   * let anyone pull a foreign transcript into their readable scope. A match also
   * needs the recording to start within ±30 min of the interview's `scheduledAt`
   * (NULL never matches), the interview to be neither terminal nor archived, and its
   * match key (`callUrl` / `scheduledAt`) to have been set BEFORE the recording
   * started — both are user-editable, so a key planted after that cannot
   * capture it. That ordering uses the earlier of two estimates of the start (backlog 291,
   * see `meetingRecorderCallStartOnOurClock`), and a recording without a usable duration is
   * left to the ADMIN's unmatched queue; the ±30 min window uses the provider's `startedAt`
   * alone, which only has to be roughly right. Two candidates are no match.
   *
   * Residual, accepted by owner decision D-1 (no ADMIN confirmation): a user who
   * knows a future meeting's code and time can plant both before it starts.
   *
   * CR-865-H-1: one indexed lookup on `interviews.call_meet_code` per key with
   * `LIMIT 2` — never load-all-then-filter.
   */
  async findExactMatch(
    tx: DrizzleTx,
    recording: MeetingRecorderRecordingInput,
    receivedAt: Date,
  ): Promise<MeetingRecorderAutomaticMatch | null> {
    // No explicit "no keys" guard: an empty key list makes the loop below a no-op
    // and falls through to `null` without touching the database.
    const keys = meetingRecorderMatchKeys(recording.source)
    const callStartedOnOurClock = meetingRecorderCallStartOnOurClock(recording, receivedAt)
    if (!callStartedOnOurClock) return null
    const startedAt = new Date(recording.startedAt).getTime()

    for (const { code, matchedBy } of keys) {
      // The five predicates below are compiled into one SQL statement, so only a
      // real Postgres can tell a mutated one from the original — the unit stub in
      // meeting-recorder-matcher.spec.ts answers the lookup without reading the
      // WHERE clause at all, and the mutation gate cannot execute an integration
      // spec (.claude/rules/common/mutation-gate-integration-specs.md). Each is
      // killed behaviourally in meeting-recorder-matcher.integration.spec.ts:
      // the ±30 min window at both edges and one second beyond, the terminal and
      // archived stages, and the match-key-before-start rule.
      const matches = and(
        eq(interviews.callMeetCode, code),
        // Stryker disable next-line ArithmeticOperator: window direction is SQL-only — asserted at both window edges in the integration spec
        gte(interviews.scheduledAt, new Date(startedAt - MEETING_RECORDER_MATCH_WINDOW_MS)),
        // Stryker disable next-line ArithmeticOperator: window direction is SQL-only — asserted at both window edges in the integration spec
        lte(interviews.scheduledAt, new Date(startedAt + MEETING_RECORDER_MATCH_WINDOW_MS)),
        // Stryker disable next-line ArrayDeclaration: an empty exclusion list is SQL-only — the integration spec proves HIRED/REJECTED/ARCHIVED never match
        notInArray(interviews.stage, [...MEETING_RECORDER_UNMATCHABLE_STAGES]),
        lt(interviews.matchKeyChangedAt, callStartedOnOurClock),
      )
      const candidates = await tx
        .select(MATCH_CANDIDATE_COLUMNS)
        .from(interviews)
        .where(matches)
        .limit(2)
      if (candidates.length === 1) {
        // Hold the card until the ingest commits, so its delete sees this link (CR-H-3, PR #1698).
        // `FOR KEY SHARE` meets only that delete's `FOR UPDATE`, never a board move. SKIP LOCKED
        // because the webhook already holds the connection the delete waits for. Never on the
        // lookup above: a skipped candidate would turn "ambiguous" into a false match. A card that
        // is being deleted, or stopped matching since, is no match: the next key is not tried.
        const [match] = await tx
          .select(MATCH_CANDIDATE_COLUMNS)
          .from(interviews)
          .where(and(eq(interviews.id, candidates[0]!.id), matches))
          .for('key share', { skipLocked: true })
        return match ? { interviewId: match.id, stageAtLink: match.stage, matchedBy } : null
      }
    }

    return null
  }
}
