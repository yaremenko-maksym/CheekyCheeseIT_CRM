import { and, eq, inArray, lt, notExists, sql } from 'drizzle-orm'
import { VACANCY_RETENTION_ENABLED_SCHEMA } from '../config/env'
import type { DatabaseService } from '../database/database.service'
import { jobPostings, jobSuggestions } from '../database/schema'
import type { SqlExecutor } from './scheduling/host-state'

/**
 * New-store context carried by a posting once it is bridged into the r5 job-queue
 * store. Absent on a legacy posting, which is the whole reason `shouldKeepPosting`
 * still reduces to the three-clause SQL predicate for every row that exists today.
 */
export interface ObservationContext {
  /**
   * When a collection run last observed this record AT THE SOURCE — not when the
   * row was inserted. r5 §1.4: "never delete an actively observed record for
   * insertion age alone", so this is compared against the same cutoff rather than
   * against a second duration of its own.
   */
  lastObservedAt: Date | null
  /**
   * The bridged opportunity carries rows in `job_queue_actions`. Every parent FK out
   * of the action log is RESTRICT, so once a posting is bridged, a DELETE of its
   * opportunity is refused with `23503` BY DESIGN (r5 §1.4, carried from Task 1.2) —
   * the legal deletion of such a record is a tombstone: an UPDATE clearing text and
   * keeping the row.
   *
   * NOT A LIVE DEFENCE TODAY, and the wording used to imply otherwise: the legacy
   * `job_postings` store and the new `job_queue_*` store are FK-DISJOINT, so no
   * statement `purgeStalePostings` can issue is capable of reaching a `23503` at
   * all. This flag is INTENT for the SQL mirror that the bridging task must write —
   * it records which rows that future statement may not touch, so the rule exists
   * before the first statement that could break it.
   */
  hasLoggedActions: boolean
  /** An input to a backfill that has not been verified yet — protected until it is. */
  unverifiedBackfillInput: boolean
}

/**
 * Owner decision 2026-11-25: a vacancy lives at most this many days from its publication date
 * (`published_at`, else `first_seen_at`), in both stores. The new store's purge is
 * `store/opportunity-purge.ts`; the legacy store's is `POSTING_RETENTION_DAYS`; collection does not
 * create a posting already older than this (`isPastRetention`).
 */
export const VACANCY_RETENTION_DAYS = 60

/**
 * Owner decision 2026-12-27 (backlog 470): the limit of a vacancy only sources without closure
 * proof still list. Such a source shows us its newest postings only, so nothing else ever notices
 * that a posting there was taken down. Which sources: `store/opportunity-purge.ts`.
 */
export const UNPROVEN_VACANCY_RETENTION_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

/** A publication date older than `days` before `now`; no date is never past it. */
export function isPastRetention(
  publishedAt: Date | null | undefined,
  now: Date,
  days: number = VACANCY_RETENTION_DAYS,
): boolean {
  if (publishedAt == null) return false
  return publishedAt.getTime() < now.getTime() - days * DAY_MS
}

/**
 * The vacancy-retention kill switch (SR-M-3). **Default on.** Declared, documented and
 * boot-validated as `VACANCY_RETENTION_ENABLED` in `config/env.ts`, read here from the environment
 * directly (the `meetingRecorderAutoMatchEnabled` pattern) because its readers are store functions
 * with no injector: the record closers, the availability re-derive, the legacy purge and the
 * sweep cron. It parses with the boot schema itself (`VACANCY_RETENTION_ENABLED_SCHEMA`, SR-M-6):
 * "true"/"false" in any case, unset is on, anything else throws (boot already refused it).
 * Off, nothing is removed by this feature: closers write CLOSED/EXPIRED as before it, the sweep
 * does not run, and the legacy purge keeps its previous `LEGACY_POSTING_RETENTION_DAYS`.
 */
export function vacancyRetentionEnabled(): boolean {
  return VACANCY_RETENTION_ENABLED_SCHEMA.parse(process.env['VACANCY_RETENTION_ENABLED'])
}

/**
 * NOT A RUNTIME SWITCH. A policy value fed only to `shouldKeepPosting`, the pure twin of the legacy
 * purge's SQL, whose callers are all in its own spec; nothing in production reads it. The runtime
 * switch for retention is `vacancyRetentionEnabled` (`VACANCY_RETENTION_ENABLED`). The value
 * tracks the owner's decision (2026-11-25: cleanup on, `VACANCY_RETENTION_DAYS`).
 *
 * This carries no duration on purpose. The two-year period for `job_queue_actions` is a literal
 * inside the trigger body and the purge function, pinned by checksum in the catalog check, and a
 * third copy in TypeScript would defeat that pinning.
 */
export interface RetentionPolicy {
  newStoreCleanupEnabled: boolean
}

/** The policy value: ON (owner 2026-11-25); the unit spec pins it. Not a switch (see above). */
export const NEW_STORE_CLEANUP_ENABLED: RetentionPolicy = { newStoreCleanupEnabled: true }

/** The switch OFF, for a caller (and the spec) that must keep every new-store record. */
export const NEW_STORE_CLEANUP_DISABLED: RetentionPolicy = { newStoreCleanupEnabled: false }

/*
 * THE TWO RETENTION RULES for `job_dirty_work`.
 *
 * `FINISHED_WORK_PURGE_SQL` (backlog 470): finished rows (DONE / DEFERRED / FAILED) of a source
 * record or vacancy that no longer exists, `FINISHED_WORK_RETENTION_DAYS` after they finished. A
 * closed posting is deleted with its vacancy, so its rows can never be claimed or read again. Rows
 * of a LIVE entity stay: `DETAIL_FETCH`, the identity re-key and the reconciler read them as "already
 * done". A vacancy lives `VACANCY_RETENTION_DAYS` at most, so this bounds the table.
 *
 * `UNCLAIMED_AVAILABILITY_PURGE_SQL` (backlog 347 item 2, owner decision 2026-12-15) removes PENDING, never-claimed rows whose reason
 * starts with `AVAILABILITY:` once they are older than `UNCLAIMED_AVAILABILITY_RETENTION_DAYS`, and
 * the caller runs it ONLY while `JOB_AVAILABILITY_RECONCILE_ENABLED` is off (nobody consumes that
 * partition then, so the pile only grows). `ownership/dirty-work.retention-guard.spec.ts` pins
 * both exact statements and still fails the build on every other deletion from the table.
 *
 * Why every other deletion stays forbidden (r5 Task 4.6 S5, CR-M-3 / SR-L-3): the version of a
 * SENIOR / EXCLUSION / PROJECT_CLIENT entity is DERIVED as the highest `target_version` among its
 * own rows (DERIVED VERSION in `ownership/dirty-work.store.ts`). A cleanup that removed an entity's
 * newest row would reset that counter, so an older row could look current or a new one be
 * swallowed by `ON CONFLICT`. Both rules therefore name the kinds SOURCE_RECORD and OPPORTUNITY
 * explicitly (one with `IN`, one with a branch for each), so they can never reach those three
 * kinds. A later rule MUST keep the newest row per (entity_kind, entity_id) of
 * those three kinds, may delete only terminal rows (DONE / DEFERRED / FAILED), and updates the guard
 * spec with it. Fan-out OPPORTUNITY rows (`fanout:<root>`) are the bulk of the growth and are safe
 * to purge once terminal.
 */

/** Backlog 347 item 2 (owner 2026-12-15): unclaimed availability work older than this is dropped. */
export const UNCLAIMED_AVAILABILITY_RETENTION_DAYS = 14

/** Rows one purge statement removes at most, so none holds its locks for long (backlog 573). */
export const UNCLAIMED_AVAILABILITY_PURGE_BATCH = 1000

/**
 * The retention-guard spec compares this statement with its own literal copy. Static SQL: the horizon is the database clock, like every other
 * retention statement here. Run only while the availability flag is off (`purgeUnclaimedAvailabilityWork`).
 */
export const UNCLAIMED_AVAILABILITY_PURGE_SQL = `DELETE FROM job_dirty_work
 WHERE id IN (
   SELECT id FROM job_dirty_work
    WHERE status = 'PENDING'
      AND claim_owner IS NULL
      AND starts_with(reason, 'AVAILABILITY:')
      AND entity_kind IN ('SOURCE_RECORD', 'OPPORTUNITY')
      AND created_at < now() - interval '${UNCLAIMED_AVAILABILITY_RETENTION_DAYS} days'
    LIMIT ${UNCLAIMED_AVAILABILITY_PURGE_BATCH}
      FOR UPDATE SKIP LOCKED)
RETURNING id`

/** Backlog 470: finished work of a deleted record or vacancy is dropped this long after it finished. */
export const FINISHED_WORK_RETENTION_DAYS = 30

/** Rows one purge statement removes at most: the first run meets the backlog of a whole deployment. */
export const FINISHED_WORK_PURGE_BATCH = 1000

/** The second allowed deletion from `job_dirty_work`; pinned by the retention-guard spec too. */
export const FINISHED_WORK_PURGE_SQL = `DELETE FROM job_dirty_work
 WHERE id IN (
   SELECT w.id FROM job_dirty_work w
    WHERE w.status IN ('DONE', 'DEFERRED', 'FAILED')
      AND w.completed_at < now() - interval '${FINISHED_WORK_RETENTION_DAYS} days'
      AND ((w.entity_kind = 'SOURCE_RECORD'
            AND NOT EXISTS (SELECT 1 FROM job_source_records r WHERE r.id = w.entity_id))
        OR (w.entity_kind = 'OPPORTUNITY'
            AND NOT EXISTS (SELECT 1 FROM job_opportunities o WHERE o.id = w.entity_id)))
    LIMIT ${FINISHED_WORK_PURGE_BATCH}
      FOR UPDATE OF w SKIP LOCKED)
RETURNING id`

/** Backlog 343(ii) (owner 2026-12-15): tick cycles older than this are dropped. */
export const TICK_CYCLE_RETENTION_DAYS = 30

/**
 * TICK cycles past `TICK_CYCLE_RETENTION_DAYS` (backlog 343(ii)): since they closed or, for one a
 * crash left OPEN (nothing closes it later), since they started. A tick cycle is the
 * SCHEDULED occurrence keyed `tick:<Kyiv slot>` (`tickTriggerKey`); its key lives in the same row,
 * so the row is all there is to remove. Sweep, detail and HTML cycles never match the prefix. A
 * cycle any run, meter reservation or dirty-work row still references is kept: every one of those
 * foreign keys is RESTRICT, so one referenced row would otherwise abort the whole statement with
 * 23503. In practice this removes the empty ticks (no source slot due), which are the bulk.
 */
export const CLOSED_TICK_CYCLE_PURGE_SQL = `DELETE FROM job_collection_cycles c
 WHERE c.trigger = 'SCHEDULED'
   AND starts_with(c.trigger_key, 'tick:')
   AND coalesce(c.closed_at, c.started_at) < now() - interval '${TICK_CYCLE_RETENTION_DAYS} days'
   AND NOT EXISTS (SELECT 1 FROM job_collection_runs r WHERE r.cycle_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM job_account_meter_reservations m WHERE m.cycle_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM job_dirty_work d WHERE d.cycle_id = c.id)
RETURNING c.id`

/** Runs `CLOSED_TICK_CYCLE_PURGE_SQL`; returns how many cycles were removed. */
export async function purgeClosedTickCycles(db: SqlExecutor): Promise<number> {
  const { rows } = await db.execute(sql.raw(CLOSED_TICK_CYCLE_PURGE_SQL))
  return rows.length
}

/**
 * Runs `UNCLAIMED_AVAILABILITY_PURGE_SQL` batch after batch (`purgeInBatches`), unless the
 * availability consumer is on; returns how many rows were removed (0 when skipped). With the flag
 * on the worker drains the partition itself.
 */
export async function purgeUnclaimedAvailabilityWork(
  db: SqlExecutor,
  availabilityReconcileEnabled: boolean,
): Promise<number> {
  if (availabilityReconcileEnabled) return 0
  return purgeInBatches(db, UNCLAIMED_AVAILABILITY_PURGE_SQL, UNCLAIMED_AVAILABILITY_PURGE_BATCH)
}

/** Runs `FINISHED_WORK_PURGE_SQL` batch after batch; returns how many rows went. */
export async function purgeFinishedWork(db: SqlExecutor): Promise<number> {
  return purgeInBatches(db, FINISHED_WORK_PURGE_SQL, FINISHED_WORK_PURGE_BATCH)
}

/**
 * Batches one purge runs per night, the cap the vacancy sweep has too (`SweepOptions.maxBatches`): a
 * large backlog takes a few nights instead of running into the next job.
 */
const PURGE_MAX_BATCHES = 50

/**
 * One statement per batch, each its own transaction, until one removes fewer than a full batch or
 * `PURGE_MAX_BATCHES` ran.
 */
async function purgeInBatches(db: SqlExecutor, statement: string, batch: number): Promise<number> {
  let removed = 0
  for (let run = 0; run < PURGE_MAX_BATCHES; run += 1) {
    const { rows } = await db.execute(sql.raw(statement))
    removed += rows.length
    if (rows.length < batch) break
  }
  return removed
}

export interface RetentionRow {
  collectedAt: Date
  queueStatus: 'NEW' | 'IN_PROGRESS' | 'DISMISSED'
  /** A senior APPLIED or REJECTED a suggestion for this posting (job_suggestions). */
  decidedBySenior: boolean
  /** Absent for a legacy posting; present once the record is bridged into the new store. */
  observation?: ObservationContext
}

/**
 * Whether the retention job must keep a posting.
 *
 * THIS FUNCTION AND THE SQL MIRROR EACH OTHER. The three clauses below the
 * "legacy predicate" heading are the TypeScript twin of the `WHERE` in
 * `JobSourcingService.purgeStalePostings` (`collected_at < cutoff AND
 * queue_status = 'NEW' AND NOT EXISTS (a decided suggestion)`); changing either
 * side without the other is the defect this twin exists to make visible. The pure
 * form is what the mutation gate can see at all, because the SQL path is
 * integration-only.
 *
 * IN_PROGRESS is HR's working history; DISMISSED must survive, or the vacancy
 * would be re-collected after the purge and come back as a brand-new queue row.
 *
 * THE NEW-STORE CLAUSES BELOW HAVE NO SQL COUNTERPART, AND NO PRODUCTION CALLER
 * SUPPLIES THEM — stated plainly, because the first version of this comment called
 * that "agreement rather than drift" and the claim was vacuous (CR-M-2). What is
 * actually true:
 *   - every call site of this function today is in its own spec, and all of them
 *     pass two arguments, so `observation` and `policy` are unreachable in
 *     production. The clauses are ANTICIPATORY, not live;
 *   - the two sides do not agree even in principle. For an observed, stale,
 *     undecided row this function KEEPS the row while the SQL DELETES it. They
 *     coincide only because nothing supplies an observation, i.e. because the
 *     anticipated input never arrives — not because the predicates match.
 * So: this is the pure twin of a predicate the SQL does not have yet, and it
 * DIVERGES FROM THE SQL THE MOMENT A CALLER SUPPLIES AN OBSERVATION. Whoever wires
 * the new store into retention must land the mirrored SQL conjuncts in the same
 * change, or the two sides will disagree in production rather than on paper. The
 * three legacy clauses above are a true mirror today and are what the existing
 * integration cases exercise.
 */
export function shouldKeepPosting(
  row: RetentionRow,
  cutoff: Date,
  policy: RetentionPolicy = NEW_STORE_CLEANUP_ENABLED,
): boolean {
  // ── legacy predicate — mirrored by the SQL in purgeStalePostings ──
  if (row.collectedAt >= cutoff) return true
  if (row.queueStatus !== 'NEW') return true
  if (row.decidedBySenior) return true

  // ── new-store context (r5 §1.4) ──
  const obs = row.observation
  if (obs === undefined) return false
  // `.getTime()` on both sides rather than comparing the `Date` objects directly, and
  // the null guard beside it, are ONE decision with a measured justification (fix
  // round 1). Written the obvious way — `obs.lastObservedAt !== null &&
  // obs.lastObservedAt >= cutoff` — the guard is REDUNDANT: `null >= aDate` is `false`
  // in JavaScript, so the conjunction returns exactly what its second operand returns
  // for every input, and the mutation gate rightly flagged the collapse to `true` as a
  // surviving mutant that no test can kill. The three available answers were measured
  // rather than argued:
  //   - keep the redundant guard and suppress the mutant — a clause no test can kill;
  //   - delete the guard — does NOT COMPILE: `TS18047: 'obs.lastObservedAt' is possibly
  //     'null'` under strict null checks, and the only way through is a `!` assertion
  //     that tells the type system something the type does not say;
  //   - compare timestamps, which is this line: the guard stops being decorative and
  //     starts preventing a `TypeError`, so collapsing it to `true` is now KILLED (six
  //     cases go red, among them "a null lastObservedAt is NOT a date").
  // It also removes the coercion hazard on its own terms: a record that has never been
  // observed can no longer compare as though it had been observed at the epoch.
  // `>=` and not `>`: a record observed exactly AT the cutoff is still observed, and
  // that boundary has its own case — it is the clause likeliest to drift from the SQL.
  if (obs.lastObservedAt !== null && obs.lastObservedAt.getTime() >= cutoff.getTime()) return true
  if (obs.hasLoggedActions) return true
  if (obs.unverifiedBackfillInput) return true
  return !policy.newStoreCleanupEnabled
}

/** How long a posting nobody applied to is kept: the owner's 60-day vacancy limit (2026-11-25). */
export const POSTING_RETENTION_DAYS = VACANCY_RETENTION_DAYS
/** The legacy purge's limit before the 60-day decision; kept while `VACANCY_RETENTION_ENABLED` is off. */
export const LEGACY_POSTING_RETENTION_DAYS = 90
/**
 * Drop postings older than `POSTING_RETENTION_DAYS` that no senior has
 * ANSWERED. Without this the table only ever grows: the feed adds ~25 rows a
 * day forever, and a stale ad is worse than no ad.
 *
 * A posting is kept when any senior applied to it (their application history)
 * OR rejected it (deleting that row would let the vacancy be re-collected and
 * re-offered — see the AC4 note on the query below). Only postings nobody
 * ever decided on are dropped. Queue postings HR has taken (IN_PROGRESS) or
 * dismissed (DISMISSED) are kept too — see `shouldKeepPosting` above,
 * the unit-level twin of this predicate.
 */
export async function purgeStalePostings(db: DatabaseService, now: Date): Promise<number> {
  // SR-M-3: the kill switch restores the limit this purge had before vacancy retention.
  const days = vacancyRetentionEnabled() ? POSTING_RETENTION_DAYS : LEGACY_POSTING_RETENTION_DAYS
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1000)

  // Code review round 3 — AC4 hole. This used to keep only APPLIED postings.
  // A REJECTED suggestion cascades away with its posting (`ON DELETE
  // CASCADE`), so after 90 days the vacancy could be collected again, find no
  // suggestion row, and be offered to the same senior a second time — the
  // exact "never show a rejected one again" promise, broken by the
  // retention job rather than by the filter. Anything the senior has ANSWERED
  // (applied or rejected) is a decision we must not forget.
  //
  // C-08 (r5 §1.4): this is a CORRELATED `NOT EXISTS`, not a `NOT IN` over a
  // materialised id list. The previous shape read every APPLIED/REJECTED posting
  // id into the API process and sent them all back as bind parameters, which grows
  // without bound in the size of `job_suggestions` — the one table here that only
  // ever grows, since a decision is exactly what retention must never forget. The
  // predicate is UNCHANGED: keep a posting when any senior applied to it OR
  // rejected it, and the `queue_status = 'NEW'` clause keeps IN_PROGRESS and
  // DISMISSED. `shouldKeepPosting` above is the unit-level twin of these
  // three clauses; the two mirror each other and must move together.
  const decidedBySenior = db.db
    .select({ decided: sql`1` })
    .from(jobSuggestions)
    .where(
      and(
        eq(jobSuggestions.postingId, jobPostings.id),
        inArray(jobSuggestions.status, ['APPLIED', 'REJECTED']),
      ),
    )

  const deleted = await db.db
    .delete(jobPostings)
    .where(
      and(
        lt(jobPostings.collectedAt, cutoff),
        eq(jobPostings.queueStatus, 'NEW'),
        notExists(decidedBySenior),
      ),
    )
    .returning({ id: jobPostings.id })

  return deleted.length
}
