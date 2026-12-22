/** What a meter binding must look like, its limits, and the error the meter raises. No query is here. */

import {
  jobAccountKeySchema,
  jobMeterUnitSchema,
  jobMeterWindowSchema,
  type JobMeterUnit,
  type JobMeterWindow,
} from '@crm/shared'
import { z } from 'zod'
import { JOB_HANDLE_MAX } from '../../database/schema/job-patterns'
import { RUN_ATTEMPT_PREFIX } from '../ownership/run-ownership'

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

export const attemptIdSchema = z
  .string()
  .max(MAX_METERED_ATTEMPT_ID)
  .regex(/[^\s]/, 'attempt id must not be blank')
  // `#` separates the attempt from the request suffix in a reservation key; an attempt id that
  // contained one could prefix-match ANOTHER attempt's keys and settle its reservations.
  .refine((id) => !id.includes('#'), 'attempt id must not contain #')

export const bindingSchema = z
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
