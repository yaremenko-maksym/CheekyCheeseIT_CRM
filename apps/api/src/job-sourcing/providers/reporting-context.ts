/** What a run hands an adapter: fetching, metering, the checkpoint and the deadline. */

import type { JobMeterUnit } from '@crm/shared'
import type { SourceObservation } from '../normalize/observation'
import type { ValidatedCheckpoint } from './reporting-checkpoint'

// ---------------------------------------------------------------------------
// Context and provider
// ---------------------------------------------------------------------------

/** One response body, as the fetch seam delivers it. TEXT, not parsed JSON: byte bounds and
 * egress policy are Task 2.2's; JSON depth and item bounds are ours. */
export interface FetchedText {
  status: number
  bodyText: string
  /** Lowercased header names. `null` for a response that carried none. */
  headers: Readonly<Record<string, string>>
  /** Validator for conditional requests; `null` when the provider sent none. */
  etag: string | null
  /**
   * U6b: true only when the context itself sent the stored validators of this request, so a `304`
   * is the answer to a question it asked. Absent otherwise: a `304` nobody asked for stays a drift.
   */
  conditional?: true
}

/**
 * Backlog 295: one response body as BYTES, with the raw `Content-Type` that declares their
 * charset, so a byte-faithful decoder (the XML port's) decides the encoding. Statuses as `FetchedText`.
 */
export interface FetchedBytes extends Omit<FetchedText, 'bodyText'> {
  bytes: Uint8Array
  contentType: string | null
}

export interface FetchRequest {
  url: string
  method?: 'GET' | 'POST'
  body?: string
  headers?: Readonly<Record<string, string>>
  /**
   * The most response bytes this request may be answered with. Absent, the transport's default
   * (2 MiB) applies; present, the transport honours it up to its own ceiling (10 MiB). A response
   * past it is REFUSED (`PAYLOAD_TOO_LARGE`), never truncated: nothing partial reaches a parser.
   */
  maxBytes?: number
  /** Per-request timeout. Absent, the transport's default (15 s) applies; capped at its ceiling (60 s). */
  timeoutMs?: number
  /**
   * `false`: a redirect is NOT followed — it comes back as its 3xx status, so a caller that checks
   * every URL it fetches (robots, approved hosts) is never taken to one it did not check. Absent,
   * the transport follows redirects within its own allow-list, as before.
   */
  followRedirects?: false
}

export interface MeterReservation {
  id: string
  unit: JobMeterUnit
  amount: number
}

/** How a reservation resolved. The store's own statuses minus the two the caller cannot assert
 * (`RESERVED` is where it starts; `SENT` is the transport's claim, not the loop's). */
export type ReservationResolution = 'USED' | 'RELEASED' | 'UNCERTAIN'

/**
 * Everything the loop needs from the world, as ports. Nothing here is constructed by the loop:
 * accept dependencies, do not create them — which is also what lets the whole loop be tested
 * through its own interface with fakes, rather than from behind it.
 */
export interface CollectionContext {
  /** Run identity. The same four facts `jobCollectionAttemptSchema` stores. */
  run: {
    sourceId: string
    cycleId: string
    attemptId: string
    fencingEpoch: number
  }
  policyVersion: number
  signal: AbortSignal
  /** Hard stop. Checked before every subrequest, so a deadline cannot be overrun by one page. */
  deadline: Date
  now(): Date
  /** Values that must never appear in a report. Redaction happens before anything is reported. */
  secrets: readonly string[]
  fetchText(request: FetchRequest): Promise<FetchedText>
  /**
   * Backlog 295: `fetchText` without the UTF-8 decode, under the same gate. Optional (licensed
   * outside-file edit for the XML feed binding), so a context or test double without it still builds;
   * the XML binding falls back to `fetchText` when it is absent.
   */
  fetchBytes?(request: FetchRequest): Promise<FetchedBytes>
  /**
   * U2: the envelope fingerprint of a decoded response (`envelope-fingerprint.ts`); the run keeps
   * the first one it is given. Optional, so a context that records no metrics need not offer it.
   */
  observeEnvelope?(fingerprint: string): void
  /**
   * U10: the UTF-8 decoded byte count of each fetched page body. Optional.
   */
  observePageBytes?(bytes: number): void
  /**
   * U6b: the collection loop calls this when the run was a FRESH, whole read of a resource that
   * fits one page (exactly one page, exhausted, not resumed). Only such a run's validators may be
   * stored: a 304 then legitimately means the whole resource is unchanged. A paged or resumed run
   * must never be answered "not modified" for page 1 alone. Optional, like `observeEnvelope`.
   */
  observeSinglePage?(): void
  /**
   * Sources-12: which of these identity keys the run's source already holds as a record (read-only).
   * A delta source fetches a detail only for a key NOT in the answer. Optional: a context without
   * it holds nothing, and the source's own per-run cap still bounds what it fetches.
   */
  heldIdentityKeys?(keys: readonly string[]): Promise<ReadonlySet<string>>
  meter: {
    /** RESERVED before any I/O (the store's own ordering). Two refusal paths: it returns `null`
     * when the budget refuses, which is a COST_STOP, not an error; it THROWS (`AccountMeterError`
     * `INVALID_AMOUNT` for an amount that is not a positive integer or is above the per-unit
     * ceiling, `RunFencedError` once the executor no longer owns the run), which is a defect or a
     * lost run, never a budget decision. */
    reserve(unit: JobMeterUnit, amount: number): Promise<MeterReservation | null>
    /**
     * RESERVED -> SENT, called by the loop IMMEDIATELY BEFORE the request leaves the process and
     * AWAITED: the store's "release only provably unsent cost" is only provable if this has
     * COMMITTED before `fetchText` is entered. A rejection means the request was NOT sent, and the
     * loop does not send it.
     */
    markSent(reservation: MeterReservation): Promise<void>
    /**
     * Settles a reservation. `incurred` is the cost the provider ACTUALLY charged, and it is
     * meaningful for `USED` only: omitted, the full reservation is charged (a flat per-request
     * source, whose cost is its reservation). It is BOUNDED BY THE RESERVATION — more than was
     * reserved is a defect in the estimate and the store refuses it rather than clamp it — and at
     * least 1: the store's table refuses a USED reservation with no cost, so a request that cost
     * nothing is reported as 1. An uncertain or released reservation has no known cost to report,
     * so passing one there is refused too.
     *
     * A cost BELOW the reservation frees the difference for re-reservation in the same window. That
     * is the overspend direction against the external account if the reported cost is wrong, so a
     * source reports one only after its billing basis has been observed, never from documentation
     * alone.
     */
    reconcile(
      reservation: MeterReservation,
      resolution: ReservationResolution,
      incurred?: number,
    ): Promise<void>
  }
  checkpoints: {
    load(): Promise<ValidatedCheckpoint | null>
    /**
     * Persist one completed page's observations AND its checkpoint, together, before the loop may
     * continue. One call rather than two because "completed pages and checkpoints persisted before
     * continuing" (AC4) is an ATOMICITY claim: two ports could be called in either order, or one
     * without the other, and the loop would still look right.
     */
    savePage(page: {
      observations: SourceObservation[]
      checkpoint: ValidatedCheckpoint
    }): Promise<void>
  }
  /** Conditional-request cache. A 304 reuses the stored body rather than refetching it. */
  cache: {
    get(key: string): Promise<CachedResponse | null>
    put(key: string, value: CachedResponse): Promise<void>
  }
}

/**
 * One stored response and the validators it can be revalidated with.
 *
 * TWO VALIDATORS, EITHER OF WHICH MAY BE ABSENT. It used to hold only a required `etag`, which is
 * the JSON APIs' habit; feeds very often send `Last-Modified` and no `ETag` at all, and a cache
 * that could only remember an ETag stored nothing for them, so every attempt refetched the whole
 * feed (Task 2.4: "validators saved"). An entry is only ever written when at least one of the two
 * arrived — an entry with neither could never be revalidated, and a 304 is only trusted for a
 * request that carried a validator.
 */
export interface CachedResponse {
  etag: string | null
  /** The `Last-Modified` value, verbatim; absent when the response carried none. */
  lastModified?: string | undefined
  bodyText: string
}

/** SFS U10 (ADR 6a): which posting a detail fetch is for — the record's native id, nothing else. */
export interface DetailTarget {
  readonly nativeId: string
}

/**
 * SFS U10 (ADR 6a, change #9): the outcome of one on-demand detail fetch, judged by status first.
 * `FOUND` carries a built `SourceObservation` — `FOUND.fields` has already gone through
 * `buildNormalizedPosting` (via `buildSourceObservation`), never straight to a store. `GONE` is a
 * 404 (the posting is gone: availability evidence, never retried). `FAILED` counts an attempt. It
 * carries NO message BY DESIGN: a parser's error fragment stays out of logs and persistence.
 */
export type DetailOutcome =
  | { readonly kind: 'FOUND'; readonly observation: SourceObservation }
  | { readonly kind: 'GONE' }
  | {
      readonly kind: 'FAILED'
      readonly code: 'UPSTREAM' | 'PARSE_DRIFT' | 'PAYLOAD_TOO_LARGE'
      readonly status: number
    }
