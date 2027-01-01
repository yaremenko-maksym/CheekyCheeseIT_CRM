import { type AvailabilityEvidence, availabilityEvidenceSchema } from '@crm/shared'
import { sql } from 'drizzle-orm'
import type { MeterDb } from '../metering/account-meter.store'
import type { SourceObservation } from '../normalize/observation'
import { AVAILABILITY_REASON_PREFIX, RECORD_RELISTED_REASON } from '../ownership/dirty-work-reasons'
import { enqueueDirty } from '../ownership/dirty-work.store'
import { type SavedPage, writePageProgress } from '../ownership/job-run-ledger'
import { type OwnedRun, type RunHandle, assertOwned } from '../ownership/run-ownership'
import type { SqlExecutor } from '../scheduling/host-state'
import { cannotProveClosure } from './opportunity-purge'
import { byNaturalKey, setLockTimeout, withLockRetry } from './lock-order'
import { purgeClosedOwners } from './opportunity-purge'
import { ownerAfterListing } from './record-owner'
import {
  UNPROVEN_VACANCY_RETENTION_DAYS,
  VACANCY_RETENTION_DAYS,
  isPastRetention,
  vacancyRetentionEnabled,
} from '../retention'
import { revisionPayload, validateObservation } from './record-payload'

/**
 * The observation store (r5 Task 4.5): one source record per (provider, namespace, identity
 * key), its immutable revisions, run membership and the dirty work a new latest revision produces.
 *
 * Every write path starts with `assertOwned` (ADR 2026-10-24, "Operations"): a fenced executor
 * gets `RunFencedError` and its transaction writes nothing. Short READ COMMITTED transactions;
 * records are locked in ascending (namespace, identity key) — the page-write row of the ADR's
 * lock-acquisition table, which this store extends rather than changes.
 *
 * LATEST = MOST RECENTLY OBSERVED (CR-M-2). An observation's time is its run's `started_at` (the
 * fetch, as far as the store can know it). `job_source_record_heads` keeps the time of the
 * observation that set the pointer: a newer-or-equal observation moves the pointer to its
 * revision — content A -> B -> A ends on A — and a strictly older one (a slow run committing after
 * a later one) is stored as a revision and never regresses it. Every move bumps the record's
 * `observation_seq`, which is the dirty-work target version, so it is monotonic per record.
 *
 * `saveObservations` is the tx-level seam; `saveObservationPage` is THE page write (observations
 * + checkpoint, one tx) — since Task 4.6 the run worker's only one (the ledger's `savePage` is gone).
 */

const READ_COMMITTED = { isolationLevel: 'read committed' } as const
/** Attempts to find the record after `ON CONFLICT DO NOTHING` returned no row. */
const RECORD_ATTEMPTS = 3
/** `job_dirty_work.reason` of a moved latest pointer. */
export const SOURCE_REVISION_REASON = 'SOURCE_REVISION'
/** Reason prefix (`:<runId>` follows) of a CLOSED/EXPIRED record listed again, content unchanged. */
export { RECORD_RELISTED_REASON }
/**
 * The most observations one page may write (SR-M-4, CR-M-4): the page holds every record lock
 * until it commits and costs about eight statements per observation. Adapter pages may be larger
 * (an ATS board is one 2 000-item page): the run worker splits those into chunks of at most this
 * many (`chunkPage`, Task 4.6), so a larger page never reaches `saveObservations`.
 */
export const MAX_OBSERVATIONS_PER_PAGE = 500
/** Default `lock_timeout` of the store's own transactions (contention is retried, then typed). */
export const STORE_LOCK_TIMEOUT_MS = 5_000

/** The record could be neither inserted nor read back: a concurrent delete, every attempt. */
export class RecordUnavailableError extends Error {
  readonly code = 'RECORD_UNAVAILABLE' as const

  constructor() {
    super('the source record was neither inserted nor visible after bounded retries')
    this.name = 'RecordUnavailableError'
  }
}

export interface SavedObservation {
  recordId: string
  revisionId: string
  receivedSeq: number
  createdRecord: boolean
  createdRevision: boolean
  /** The revision became the record's latest (and dirty work was enqueued for it). */
  advanced: boolean
  /** A later observation of the same record in the same page followed it (CR-M-3). */
  superseded: boolean
}

type Row = Record<string, unknown>

interface PageContext {
  owned: OwnedRun
  type: unknown
  /** The run's collection cycle, stamped on the dirty work the page produces. */
  cycleId: string | undefined
}

async function pageContext(tx: SqlExecutor, h: RunHandle): Promise<PageContext> {
  const owned = await assertOwned(tx, h)
  const { rows } = await tx.execute(
    sql`SELECT type FROM job_sources WHERE id = ${owned.sourceId}::uuid`,
  )
  const { rows: cycle } = await tx.execute(
    sql`SELECT cycle_id FROM job_collection_runs WHERE id = ${owned.runId}::uuid`,
  )
  const cycleId = cycle[0]?.['cycle_id']
  return { owned, type: rows[0]?.['type'], cycleId: cycleId == null ? undefined : String(cycleId) }
}

/** Step 2: the record's id, inserting it if new. No CTE-visibility assumption. */
async function recordIdFor(
  tx: SqlExecutor,
  o: SourceObservation,
  sourceUrl: string,
  applicationUrl: string | null,
  sourceId: string,
): Promise<{ id: string; created: boolean }> {
  const id = o.identity
  for (let attempt = 1; attempt <= RECORD_ATTEMPTS; attempt += 1) {
    // SR-H-2: stamp the creating source on the NEW row only (ON CONFLICT DO NOTHING keeps the
    // first creator's source_id). The availability resolver reads this column and fails closed
    // when it is NULL — a record created before this writer stays NULL until the backfill.
    const { rows } = await tx.execute(
      sql`INSERT INTO job_source_records (source_type, namespace, identity_kind, identity_key, source_url, application_url, source_id)
          VALUES (${id.provider}::job_source_type, ${id.namespace}, ${id.identityKind}::job_identity_kind,
                  ${id.identityKey}, ${sourceUrl}, ${applicationUrl}, ${sourceId}::uuid)
          ON CONFLICT (source_type, namespace, identity_key) DO NOTHING
          RETURNING id`,
    )
    if (rows[0] !== undefined) return { id: String(rows[0]['id']), created: true }
    // A separate statement: under READ COMMITTED it sees the winner the INSERT waited for.
    const { rows: found } = await tx.execute(
      sql`SELECT id FROM job_source_records
           WHERE source_type = ${id.provider}::job_source_type AND namespace = ${id.namespace}
             AND identity_key = ${id.identityKey}`,
    )
    if (found[0] !== undefined) return { id: String(found[0]['id']), created: false }
  }
  throw new RecordUnavailableError()
}

/** Steps 2–7 for one observation, inside the caller's transaction, ownership already asserted. */
async function writeObservation(
  tx: SqlExecutor,
  { owned, cycleId }: PageContext,
  o: SourceObservation,
): Promise<SavedObservation> {
  const p = revisionPayload(o)
  const record = await recordIdFor(tx, o, p.sourceUrl, p.applicationUrl, owned.sourceId)
  const run = sql`(SELECT started_at FROM job_collection_runs WHERE id = ${owned.runId}::uuid)`

  // 3. Lock the record, THEN read its head in a separate statement (R2-CR-M-1): under READ
  //    COMMITTED a statement that waited for the lock re-checks only the locked row, so a head
  //    joined into the locking statement would be the pre-wait snapshot, and a waiter would act
  //    on the head the lock holder just replaced. A new statement sees what the holder committed.
  const { rows: locked } = await tx.execute(
    sql`SELECT availability::text AS availability FROM job_source_records
         WHERE id = ${record.id}::uuid FOR UPDATE`,
  )
  const wasClosed =
    locked[0]?.['availability'] === 'CLOSED' || locked[0]?.['availability'] === 'EXPIRED'
  const readHead = async () =>
    (
      await tx.execute(
        sql`SELECT latest_revision_id, ${run} >= observed_at AS not_older
              FROM job_source_record_heads WHERE source_record_id = ${record.id}::uuid`,
      )
    ).rows[0]
  let head = await readHead()

  // 4. Content-addressed description, then the immutable revision, both idempotent.
  if (p.description !== null) {
    await tx.execute(
      sql`INSERT INTO job_text_blobs (sha256, text) VALUES (${p.description.sha256}, ${p.description.text})
          ON CONFLICT (sha256) DO NOTHING`,
    )
  }
  const { rows: inserted } = await tx.execute(
    sql`INSERT INTO job_source_record_revisions
          (source_record_id, adapter_version, normalizer_version, content_hash, normalized,
           original_identity, evidence, description_sha256, published_at_raw, published_at)
        VALUES (${record.id}::uuid, ${p.adapterVersion}, ${p.normalizerVersion}, ${p.contentHash},
                ${JSON.stringify(p.normalized)}::jsonb, ${JSON.stringify(p.originalIdentity)}::jsonb,
                ${JSON.stringify(p.evidence)}::jsonb, ${p.description?.sha256 ?? null},
                ${p.publishedAtRaw}, ${p.publishedAt}::timestamptz)
        ON CONFLICT (source_record_id, normalizer_version, content_hash) DO NOTHING
        RETURNING id, received_seq`,
  )
  const revision: Row | undefined =
    inserted[0] ??
    (
      await tx.execute(
        sql`SELECT id, received_seq FROM job_source_record_revisions
             WHERE source_record_id = ${record.id}::uuid AND normalizer_version = ${p.normalizerVersion}
               AND content_hash = ${p.contentHash}`,
      )
    ).rows[0]
  // The record row is locked by this transaction, so its revision cannot vanish in between.
  const revisionId = String((revision as Row)['id'])
  const receivedSeq = Number((revision as Row)['received_seq'])

  // 5. Move the pointer to the most recently observed content; never back to an older observation.
  //    The head is written only under the record lock, so a first-observation race is not
  //    expected; if one happens anyway (a writer outside this module), the claim of the heads
  //    primary key loses with no row, and the head is re-read and treated as existing.
  let targetVersion = 0
  if (head === undefined) {
    const { rows: first } = await tx.execute(
      sql`INSERT INTO job_source_record_heads (source_record_id, latest_revision_id, observed_at, observation_seq)
          VALUES (${record.id}::uuid, ${revisionId}::uuid, ${run}, 1)
          ON CONFLICT (source_record_id) DO NOTHING
          RETURNING observation_seq`,
    )
    if (first[0] !== undefined) targetVersion = 1
    else head = await readHead()
  }
  const latestRevision = head?.['latest_revision_id']
  const notOlder = head === undefined || head['not_older'] === true
  const advanced = notOlder && latestRevision !== revisionId
  if (head !== undefined && notOlder) {
    const { rows: moved } = await tx.execute(
      sql`UPDATE job_source_record_heads
             SET latest_revision_id = ${revisionId}::uuid, observed_at = ${run},
                 observation_seq = observation_seq + ${advanced ? 1 : 0}
           WHERE source_record_id = ${record.id}::uuid
       RETURNING observation_seq`,
    )
    targetVersion = Number(moved[0]?.['observation_seq'])
  }
  // A link is not content: the newest observation moves it without a revision (a source may issue a
  // new one on each search, and the first one seen can go dead). An older observation never does.
  const link = notOlder ? sql`source_url = ${p.sourceUrl}, ` : sql``
  const owner = ownerAfterListing(owned.sourceId)
  await tx.execute(
    advanced
      ? sql`UPDATE job_source_records
               SET latest_revision_id = ${revisionId}::uuid, source_url = ${p.sourceUrl},
                   application_url = ${p.applicationUrl},
                   last_observed_at = clock_timestamp(), updated_at = clock_timestamp(), ${owner}
             WHERE id = ${record.id}::uuid`
      : sql`UPDATE job_source_records
               SET ${link}last_observed_at = clock_timestamp(), updated_at = clock_timestamp(), ${owner}
             WHERE id = ${record.id}::uuid`,
  )

  // 6. Run membership, once per (run, record).
  await tx.execute(
    sql`INSERT INTO job_run_records (run_id, source_record_id, revision_id)
        VALUES (${owned.runId}::uuid, ${record.id}::uuid, ${revisionId}::uuid)
        ON CONFLICT (run_id, source_record_id) DO NOTHING`,
  )

  // 7. Dirty work in the producer's transaction, at the record's new observation sequence. A head
  //    advance matters to both consumers, so it yields one row per partition (S-P2, ADR
  //    2026-11-02 step 3): `reason` is in the unique key, so the pair coexists and each dedups.
  if (advanced)
    for (const reason of [
      SOURCE_REVISION_REASON,
      `${AVAILABILITY_REASON_PREFIX}${SOURCE_REVISION_REASON}`,
    ])
      await enqueueDirty(tx, 'SOURCE_RECORD', record.id, targetVersion, reason, cycleId)
  // S8f: unchanged content of a CLOSED/EXPIRED record does not advance the head, so no
  // SOURCE_REVISION work exists to carry the "seen again" fact to the availability worker. One row
  // per run (the run id is in the reason: the key is unique per reason, and a record may close and
  // reappear many times at the same sequence). Inert until that worker runs behind its flag.
  else if (wasClosed && notOlder)
    await enqueueDirty(
      tx,
      'SOURCE_RECORD',
      record.id,
      targetVersion,
      `${RECORD_RELISTED_REASON}:${owned.runId}`,
      cycleId,
    )
  return {
    recordId: record.id,
    revisionId,
    receivedSeq,
    createdRecord: record.created,
    createdRevision: inserted[0] !== undefined,
    advanced,
    superseded: false,
  }
}

/**
 * Mark a source record CLOSED by the missing-inventory path (r5 Task 4.6 S8c), inside the caller's
 * transaction. The record store owns `job_source_records`, so the availability write lives here
 * rather than in the counter updater. The evidence is `.parse()`d at this trust boundary before it
 * reaches the column (the column default `{}` is not valid evidence by design).
 *
 * Guarded by `availability IS DISTINCT FROM 'CLOSED'` (CR-M-1 / SR-M-1): an already-CLOSED record is
 * neither re-closed nor its evidence/`availability_checked_at` clobbered, and the returned flag lets
 * the caller skip a duplicate opportunity enqueue. The caller must hold the record row lock
 * (`FOR UPDATE`) so a concurrent observation writer cannot re-list the record between read and write.
 */
export async function closeRecordByInventory(
  tx: SqlExecutor,
  recordId: string,
  evidence: AvailabilityEvidence,
): Promise<boolean> {
  const parsed = availabilityEvidenceSchema.parse(evidence)
  const { rows } = await tx.execute(
    sql`UPDATE job_source_records
           SET availability = 'CLOSED'::job_availability,
               availability_evidence = ${JSON.stringify(parsed)}::jsonb,
               availability_checked_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE id = ${recordId}::uuid AND availability IS DISTINCT FROM 'CLOSED'::job_availability
       RETURNING id`,
  )
  if (rows.length === 0) return false
  // Owner 2026-11-25: an opportunity left with no open member goes at detection, in this tx.
  await purgeClosedOwners(tx, recordId)
  return true
}

/**
 * Mark a source record EXPIRED by the WINDOW-drop path (r5 Task 4.6 S8e), inside the caller's
 * transaction; sibling of `closeRecordByInventory` with the same lock discipline (the caller holds
 * `FOR UPDATE`). Only `WINDOW_DROPPED` evidence is accepted, so this can never write CLOSED, and a
 * CLOSED record is never downgraded to EXPIRED (closure is the stronger, evidence-backed state).
 * Guarded by `availability IS DISTINCT FROM 'EXPIRED'`: a repeat neither rewrites the evidence nor
 * lets the caller enqueue twice.
 */
export async function expireRecordByWindow(
  tx: SqlExecutor,
  recordId: string,
  evidence: AvailabilityEvidence,
): Promise<boolean> {
  const parsed = availabilityEvidenceSchema.parse(evidence)
  if (parsed.kind !== 'WINDOW_DROPPED')
    throw new RangeError('expireRecordByWindow: only WINDOW_DROPPED evidence may expire a record')
  const { rows } = await tx.execute(
    sql`UPDATE job_source_records
           SET availability = 'EXPIRED'::job_availability,
               availability_evidence = ${JSON.stringify(parsed)}::jsonb,
               availability_checked_at = clock_timestamp(), updated_at = clock_timestamp()
         WHERE id = ${recordId}::uuid
           AND availability IS DISTINCT FROM 'EXPIRED'::job_availability
           AND availability IS DISTINCT FROM 'CLOSED'::job_availability
       RETURNING id`,
  )
  if (rows.length === 0) return false
  await purgeClosedOwners(tx, recordId)
  return true
}

/**
 * REOPEN a CLOSED or EXPIRED source record observed OPEN again (r5 Task 4.6 S8f), inside the
 * caller's transaction; the reverse of `closeRecordByInventory` / `expireRecordByWindow` with the
 * same lock discipline (the caller holds `FOR UPDATE`). Only `OBSERVED_OPEN` evidence is accepted.
 * Guarded to the two reversible states: an already-OPEN (or UNKNOWN) record is untouched, so a
 * repeat neither rewrites the evidence nor lets the caller enqueue twice. It writes only
 * `job_source_records`: matches and suggestion decisions are not this function's to touch.
 * `listedBy` is the source whose run listed the record (see `ownerAfterListing`).
 */
export async function reopenRecord(
  tx: SqlExecutor,
  recordId: string,
  evidence: AvailabilityEvidence,
  listedBy: string,
): Promise<boolean> {
  const parsed = availabilityEvidenceSchema.parse(evidence)
  if (parsed.kind !== 'OBSERVED_OPEN')
    throw new RangeError('reopenRecord: only OBSERVED_OPEN evidence may reopen a record')
  const { rows } = await tx.execute(
    sql`UPDATE job_source_records
           SET availability = 'OPEN'::job_availability,
               availability_evidence = ${JSON.stringify(parsed)}::jsonb,
               availability_checked_at = clock_timestamp(), updated_at = clock_timestamp(),
               ${ownerAfterListing(listedBy)}
         WHERE id = ${recordId}::uuid
           AND availability IN ('CLOSED'::job_availability, 'EXPIRED'::job_availability)
       RETURNING id`,
  )
  return rows.length > 0
}

/** The page cap, checked before any round trip (security LOW, round 2). */
function assertPageSize(observations: readonly SourceObservation[]): void {
  if (observations.length > MAX_OBSERVATIONS_PER_PAGE)
    throw new RangeError(
      `saveObservations: ${observations.length} observations, at most ${MAX_OBSERVATIONS_PER_PAGE}`,
    )
}

function assertPage(observations: readonly SourceObservation[], type: unknown): void {
  for (const o of observations) {
    validateObservation(o)
    if (o.identity.provider !== type)
      throw new RangeError('saveObservations: an observation of another source type')
  }
}

/** One observation, inside the caller's transaction: `assertOwned` first, then steps 2–7. */
export async function saveObservation(
  tx: SqlExecutor,
  h: RunHandle,
  o: SourceObservation,
): Promise<SavedObservation> {
  const ctx = await pageContext(tx, h)
  assertPage([o], ctx.type)
  return writeObservation(tx, ctx, o)
}

/**
 * A page of observations inside the caller's transaction (`saveObservationPage` calls it):
 * `assertOwned` once, then the records in ascending (namespace, identity key). Only a content that
 * immediately repeats the previous content of the same record is dropped (A, A -> A; A, B, A is
 * written as A, B, A and ends on A); every other content of one record is written, in arrival
 * order, and each but the last is marked `superseded`. shortcut: one round trip per statement (about eight per observation),
 * bounded by MAX_OBSERVATIONS_PER_PAGE; batching would have to keep the per-record lock order.
 */
export async function saveObservations(
  tx: SqlExecutor,
  h: RunHandle,
  observations: readonly SourceObservation[],
  onHeldBack?: () => void,
): Promise<SavedObservation[]> {
  assertPageSize(observations)
  const ctx = await pageContext(tx, h)
  assertPage(observations, ctx.type)
  const saved: SavedObservation[] = []
  const now = new Date()
  // ERN-1: the kill switch gates the intake age skip too; off = intake as before this work.
  const retentionOn = vacancyRetentionEnabled()
  // Owner 2026-11-25 and 2026-12-27: a posting past the age limit of its source is not collected at
  // all, or the nightly sweep would remove it and the next run would bring it back as new. The
  // source is read only when a posting is old enough for the answer to matter.
  const inDoubt = observations.some((o) =>
    isPastRetention(o.normalized.publishedAt, now, UNPROVEN_VACANCY_RETENTION_DAYS),
  )
  const days =
    retentionOn && inDoubt
      ? await sourceRetentionDays(tx, ctx.owned.sourceId)
      : VACANCY_RETENTION_DAYS
  for (const o of byNaturalKey(observations)) {
    if (retentionOn && isPastRetention(o.normalized.publishedAt, now, days)) {
      if (!isPastRetention(o.normalized.publishedAt, now, VACANCY_RETENTION_DAYS)) onHeldBack?.()
      continue
    }
    saved.push(await writeObservation(tx, ctx, o))
  }
  return saved.map((s, i) => ({ ...s, superseded: saved[i + 1]?.recordId === s.recordId }))
}

async function sourceRetentionDays(tx: SqlExecutor, sourceId: string): Promise<number> {
  const { rows } = await tx.execute(
    sql`SELECT ${cannotProveClosure(sql`${sourceId}::uuid`)} AS unproven`,
  )
  return rows[0]?.['unproven'] === true ? UNPROVEN_VACANCY_RETENTION_DAYS : VACANCY_RETENTION_DAYS
}

/** A page, or a chunk of one: `checkpoint: null` adds the counters and keeps the checkpoint. */
export interface PageChunk {
  readonly observations: SavedPage['observations']
  readonly checkpoint: SavedPage['checkpoint'] | null
}

/**
 * Split a page into chunks of at most `max` observations for `saveObservationPage`, keeping every
 * observation of one identity in ONE chunk (so the per-chunk counters add up to the page's) and
 * moving the checkpoint with the LAST chunk only. A page within the cap is one chunk, unchanged.
 *
 * Every chunk is sized BEFORE any is written: an identity with more than `max` observations throws
 * here, so a page is never half-committed and then refused (CR-M-2).
 *
 * THE LIMIT OF CHUNKING (CR-M-1). Each chunk is its own transaction. A crash between chunks keeps
 * the earlier chunks' observations AND their counters on the crashed run; the checkpoint has not
 * moved, so the successor run re-fetches the page and counts all of it. Every run's counters stay
 * true for that run (it did persist what it counts), but summed across the two runs `received`
 * counts the committed chunks twice; the single-transaction path rolled them back instead. Making
 * the successor skip them would mean counting only records new to the run, which changes what
 * `received` means for an ordinary replay too (the pre-fold writer counts a replayed page again,
 * pinned by the Task 4.6 AC 4 characterization), so it is not done here.
 */
export function chunkPage(page: SavedPage, max = MAX_OBSERVATIONS_PER_PAGE): PageChunk[] {
  if (page.observations.length <= max) return [page]
  const groups = new Map<string, SourceObservation[]>()
  for (const o of page.observations) {
    const key = `${o.identity.namespace}\u0000${o.identity.identityKey}`
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [o])
    else group.push(o)
  }
  const chunks: SourceObservation[][] = [[]]
  for (const group of groups.values()) {
    if (group.length > max)
      throw new RangeError(
        `chunkPage: one identity has ${group.length} observations, at most ${max}`,
      )
    const last = chunks.at(-1) as SourceObservation[]
    if (last.length + group.length > max) chunks.push(group)
    else last.push(...group)
  }
  return chunks.map((observations, i) => ({
    observations,
    checkpoint: i === chunks.length - 1 ? page.checkpoint : null,
  }))
}

/**
 * The page's checkpoint and counters, written by the ledger (the run row's one writer). Fences
 * itself (SR-M-1 / CR-M-1): `assertOwned` here, and the ledger's UPDATE repeats the ownership
 * predicate, so no caller can write a run it does not own.
 */
export async function writePageCheckpoint(
  tx: SqlExecutor,
  h: RunHandle,
  page: PageChunk,
  saved: readonly SavedObservation[],
): Promise<void> {
  const owned = await assertOwned(tx, h)
  const records = new Set(saved.map((s) => s.recordId))
  await writePageProgress(tx, h, owned, {
    checkpoint: page.checkpoint,
    received: page.observations.length,
    unique: records.size,
    created: saved.filter((s) => s.createdRecord).length,
    newestPublishedAt: newestPublishedAt(page.observations),
  })
}

/** U2: the newest `publishedAt` among the observations, or null when none carries one. */
export function newestPublishedAt(observations: readonly SourceObservation[]): Date | null {
  let newest: Date | null = null
  for (const o of observations) {
    const at = o.normalized.publishedAt
    if (at != null && (newest === null || at.getTime() > newest.getTime())) newest = at
  }
  return newest
}

export interface PageWriteOptions {
  /** `lock_timeout` of each attempt when no `timeoutMs` budget is given. */
  readonly lockTimeoutMs?: number
  /**
   * The run worker's page-write budget `H` (T7 SR-L-9, "Lease, heartbeat and page writes"): each
   * attempt runs under `statement_timeout` AND `lock_timeout` of this many ms.
   *
   * PER STATEMENT, not per attempt or call: PostgreSQL 16 cannot limit a whole transaction. A
   * heartbeat queued behind an attempt lands once that attempt ends, so the lease holds while an
   * attempt takes less than `L - 2H`. A lock error is retried up to 3 attempts (CR-M-4), and
   * between attempts the transaction is gone, so the heartbeat lands.
   * The run-level bound is the worker's deadline: past `runDeadlineMs + deadlineGraceMs` it ends
   * the run itself, and the next attempt is fenced (`RunFencedError`, never retried).
   */
  readonly timeoutMs?: number
  /**
   * Called when a posting is left out only because its source has not proven a closure yet. This very
   * run can prove one, and then the next run takes the posting: it must get the list again, not a 304.
   */
  readonly onHeldBack?: () => void
}

/** `SET LOCAL statement_timeout` and `lock_timeout` to one budget, bound as parameters. */
async function setPageBudget(tx: SqlExecutor, ms: number): Promise<void> {
  await tx.execute(
    sql`SELECT set_config('statement_timeout', ${`${ms}ms`}, true), set_config('lock_timeout', ${`${ms}ms`}, true)`,
  )
}

/**
 * A whole page in ONE transaction: the observations and the checkpoint commit or roll back
 * together, so a crash re-pays at most the page in flight (ADR "Crash resume"). Retried as a
 * whole on deadlock / serialization / lock timeout (bounded, `withLockRetry`); a fenced run is
 * never retried. This is the production page write (Task 4.6): the worker's context calls it.
 */
export async function saveObservationPage(
  db: MeterDb,
  h: RunHandle,
  page: PageChunk,
  { lockTimeoutMs = STORE_LOCK_TIMEOUT_MS, timeoutMs, onHeldBack }: PageWriteOptions = {},
): Promise<SavedObservation[]> {
  if (timeoutMs !== undefined && !(Number.isSafeInteger(timeoutMs) && timeoutMs > 0))
    throw new RangeError('saveObservationPage: invalid timeout')
  assertPageSize(page.observations)
  return withLockRetry(() =>
    db.transaction(async (tx) => {
      if (timeoutMs === undefined) await setLockTimeout(tx, lockTimeoutMs)
      else await setPageBudget(tx, timeoutMs)
      const saved = await saveObservations(tx, h, page.observations, onHeldBack)
      await writePageCheckpoint(tx, h, page, saved)
      return saved
    }, READ_COMMITTED),
  )
}
