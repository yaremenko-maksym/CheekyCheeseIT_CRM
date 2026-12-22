import type { JobSourceType } from '@crm/shared'
import type { RunEnding } from '../ownership/job-run-ledger'
import { isRunFenced } from '../ownership/run-ownership'
import {
  type CollectionBatch,
  type CollectionCounts,
  collectionCodeOf,
  type CollectionErrorCode,
  redactText,
  toStoredReportCounts,
} from '../providers/reporting-provider'
import { ContextRefusedError, type RunControl } from './collection-context'

/** How a run ends: the status, counts and message its ledger row gets. No write is here. */

export const ZERO_COUNTS: CollectionCounts = {
  raw: 0,
  normalized: 0,
  invalid: 0,
  quarantined: 0,
  discarded: 0,
}

/** A thrown value's class name, the only part of a foreign error the worker logs. */
export const nameOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e)

/** What one run came to. `finished` is false when the ledger refused the ending (fenced). */
export interface RunReport {
  readonly runId: string
  readonly sourceId: string
  readonly sourceType: JobSourceType
  readonly outcome: RunEnding['outcome']
  readonly errorCode: CollectionErrorCode | null
  readonly finished: boolean
  /** The batch's counts, or null when there was no batch or its summary could not be built. */
  readonly counts: { received: number; invalid: number; normalized: number } | null
}

/**
 * The worker could not set the run up (its row, adapter, host policy). Our own sentence, so the run
 * row may carry it; it never wraps an upstream or exception text.
 */
export class RunSetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RunSetupError'
  }
}

/** The meter binding is refused: the source's meter is not the run's account (AC 13). */
export class MeterBindingRefusedError extends RunSetupError {
  constructor(message: string) {
    super(message)
    this.name = 'MeterBindingRefusedError'
  }
}

const DESIGNED_STOPS: ReadonlySet<string> = new Set(['PAGE_CAP', 'COST_STOP', 'DEADLINE'])
const MESSAGE_MAX = 300

export type Settled =
  | { readonly kind: 'BATCH'; readonly batch: CollectionBatch }
  | { readonly kind: 'THREW'; readonly error: unknown }
  | { readonly kind: 'UNSETTLED' }

/** The summary's counts, or null when the batch's own counts do not balance (AC 5). */
export function summaryCounts(counts: CollectionBatch['counts']): RunReport['counts'] {
  try {
    return toStoredReportCounts(counts)
  } catch {
    return null
  }
}

/**
 * sources-09 (CR-M-1 / SO-E1 / CR-L-1, fix round 1; CR-M-2, fix round 2; backlog 471): what the
 * attempt read and could not keep, split into the three the run row can tell apart — schema-invalid
 * items and discarded pages (`refused`, which the ledger adds to `invalid`), quarantined items
 * (`quarantined`, which it adds to `quarantined`) and the ones OUR OWN page write lost (`lost`,
 * which it adds to `persistence_errors`). Their sum is what the ledger adds to `received`, so
 * exactly one disposition answers for every item: that is the identity the run's two CHECK
 * constraints need.
 *
 * QUARANTINE IS NEVER `refused` (fix round 2, Master A1). A quarantined item (`counts.quarantined`:
 * identity or observation refused, e.g. a title-less or employer-less posting) counted as `invalid`
 * made a source whose every item is quarantined read as SCHEMA_DRIFT. It has its own column now
 * (backlog 471), so such a source stores received = N, quarantined = N, not an empty feed.
 *
 * `discarded` IS NOT A SYNONYM FOR "PERSISTENCE". `discardPageCounts` also runs where `observePage`
 * itself failed (parse drift mid-page) and where a page is dropped on the page cap — the page never
 * reached a database write in either case. So the split is taken from the attempt's OWN error code,
 * which is the failure that stopped the loop and discarded the page, and everything that is not a
 * `PERSISTENCE` failure stays in `refused`, exactly where this code put it before fix round 1.
 *
 * `committedInLostPages` is netted off both (CR-L-1): a page above the store's cap is written in
 * chunks, each its own transaction, so the chunks that committed before one failed are ALREADY in
 * the persisted `received` and must not be counted a second time.
 */
export function refusalOf(
  counts: CollectionCounts,
  errorCode: CollectionErrorCode | null,
  committedInLostPages: number,
): { refused: number; quarantined: number; lost: number } {
  // A committed chunk's observations are part of the page the provider then discarded, so this can
  // only clamp a broken invariant — and the clamp keeps the two increments summing to the third,
  // which a negative `lost` would not (the CHECK would then refuse the whole ending).
  const committed = Math.min(committedInLostPages, counts.discarded)
  const lost = errorCode === 'PERSISTENCE' ? counts.discarded - committed : 0
  return {
    refused: counts.invalid + counts.discarded - committed - lost,
    quarantined: counts.quarantined,
    lost,
  }
}

function cap(text: string, secrets: readonly string[]): string {
  return redactText(text, secrets).slice(0, MESSAGE_MAX)
}

/** How a run ends, from what the adapter returned and what the context saw (ADR "Every way a run ends"). */
export function endingOf(
  settled: Settled,
  state: RunControl['state'],
  secrets: readonly string[],
): RunEnding {
  if (state.closed === 'BANNED') {
    return state.unrecordedBan !== null
      ? {
          outcome: 'FAILED',
          errorCode: 'HOST_BAN_UNRECORDED',
          errorMessage: 'the host refused a request and its ban could not be recorded',
        }
      : {
          outcome: 'FAILED',
          errorCode: state.banCode ?? 'ACCESS_POLICY',
          errorMessage: 'the host refused a request; the run stopped',
        }
  }
  if (state.closed === 'FENCED') {
    // Whatever the adapter returned, a run that lost its lease claims nothing.
    return {
      outcome: 'FAILED',
      errorCode: 'RUN_FENCED',
      errorMessage: 'the run lost its lease (fenced out) before it ended',
    }
  }
  if (settled.kind === 'UNSETTLED' || state.closed === 'DEADLINE') {
    return {
      outcome: 'PARTIAL',
      errorCode: 'DEADLINE',
      errorMessage:
        settled.kind === 'UNSETTLED'
          ? 'the adapter did not settle within the deadline grace'
          : 'the run reached its deadline',
    }
  }
  if (state.pageCapped === true) {
    // Backlog 343 (i): a routine run stopped at its `routinePages` cap ends as the adapter's own page
    // cap does: SUCCEEDED, PARTIAL coverage (pages past the cap were not read), no presence claim.
    // Whatever the adapter made of the refusal is moot. A succeeded run's checkpoint is never
    // inherited, so the next tick re-reads page 1 instead of resuming at page N+1.
    return { outcome: 'SUCCEEDED', errorCode: null, coverage: 'PARTIAL' }
  }
  if (settled.kind === 'THREW') {
    const e = settled.error
    const code = collectionCodeOf(e)
    return {
      outcome: 'FAILED',
      // LEASE_EXPIRED is recovery's alone (`validateEnding` refuses it from a live worker).
      errorCode: code === null || code === 'LEASE_EXPIRED' ? 'ADAPTER_INVARIANT' : code,
      errorMessage:
        e instanceof ContextRefusedError || e instanceof RunSetupError || isRunFenced(e)
          ? cap((e as Error).message, secrets)
          : `the adapter threw ${e instanceof Error ? e.name : typeof e}`,
    }
  }
  const { batch } = settled
  // Backlog 470/472: only a SUCCEEDED batch hands the ledger a coverage claim and its presence.
  if (batch.outcome === 'SUCCEEDED') {
    return {
      outcome: 'SUCCEEDED',
      errorCode: null,
      coverage: batch.coverage,
      ...(batch.present !== undefined && { present: batch.present }),
    }
  }
  if (batch.outcome === 'CANCELLED') {
    return { outcome: 'CANCELLED', errorCode: 'CANCELLED', errorMessage: 'the run was cancelled' }
  }
  const last = [...batch.requests].reverse().find((r) => r.error !== null)?.error ?? null
  const code: CollectionErrorCode =
    last === null || last.code === 'LEASE_EXPIRED' ? 'ADAPTER_INVARIANT' : last.code
  return {
    outcome: DESIGNED_STOPS.has(code) ? 'PARTIAL' : 'FAILED',
    errorCode: code,
    errorMessage:
      last === null ? 'the batch failed without a request error' : cap(last.message, secrets),
  }
}

/** What an abort surfaces as: the closed context's `CANCELLED`, or an aborted fetch's transport error. */
const ABORT_CODES: ReadonlySet<CollectionErrorCode | null> = new Set<CollectionErrorCode | null>([
  'CANCELLED',
  'TRANSIENT_NETWORK',
])

/**
 * Self-heal (2026-12-12): a run a shutdown cancelled ends `CANCELLED / CANCELLED` (neutral, due again
 * soon) when what the aborted adapter answered is what an abort produces: no answer, an uncoded
 * throw, or a `CANCELLED` / `TRANSIENT_NETWORK` (an aborted fetch) batch or coded throw.
 * Only when the shutdown's close came FIRST (BANNED / FENCED / DEADLINE keep their own ending).
 * Fix round 1: an answer with its own verdict (SUCCEEDED, a designed stop, or a real failure such
 * as PARSE_DRIFT / UPSTREAM, batch or coded throw) keeps it; a shutdown must not launder it.
 */
export function shutdownEnding(
  base: RunEnding,
  cut: boolean,
  state: RunControl['state'],
  settled: Settled,
): RunEnding {
  if (!cut || state.closed !== 'CANCELLED') return base
  // What the adapter answered: a batch's own ending, a throw's code (an uncoded throw reads as the
  // abort), or nothing at all (UNSETTLED, or a run cut before its adapter started).
  const answered =
    settled.kind === 'BATCH'
      ? base.errorCode
      : // Stryker disable next-line ConditionalExpression: equivalent, UNSETTLED carries no error, so collectionCodeOf(undefined) is null and reads CANCELLED as well
        settled.kind === 'THREW'
        ? (collectionCodeOf(settled.error) ?? 'CANCELLED')
        : 'CANCELLED'
  if (!ABORT_CODES.has(answered)) return base
  return {
    outcome: 'CANCELLED',
    errorCode: 'CANCELLED',
    errorMessage: 'the worker shut down before the run ended',
  }
}
