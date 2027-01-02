import type { JobAvailability } from '@crm/shared'
import { sql } from 'drizzle-orm'
import { updateInventoryMissCounter } from '../availability/inventory-counter-updater'
import { deriveOpportunityAvailability } from '../availability/derive-availability'
import { reopenObservedRecord } from '../availability/record-reopen-updater'
import { expireWindowRecord, readLatestWindowRun } from '../availability/window-expiry-updater'
import type { MeterDb } from '../metering/account-meter.store'
import {
  type ClaimedDirtyWork,
  type CompleteOutcome,
  claimDirtyBatch,
  completeDirty,
  enqueueDirty,
  failDirty,
} from '../ownership/dirty-work.store'
import { vacancyRetentionEnabled } from '../retention'
import type { SqlExecutor } from '../scheduling/host-state'
import {
  isGoneAvailability,
  isRemoved,
  purgeOpportunityInline,
  readActiveRecordStates,
} from '../store/opportunity-purge'
import type { RecomputeSteps } from './recompute-worker'

/**
 * The availability reconciliation consumer (r5 Task 4.6 S8d; ADR
 * `docs/architecture/2026-11-01-availability-reconciliation.md`, Decision 6, S8d). It is the
 * consumer S8c's close-path `enqueueDirty` feeds, and the thing that applies the S8b/S8c machinery
 * to the dirty-work queue. Ships DARK behind `JOB_AVAILABILITY_RECONCILE_ENABLED` (default OFF).
 *
 * It reuses the generic `RecomputeWorker` claim/batch/fence/retry loop (S4a) — the same bounded
 * batch, SOURCE_RECORD-first ordering, per-row failure isolation and classify/retry policy — and
 * supplies only an availability PORT:
 *
 *   SOURCE_RECORD  resolve the record onto its `(sourceId, board, configVersion)` and invoke the S8c
 *                  inventory-counter updater (which runs the D4 transition, persists, and on a net
 *                  close marks the record CLOSED + enqueues its opportunities). The updater runs in
 *                  its OWN transaction and is idempotent (S8b replay watermark + `ON CONFLICT`
 *                  dedup), so the two-step "update then complete" survives a crash in between: the
 *                  row is re-claimed after its lease expires and the updater re-runs as a no-op.
 *   OPPORTUNITY    re-derive availability with `deriveOpportunityAvailability` over the ACTIVE
 *                  `job_opportunity_sources` records' availability, and when it changed write it and
 *                  bump `revision` in ONE transaction, with a MATCH successor row at the new
 *                  revision (S-P2) so match re-evaluates. Existing matches / suggestion decisions are
 *                  NOT touched (S8f proves a close -> reopen cycle preserves them).
 *                  Unchanged availability writes nothing (idempotent — AC6).
 *
 * COEXISTENCE (safe). The S4a match worker and this worker claim disjoint `reason` partitions of
 * `job_dirty_work` (reason-partitioned claim, S-P1/S-P2), so neither completes the other's rows and
 * `JOB_MATCH_RECONCILIATION_ENABLED` may be on at the same time.
 */

const READ_COMMITTED = { isolationLevel: 'read committed' } as const

/** The DI token for the availability worker instance (distinct from the S4a `RecomputeWorker`). */
export const AVAILABILITY_RECONCILE_WORKER = Symbol('AVAILABILITY_RECONCILE_WORKER')

/**
 * The kinds this worker claims: only the two availability grains. SENIOR / EXCLUSION /
 * PROJECT_CLIENT fan-out rows are the match worker's and are left untouched.
 */
export const AVAILABILITY_CLAIM_KINDS = ['SOURCE_RECORD', 'OPPORTUNITY'] as const

/**
 * `job_dirty_work.reason` of the match row an availability revision bump leaves behind (S-P2).
 * Deliberately NOT `AVAILABILITY:`-prefixed: it belongs to the MATCH partition.
 */
export const OPPORTUNITY_AVAILABILITY_CHANGED_REASON = 'OPPORTUNITY_AVAILABILITY_CHANGED'

/** What the S8c updater needs, resolved from a bare SOURCE_RECORD dirty row. */
export interface ResolvedInventoryInput {
  readonly sourceRecordId: string
  readonly sourceId: string
  readonly board: string
  readonly configVersion: number
}

/**
 * Map a source record to its inventory-counter key. The record↔source tie is the record's EXPLICIT
 * `source_id` (SR-H-2), not the `(source_type, namespace)` JOIN it used to be: two global sources
 * (e.g. the seeded JSearch queries) legitimately share `(JSEARCH_API, 'jsearch')`, so that JOIN picked
 * an ARBITRARY source (`ORDER BY s.id LIMIT 1`). The board key is still `${source_type}:${namespace}`
 * and the configVersion the resolved source's current `config_version`. Returns `null` when the
 * record has no source — an orphan, or a row written before the `source_id` writer and not yet
 * backfilled: the resolver FAILS CLOSED (the inner JOIN yields no row on a NULL `source_id`), so the
 * dirty row is simply completed as a no-op rather than reconciled against a guessed source.
 * That source's runs judge ABSENCE. PRESENCE counts from any source sharing the record (backlog
 * 346 v, owner decision 2026-12-27, replaces the one of 2026-12-15): its listing refreshes
 * `last_observed_at`, so the record does not expire, and reopens a closed one. It does not stop the
 * miss counter of an owner that reads whole lists (the limit in ADR 2026-11-01, "Which source's runs
 * count").
 */
export async function resolveInventoryInput(
  db: SqlExecutor,
  sourceRecordId: string,
): Promise<ResolvedInventoryInput | null> {
  const { rows } = await db.execute(
    sql`SELECT s.id AS source_id, s.type::text AS source_type, s.namespace, s.config_version
          FROM job_source_records r
          JOIN job_sources s ON s.id = r.source_id
         WHERE r.id = ${sourceRecordId}::uuid`,
  )
  const row = rows[0]
  if (row === undefined) return null
  return {
    sourceRecordId,
    sourceId: String(row['source_id']),
    board: `${String(row['source_type'])}:${String(row['namespace'])}`,
    configVersion: Number(row['config_version']),
  }
}

/**
 * SOURCE_RECORD: reopen a re-listed CLOSED/EXPIRED record (S8f), then route by the source's latest valid run coverage, then complete the row. A WINDOW
 * source goes through the S8e window-drop derivation (EXPIRED, never the miss counter); anything
 * else runs the S8c inventory-counter updater. Two transactions (the updater owns its own), safe
 * because both paths are idempotent on replay.
 */
export async function reconcileSourceRecordAvailability(
  db: MeterDb,
  work: ClaimedDirtyWork,
): Promise<CompleteOutcome> {
  let input = await resolveInventoryInput(db, work.entityId)
  // A reopen can hand the record to the source that listed it, so its owner is read again.
  if (input !== null && (await reopenObservedRecord(db, input)).reopened)
    input = await resolveInventoryInput(db, work.entityId)
  if (input !== null) {
    const windowRun = await readLatestWindowRun(db, input)
    if (windowRun !== null) await expireWindowRecord(db, input, windowRun)
    else await updateInventoryMissCounter(db, input)
  }
  return completeDirty(db, work)
}

// Moved to the purge module (its inline-removal path reads the same states); still exported here.
export { readActiveRecordStates }

/**
 * OPPORTUNITY: lock the opportunity, re-derive availability from its active records, complete the
 * row (DONE while its revision is still current), then — only when the derived availability
 * CHANGED — enqueue the match successor row, write it and bump `revision`, all in one transaction.
 * The row is completed BEFORE the bump so a real change still reports DONE rather than DEFERRED;
 * the successor row is the Decision-4 signal for match to re-read. Matches and suggestion decisions
 * are never touched here.
 */
export function reconcileOpportunityAvailability(
  db: MeterDb,
  work: ClaimedDirtyWork,
): Promise<CompleteOutcome> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute(
      sql`SELECT revision, availability FROM job_opportunities
           WHERE id = ${work.entityId}::uuid FOR NO KEY UPDATE`,
    )
    const row = rows[0]
    // Missing or moved on: nothing to derive; the store records ENTITY_MISSING / VERSION_STALE.
    if (row === undefined || Number(row['revision']) !== work.targetVersion)
      return completeDirty(tx, work)
    const current = String(row['availability']) as JobAvailability
    let next = deriveOpportunityAvailability(await readActiveRecordStates(tx, work.entityId))
    // Owner 2026-11-25: a CLOSED/EXPIRED opportunity is removed at detection, never written as such.
    // Completed first (the dirty row has no FK), then deleted or tombstoned in this transaction —
    // completed only once the purge is certain (its re-checks passed, nothing written yet). The
    // purge runs in a savepoint (CR-M-2) and only while VACANCY_RETENTION_ENABLED is on (SR-M-3).
    if (vacancyRetentionEnabled() && isGoneAvailability(next)) {
      let completed: CompleteOutcome | undefined
      const outcome = await purgeOpportunityInline(tx, work.entityId, async () => {
        completed = await completeDirty(tx, work)
      })
      if (completed !== undefined && isRemoved(outcome)) return completed
      // SKIPPED: a member row busy elsewhere, or a member reopened/linked under us. FAILED: the
      // purge was rolled back to its savepoint, the completion with it. Either way write what the
      // records say now, as before the purge existed; the queue hides CLOSED/EXPIRED and the sweep
      // removes it.
      next = deriveOpportunityAvailability(await readActiveRecordStates(tx, work.entityId))
    }
    if (next === current) return completeDirty(tx, work)
    // S-P2 successor row (ADR 2026-11-02 step 4): the bump stales any match row at the current
    // revision, so a MATCH row at the new one goes in first. The row lock above holds `revision`
    // at `targetVersion`, so the bump below lands exactly on `targetVersion + 1`.
    await enqueueDirty(
      tx,
      'OPPORTUNITY',
      work.entityId,
      work.targetVersion + 1,
      OPPORTUNITY_AVAILABILITY_CHANGED_REASON,
    )
    const outcome = await completeDirty(tx, work)
    await tx.execute(
      sql`UPDATE job_opportunities SET availability = ${next}, revision = revision + 1
           WHERE id = ${work.entityId}::uuid`,
    )
    return outcome
  }, READ_COMMITTED)
}

/** The availability port: claim only the two availability kinds, dispatch by grain. */
export function createAvailabilityReconcileSteps(db: MeterDb): RecomputeSteps {
  return {
    claim: (owner, batchSize) =>
      claimDirtyBatch(db, {
        owner,
        batchSize,
        kinds: AVAILABILITY_CLAIM_KINDS,
        consumer: 'AVAILABILITY',
      }),
    process: (work) => {
      if (work.entityKind === 'SOURCE_RECORD') return reconcileSourceRecordAvailability(db, work)
      if (work.entityKind === 'OPPORTUNITY') return reconcileOpportunityAvailability(db, work)
      // The claim only hands out the two availability kinds; any other is completed untouched.
      return completeDirty(db, work)
    },
    fail: (work, code, opts) => failDirty(db, work, code, opts),
  }
}
