import {
  type JobDirtyWorkEntityKind,
  jobDirtyWorkEntityKindSchema,
  jobErrorCodeSchema,
  type JobSourceType,
  jobSourceTypeSchema,
} from '@crm/shared'
import { type SQL, sql } from 'drizzle-orm'
import { JOB_HANDLE_MAX } from '../../database/schema/job-patterns'
import { INVENTORY_CLOSE_REASON } from '../availability/inventory-counter-updater'
import { RECORD_REOPEN_REASON } from '../availability/record-reopen-updater'
import { ASHBY_JOB_KEY_PREFIX } from '../identity/ats-job-key'
import type { SqlExecutor } from '../scheduling/host-state'
import {
  AVAILABILITY_REASON_PREFIX,
  RECORD_RELISTED_REASON,
  WINDOW_EXPIRE_REASON,
} from './dirty-work-reasons'

/**
 * The dirty-work claim store (r5 Task 4.6, slice S3): the queue half of the dirty/recompute worker.
 * Producers write `job_dirty_work` rows in their own transaction; a consumer claims a batch,
 * recomputes, and completes or fails each row. No worker lives here (S4a); only the statements.
 *
 * FENCING follows the run-ownership idiom (ADR 2026-10-24-job-source-run-ownership.md): a claim
 * hands out `(id, claim_owner, fencing_epoch)`, and every later write by the holder names all
 * three plus "still CLAIMED, lease alive". Claim and lease recovery both bump the epoch, so a
 * holder whose lease expired can never complete or fail the row again — not even after another
 * claimer took it, and not between expiry and recovery either.
 *
 * VERSIONS: a row is DONE only if its `target_version` is still the entity's current version;
 * otherwise it is DEFERRED (terminal, not a failure): a newer row for the newer version exists or
 * the entity is gone. The current version is read in the completing statement itself.
 */

/** MP-05: the initial batch. */
export const DIRTY_BATCH_DEFAULT = 200
/** The most rows one claim may lock (each stays locked only for the claim statement). */
export const DIRTY_BATCH_MAX = 1000
/** How long a claim is held before recovery may return it. */
export const DIRTY_LEASE_DEFAULT_MS = 5 * 60_000
/** A lease longer than this would hide a dead worker for too long. */
export const DIRTY_LEASE_MAX_MS = 60 * 60_000
/** Attempts (failures and expired leases together) before a row is FAILED. */
export const DIRTY_MAX_ATTEMPTS_DEFAULT = 5
export const DIRTY_MAX_ATTEMPTS_CAP = 20
/** `last_error_code` of a DEFERRED row whose version moved on. */
export const VERSION_STALE = 'VERSION_STALE'
/** `last_error_code` of a DEFERRED row whose entity no longer exists. */
export const ENTITY_MISSING = 'ENTITY_MISSING'
/** `last_error_code` written by recovery for a lease that expired. */
export const LEASE_EXPIRED = 'LEASE_EXPIRED'
/**
 * SFS U10 (ADR 6a): the free-text `reason` of a SOURCE_RECORD dirty row that asks a run to fetch a
 * posting's detail on demand. No DDL — `reason` is free text (`ck_job_dirty_work_reason_*`), and
 * the `(entity_kind, entity_id, target_version, reason)` unique key makes a second enqueue for the
 * same record version a no-op: the detail is fetched once.
 */
export const DETAIL_FETCH = 'DETAIL_FETCH'
/** `DETAIL_FETCH` as an inline SQL literal: a module constant of [A-Z_] only, never user input. */
const DETAIL_FETCH_LITERAL = sql.raw(`'${DETAIL_FETCH}'`)
/** `ck_job_dirty_work_reason_bounded`. */
const REASON_MAX = 100

/**
 * REASON PARTITIONS (r5 Task 4.6 S-P1, ADR 2026-11-02-dirty-work-reason-partitioned-claim.md).
 * Each `job_dirty_work` row belongs to exactly one consumer, decided by its `reason` alone:
 *   - DETAIL       — `DETAIL_FETCH` (the source run's own tail, `claimDetailFetchForSource`);
 *   - AVAILABILITY — `AVAILABILITY:*`, or a legacy availability-only reason kept by name
 *                    (`RECORD_RELISTED:<runId>`, the three `enqueueOwners` reasons);
 *   - MATCH        — everything else, so every existing and unknown reason stays with match.
 * `dirtyConsumerOf` (TS) and `dirtyConsumerPredicate` (SQL) read the same two lists below.
 */
export type DirtyConsumer = 'MATCH' | 'AVAILABILITY' | 'DETAIL'
export { AVAILABILITY_REASON_PREFIX }

// Functions, not constants: the producer modules import this store (an import cycle), so their
// constants are read at call time, never at module load.
const availabilityPrefixes = (): readonly string[] => [
  AVAILABILITY_REASON_PREFIX,
  `${RECORD_RELISTED_REASON}:`,
]
const availabilityReasons = (): readonly string[] => [
  INVENTORY_CLOSE_REASON,
  RECORD_REOPEN_REASON,
  WINDOW_EXPIRE_REASON,
]

/** The consumer a dirty row of this `reason` belongs to (see REASON PARTITIONS). */
export function dirtyConsumerOf(reason: string): DirtyConsumer {
  if (reason === DETAIL_FETCH) return 'DETAIL'
  if (
    availabilityPrefixes().some((p) => reason.startsWith(p)) ||
    availabilityReasons().includes(reason)
  )
    return 'AVAILABILITY'
  return 'MATCH'
}

/**
 * A partition reason as an inline SQL literal (SR-L-1): `sql.raw` only ever sees [A-Z_:], so a
 * future constant carrying a quote or anything else fails loudly instead of reaching the SQL text.
 */
export function reasonLiteral(value: string): SQL {
  if (!/^[A-Z_:]+$/.test(value))
    throw new RangeError(`not an inlinable dirty-work reason: ${value}`)
  return sql.raw(`'${value}'`)
}

/**
 * The SQL twin of `dirtyConsumerOf`: true for a row of `consumer`'s partition. `starts_with`, not
 * `LIKE`: the `_` in `RECORD_RELISTED` would be a wildcard there. `inline` renders the reasons as
 * literals (backlog 347 (1)): the claim needs that so the planner can prove the partial indexes
 * idx_job_dirty_work_pending_{match,availability} — a bound parameter would match them only in a
 * custom plan (as CR-M-4). Their WHERE clauses are this exact text; drift fails
 * job-dirty-work-partition-partial-ddl.integration.spec.ts.
 */
export function dirtyConsumerPredicate(
  consumer: DirtyConsumer,
  reason: SQL,
  { inline = false }: { inline?: boolean } = {},
): SQL {
  const v = (value: string): SQL => (inline ? reasonLiteral(value) : sql`${value}`)
  const detail = sql`(${reason} = ${v(DETAIL_FETCH)})`
  const availability = sql`(${sql.join(
    availabilityPrefixes().map((p) => sql`starts_with(${reason}, ${v(p)})`),
    sql` OR `,
  )} OR ${reason} IN (${sql.join(availabilityReasons().map(v), sql`, `)}))`
  if (consumer === 'DETAIL') return detail
  if (consumer === 'AVAILABILITY') return availability
  if (consumer === 'MATCH') return sql`NOT (${detail} OR ${availability})`
  // A typo'd consumer must not silently become MATCH, the residual (CI-MUT-1).
  throw new RangeError(`unknown dirty-work consumer: ${String(consumer)}`)
}

/** The consumers `claimDirtyBatch` serves; DETAIL has its own claim. */
export type ClaimConsumer = Exclude<DirtyConsumer, 'DETAIL'>
const CLAIM_CONSUMERS: readonly string[] = ['MATCH', 'AVAILABILITY'] satisfies ClaimConsumer[]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * DERIVED VERSION (r5 Task 4.6 S5, decision D2: no DDL, no version column). SENIOR, EXCLUSION and
 * PROJECT_CLIENT have no revision of their own, so their version is the entity's own enqueue
 * count: the highest `target_version` among its `job_dirty_work` rows. A producer enqueues
 * `max + 1` under a per-entity advisory lock (`enqueueDerivedDirty`), so the counter
 *   - never decreases: nothing prunes `job_dirty_work` (pinned by `dirty-work.retention-guard.spec.ts`;
 *     the rule a future retention must follow is at `NEW_STORE_CLEANUP_DISABLED`) and no statement
 *     rewrites `target_version`;
 *     an entity's delete / archive / restore is just one more enqueue, never a reset;
 *   - is time-free: two writes in the same microsecond, or a clock stepping back, still get
 *     distinct, increasing versions (an `updated_at` function cannot promise that);
 *   - is cheap: one index probe on `idx_job_dirty_work_entity (entity_kind, entity_id)`.
 * A row completes DONE only while it is the entity's newest row; an older one is DEFERRED
 * (VERSION_STALE) because the newer row redoes its work. The entity row itself may be gone
 * (a deleted exclusion still has to be fanned out), so ENTITY_MISSING never applies here.
 */
const DERIVED_VERSION = sql`SELECT max(d.target_version) FROM job_dirty_work d
  WHERE d.entity_kind = w.entity_kind AND d.entity_id = w.entity_id`

/** The entity's current version, by kind. A kind with no version source is refused. */
const CURRENT_VERSION: Partial<Record<JobDirtyWorkEntityKind, SQL>> = {
  // Correlated on `w`, the dirty row being completed (see `complete`).
  SOURCE_RECORD: sql`SELECT observation_seq FROM job_source_record_heads WHERE source_record_id = w.entity_id`,
  OPPORTUNITY: sql`SELECT revision FROM job_opportunities WHERE id = w.entity_id`,
  SENIOR: DERIVED_VERSION,
  EXCLUSION: DERIVED_VERSION,
  PROJECT_CLIENT: DERIVED_VERSION,
}

/** The kinds whose version is derived from their own dirty rows. */
export const DERIVED_VERSION_KINDS = ['SENIOR', 'EXCLUSION', 'PROJECT_CLIENT'] as const
export type DerivedVersionKind = (typeof DERIVED_VERSION_KINDS)[number]

/**
 * The kinds a claim hands out by default: exactly those `completeDirty` can finish. A row of any
 * other kind stays PENDING, untouched, until its version source exists (CR-M-2).
 */
export const CLAIMABLE_KINDS = Object.keys(CURRENT_VERSION) as readonly JobDirtyWorkEntityKind[]

/** What a claimer holds for one row. */
export interface DirtyWorkHandle {
  readonly id: string
  readonly owner: string
  readonly fencingEpoch: number
  readonly entityKind: JobDirtyWorkEntityKind
}

export interface ClaimedDirtyWork extends DirtyWorkHandle {
  readonly entityId: string
  readonly targetVersion: number
  readonly reason: string
  readonly retryCount: number
}

export interface ClaimOptions {
  readonly owner: string
  /** Whose partition to claim (see REASON PARTITIONS). Required: no default to forget. */
  readonly consumer: ClaimConsumer
  readonly batchSize?: number
  readonly leaseMs?: number
  /** Kinds to claim; default `CLAIMABLE_KINDS`. A kind with no version source is refused. */
  readonly kinds?: readonly JobDirtyWorkEntityKind[]
  /**
   * Only rows never attempted (`retry_count = 0`). The post-run match drain claims this way: a
   * failed row is retried by the next sweep, so its attempts stay spread over sweep periods instead
   * of being spent by back-to-back drains (PR #1366 CR-H-1).
   */
  readonly freshOnly?: boolean
}

export interface RetryOptions {
  readonly maxAttempts?: number
}

export type CompleteOutcome = 'DONE' | 'DEFERRED'
export type FailOutcome = 'RETRY' | 'FAILED'

/** The holder no longer owns the row: another epoch, another owner, a lease gone, or not CLAIMED. */
export class DirtyWorkFencedError extends Error {
  readonly code = 'DIRTY_WORK_FENCED' as const

  constructor(message = 'the dirty-work row is not held by this claimer') {
    super(message)
    this.name = 'DirtyWorkFencedError'
  }
}

/** A completion of a kind that has no version source yet. */
export class DirtyKindUnsupportedError extends Error {
  readonly code = 'DIRTY_KIND_UNSUPPORTED' as const

  constructor(kind: string) {
    super(`dirty work of kind ${kind} has no version source yet`)
    this.name = 'DirtyKindUnsupportedError'
  }
}

function boundedInt(name: string, value: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max)
    throw new RangeError(`${name} must be an integer in 1..${max}, got ${value}`)
  return value
}

function assertOwner(owner: string): void {
  if (typeof owner !== 'string' || owner.length === 0 || owner.length > JOB_HANDLE_MAX)
    throw new RangeError(`owner must be 1..${JOB_HANDLE_MAX} characters`)
}

function assertHandle(h: DirtyWorkHandle): void {
  if (
    !UUID.test(h.id) ||
    typeof h.owner !== 'string' ||
    h.owner.length === 0 ||
    h.owner.length > JOB_HANDLE_MAX ||
    !Number.isSafeInteger(h.fencingEpoch) ||
    h.fencingEpoch < 1
  )
    throw new DirtyWorkFencedError('a malformed dirty-work handle holds nothing')
}

/** `id AND owner AND epoch AND kind AND CLAIMED AND lease alive` — the one holder predicate. */
function heldBy(h: DirtyWorkHandle): SQL {
  return sql`id = ${h.id}::uuid AND claim_owner = ${h.owner} AND fencing_epoch = ${h.fencingEpoch}
    AND entity_kind = ${h.entityKind} AND status = 'CLAIMED' AND lease_expires_at > clock_timestamp()`
}

/** The statements, exported so the unit spec can render them. */
export const dirtyWorkStatements = {
  enqueue: (
    kind: JobDirtyWorkEntityKind,
    id: string,
    version: number,
    reason: string,
    cycleId: string | null,
  ): SQL =>
    sql`INSERT INTO job_dirty_work (entity_kind, entity_id, target_version, reason, cycle_id)
        VALUES (${kind}, ${id}::uuid, ${version}, ${reason}, ${cycleId}::uuid)
        ON CONFLICT (entity_kind, entity_id, target_version, reason) DO NOTHING
        RETURNING id`,

  /**
   * sources-18: one MATCH row per linked `ASHBY_ATS` record at its current head, so a record whose
   * content never changes still re-resolves under the new Ashby key (see `enqueueIdentityRekey`).
   * A record that already holds a new-format key is converged, and a record with a rekey row that
   * is not FAILED has had its turn, so neither is enqueued again whatever its head does.
   */
  identityRekey: (): SQL =>
    sql`INSERT INTO job_dirty_work (entity_kind, entity_id, target_version, reason, cycle_id)
        SELECT 'SOURCE_RECORD', r.id, h.observation_seq, ${IDENTITY_REKEY_REASON}, NULL
          FROM job_source_records r
          JOIN job_source_record_heads h ON h.source_record_id = r.id
         WHERE r.source_type = 'ASHBY_ATS'
           AND EXISTS (SELECT 1 FROM job_opportunity_sources s
                        WHERE s.source_record_id = r.id AND s.unlinked_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM job_opportunity_identity_tokens t
                            WHERE t.source_record_id = r.id AND t.released_at IS NULL
                              AND t.namespace_kind = 'ATS_JOB_KEY'
                              AND starts_with(t.token_key, ${ASHBY_JOB_KEY_PREFIX}))
           AND NOT EXISTS (SELECT 1 FROM job_dirty_work w
                            WHERE w.entity_kind = 'SOURCE_RECORD' AND w.entity_id = r.id
                              AND w.reason = ${IDENTITY_REKEY_REASON} AND w.status <> 'FAILED')
        ON CONFLICT (entity_kind, entity_id, target_version, reason) DO NOTHING
        RETURNING id`,

  /** Serialises the producers of one derived entity until their transaction ends. */
  lockDerived: (kind: DerivedVersionKind, id: string): SQL =>
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`job_dirty_work:${kind}:${id}`}, 0))`,

  /** The derived version an entity is at now: 0 before its first enqueue. */
  derivedVersion: (kind: DerivedVersionKind, id: string): SQL =>
    sql`SELECT coalesce(max(target_version), 0) AS v FROM job_dirty_work
         WHERE entity_kind = ${kind} AND entity_id = ${id}::uuid`,

  /**
   * The partitioned consumer claim (match recompute/reconciliation, availability). It hands out
   * only `consumer`'s partition (REASON PARTITIONS), so it NEVER hands out a `DETAIL_FETCH` row
   * (SFS U10 CR-M-1 / SPEC-M-2: those are `claimDetailForSource`'s), and the match and
   * availability workers never take each other's rows (Task 4.6 S-P1).
   */
  claim: (
    owner: string,
    batchSize: number,
    leaseMs: number,
    kinds: readonly JobDirtyWorkEntityKind[],
    consumer: ClaimConsumer,
    freshOnly = false,
  ): SQL =>
    sql`WITH picked AS (
          SELECT id FROM job_dirty_work
           WHERE status = 'PENDING'
             AND entity_kind IN (${sql.join(
               kinds.map((k) => sql`${k}`),
               sql`, `,
             )})
             -- Redundant for both partitions, but it lets the planner match the partial index
             -- idx_job_dirty_work_pending_generic, whose predicate is exactly this (CR-M-1).
             -- A LITERAL, not a bound parameter (CR-M-4): a parameter matches the index only in
             -- a custom plan; a prepared statement's generic plan could not prove the implication.
             AND reason <> ${DETAIL_FETCH_LITERAL}
             -- Inline literals too (backlog 347 (1)): this is the exact predicate of
             -- idx_job_dirty_work_pending_match / _availability, so the claim skips the other pile.
             AND ${dirtyConsumerPredicate(consumer, sql`reason`, { inline: true })}${
               freshOnly
                 ? sql`
             AND retry_count = 0`
                 : sql``
             }
           ORDER BY created_at, id
           LIMIT ${batchSize}
           FOR UPDATE SKIP LOCKED)
        UPDATE job_dirty_work d
           SET status = 'CLAIMED', claim_owner = ${owner}, claimed_at = clock_timestamp(),
               lease_expires_at = clock_timestamp() + ${leaseMs}::int * interval '1 millisecond',
               fencing_epoch = d.fencing_epoch + 1
          FROM picked
         WHERE d.id = picked.id
     RETURNING d.id, d.entity_kind, d.entity_id, d.target_version, d.reason, d.fencing_epoch,
               d.retry_count`,

  /**
   * SFS U10: claim up to `batchSize` PENDING `DETAIL_FETCH` rows whose SOURCE_RECORD belongs to one
   * source (its `source_type` and `namespace`), oldest first, skipping rows another claimer holds.
   * `FOR UPDATE OF d` locks only the dirty row, never the joined source record.
   */
  claimDetailForSource: (
    owner: string,
    sourceType: JobSourceType,
    namespace: string,
    batchSize: number,
    leaseMs: number,
  ): SQL =>
    sql`WITH picked AS (
          SELECT d.id FROM job_dirty_work d
            JOIN job_source_records sr ON sr.id = d.entity_id
           WHERE d.status = 'PENDING' AND d.entity_kind = 'SOURCE_RECORD' AND d.reason = ${DETAIL_FETCH}
             AND sr.source_type = ${sourceType}::job_source_type AND sr.namespace = ${namespace}
           ORDER BY d.created_at, d.id
           LIMIT ${batchSize}
           FOR UPDATE OF d SKIP LOCKED)
        UPDATE job_dirty_work d
           SET status = 'CLAIMED', claim_owner = ${owner}, claimed_at = clock_timestamp(),
               lease_expires_at = clock_timestamp() + ${leaseMs}::int * interval '1 millisecond',
               fencing_epoch = d.fencing_epoch + 1
          FROM picked
         WHERE d.id = picked.id
     RETURNING d.id, d.entity_kind, d.entity_id, d.target_version, d.reason, d.fencing_epoch,
               d.retry_count`,

  complete: (h: DirtyWorkHandle, current: SQL): SQL =>
    sql`WITH cur AS (SELECT (${current}) AS v FROM job_dirty_work w WHERE w.id = ${h.id}::uuid)
        UPDATE job_dirty_work
           SET status = CASE WHEN cur.v = target_version THEN 'DONE' ELSE 'DEFERRED' END::job_dirty_work_status,
               last_error_code = CASE WHEN cur.v IS NULL THEN ${ENTITY_MISSING}
                                      WHEN cur.v = target_version THEN NULL
                                      ELSE ${VERSION_STALE} END,
               claim_owner = NULL, lease_expires_at = NULL, completed_at = clock_timestamp()
          FROM cur
         WHERE ${heldBy(h)}
     RETURNING status`,

  fail: (h: DirtyWorkHandle, errorCode: string, maxAttempts: number): SQL =>
    sql`UPDATE job_dirty_work
           SET retry_count = retry_count + 1,
               status = CASE WHEN retry_count + 1 >= ${maxAttempts} THEN 'FAILED' ELSE 'PENDING' END::job_dirty_work_status,
               completed_at = CASE WHEN retry_count + 1 >= ${maxAttempts} THEN clock_timestamp() END,
               last_error_code = ${errorCode}, claim_owner = NULL, lease_expires_at = NULL
         WHERE ${heldBy(h)}
     RETURNING status`,

  // CR-M-6: a holder voluntarily hands an untried claimed row back to PENDING WITHOUT spending an
  // attempt (no `retry_count` bump) and without bumping the epoch (it is not fencing anyone — it owns
  // the row). Used when a tail aborts (ban/deadline/fence) before it reached rows it had claimed:
  // those rows must stay retryable, unlike a lease that expired under a dead worker (`recover`).
  release: (h: DirtyWorkHandle): SQL =>
    sql`UPDATE job_dirty_work
           SET status = 'PENDING', claim_owner = NULL, lease_expires_at = NULL
         WHERE ${heldBy(h)}
     RETURNING status`,

  recover: (batchSize: number, maxAttempts: number): SQL =>
    sql`WITH expired AS (
          SELECT id FROM job_dirty_work
           WHERE status = 'CLAIMED' AND lease_expires_at <= clock_timestamp()
           ORDER BY lease_expires_at, id
           LIMIT ${batchSize}
           FOR UPDATE SKIP LOCKED)
        UPDATE job_dirty_work d
           SET retry_count = d.retry_count + 1, fencing_epoch = d.fencing_epoch + 1,
               status = CASE WHEN d.retry_count + 1 >= ${maxAttempts} THEN 'FAILED' ELSE 'PENDING' END::job_dirty_work_status,
               completed_at = CASE WHEN d.retry_count + 1 >= ${maxAttempts} THEN clock_timestamp() END,
               last_error_code = ${LEASE_EXPIRED}, claim_owner = NULL, lease_expires_at = NULL
          FROM expired
         WHERE d.id = expired.id
     RETURNING d.status`,
}

/**
 * The MATCH-consumer reason of the boot rekey; never an availability prefix. Named after the key
 * change, not the rules version: a later rules bump must not re-enqueue records already converged.
 */
export const IDENTITY_REKEY_REASON = 'IDENTITY_REKEY:ashby-job-id'

/**
 * sources-18: the Ashby key changed (job id alone, `../identity/ats-job-key.ts`), and an unchanged
 * record never re-resolves, so its opportunity would keep only the old slug key. Enqueues one
 * re-resolve per linked ASHBY_ATS record that holds no new-format key yet; on it the record KEEPs
 * and claims the new key. Converges: once a record's row is DONE (or still PENDING, CLAIMED,
 * DEFERRED) nothing more is enqueued for it. A row that ended FAILED is retried at the first boot
 * after the record's next observation (a new head, so a new unique key). Returns the rows inserted.
 */
export async function enqueueIdentityRekey(db: SqlExecutor): Promise<number> {
  const { rows } = await db.execute(dirtyWorkStatements.identityRekey())
  return rows.length
}

/**
 * Enqueue one unit of dirty work in the caller's (producer's) transaction. A duplicate on
 * `(kind, entity, version, reason)` is a no-op, never a 23505: `{ inserted: false }` (the first
 * row, and its `cycle_id`, stand). `cycleId` ties the work to the collection cycle that produced it.
 */
export async function enqueueDirty(
  tx: SqlExecutor,
  kind: JobDirtyWorkEntityKind,
  entityId: string,
  version: number,
  reason: string,
  cycleId?: string,
): Promise<{ inserted: boolean }> {
  const k = jobDirtyWorkEntityKindSchema.parse(kind)
  if (!UUID.test(entityId)) throw new RangeError('entityId must be a lowercase uuid')
  boundedInt('version', version, Number.MAX_SAFE_INTEGER)
  if (reason.trim().length === 0 || reason.length > REASON_MAX)
    throw new RangeError(`reason must be non-blank and at most ${REASON_MAX} characters`)
  if (cycleId !== undefined && !UUID.test(cycleId))
    throw new RangeError('cycleId must be a lowercase uuid')
  const { rows } = await tx.execute(
    dirtyWorkStatements.enqueue(k, entityId, version, reason, cycleId ?? null),
  )
  return { inserted: rows.length > 0 }
}

function derivedKind(kind: JobDirtyWorkEntityKind): DerivedVersionKind {
  const k = jobDirtyWorkEntityKindSchema.parse(kind)
  if (!(DERIVED_VERSION_KINDS as readonly string[]).includes(k))
    throw new DirtyKindUnsupportedError(k)
  return k as DerivedVersionKind
}

/** The entity's current derived version (see DERIVED VERSION); 0 before its first enqueue. */
export async function currentDerivedVersion(
  db: SqlExecutor,
  kind: JobDirtyWorkEntityKind,
  entityId: string,
): Promise<number> {
  const k = derivedKind(kind)
  if (!UUID.test(entityId)) throw new RangeError('entityId must be a lowercase uuid')
  const { rows } = await db.execute(dirtyWorkStatements.derivedVersion(k, entityId))
  return Number(rows[0]?.['v'] ?? 0)
}

/**
 * Enqueue dirty work for a SENIOR / EXCLUSION / PROJECT_CLIENT at the next derived version, in the
 * producer's transaction. The advisory lock makes `max + 1` safe under READ COMMITTED: a second
 * producer of the same entity waits for the first to commit and then sees its row, so two writes
 * never share a version and an `ON CONFLICT` can never swallow the later one.
 *
 * Lock order (review rounds 7, 9 and 10 on PR #1559, SR-R7-L-1, R9-M-1, SR-R10-M-1): a transaction
 * that also locks or writes `users` / `teams` / `projects` / membership rows takes its row locks
 * first, then calls this after every row write of the transaction, notifications included (an
 * insert's FK takes KEY SHARE on the referenced user row, and a notification insert locks each
 * recipient's user row). Only an audit row, which references the actor, or a write to a row this
 * transaction already holds FOR UPDATE (no new lock; `UserArchiveService.archiveDrop` updates the
 * drop's user row after the mark), may follow. The advisory
 * lock taken here is held until commit, so a producer that took it before a row could deadlock
 * against another path that holds the row and wants the same senior's lock. Callers that follow
 * this order: `TeamsService.archiveDropTeam` (the drop's user row and the team row are locked up
 * front; then the senior detach, drop projects, drop user, team row; then this lock),
 * `UserArchiveService.archive` / `unarchive` and `ProjectArchiveService.unarchive` (cascade),
 * `addTeamMember` in `team-membership.util.ts` (on a DROP team the user rows first, senior before
 * drop, then the team row (round 11, SR-R11-M-1); on an ADMIN/HR add the team row is taken FOR KEY
 * SHARE by the membership write's FK, not FOR UPDATE; then the membership row, notifications, then
 * this lock).
 *
 * Accepted exceptions (backlog 502):
 * - `removeTeamMember` writes the membership row before its audit row takes the team row, the edit of
 *   a senior (`reconcileSeniorTeamTx`) the other way round. Both retry a deadlock.
 * - `createFromInterview` calls this before its approval, notification and member inserts. The lock
 *   key is the id of a project no other transaction can see yet, so nobody waits for it.
 * - `lockProjectStaff` answers the exclusivity 403, not 404, for a senior deleted since the first read.
 */
export async function enqueueDerivedDirty(
  tx: SqlExecutor,
  kind: JobDirtyWorkEntityKind,
  entityId: string,
  reason: string,
): Promise<{ inserted: boolean; version: number }> {
  const k = derivedKind(kind)
  if (!UUID.test(entityId)) throw new RangeError('entityId must be a lowercase uuid')
  await tx.execute(dirtyWorkStatements.lockDerived(k, entityId))
  const version = (await currentDerivedVersion(tx, k, entityId)) + 1
  const { inserted } = await enqueueDirty(tx, k, entityId, version, reason)
  return { inserted, version }
}

/** The kinds a claim may name: at least one, each with a version source. */
function claimKinds(kinds: readonly JobDirtyWorkEntityKind[]): readonly JobDirtyWorkEntityKind[] {
  if (kinds.length === 0) throw new RangeError('kinds must name at least one kind')
  for (const kind of kinds) {
    if (CURRENT_VERSION[jobDirtyWorkEntityKindSchema.parse(kind)] === undefined)
      throw new DirtyKindUnsupportedError(kind)
  }
  return kinds
}

/**
 * Claim up to `batchSize` PENDING rows, oldest first, skipping rows another claimer holds locked.
 * One statement: two concurrent claimers never receive the same row.
 */
export async function claimDirtyBatch(
  db: SqlExecutor,
  opts: ClaimOptions,
): Promise<ClaimedDirtyWork[]> {
  assertOwner(opts.owner)
  if (!CLAIM_CONSUMERS.includes(opts.consumer))
    throw new RangeError('consumer must be MATCH or AVAILABILITY')
  const batchSize = boundedInt('batchSize', opts.batchSize ?? DIRTY_BATCH_DEFAULT, DIRTY_BATCH_MAX)
  const leaseMs = boundedInt('leaseMs', opts.leaseMs ?? DIRTY_LEASE_DEFAULT_MS, DIRTY_LEASE_MAX_MS)
  const kinds = claimKinds(opts.kinds ?? CLAIMABLE_KINDS)
  const { rows } = await db.execute(
    dirtyWorkStatements.claim(opts.owner, batchSize, leaseMs, kinds, opts.consumer, opts.freshOnly),
  )
  // The batch is picked oldest-first; the order of the returned rows carries no meaning.
  return rows.map((r) => ({
    id: String(r['id']),
    owner: opts.owner,
    fencingEpoch: Number(r['fencing_epoch']),
    entityKind: jobDirtyWorkEntityKindSchema.parse(r['entity_kind']),
    entityId: String(r['entity_id']),
    targetVersion: Number(r['target_version']),
    reason: String(r['reason']),
    retryCount: Number(r['retry_count']),
  }))
}

export interface ClaimDetailOptions {
  readonly owner: string
  /** The source whose pending detail rows this run may fetch: its type and namespace. */
  readonly source: { readonly type: JobSourceType; readonly namespace: string }
  readonly batchSize?: number
  readonly leaseMs?: number
}

/**
 * SFS U10 (ADR 6a, change #4): claim up to `batchSize` PENDING `DETAIL_FETCH` rows whose record
 * shares this run's source (`source_type` + `namespace`), oldest first, skipping rows held by
 * another claimer. The run then fetches each posting's detail inside its own ledger run, so a
 * row's fetch is bound by every rule of the source's run (host budget, fencing, byte caps).
 */
export async function claimDetailFetchForSource(
  db: SqlExecutor,
  opts: ClaimDetailOptions,
): Promise<ClaimedDirtyWork[]> {
  assertOwner(opts.owner)
  const sourceType = jobSourceTypeSchema.parse(opts.source.type)
  if (typeof opts.source.namespace !== 'string')
    throw new RangeError('source.namespace must be a string')
  const batchSize = boundedInt('batchSize', opts.batchSize ?? DIRTY_BATCH_DEFAULT, DIRTY_BATCH_MAX)
  const leaseMs = boundedInt('leaseMs', opts.leaseMs ?? DIRTY_LEASE_DEFAULT_MS, DIRTY_LEASE_MAX_MS)
  const { rows } = await db.execute(
    dirtyWorkStatements.claimDetailForSource(
      opts.owner,
      sourceType,
      opts.source.namespace,
      batchSize,
      leaseMs,
    ),
  )
  return rows.map((r) => ({
    id: String(r['id']),
    owner: opts.owner,
    fencingEpoch: Number(r['fencing_epoch']),
    entityKind: jobDirtyWorkEntityKindSchema.parse(r['entity_kind']),
    entityId: String(r['entity_id']),
    targetVersion: Number(r['target_version']),
    reason: String(r['reason']),
    retryCount: Number(r['retry_count']),
  }))
}

/**
 * Finish a held row: DONE when its target version is still current, DEFERRED otherwise
 * (`VERSION_STALE`, or `ENTITY_MISSING` when the entity is gone). A stale handle is refused.
 */
export async function completeDirty(tx: SqlExecutor, h: DirtyWorkHandle): Promise<CompleteOutcome> {
  assertHandle(h)
  const current = CURRENT_VERSION[h.entityKind]
  if (current === undefined) throw new DirtyKindUnsupportedError(h.entityKind)
  const { rows } = await tx.execute(dirtyWorkStatements.complete(h, current))
  const status = rows[0]?.['status']
  if (status === undefined) throw new DirtyWorkFencedError()
  return status === 'DONE' ? 'DONE' : 'DEFERRED'
}

/**
 * Record a failed attempt: back to PENDING while attempts remain, FAILED (terminal) once
 * `maxAttempts` attempts have been spent. A stale handle is refused.
 */
export async function failDirty(
  tx: SqlExecutor,
  h: DirtyWorkHandle,
  errorCode: string,
  opts: RetryOptions = {},
): Promise<FailOutcome> {
  assertHandle(h)
  const code = jobErrorCodeSchema.parse(errorCode)
  const maxAttempts = boundedInt(
    'maxAttempts',
    opts.maxAttempts ?? DIRTY_MAX_ATTEMPTS_DEFAULT,
    DIRTY_MAX_ATTEMPTS_CAP,
  )
  const { rows } = await tx.execute(dirtyWorkStatements.fail(h, code, maxAttempts))
  const status = rows[0]?.['status']
  if (status === undefined) throw new DirtyWorkFencedError()
  return status === 'FAILED' ? 'FAILED' : 'RETRY'
}

/**
 * CR-M-6: hand an untried held row back to PENDING without spending an attempt. A stale handle is a
 * no-op (someone else already recovered or re-claimed it), never a throw: release is best-effort
 * recovery, not a holder-only mutation like `complete` / `fail`.
 */
export async function releaseDirty(tx: SqlExecutor, h: DirtyWorkHandle): Promise<void> {
  assertHandle(h)
  await tx.execute(dirtyWorkStatements.release(h))
}

/**
 * Return CLAIMED rows whose lease expired to PENDING with a bumped epoch (the old holder is fenced
 * out), counting the expiry as a spent attempt so a row that kills its worker cannot loop forever.
 */
export async function recoverExpiredDirty(
  db: SqlExecutor,
  opts: RetryOptions & { readonly batchSize?: number } = {},
): Promise<{ requeued: number; failed: number }> {
  const batchSize = boundedInt('batchSize', opts.batchSize ?? DIRTY_BATCH_DEFAULT, DIRTY_BATCH_MAX)
  const maxAttempts = boundedInt(
    'maxAttempts',
    opts.maxAttempts ?? DIRTY_MAX_ATTEMPTS_DEFAULT,
    DIRTY_MAX_ATTEMPTS_CAP,
  )
  const { rows } = await db.execute(dirtyWorkStatements.recover(batchSize, maxAttempts))
  const failed = rows.filter((r) => r['status'] === 'FAILED').length
  return { requeued: rows.length - failed, failed }
}
