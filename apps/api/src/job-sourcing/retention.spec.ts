import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLOSED_TICK_CYCLE_PURGE_SQL,
  TICK_CYCLE_RETENTION_DAYS,
  FINISHED_WORK_PURGE_BATCH,
  FINISHED_WORK_PURGE_SQL,
  UNCLAIMED_AVAILABILITY_PURGE_BATCH,
  UNCLAIMED_AVAILABILITY_PURGE_SQL,
  UNCLAIMED_AVAILABILITY_RETENTION_DAYS,
  purgeClosedTickCycles,
  purgeFinishedWork,
  purgeUnclaimedAvailabilityWork,
  NEW_STORE_CLEANUP_DISABLED,
  NEW_STORE_CLEANUP_ENABLED,
  type ObservationContext,
  UNPROVEN_VACANCY_RETENTION_DAYS,
  VACANCY_RETENTION_DAYS,
  isPastRetention,
  shouldKeepPosting,
  vacancyRetentionEnabled,
} from './retention'

const cutoff = new Date('2026-07-06T00:00:00Z')
const old = new Date('2026-06-01T00:00:00Z')
const fresh = new Date('2026-09-01T00:00:00Z')

describe('shouldKeepPosting', () => {
  it('drops an old NEW posting nobody decided on', () =>
    expect(
      shouldKeepPosting({ collectedAt: old, queueStatus: 'NEW', decidedBySenior: false }, cutoff),
    ).toBe(false))
  it('keeps anything newer than the cutoff', () =>
    expect(
      shouldKeepPosting({ collectedAt: fresh, queueStatus: 'NEW', decidedBySenior: false }, cutoff),
    ).toBe(true))
  it('keeps a posting collected exactly at the cutoff', () =>
    expect(
      shouldKeepPosting(
        { collectedAt: cutoff, queueStatus: 'NEW', decidedBySenior: false },
        cutoff,
      ),
    ).toBe(true))
  it('keeps old IN_PROGRESS and DISMISSED — a dismissed ad must not come back as new', () => {
    expect(
      shouldKeepPosting(
        { collectedAt: old, queueStatus: 'IN_PROGRESS', decidedBySenior: false },
        cutoff,
      ),
    ).toBe(true)
    expect(
      shouldKeepPosting(
        { collectedAt: old, queueStatus: 'DISMISSED', decidedBySenior: false },
        cutoff,
      ),
    ).toBe(true)
  })
  it('keeps old postings a senior already answered (existing AC4 rule)', () =>
    expect(
      shouldKeepPosting({ collectedAt: old, queueStatus: 'NEW', decidedBySenior: true }, cutoff),
    ).toBe(true))
})

/**
 * r5 §1.4 — the new-store context. A legacy posting carries no `observation` at
 * all, which is why the five cases above still pass unchanged: with the field
 * absent the function reduces EXACTLY to the three-clause SQL predicate in
 * `purgeStalePostings`. The cases below cover the branches that exist only once a
 * record is bridged into the new store (observation / bridge / policy).
 *
 * Each case names the operand it kills, because a clean mutation score proves each
 * mutated CONSTRUCT is pinned, not each predicate OPERAND — the lesson this epic
 * already paid for. Hand-deleting the named conjunct must turn the named case red.
 */
describe('shouldKeepPosting — new-store context (r5 §1.4)', () => {
  const observed = (over: Partial<ObservationContext> = {}): ObservationContext => ({
    lastObservedAt: null,
    hasLoggedActions: false,
    unverifiedBackfillInput: false,
    ...over,
  })
  const legacyDroppable = { collectedAt: old, queueStatus: 'NEW' as const, decidedBySenior: false }
  const cleanupOn = { newStoreCleanupEnabled: true }

  it('new-store cleanup is ENABLED by default (owner froze the durations 2026-11-25)', () => {
    expect(NEW_STORE_CLEANUP_ENABLED.newStoreCleanupEnabled).toBe(true)
    expect(NEW_STORE_CLEANUP_DISABLED.newStoreCleanupEnabled).toBe(false)
  })

  it('keeps a stale record that is still actively observed — insertion age alone never deletes', () =>
    // Kills: `obs.lastObservedAt >= cutoff`.
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed({ lastObservedAt: fresh }) },
        cutoff,
        cleanupOn,
      ),
    ).toBe(true))

  it('drops a record whose last observation is itself older than the cutoff', () =>
    // Kills: inverting that same comparison — `<` or `<=` would keep this row.
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed({ lastObservedAt: old }) },
        cutoff,
        cleanupOn,
      ),
    ).toBe(false))

  it('a null lastObservedAt is NOT a date — a never-observed record is not kept by that clause', () => {
    // Kills: collapsing the null guard to `true` (ConditionalExpression). Deleting an
    // operand is one mutation; collapsing a guard is another, and the hand-deletion
    // pass of round 1 could not see the second — this case is the gap closed.
    // `null` coerces to 0 in a date comparison, so without the guard a record that has
    // never been observed compares as though it had been observed at the epoch. The
    // only thing keeping this row is the disabled-cleanup clause further down, so with
    // cleanup ON it must be droppable.
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed({ lastObservedAt: null }) },
        cutoff,
        cleanupOn,
      ),
    ).toBe(false)
    // And the same row with a real, fresh observation IS kept — so the assertion above
    // is about the null, not about the clause being unreachable.
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed({ lastObservedAt: fresh }) },
        cutoff,
        cleanupOn,
      ),
    ).toBe(true)
  })

  it('keeps a record observed EXACTLY at the cutoff (the boundary is inclusive)', () =>
    // Kills: `>=` narrowed to `>` (EqualityOperator) — ONE case closing both CR-H-1's
    // third mutant and SPEC-M-2, which are the same finding reached from two axes.
    // The same boundary the SQL side is proven on from the outside at 729 days versus
    // two years and a day — and the clause likeliest to drift from the SQL later, so
    // it is pinned on the pure twin too.
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed({ lastObservedAt: cutoff }) },
        cutoff,
        cleanupOn,
      ),
    ).toBe(true))

  it('keeps a record whose bridged opportunity carries logged actions (FK RESTRICT, 23503)', () =>
    // Kills: `obs.hasLoggedActions`. A DELETE here is refused by the database by
    // design; the legal deletion of such a row is a tombstone UPDATE.
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed({ hasLoggedActions: true }) },
        cutoff,
        cleanupOn,
      ),
    ).toBe(true))

  it('keeps an unverified backfill input', () =>
    // Kills: `obs.unverifiedBackfillInput`.
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed({ unverifiedBackfillInput: true }) },
        cutoff,
        cleanupOn,
      ),
    ).toBe(true))

  it('keeps every new-store record while cleanup is disabled, even a stale unobserved one', () =>
    // Kills: the `!policy.newStoreCleanupEnabled` operand. This is the AC5 proof
    // that the seam is OFF: the same row becomes droppable only once the owner
    // freezes the durations and the flag is turned on (the case below).
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, observation: observed() },
        cutoff,
        NEW_STORE_CLEANUP_DISABLED,
      ),
    ).toBe(true))

  it('drops that same stale unobserved record once cleanup is enabled', () =>
    expect(
      shouldKeepPosting({ ...legacyDroppable, observation: observed() }, cutoff, cleanupOn),
    ).toBe(false))

  it('the legacy clauses still win over the new-store context', () => {
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, decidedBySenior: true, observation: observed() },
        cutoff,
        cleanupOn,
      ),
    ).toBe(true)
    expect(
      shouldKeepPosting(
        { ...legacyDroppable, queueStatus: 'DISMISSED', observation: observed() },
        cutoff,
        cleanupOn,
      ),
    ).toBe(true)
  })

  it('the default policy argument is the enabled one (owner 2026-11-25)', () =>
    expect(shouldKeepPosting({ ...legacyDroppable, observation: observed() }, cutoff)).toBe(false))
})

describe('isPastRetention — the 60-day limit by publication date (owner 2026-11-25)', () => {
  const now = new Date('2026-11-25T12:00:00.000Z')

  it('the limit is 60 days', () => expect(VACANCY_RETENTION_DAYS).toBe(60))

  it('a source without closure proof has 30 days (owner 2026-12-27)', () => {
    expect(UNPROVEN_VACANCY_RETENTION_DAYS).toBe(30)
    const past = (iso: string) =>
      isPastRetention(new Date(iso), now, UNPROVEN_VACANCY_RETENTION_DAYS)
    expect(past('2026-10-26T12:00:00.000Z')).toBe(false)
    expect(past('2026-10-26T11:59:59.999Z')).toBe(true)
  })

  it('a posting published 61 days ago is past it', () =>
    expect(isPastRetention(new Date('2026-09-25T12:00:00.000Z'), now)).toBe(true))

  it('a posting published 59 days ago is not', () =>
    expect(isPastRetention(new Date('2026-09-27T12:00:00.000Z'), now)).toBe(false))

  it('exactly 60 days ago is still inside the limit (strictly older is past it)', () =>
    expect(isPastRetention(new Date('2026-09-26T12:00:00.000Z'), now)).toBe(false))

  it('one millisecond past 60 days is past it', () =>
    expect(isPastRetention(new Date('2026-09-26T11:59:59.999Z'), now)).toBe(true))

  it('no publication date is never past it (first_seen_at is the store fallback)', () => {
    expect(isPastRetention(null, now)).toBe(false)
    expect(isPastRetention(undefined, now)).toBe(false)
  })
})

describe('vacancyRetentionEnabled — the SR-M-3 kill switch, read at call time', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('is on when unset', () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', undefined)
    expect(vacancyRetentionEnabled()).toBe(true)
  })

  it('is off only for "false", in any case', () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'false')
    expect(vacancyRetentionEnabled()).toBe(false)
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'FaLsE')
    expect(vacancyRetentionEnabled()).toBe(false)
  })

  it('is on for "true", in any case', () => {
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'true')
    expect(vacancyRetentionEnabled()).toBe(true)
    vi.stubEnv('VACANCY_RETENTION_ENABLED', 'TrUe')
    expect(vacancyRetentionEnabled()).toBe(true)
  })

  it('SR-M-6: any other value throws, the same refusal as boot (never read as on)', () => {
    for (const v of ['0', 'off', 'no', 'flase', '']) {
      vi.stubEnv('VACANCY_RETENTION_ENABLED', v)
      expect(() => vacancyRetentionEnabled(), v).toThrow()
    }
  })
})

/** The raw text of a `sql.raw(...)` query handed to `execute`. */
const rawText = (q: unknown): string =>
  (q as { queryChunks: { value: string[] }[] }).queryChunks.map((c) => c.value.join('')).join('')
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

describe('housekeeping retention (owner 2026-12-15)', () => {
  it('pins the horizons: tick cycles 30 days, unclaimed availability work 14 days', () => {
    expect(TICK_CYCLE_RETENTION_DAYS).toBe(30)
    expect(UNCLAIMED_AVAILABILITY_RETENTION_DAYS).toBe(14)
    expect(CLOSED_TICK_CYCLE_PURGE_SQL).toContain(
      "coalesce(c.closed_at, c.started_at) < now() - interval '30 days'",
    )
    expect(UNCLAIMED_AVAILABILITY_PURGE_SQL).toContain("created_at < now() - interval '14 days'")
  })

  it('tick purge: only SCHEDULED `tick:` cycles, closed or left open, and none still referenced (FK-safe)', () => {
    const q = oneLine(CLOSED_TICK_CYCLE_PURGE_SQL)
    for (const part of [
      "c.trigger = 'SCHEDULED'",
      "starts_with(c.trigger_key, 'tick:')",
      'NOT EXISTS (SELECT 1 FROM job_collection_runs r WHERE r.cycle_id = c.id)',
      'NOT EXISTS (SELECT 1 FROM job_account_meter_reservations m WHERE m.cycle_id = c.id)',
      'NOT EXISTS (SELECT 1 FROM job_dirty_work d WHERE d.cycle_id = c.id)',
    ])
      expect(q).toContain(part)
    // a crash can leave a cycle OPEN for ever: its age decides, not its status
    expect(q).not.toContain('c.status')
  })

  it('availability purge: PENDING, unclaimed, AVAILABILITY:* rows of record/opportunity kinds only', () => {
    const q = oneLine(UNCLAIMED_AVAILABILITY_PURGE_SQL)
    for (const part of [
      "status = 'PENDING'",
      'claim_owner IS NULL',
      "starts_with(reason, 'AVAILABILITY:')",
      "entity_kind IN ('SOURCE_RECORD', 'OPPORTUNITY')",
    ])
      expect(q).toContain(part)
    for (const kind of ['SENIOR', 'EXCLUSION', 'PROJECT_CLIENT']) expect(q).not.toContain(kind)
  })

  it('purgeClosedTickCycles executes its statement and returns the row count', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ id: 'a' }, { id: 'b' }] })
    await expect(purgeClosedTickCycles({ execute })).resolves.toBe(2)
    expect(rawText(execute.mock.calls[0]?.[0])).toBe(CLOSED_TICK_CYCLE_PURGE_SQL)
  })

  it('purgeUnclaimedAvailabilityWork: flag off deletes, flag on touches nothing', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [{ id: 'a' }] })
    await expect(purgeUnclaimedAvailabilityWork({ execute }, true)).resolves.toBe(0)
    expect(execute).not.toHaveBeenCalled()
    await expect(purgeUnclaimedAvailabilityWork({ execute }, false)).resolves.toBe(1)
    expect(rawText(execute.mock.calls[0]?.[0])).toBe(UNCLAIMED_AVAILABILITY_PURGE_SQL)
  })

  it('purgeUnclaimedAvailabilityWork: a full batch asks for the next, a short one ends it (573)', async () => {
    const full = { rows: Array.from({ length: UNCLAIMED_AVAILABILITY_PURGE_BATCH }, () => ({})) }
    const execute = vi
      .fn()
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce({ rows: [{}, {}] })
    await expect(purgeUnclaimedAvailabilityWork({ execute }, false)).resolves.toBe(1002)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(UNCLAIMED_AVAILABILITY_PURGE_SQL).toContain('LIMIT 1000')
  })

  it('purgeFinishedWork: batches of 1000 until a short one, 30 days (470)', async () => {
    const full = { rows: Array.from({ length: FINISHED_WORK_PURGE_BATCH }, () => ({})) }
    const execute = vi
      .fn()
      .mockResolvedValueOnce(full)
      .mockResolvedValueOnce({ rows: [{}, {}] })
    await expect(purgeFinishedWork({ execute })).resolves.toBe(1002)
    expect(execute.mock.calls.map((c) => rawText(c[0]))).toEqual([
      FINISHED_WORK_PURGE_SQL,
      FINISHED_WORK_PURGE_SQL,
    ])
    expect(FINISHED_WORK_PURGE_SQL).toContain('LIMIT 1000')
    expect(FINISHED_WORK_PURGE_SQL).toContain("completed_at < now() - interval '30 days'")
  })

  it('a purge stops after 50 full batches; the next night goes on (470)', async () => {
    const full = { rows: Array.from({ length: FINISHED_WORK_PURGE_BATCH }, () => ({})) }
    // The rows run out only after batch 60, so a purge without the cap returns 60 000.
    let batches = 0
    const execute = vi.fn(async () => ((batches += 1) <= 60 ? full : { rows: [] }))
    await expect(purgeFinishedWork({ execute })).resolves.toBe(50_000)
    expect(execute).toHaveBeenCalledTimes(50)
  })
})
