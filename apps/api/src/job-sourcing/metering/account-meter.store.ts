import {
  jobAccountKeySchema,
  jobMeterUnitSchema,
  jobMeterWindowSchema,
  type JobMeterUnit,
  type JobMeterWindow,
} from '@crm/shared'
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { z } from 'zod'
import type * as schema from '../../database/schema'
import { jobAccountMeterReservations, jobAccountMeters } from '../../database/schema'
import { JOB_HANDLE_MAX } from '../../database/schema/job-patterns'
import type { DrizzleTx } from '../../database/types'
import type {
  CollectionContext,
  MeterReservation,
  ReservationResolution,
} from '../providers/reporting-provider'
import { rollWindow } from './meter-window'
import {
  deadAttemptResolution,
  incurredFault,
  isInCurrentWindow,
  planMarkSent,
  planSettlement,
  type SettlementPlan,
  reservationKey,
  reservationKeyPrefix,
} from './meter-transitions'
import { RUN_ATTEMPT_PREFIX, assertOwned } from '../ownership/run-ownership'

/**
 * The Postgres-backed shared account meter (r5 Task 3.5a): the implementation of
 * `CollectionContext.meter` against `job_account_meters` / `job_account_meter_reservations`.
 *
 * ONE BINDING = one (account, attempt, run, cycle). Every unit the account bills in has its own
 * meter row (the schema's key is (account, unit, window)), so request / record / model / money
 * units never share a counter: `windows` names, per unit, which of that unit's meter rows this
 * binding draws on. A unit not named there is refused, never charged to another unit.
 *
 * THE INVARIANTS, AND WHERE EACH ONE LIVES
 *
 * - Spend guard. Every operation takes the meter row lock FIRST (`SELECT … FOR UPDATE`), then
 *   the reservation row. The capacity test is a single conditional `UPDATE` —
 *   `used + reserved + uncertain + cost <= limit` evaluated by Postgres on the locked row — and
 *   the table's own CHECK is the backstop. NULL limit = unlimited, the schema's single meaning.
 *
 *   `reserve` HAS TWO REFUSAL SHAPES, and a caller must handle both (R2-SR-M-1). A refusal by the
 *   CAPACITY test above is `null` — a COST_STOP, never an error, because "the budget is spent" is
 *   a normal outcome the collection loop stops cleanly on. A refusal by the per-unit sanity
 *   ceiling (`MAX_RESERVATION_AMOUNT`) THROWS `INVALID_AMOUNT`, because an amount that large is a
 *   defect in the cost estimate rather than a budget condition, and must be seen rather than
 *   quietly treated as "no room". The ceiling is checked BEFORE the capacity test, so an amount
 *   within the ceiling but over the limit still returns `null` rather than throwing.
 *
 *   The ceiling is also checked BEFORE `db.transaction` is entered, so an over-ceiling amount
 *   opens no transaction, writes no reservation row and leaves no hold behind — it cannot leak
 *   cost into `reserved` on its way out. That is the safe direction, and it is asserted: the unit
 *   cases for the ceiling run against a database double that throws on first contact and assert
 *   it was never touched.
 * - Idempotent attempt reservation, committed before I/O. The reservation key is
 *   `<attemptId>#<unit>#<n>`, where `n` counts this binding's paid requests of that unit. A retry
 *   of the same attempt (a fresh binding, nothing in memory) replays the same keys: a key still
 *   RESERVED is RETURNED as-is (counters unchanged); a key whose request already left (SENT /
 *   UNCERTAIN / USED) or was released is skipped, and the retry's request reserves anew, because
 *   it really is a second paid request.
 *
 *   **ONE LIVE EXECUTOR PER `attemptId` (SR-H-1): ENFORCED for a run-bound binding, a CALLER
 *   PRECONDITION for a runless one.** The replay walk hands back a RESERVED row on the reading
 *   that RESERVED means "the request never left", which is only sound when the executor that took
 *   the row is gone. Measured by the security review of PR #1103, before fencing existed: six
 *   concurrent bindings of one `attemptId` received ONE reservation between them; two each sent a
 *   real request of cost 2 and the meter recorded `used = 2` — N executors cost N x amount and
 *   were charged once, the OVERSPEND direction.
 *
 *   A run-bound binding now carries the run ledger's owner token and fencing epoch (r5 Task 2.5
 *   T3), and every `reserve` / `markSent` / `reconcile` asserts ownership under the run row lock
 *   (`assertBindingOwned`): a second executor of the same attempt holds another token or a
 *   superseded epoch and is refused `RUN_FENCED` before anything is written. Asserted against
 *   real Postgres by `account-meter.fencing.integration.spec.ts` (spend equals charge).
 *
 *   A binding with `runId: null` (not a collection run, e.g. a model call) has no lease to fence
 *   it, so for it the precondition stays the caller's: two concurrent executors must not share an
 *   `attemptId`.
 * - Release only provably unsent cost. RELEASED is legal only from RESERVED. SENT and later can
 *   only become UNCERTAIN (held) or USED. Both of those are also legal straight from RESERVED,
 *   because the collection loop reports a request that threw mid-flight as UNCERTAIN without the
 *   transport having marked it SENT: the direction that errs is toward a hold, never a release.
 *
 *   THE ORDERING THIS RESTS ON, as a contract (SR-M-1 / SPEC-H-1): "provably unsent" is only
 *   provable if `markSent` has COMMITTED before the request is written to the socket. Nothing in
 *   this file can enforce that ordering, so it is enforced where the request is sent: `markSent`
 *   is part of `CollectionContext.meter`, and `collectJsonPages` awaits it immediately before
 *   `fetchText` (r5 Task 3.5b, closing BACKLOG-followups 308's "Nothing can record that a
 *   request left"). A `markSent` that rejects means the request is NOT sent. What remains
 *   outside this store's reach is a caller that bypasses the loop and calls `fetchText` itself.
 * - Exactly-once conversion. A second USED is a no-op; every other move out of a settled state is
 *   refused (`ILLEGAL_TRANSITION`). The hold is released by the STORED amount, never the
 *   caller's. What is converted into `used` is the cost the caller reports as INCURRED
 *   (`reconcile`'s third argument, USED only), or the whole reservation when none is reported.
 *   The incurred cost is bounded by the reservation: more is `AMOUNT_MISMATCH`, refused rather
 *   than clamped, and a second USED that disagrees with the amount already recorded is
 *   `AMOUNT_MISMATCH` too, not a silent no-op. The smallest incurred cost is 1, not 0: the
 *   schema's `used_settled` CHECK refuses a USED row with no cost, so a free request is recorded
 *   as one unit until that CHECK is relaxed by a migration. So `used` is exact for an incurred
 *   cost of 1..reserved and over-recorded by one at zero. A source that reports no cost (every
 *   flat per-request source) is charged its worst case, the whole reservation: for those, `used`
 *   bounds the RESERVATIONS TAKEN, not real spend. It bounds real spend only if the provider never
 *   charges more per request than that reservation, which the store cannot know.
 *
 *   SETTLING BELOW THE RESERVATION IS THE OVERSPEND DIRECTION against the external account (SR-M-1,
 *   measured: a limit of 100, 10 reserved and 1 settled per page permitted 91 pages, 910 worst-case
 *   credits). The difference is freed and may be re-reserved in the same window, on purpose: a
 *   short page is real information. That is only safe when the reported cost is what the provider
 *   billed, so a source must not report one until its billing basis has been OBSERVED (TheirStack's
 *   `billingObservation`). The store cannot tell; it trusts the caller within the reservation.
 * - Window rollover. A meter row is reset in place, lazily, under the same lock, by the first
 *   operation at or after `resets_at`: `used` returns to 0; outstanding `reserved` / `uncertain`
 *   stay, because they are holds of the window they were taken in. When such a reservation later
 *   settles, its reservation row records the spend, and its cost does NOT enter the new window's
 *   `used` (it was W's, and W's counter is gone). A reservation belongs to the current window iff
 *   `reserved_at >= window_started_at`.
 * - Ownership. A binding settles only reservations it could have taken: same meter row (account +
 *   unit), and a key under its own attempt. Anything else is `FOREIGN_RESERVATION`.
 * - Dead attempts. A worker that dies between reserving and settling strands its rows (the
 *   settlement runs in a `finally` a crash never reaches). A run's rows are settled by the ledger
 *   at run end (`settleRunReservations`); `settleDeadAttemptReservations` is the entry point keyed
 *   by ATTEMPT, which also reaches runless rows, and it holds as UNCERTAIN anything it cannot
 *   prove unsent.
 *
 * The clock is the DATABASE's `now()`, the same clock `reserved_at` defaults to, so the window a
 * reservation belongs to is decided by one clock.
 */

export type AccountMeterErrorCode =
  | 'INVALID_BINDING'
  | 'INVALID_AMOUNT'
  | 'UNIT_NOT_BOUND'
  | 'METER_NOT_FOUND'
  | 'AMOUNT_MISMATCH'
  | 'FOREIGN_RESERVATION'
  | 'ILLEGAL_TRANSITION'

export class AccountMeterError extends Error {
  constructor(
    readonly code: AccountMeterErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'AccountMeterError'
  }
}

/**
 * Room left in `attempt_id` (bounded by `JOB_HANDLE_MAX`) for the `#<unit>#<n>` suffix. The
 * longest unit is `USD_MICROS` / `MODEL_CALL` (10 characters), so the suffix is 12 characters
 * plus the ordinal; 32 leaves the ordinal 20 digits, more than any attempt will ever issue.
 */
const KEY_SUFFIX_ROOM = 32
export const MAX_METERED_ATTEMPT_ID = JOB_HANDLE_MAX - KEY_SUFFIX_ROOM

/**
 * SR-M-2 — the per-unit SANITY ceiling on a single reservation amount.
 *
 * `limit_amount IS NULL` means "the provider published no limit", which is the schema's single
 * meaning and must stay that way. It does NOT mean "no sanity bound": with no ceiling, one bad
 * cost estimate against an unlimited meter wrote `reserved = 9007199254740991` — nine billion
 * dollars of held spend on a `USD_MICROS` meter — and the counters are read back as JS numbers,
 * so a second such reservation leaves the representable range before the bigint column objects.
 *
 * These are BUG bounds, not budget decisions, which is why crossing one is an `INVALID_AMOUNT`
 * error and not a `null` COST_STOP: a COST_STOP tells the caller "no room, stop cleanly", and a
 * cost estimate this size is not a budget condition, it is a defect to be seen. Each is orders of
 * magnitude above any real single request, so a correct caller never meets one:
 *
 * - `REQUEST` / `MODEL_CALL`: one paid request, or the model calls one request fans out into.
 * - `RECORD`: per-returned-record credits; the largest documented page of the sources in Task 3.5b
 *   is 50 records (TheirStack's `limit` maximum), so 100k is four orders of magnitude of headroom.
 * - `USD_MICROS`: 1e6 micros = USD 1, so this is USD 1,000 for ONE request.
 */
export const MAX_RESERVATION_AMOUNT: Readonly<Record<JobMeterUnit, number>> = {
  REQUEST: 10_000,
  RECORD: 100_000,
  MODEL_CALL: 10_000,
  USD_MICROS: 1_000_000_000,
}

const attemptIdSchema = z
  .string()
  .max(MAX_METERED_ATTEMPT_ID)
  .regex(/[^\s]/, 'attempt id must not be blank')
  // `#` separates the attempt from the request suffix in a reservation key; an attempt id that
  // contained one could prefix-match ANOTHER attempt's keys and settle its reservations.
  .refine((id) => !id.includes('#'), 'attempt id must not contain #')

const bindingSchema = z
  .object({
    accountKey: jobAccountKeySchema,
    windows: z
      .partialRecord(jobMeterUnitSchema, jobMeterWindowSchema)
      .refine((w) => Object.keys(w).length > 0, 'at least one unit must be metered'),
    attemptId: attemptIdSchema,
    cycleId: z.uuid(),
    runId: z.uuid().nullable(),
    ownerToken: z.string().min(1).max(JOB_HANDLE_MAX).nullish(),
    fencingEpoch: z.number().int().positive().nullish(),
  })
  .refine(
    // r5 Task 2.5 T3: a binding bound to a run is FENCED -- it must carry the run's owner token and
    // epoch -- and a binding with no run carries neither. There is no third state: an unfenced
    // run-bound binding is exactly the SR-H-1 hole.
    (b) =>
      b.runId === null
        ? b.ownerToken == null && b.fencingEpoch == null
        : b.ownerToken != null && b.fencingEpoch != null,
    {
      message: 'a run-bound binding carries its owner token and epoch, and only it does',
      path: ['ownerToken'],
    },
  )
  .refine(
    // r5 Task 2.5 T7: a RUN attempt (the ledger's `run-` ids) without its run id would skip the
    // fencing above and leave reservations the end-of-run settlement (by run id) never reaches.
    // NULL stays legal only for reservations that are not a collection run (e.g. a model call).
    (b) => b.runId !== null || !b.attemptId.startsWith(RUN_ATTEMPT_PREFIX),
    { message: 'a run attempt binding names its run', path: ['runId'] },
  )

export interface AccountMeterBinding {
  /** A credential-free account identity, e.g. `jsearch:rapidapi-main`. */
  accountKey: string
  /** Per billed unit, which window's meter row this binding draws on. */
  windows: Partial<Record<JobMeterUnit, JobMeterWindow>>
  /** The run's attempt id — stable across retries of the same attempt. */
  attemptId: string
  cycleId: string
  /** NULL for a reservation that is not a collection attempt (e.g. a model call). */
  runId: string | null
  /**
   * r5 Task 2.5 T3: the run ledger's owner token and fencing epoch of `runId`, REQUIRED when
   * `runId` is set and absent otherwise. Every `reserve` / `markSent` / `reconcile` of a run-bound
   * binding asserts, in its own transaction, that this executor still owns the run; a fenced-out
   * executor is refused with `RunFencedError` before anything is written.
   */
  ownerToken?: string | null
  fencingEpoch?: number | null
}

/**
 * The port the collection loop sees, whole: `markSent` is part of `CollectionContext.meter`
 * (the loop calls it as the request leaves), so this store implements the port and nothing more.
 *
 * `reserve` refuses in TWO shapes, and a caller handles both: `null` when the capacity test
 * refuses (a COST_STOP), and a THROWN `INVALID_AMOUNT` when the amount is above the per-unit
 * sanity ceiling (`MAX_RESERVATION_AMOUNT`) — a defect in the estimate, not a budget condition.
 * A run-bound binding may also throw `RunFencedError` once its executor no longer owns the run.
 */
export type AccountMeter = Readonly<CollectionContext['meter']>

export type MeterDb = NodePgDatabase<typeof schema>

type MeterRow = typeof jobAccountMeters.$inferSelect
type ReservationRow = typeof jobAccountMeterReservations.$inferSelect

export function createAccountMeter(db: MeterDb, rawBinding: AccountMeterBinding): AccountMeter {
  const parsed = bindingSchema.safeParse(rawBinding)
  if (!parsed.success) {
    throw new AccountMeterError(
      'INVALID_BINDING',
      `the meter binding is invalid: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
    )
  }
  const binding = parsed.data
  /**
   * Next request ordinal per unit.
   *
   * SR-H-1 — NOT an optimisation, whatever an earlier edition of this comment said. It is load
   * bearing: it is what stops two concurrent paid requests OF THIS BINDING from computing the
   * same ordinal and the second one "finding" the first's RESERVED row. Delete it and
   * `concurrent paid requests on ONE binding never share a reservation` starts failing, with
   * three requests sharing one hold.
   *
   * What it does NOT do, and cannot: it is per process. Two bindings in two processes carrying
   * the same `attemptId` each start at ordinal 1. For a run-bound binding the cross-process half
   * is `assertBindingOwned` (the second executor is fenced out); for a runless binding it is the
   * caller's precondition — see the file docblock.
   */
  const nextOrdinal = new Map<JobMeterUnit, number>()

  function windowOf(unit: JobMeterUnit): JobMeterWindow {
    const window = binding.windows[unit]
    if (window === undefined) {
      throw new AccountMeterError('UNIT_NOT_BOUND', `this binding does not meter ${unit}`)
    }
    return window
  }

  /**
   * r5 Task 2.5 T3 — the cross-process half of SR-H-1. A run-bound binding asserts, under the
   * run row lock, that its executor still owns the run; a second live executor of the same attempt
   * holds another token or a superseded epoch and is refused here, before a reservation is taken,
   * marked sent or settled. Returns the asserted run id (what `reserve` writes as `run_id`), or
   * null for a binding with no run. The run must spend on THIS binding's account: a binding naming
   * another account than its run's is refused, so a run's reservations are always on the meters
   * the end-of-run settlement locks.
   */
  async function assertBindingOwned(tx: DrizzleTx): Promise<string | null> {
    if (binding.runId === null) return null
    const owned = await assertOwned(tx, {
      runId: binding.runId,
      ownerToken: binding.ownerToken as string,
      fencingEpoch: binding.fencingEpoch as number,
    })
    if (owned.accountKey !== binding.accountKey) {
      throw new AccountMeterError(
        'INVALID_BINDING',
        'the binding names another account than its run',
      )
    }
    return owned.runId
  }

  /** Lock the meter row, then apply a due window reset in place. Returns the current row. */
  async function lockMeter(tx: DrizzleTx, where: SQL | undefined): Promise<MeterRow> {
    // FOR UPDATE, not FOR SHARE: a share lock would let two reservers both pass the capacity test.
    // GATED, so do not delete the assertion that gates it: the unit spec records the lock mode
    // ("the peek reads only the meter id, and both row locks are FOR UPDATE") and the integration
    // spec's multi-worker exhaustion case — N reservers, room for K, exactly K succeed — fails
    // outright without this lock. R4-SR-M-2: this line carried a `Stryker disable` whose reason
    // ("observable only under real concurrency") stopped being true the moment that unit
    // assertion existed, so the directive was removed rather than left to hide a live mutant.
    const [meter] = await tx.select().from(jobAccountMeters).where(where).for('update')
    if (meter === undefined) {
      throw new AccountMeterError(
        'METER_NOT_FOUND',
        'no meter row exists for this account, unit and window',
      )
    }
    return rollIfDue(tx, meter)
  }

  async function reserve(unit: JobMeterUnit, amount: number): Promise<MeterReservation | null> {
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new AccountMeterError('INVALID_AMOUNT', 'a reservation amount is a positive integer')
    }
    // SR-M-2: the bound applies whatever the meter's limit is, because an unlimited meter is
    // exactly the case that had no ceiling at all. Checked before the unit is resolved to a
    // window so that an absurd amount is refused identically for a bound and an unbound unit.
    const ceiling = MAX_RESERVATION_AMOUNT[unit]
    if (amount > ceiling) {
      throw new AccountMeterError(
        'INVALID_AMOUNT',
        `a single ${unit} reservation of ${amount} exceeds the sanity ceiling of ${ceiling}`,
      )
    }
    const window = windowOf(unit)

    return db.transaction(async (tx) => {
      const meter = await lockMeter(
        tx,
        and(
          eq(jobAccountMeters.accountKey, binding.accountKey),
          eq(jobAccountMeters.unit, unit),
          eq(jobAccountMeters.window, window),
        ),
      )
      // Lock order (ADR lock-acquisition table): meter -> run -> reservation.
      const runId = await assertBindingOwned(tx)

      /**
       * Replay walk: reuse a still-RESERVED key, skip keys whose request already left.
       *
       * CR-M-4 — one SELECT per ordinal, inside the transaction that holds the account-wide
       * meter row lock, so every worker on this account queues behind the walk.
       *
       * WHAT BOUNDS IT: the walk visits one row per paid request of this attempt that has ALREADY
       * departed, on this meter. That is `k`, the paid requests of a single collection attempt,
       * which the collection loop bounds by its page budget and its deadline — a run that cannot
       * finish is cut by the deadline, not by the meter — so `k` is tens, not thousands.
       *
       * HOW OFTEN IT RUNS (R2-CR-M-2, correcting an earlier edition of this comment that claimed
       * "at most once per binding"): `nextOrdinal` advances only on a successful reservation or a
       * reuse. The two refusal paths return or throw BEFORE it is set — a COST_STOP returns `null`
       * when the capacity test refuses, and `AMOUNT_MISMATCH` throws — so after either, the next
       * `reserve` on this binding re-walks from the same ordinal. The walk is therefore O(k) per
       * reserve in the worst case and O(1) once a reservation has succeeded, not O(k) once.
       * Re-walking after a COST_STOP is cheap in the case that matters, because a COST_STOP
       * normally ends the attempt rather than being retried.
       *
       * It stays a loop because `k` is small and the round trips are the cheapest part of a
       * transaction that already holds the meter row lock; a single ordered `starts_with` range
       * query would be an optimisation, not a correctness fix. (An earlier edition justified the
       * loop by its per-ordinal `FOR UPDATE` serialising racing bindings. That was decorative:
       * the meter row lock taken above already serialises every binding on this meter for the
       * whole transaction, so no two walks on one meter overlap.) Revisit if a source ever bills
       * per page over a long cursor walk.
       */
      let ordinal = nextOrdinal.get(unit) ?? 1
      for (;;) {
        const key = reservationKey(binding.attemptId, unit, ordinal)
        const [existing] = await tx
          .select()
          .from(jobAccountMeterReservations)
          .where(
            and(
              eq(jobAccountMeterReservations.meterId, meter.id),
              eq(jobAccountMeterReservations.attemptId, key),
            ),
          )
          .for('update')
        if (existing === undefined) break
        if (existing.status === 'RESERVED') {
          if (existing.amount !== amount) {
            throw new AccountMeterError(
              'AMOUNT_MISMATCH',
              `a retry asked ${amount} for a request reserved at ${existing.amount}`,
            )
          }
          nextOrdinal.set(unit, ordinal + 1)
          return { id: existing.id, unit, amount: existing.amount }
        }
        ordinal += 1
      }

      // The capacity test, evaluated by Postgres on the locked row.
      const charged = await tx
        .update(jobAccountMeters)
        .set({
          reserved: sql`${jobAccountMeters.reserved} + ${amount}`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(jobAccountMeters.id, meter.id),
            or(
              isNull(jobAccountMeters.limitAmount),
              sql`${jobAccountMeters.used} + ${jobAccountMeters.reserved} + ${jobAccountMeters.uncertain} + ${amount} <= ${jobAccountMeters.limitAmount}`,
            ),
          ),
        )
        .returning({ id: jobAccountMeters.id })
      if (charged.length === 0) return null

      const [created] = await tx
        .insert(jobAccountMeterReservations)
        .values({
          meterId: meter.id,
          attemptId: reservationKey(binding.attemptId, unit, ordinal),
          // The id of the run row `assertOwned` locked, never caller input (ADR T3).
          runId,
          cycleId: binding.cycleId,
          amount,
        })
        .returning({ id: jobAccountMeterReservations.id })
      if (created === undefined) throw new Error('the reservation insert returned no row')
      nextOrdinal.set(unit, ordinal + 1)
      return { id: created.id, unit, amount }
    })
  }

  const foreign = () =>
    new AccountMeterError('FOREIGN_RESERVATION', 'this binding does not own that reservation')

  /**
   * The checks a claim must pass before any query: a reservation id is a uuid, and its unit is one
   * this binding meters. Returns the window of that unit's meter row.
   */
  function claimedWindow(claim: MeterReservation): JobMeterWindow {
    const window = binding.windows[claim.unit]
    if (window === undefined || !z.uuid().safeParse(claim.id).success) throw foreign()
    return window
  }

  /**
   * Lock (meter, then reservation) for a reservation this binding owns. The meter is found
   * through the reservation, but the lock ORDER is still meter-first, the same order `reserve`
   * takes, so the two can never deadlock against each other.
   */
  async function lockOwned(
    tx: DrizzleTx,
    claim: MeterReservation,
    window: JobMeterWindow,
  ): Promise<{ meter: MeterRow; row: ReservationRow }> {
    // Only the meter id, deliberately: this read runs BEFORE the ownership predicate below has
    // been applied, so it must not pull another attempt's reservation row into this process.
    // Asserted in the unit spec ("the peek reads only the meter id ...").
    const [peek] = await tx
      .select({ meterId: jobAccountMeterReservations.meterId })
      .from(jobAccountMeterReservations)
      .where(eq(jobAccountMeterReservations.id, claim.id))
    if (peek === undefined) throw foreign()

    const meter = await lockMeter(
      tx,
      and(
        eq(jobAccountMeters.id, peek.meterId),
        eq(jobAccountMeters.accountKey, binding.accountKey),
        eq(jobAccountMeters.unit, claim.unit),
        eq(jobAccountMeters.window, window),
      ),
    ).catch((error: unknown) => {
      // MEASURED, not assumed: applying this mutant by hand fails 2 unit tests ("an error that
      // merely LOOKS like METER_NOT_FOUND ..." and "a plain failure inside the meter lock ...").
      // The gate still reports it Survived because its per-test coverage attribution does not
      // select those two, whose assertions are on a REJECTION. Suppressed with that measurement
      // rather than left red; the behaviour is covered, the gate's selection is what is not.
      // Stryker disable next-line ConditionalExpression: killed by 2 unit tests under hand-mutation, gate attribution misses rejection tests
      if (error instanceof AccountMeterError && error.code === 'METER_NOT_FOUND') throw foreign()
      throw error
    })
    // Lock order (ADR lock-acquisition table): meter -> run -> reservation.
    await assertBindingOwned(tx)
    const [row] = await tx
      .select()
      .from(jobAccountMeterReservations)
      .where(
        and(
          eq(jobAccountMeterReservations.id, claim.id),
          eq(jobAccountMeterReservations.meterId, meter.id),
          // SQL evaluated by Postgres; a mocked query applies no predicate at all, so the mutant
          // returns the same rows as the original.
          // Verified by the ownership block of the integration spec (seven crafted attempt ids,
          // all refused) and by the two-account cases, where the companion `accountKey` predicate
          // above is the deciding one.
          // Stryker disable next-line StringLiteral: SQL predicate, evaluated only by Postgres
          sql`starts_with(${jobAccountMeterReservations.attemptId}, ${reservationKeyPrefix(binding.attemptId, claim.unit)})`,
        ),
      )
      // FOR UPDATE, not FOR SHARE: a share lock would admit two settlers of one reservation.
      .for('update')
    if (row === undefined) throw foreign()
    return { meter, row }
  }

  const illegal = (from: string, to: string) =>
    new AccountMeterError('ILLEGAL_TRANSITION', `a ${from} reservation cannot become ${to}`)

  async function markSent(claim: MeterReservation): Promise<void> {
    const window = claimedWindow(claim)
    await db.transaction(async (tx) => {
      const { row } = await lockOwned(tx, claim, window)
      const plan = planMarkSent(row.status)
      if (plan === 'noop') return
      if (plan === 'illegal') throw illegal(row.status, 'SENT')
      await tx
        .update(jobAccountMeterReservations)
        .set({ status: 'SENT', sentAt: sql`now()` })
        .where(eq(jobAccountMeterReservations.id, row.id))
    })
  }

  async function reconcile(
    claim: MeterReservation,
    resolution: ReservationResolution,
    incurred?: number,
  ): Promise<void> {
    const window = claimedWindow(claim)
    if (incurred !== undefined) {
      // Before any query: a cost that is not a whole non-negative number, or that accompanies a
      // resolution which has no known cost to report, is a defect in the caller.
      // At least 1, not 0: the table's `used_settled` CHECK is "a USED reservation has settled,
      // WITH cost" (`used_amount > 0`), so a zero settlement cannot be written. Relaxing that
      // CHECK is a production migration and not this store's decision; until it is made, a
      // caller reporting a free request must say 1 (the smallest representable cost), which
      // errs toward over-recording by one unit and never toward the worst case.
      if (!Number.isSafeInteger(incurred) || incurred < 1) {
        throw new AccountMeterError(
          'INVALID_AMOUNT',
          'the incurred cost must be a whole number of units, at least 1',
        )
      }
      if (resolution !== 'USED') {
        throw new AccountMeterError(
          'INVALID_AMOUNT',
          `an incurred cost belongs to a USED settlement, not ${resolution}`,
        )
      }
    }
    await db.transaction(async (tx) => {
      const { meter, row } = await lockOwned(tx, claim, window)
      const plan = planSettlement(
        row.status,
        resolution,
        isInCurrentWindow(meter.windowStartedAt, row.reservedAt),
      )
      const fault = incurredFault(plan.kind, incurred, row.amount, row.usedAmount)
      if (fault === 'EXCEEDS_RESERVATION') {
        throw new AccountMeterError(
          'AMOUNT_MISMATCH',
          `the incurred cost ${incurred} exceeds the reserved ${row.amount}`,
        )
      }
      if (fault === 'CONTRADICTS_SETTLEMENT') {
        throw new AccountMeterError(
          'AMOUNT_MISMATCH',
          `the reservation already settled at ${row.usedAmount}, not ${incurred}`,
        )
      }
      // Same measured case as the meter-lock catch above: applying this mutant by hand fails 2
      // unit tests (the two refused-transition cases), because a no-op that always returns stops
      // them throwing. The gate does not select them for the same reason — they assert on a
      // rejection. The no-op's own positive case ("writes nothing at all") is kept above.
      // Stryker disable next-line ConditionalExpression: killed by 2 unit tests under hand-mutation, gate attribution misses rejection tests
      if (plan.kind === 'noop') return
      // Forcing this true makes every settlement throw. Nothing in UNIT scope notices, because
      // the no-op above returns first and every other unit case is itself a refusal — the one
      // case that would notice is an apply-path test, and adding one measurably costs 20
      // unassertable survivors in the payload lines below (see the note in the unit spec where
      // that test was removed). Legal settlements are asserted by counter VALUES, every
      // transition and both hold counters, in the integration spec.
      //
      // MEASURED by the code review of PR #1103, and written here because a figure that lives only
      // in a review thread dies with it: forcing this branch true passes the whole unit suite and
      // fails 18 of the 48 integration cases. That ratio is the point — it is the number that says
      // the apply path is guarded by value where a double cannot reach it.
      // Stryker disable next-line ConditionalExpression: forcing it true fails 18 of 48 integration tests and 0 of the unit suite
      if (plan.kind === 'illegal') throw illegal(row.status, resolution)

      await applySettlement(tx, meter.id, row, plan, resolution, incurred)
    })
  }

  return { reserve, reconcile, markSent }
}

/**
 * The database clock (`now()`, the transaction's start) -- the same clock `reserved_at` defaults to,
 * so the window a reservation belongs to is decided by one clock.
 */
async function dbNow(tx: DrizzleTx): Promise<Date> {
  // This is the SQL text itself — any other string is either a syntax error Postgres rejects or
  // a different clock, and a unit double supplies the rows whatever the text says, so no unit
  // test can distinguish it.
  // Verified by the window-rollover block of account-meter.store.integration.spec.ts, which
  // rolls a real meter against the real server clock.
  // Stryker disable next-line StringLiteral: SQL text, only Postgres can evaluate it
  const { rows } = await tx.execute<{ now: Date }>(sql`SELECT now() AS now`)
  const now = rows[0]?.now
  return now instanceof Date ? now : new Date(String(now))
}

/** Apply a due window reset in place to a meter row the caller has LOCKED. Returns the current row. */
async function rollIfDue(tx: DrizzleTx, meter: MeterRow): Promise<MeterRow> {
  const next = rollWindow(meter.window, meter.resetsAt, await dbNow(tx))
  // The roll's real effect (`used` back to 0, the bounds advanced) is asserted by VALUES in the
  // integration spec's rollover block; forcing this arm FALSE — rolling a window that is not
  // due — is caught by 6 unit tests. R4-SR-M-2: a `disable next-line` here blanket-covered that
  // killable arm too, which is lost signal, so it was removed.
  if (next === null) return meter
  // Hoisted out of the `.set({ ... })` below rather than written inline, which is the workaround
  // backlog 315 names: a `Stryker disable` is not honoured inside a method chain, so a line that
  // genuinely needs one has to be a statement. The clock text itself is SQL — only Postgres
  // evaluates it, and a database double is handed the object whatever it says.
  // Stryker disable next-line StringLiteral: SQL text, only Postgres evaluates it
  const touchedAt = sql`now()`
  const [rolled] = await tx
    .update(jobAccountMeters)
    .set({
      used: 0,
      windowStartedAt: next.windowStartedAt,
      resetsAt: next.resetsAt,
      updatedAt: touchedAt,
    })
    .where(eq(jobAccountMeters.id, meter.id))
    .returning()
  // The ROLLED row, so the caller sees the advanced bounds; `meter` is the pre-roll fallback for
  // the case the UPDATE matched nothing. A double cannot tell the two apart, because it returns
  // the same row object either way; what distinguishes them is a real UPDATE, and the integration
  // spec's "a reconcile can itself be the first operation of W+1 and still accounts to W" case is
  // what fails if the stale row is returned, because the window decision reads its start instant.
  // Stryker disable next-line LogicalOperator: needs a really-updated row, verified by the integration rollover cases
  return rolled ?? meter
}

/**
 * Write one legal settlement (`plan.kind === 'apply'`) under the meter and reservation locks.
 * The STORED amount releases the hold, never the caller's claim. What is CONVERTED is the cost
 * actually incurred when the caller reported one (already bounded by the amount), else the whole
 * reservation.
 */
async function applySettlement(
  tx: DrizzleTx,
  meterId: string,
  row: ReservationRow,
  plan: Extract<SettlementPlan, { kind: 'apply' }>,
  resolution: ReservationResolution,
  incurred: number | undefined,
): Promise<void> {
  const amount = row.amount
  const converted = incurred ?? amount
  const hold =
    plan.releaseFrom === 'uncertain' ? jobAccountMeters.uncertain : jobAccountMeters.reserved

  await tx
    .update(jobAccountMeters)
    .set({
      [plan.releaseFrom]: sql`${hold} - ${amount}`,
      ...(plan.addUncertain ? { uncertain: sql`${jobAccountMeters.uncertain} + ${amount}` } : {}),
      ...(plan.addUsed ? { used: sql`${jobAccountMeters.used} + ${converted}` } : {}),
      updatedAt: sql`now()`,
    })
    .where(eq(jobAccountMeters.id, meterId))

  await tx
    .update(jobAccountMeterReservations)
    .set({
      status: resolution,
      ...(plan.stampSent ? { sentAt: row.sentAt ?? sql`now()` } : {}),
      ...(plan.stampSettled ? { settledAt: sql`now()` } : {}),
      ...(plan.recordUsed ? { usedAmount: converted } : {}),
    })
    .where(eq(jobAccountMeterReservations.id, row.id))
}

// ---------------------------------------------------------------------------
// End-of-run settlement (r5 Task 2.5 T3; ADR "End-of-run settlement")
// ---------------------------------------------------------------------------

/**
 * `lockAccountMeters(tx, accountKey)`: lock EVERY meter row of one account, by `id`, and apply each
 * row's due window roll -- the meter step of `finish` and recovery in the lock-acquisition table.
 * A synthetic `#source:` key has no meter rows, so the map is empty for an unmetered source.
 */
export async function lockAccountMeters(
  tx: DrizzleTx,
  accountKey: string,
): Promise<ReadonlyMap<string, MeterRow>> {
  const rows = await tx
    .select()
    .from(jobAccountMeters)
    .where(eq(jobAccountMeters.accountKey, accountKey))
    .orderBy(jobAccountMeters.id)
    .for('update')
  const locked = new Map<string, MeterRow>()
  for (const row of rows) locked.set(row.id, await rollIfDue(tx, row))
  return locked
}

/** The end-of-run resolution of an open reservation (ADR table): unsent is released, else spent. */
export function endOfRunResolution(
  status: 'RESERVED' | 'SENT' | 'UNCERTAIN',
): ReservationResolution {
  return status === 'RESERVED' ? 'RELEASED' : 'USED'
}

/**
 * `settleRunReservations(tx, runId, meters)`: settle every OPEN reservation of a run that is being
 * made terminal (the caller holds its run row) or already is (the sweep), under meter locks the
 * caller already holds. It is not `reconcile`: it asserts no live run, because the run is ending.
 *
 *   RESERVED  -> RELEASED   provably unsent: `markSent` serializes against the run row lock
 *   SENT      -> USED       may have been billed; counted at the full reservation
 *   UNCERTAIN -> USED       the adapter could not tell; counted at the full reservation
 *
 * So no `UNCERTAIN` hold outlives its run. A reservation on a meter the caller did not lock is an
 * invariant breach (the meter binding refuses a window from another account than its run's), and
 * throws rather than settling outside the lock order. Returns how many were settled.
 */
export async function settleRunReservations(
  tx: DrizzleTx,
  runId: string,
  meters: ReadonlyMap<string, MeterRow>,
): Promise<number> {
  const open = await tx
    .select()
    .from(jobAccountMeterReservations)
    .where(
      and(
        eq(jobAccountMeterReservations.runId, runId),
        inArray(jobAccountMeterReservations.status, ['RESERVED', 'SENT', 'UNCERTAIN']),
      ),
    )
    .orderBy(jobAccountMeterReservations.id)
    .for('update')
  for (const row of open) {
    const meter = meters.get(row.meterId)
    if (meter === undefined) {
      throw new Error(
        `settleRunReservations: reservation ${row.id} is on a meter that is not locked`,
      )
    }
    const resolution = endOfRunResolution(row.status as 'RESERVED' | 'SENT' | 'UNCERTAIN')
    const plan = planSettlement(
      row.status,
      resolution,
      isInCurrentWindow(meter.windowStartedAt, row.reservedAt),
    )
    if (plan.kind !== 'apply') throw new Error(`settleRunReservations: ${row.status} cannot end`)
    await applySettlement(tx, meter.id, row, plan, resolution, undefined)
  }
  return open.length
}

// ---------------------------------------------------------------------------
// Dead-attempt settlement (BACKLOG-followups 308: "a crashed worker strands a reservation")
// ---------------------------------------------------------------------------

export interface DeadAttemptSettlement {
  /** RESERVED rows proven unsent, whose hold was given back. */
  released: number
  /** RESERVED / SENT rows moved into the `uncertain` hold (counted as spent). */
  held: number
}

/**
 * `settleDeadAttemptReservations(tx, attemptId, meters)`: the recovery entry point for an attempt
 * whose worker died between reserving and settling. It enumerates the attempt's OPEN reservations
 * (keys `<attemptId>#…`; the `#` is what stops `run-1` matching `run-10`) and settles each by
 * `deadAttemptResolution`, under meter locks the caller already holds (`lockAccountMeters`), in the
 * lock order meter -> run -> reservation.
 *
 * PROVABLY UNSENT, the only case released: the row was never marked sent AND its run never
 * transmitted (no reservation of that run carries `sent_at`) AND the run is dead (ended, or its
 * lease expired, which fences its executor out of `markSent`). Everything else is HELD as
 * UNCERTAIN: a SENT row, a RESERVED row of a run that sent anything, and every row with no run,
 * because nothing fences a runless binding and a crash strands RESERVED rows whose request may
 * already be in flight. The error is toward over-counting spent units, never under.
 *
 * A run that is still STARTED with a live lease is not dead: the call throws `ILLEGAL_TRANSITION`
 * and writes nothing. A runless UNCERTAIN hold has no end-of-run settlement to convert it; it stays
 * counted until a later reconcile, by design (fail-safe).
 *
 * Idempotent: a second call finds only UNCERTAIN rows, which it leaves, and reports 0 / 0.
 */
export async function settleDeadAttemptReservations(
  tx: DrizzleTx,
  attemptId: string,
  meters: ReadonlyMap<string, MeterRow>,
): Promise<DeadAttemptSettlement> {
  const parsed = attemptIdSchema.safeParse(attemptId)
  if (!parsed.success) {
    throw new AccountMeterError('INVALID_BINDING', 'the dead attempt id is invalid')
  }
  const ofAttempt = and(
    // Stryker disable next-line StringLiteral: SQL predicate, evaluated only by Postgres
    sql`starts_with(${jobAccountMeterReservations.attemptId}, ${`${attemptId}#`})`,
    inArray(jobAccountMeterReservations.status, ['RESERVED', 'SENT', 'UNCERTAIN']),
  )

  // Run step of the lock order: the attempt's runs, locked, before any reservation row.
  const runIds = (
    await tx
      .selectDistinct({ runId: jobAccountMeterReservations.runId })
      .from(jobAccountMeterReservations)
      .where(ofAttempt)
  )
    .map((r) => r.runId)
    .filter((id): id is string => id !== null)
    .sort()
  const unsentRuns = new Set<string>()
  if (runIds.length > 0) {
    const { rows } = await tx.execute<{ id: string; live: boolean; transmitted: boolean }>(
      sql`SELECT r.id,
                 (r.outcome = 'STARTED' AND r.lease_expires_at > clock_timestamp()) AS live,
                 EXISTS (SELECT 1 FROM job_account_meter_reservations x
                          WHERE x.run_id = r.id AND x.sent_at IS NOT NULL) AS transmitted
            FROM job_collection_runs r
           WHERE r.id IN (${sql.join(
             runIds.map((id) => sql`${id}::uuid`),
             sql`, `,
           )})
           ORDER BY r.id
             FOR UPDATE OF r`,
    )
    for (const run of rows) {
      if (run.live) {
        throw new AccountMeterError(
          'ILLEGAL_TRANSITION',
          `attempt ${attemptId} still has a live run; it is not dead`,
        )
      }
      if (!run.transmitted) unsentRuns.add(run.id)
    }
  }

  const open = await tx
    .select()
    .from(jobAccountMeterReservations)
    .where(ofAttempt)
    .orderBy(jobAccountMeterReservations.id)
    .for('update')
  const result: DeadAttemptSettlement = { released: 0, held: 0 }
  for (const row of open) {
    const meter = meters.get(row.meterId)
    if (meter === undefined) {
      throw new Error(
        `settleDeadAttemptReservations: reservation ${row.id} is on a meter that is not locked`,
      )
    }
    // A run not locked above (a row that appeared since) is not provable, so it is held.
    const provablyUnsent = row.sentAt === null && row.runId !== null && unsentRuns.has(row.runId)
    const resolution = deadAttemptResolution(
      row.status as 'RESERVED' | 'SENT' | 'UNCERTAIN',
      provablyUnsent,
    )
    if (resolution === null) continue
    const plan = planSettlement(
      row.status,
      resolution,
      isInCurrentWindow(meter.windowStartedAt, row.reservedAt),
    )
    if (plan.kind !== 'apply') {
      throw new Error(`settleDeadAttemptReservations: ${row.status} cannot become ${resolution}`)
    }
    await applySettlement(tx, meter.id, row, plan, resolution, undefined)
    if (resolution === 'RELEASED') result.released += 1
    else result.held += 1
  }
  return result
}
