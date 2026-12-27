import { randomUUID } from 'node:crypto'
import type { JobMeterUnit } from '@crm/shared'
import {
  type BoundedFetchedBytes,
  type BoundedFetchOptions,
  boundedFetchBytes,
  boundedFetchText,
  transportOptionsFor,
} from '../http/bounded-fetch'
import {
  type StoredValidators,
  conditionalHeadersOf,
  validatorsOf,
} from '../http/stored-validators'
import {
  SourceBlockedError,
  SourceHttpStatusError,
  SourceRateLimitedError,
} from '../http/source-errors'
import type { AccountMeter } from '../metering/account-meter.store'
import type { ClaimedRun, RunMetrics, SavedPage } from '../ownership/job-run-ledger'
import type { RunHandle } from '../ownership/run-ownership'
import {
  type CachedResponse,
  type CollectionContext,
  type CollectionErrorCode,
  type FetchedBytes,
  type FetchedText,
  type FetchRequest,
  type MeterReservation,
  type ValidatedCheckpoint,
  validatedCheckpointSchema,
} from '../providers/reporting-provider'
import type { BanScope } from '../scheduling/host-policy'
import { type HostBan, banTargetOf } from '../scheduling/host-state'

/**
 * THE PRODUCTION `CollectionContext` (r5 Task 2.5 T7; ADR 2026-10-24-job-source-run-ownership.md,
 * T7 and Option A "Stop-on-ban", "Lease, heartbeat and page writes").
 *
 * What it adds to the ports, and why each is HERE rather than trusted to an adapter:
 *
 *  - SEND PERMITS (CR-H-1). For a context bound to a meter, each committed `markSent` grants one
 *    permit and each `fetchText` consumes one; without a permit `fetchText` throws
 *    `NOT_MARKED_SENT` before any I/O. An adapter that forgets the awaited `markSent` is refused by
 *    the context, not trusted to remember. An unmetered context has nothing to mark, so no permit.
 *  - STOP-ON-BAN IN FLIGHT. On the transport's `SourceBlockedError` (403) or
 *    `SourceRateLimitedError` (429) the context LATCHES CLOSED first (SR-M-21), then records the
 *    host ban with a bounded retry, and only then rethrows to the adapter. A closed context refuses
 *    every further `reserve`, `markSent` and `fetchText` in process, before any transaction or I/O
 *    (SR-M-20): the owner pays for the one refused request and nothing after it. A 403 on a type
 *    whose ban scope is `SOURCE` bans nothing (SR-M-24); it still closes this run.
 *  - THE LOCAL LEASE (SR-L-22). Before a permit is consumed or a request marked sent, the context
 *    re-checks a lease deadline it tracks on the MONOTONIC clock (renewed by each successful
 *    heartbeat). A process frozen past `L` sends nothing on a stale permit: it closes as fenced.
 *  - THE DEADLINE. `fetchText` refuses once `deadline` has passed, whatever the adapter checked.
 *
 * `fetchText` is `boundedFetchText` pinned to the adapter's `allowedHosts` for this config, with the
 * request's own options (`transportOptionsFor`: method, headers, body, the declared `maxBytes`).
 * An adapter that declares no hosts is never claimed (`TRANSPORT_NOT_WIRED`).
 *
 * STATUSES (T6). A 2xx is a 200 with its body. A refusal (401 / 403 / 451, 429) is the typed error
 * above, and bans. ANY OTHER status is the adapter's answer, not a failure of ours: it is returned
 * as a response with that status and NO body (the transport cancels it unread), so an adapter's
 * "a detail 404 is an answer" path is reachable and a 5xx is the adapter's `UPSTREAM`, never
 * `TRANSIENT_NETWORK`. There is no retry here or in the transport: a failed request is retried by
 * the next run, on cadence and backoff (T3), so one run never multiplies its requests.
 * U2 METRICS. Each request handed to the transport is counted, with the UTF-8 bytes of the body it
 * returned, the status of the last answered request, and whether any answer carried a validator
 * (the transport's `onValidators`, ADR section 7 step 1: observed, not yet used); `metrics()` is
 * what the worker hands to `finish`.
 * Headers and validators are not surfaced: a response carries no headers and no ETag, so the cache
 * below never holds a validator and no conditional request is sent.
 *
 * LATE BANS (CR-M-6 / SR-L-3). The worker `drain`s the context before it reads `state`, so a ban
 * write still retrying is finished first. A refusal that arrives after the drain (a request still on
 * the wire when the run ended) is nobody's to read any more: its failed write is logged and retried
 * once more after `LATE_BAN_RETRY_MS`, then said to remain unrecorded. Every ban is in
 * `ContextDeps.lateBans` from its first attempt until its last write ended, so a shutdown can wait.
 */

export type ClosedReason = 'BANNED' | 'FENCED' | 'DEADLINE' | 'CANCELLED'

/** A refusal of the production context. `code` is the collection code the run reports. */
export class ContextRefusedError extends Error {
  constructor(
    readonly code: CollectionErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'ContextRefusedError'
  }
}

const CLOSED_CODE: Readonly<Record<ClosedReason, CollectionErrorCode>> = {
  BANNED: 'ACCESS_POLICY',
  FENCED: 'RUN_FENCED',
  DEADLINE: 'DEADLINE',
  CANCELLED: 'CANCELLED',
}

/** The bounded retry of a ban write (SR-M-21): this many attempts, then the run is flagged. */
export const BAN_WRITE_ATTEMPTS = 3

/** The wait after the first failed attempt; the second waits twice as long. */
export const BAN_WRITE_BACKOFF_MS = 500

/** How long after a late ban write failed the context tries it once more (CR-M-6 / SR-L-3). */
export const LATE_BAN_RETRY_MS = 30_000

type Refusal = SourceBlockedError | SourceRateLimitedError

const isRefusal = (error: unknown): error is Refusal =>
  error instanceof SourceBlockedError || error instanceof SourceRateLimitedError

export interface ContextDeps {
  /** The transport. Production: `boundedFetchText`. */
  readonly transport?: ((url: string, opts: BoundedFetchOptions) => Promise<string>) | undefined
  /**
   * Backlog 295: the bytes transport behind `fetchBytes`. Production: `boundedFetchBytes`. Absent
   * while `transport` is given (a test double), the text transport's body is UTF-8 encoded.
   */
  readonly bytesTransport?:
    ((url: string, opts: BoundedFetchOptions) => Promise<BoundedFetchedBytes>) | undefined
  /** T8's `recordHostBan`, bound to the database. */
  readonly recordBan: (ban: HostBan) => Promise<unknown>
  /** The page write (the record store's `saveObservationPage`), with the page-write budget. */
  readonly savePage: (
    h: RunHandle,
    page: SavedPage,
    options: { readonly timeoutMs: number; readonly onHeldBack: () => void },
  ) => Promise<void>
  /** Monotonic milliseconds. Production: `performance.now`. */
  readonly monotonicNow?: (() => number) | undefined
  /** Wall clock, for `ctx.now()`. Production: `new Date()`. */
  readonly now?: (() => Date) | undefined
  /** Where an unrecorded ban is said. Only our own sentences reach it, never exception text. */
  readonly logger?: { error(message: string): void } | undefined
  /**
   * The ban writes not ended yet. A call skips the wait before the late retry and resolves when the
   * ban is written or given up; the owner calls them at shutdown, before the pool closes.
   */
  readonly lateBans?: Set<() => Promise<void>> | undefined
  /** Sources-12: the read-only held-records lookup `ctx.heldIdentityKeys` answers from. */
  readonly heldIdentityKeys?:
    ((keys: readonly string[]) => Promise<ReadonlySet<string>>) | undefined
}

export interface ContextInput {
  readonly run: ClaimedRun
  /** The source's `job_sources.host_key` (a reporting source always has one, or it is not claimed). */
  readonly hostKey: string
  /** The host's merged policy floor (`HostPolicy.floorHours`), for the ban's pause length. */
  readonly floorHours: number
  /** The type's ban scope (SR-M-24); absent bans the host. */
  readonly banScope: BanScope | undefined
  readonly allowedHosts: readonly string[]
  /**
   * U11 (SR-H-1): the most requests this run may send, for a host that declares a request budget
   * (the per-host budget counts a STARTED run as this figure, so the run must not exceed it — the
   * `requestsPerRun`+1-th request, redirect hops included, is refused before any I/O). A positive
   * integer for a budget host; `null` for a host with NO declared budget, where the run is UNLIMITED
   * exactly as before U11 — the ceiling and the per-hop counting are both OFF.
   */
  readonly requestsPerRun: number | null
  /** `null` for an unmetered source: no permit, reservations are local and free. */
  readonly meter: AccountMeter | null
  readonly secrets: readonly string[]
  readonly policyVersion: number
  readonly deadline: Date
  /** `L`: the lease a successful heartbeat renews. */
  readonly leaseMs: number
  /** The monotonic clock just BEFORE the claim was sent: the first lease runs from there. */
  readonly claimedAt?: number | undefined
  /** `H`: a page write's budget. */
  readonly pageWriteTimeoutMs: number
  /**
   * Backlog 343 (i): the most pages a ROUTINE (tick) run saves -- the fetch profile's `routinePages`.
   * Once that many pages are saved, every further reserve / markSent / fetch is refused `PAGE_CAP`
   * before any I/O and `state.pageCapped` is set; the worker ends such a run SUCCEEDED with PARTIAL
   * coverage (the adapter's own page cap ending). Absent or `null`: unlimited (a sweep, a manual run).
   * shortcut: counts `checkpoints.savePage` calls, and the sitemap / listing-detail collectors save
   * one page per posting, so for them it caps postings; inert while only Arbeitnow (an API-JSON
   * feed) declares `routinePages`. Upgrade to an adapter-reported page count when another type does.
   */
  readonly pageCap?: number | null
}

/** What the worker holds besides the context: the controls and what happened. */
export interface RunControl {
  readonly ctx: CollectionContext
  /** Close the context (idempotent; the FIRST reason stands) and abort its signal. */
  close(reason: ClosedReason): void
  /** A heartbeat sent at monotonic `sentAt` succeeded: the lease runs `L` from then. */
  renewLease(sentAt: number): void
  /** The context's monotonic clock, for the heartbeat's `sentAt`. */
  monotonicNow(): number
  /** U2: what the run's requests amounted to so far, for `finish` (ADR section 10). */
  metrics(): RunMetrics
  /**
   * Wait for every ban write already started, so `state` is final; from then on a ban write that
   * fails is the context's own to log and retry (CR-M-6 / SR-L-3). Never rejects. Gives up after
   * `timeoutMs` (CR-M-1): a write still in flight is then flagged `unrecordedBan`, so the worker
   * writes it again after `finish`.
   */
  drain(timeoutMs: number): Promise<void>
  readonly state: {
    readonly closed: ClosedReason | null
    /** The refused request's code (`ACCESS_POLICY` / `RATE_LIMIT`) when the run was banned. */
    readonly banCode: CollectionErrorCode | null
    /** A host ban that could not be written; the worker retries it after `finish` (SR-M-21). */
    readonly unrecordedBan: HostBan | null
    /** Backlog 343 (i): a request was refused because the run had saved its `pageCap` pages. */
    readonly pageCapped?: boolean
  }
}

export function buildCollectionContext(deps: ContextDeps, input: ContextInput): RunControl {
  const transport = deps.transport ?? boundedFetchText
  const textTransport = deps.transport
  const bytesTransport =
    deps.bytesTransport ??
    (textTransport === undefined
      ? boundedFetchBytes
      : async (url: string, opts: BoundedFetchOptions): Promise<BoundedFetchedBytes> => ({
          bytes: new TextEncoder().encode(await textTransport(url, opts)),
          contentType: null,
        }))
  const mono = deps.monotonicNow ?? (() => performance.now())
  const now = deps.now ?? (() => new Date())
  const { run, meter } = input
  // U11 (CR-M-5): the ceiling only bounds requests if `requestsPerRun` is a positive whole number; a
  // NaN or fractional value would compare false forever and fail OPEN. Refuse to build on a bad one,
  // before any claim or fetch.
  if (
    input.requestsPerRun !== null &&
    (!Number.isSafeInteger(input.requestsPerRun) || input.requestsPerRun < 1)
  ) {
    throw new RangeError(
      `buildCollectionContext: requestsPerRun must be a positive integer, got ${String(input.requestsPerRun)}`,
    )
  }
  const pageCap = input.pageCap ?? null
  // Backlog 343 (i): the same guard as `requestsPerRun` -- a NaN cap would compare false and fail open.
  if (pageCap !== null && (!Number.isSafeInteger(pageCap) || pageCap < 1)) {
    throw new RangeError(
      `buildCollectionContext: pageCap must be a positive integer, got ${String(pageCap)}`,
    )
  }
  const handle: RunHandle = {
    runId: run.runId,
    ownerToken: run.ownerToken,
    fencingEpoch: run.fencingEpoch,
  }
  const controller = new AbortController()
  // ONE listener per run: an in-flight request is abandoned the moment the run closes, whatever
  // the transport does (it has its own timeout but no signal of ours).
  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(closedError()))
  })
  aborted.catch(() => undefined)
  const cache = new Map<string, CachedResponse>()
  let closed: ClosedReason | null = null
  let banCode: CollectionErrorCode | null = null
  let unrecordedBan: HostBan | null = null
  let permits = 0
  let pagesSaved = 0
  let pageCapped = false
  let leaseDeadline = (input.claimedAt ?? mono()) + input.leaseMs
  // U2 run metrics: every request handed to the transport, the bodies it returned, the status of
  // the last answered one, whether any carried a validator, and the first envelope fingerprint.
  let requestCount = 0
  let bytesRead = 0
  let lastHttpStatus: number | null = null
  let validatorsSeen = false
  // U6b: the validators this run was handed, and those to store if it succeeds. The FIRST request
  // is the only one that sends or records them; a run that makes none carries the stored ones on.
  // Stored only by a run that was a whole, fresh read of a one-page resource (`observeSinglePage`):
  // a 304 to page 1 of a paged run would otherwise end it with pages 2..N unread.
  const storedValidators = run.validators ?? null
  let nextValidators: StoredValidators | null = storedValidators
  // A posting was left out that the next run may take: a 304 then would hide it.
  let heldBack = false
  let answeredFirst: { shown: StoredValidators | null } | null = null
  let envelopeFingerprint: string | null = null
  // sources-10: the largest decoded page body of the run, for a per-page (not per-run) near-cap read.
  let maxPageBytes = 0
  const logger = deps.logger
  /** Ban writes in progress, and whether the worker has drained them (CR-M-6 / SR-L-3). */
  const pending = new Set<Promise<void>>()
  /** The bans those writes carry, for a drain that gives up on them (CR-M-1). */
  const writing = new Set<HostBan>()
  let drained = false
  const track = (write: Promise<void>): Promise<void> => {
    pending.add(write)
    return write.finally(() => pending.delete(write))
  }

  const close = (reason: ClosedReason) => {
    closed ??= reason
    controller.abort(reason)
  }

  /** A closed run's refusal. A banned run refuses with the refused request's own code (403 / 429). */
  function closedError(): ContextRefusedError {
    const reason = closed as ClosedReason
    return new ContextRefusedError(banCode ?? CLOSED_CODE[reason], `the run is closed (${reason})`)
  }

  /** Every refusal of a closed context happens here, before any transaction or I/O. */
  const assertOpen = () => {
    if (closed !== null) throw closedError()
  }

  /** SR-L-22: a frozen process does not act on a lease it may have lost. */
  const assertLease = () => {
    if (mono() >= leaseDeadline) {
      close('FENCED')
      throw new ContextRefusedError('RUN_FENCED', 'the run`s lease passed before this request')
    }
  }

  /**
   * U11 (SR-H-1 / SR-M-4): refuse once the run has sent its `requestsPerRun` requests (hops incl.).
   * A `null` ceiling (a host with no declared budget) never refuses: the run is unlimited, as pre-U11.
   */
  const assertCeiling = () => {
    if (input.requestsPerRun !== null && requestCount >= input.requestsPerRun) {
      throw new ContextRefusedError(
        'REQUEST_CEILING',
        `the run reached its request ceiling of ${input.requestsPerRun}`,
      )
    }
  }

  /** Backlog 343 (i): a routine run that saved its `pageCap` pages reads no further, before any I/O. */
  const assertPageCap = () => {
    if (pageCap !== null && pagesSaved >= pageCap) {
      pageCapped = true
      throw new ContextRefusedError(
        'PAGE_CAP',
        `the run reached its routine cap of ${pageCap} pages`,
      )
    }
  }

  async function onRefusal(error: Refusal): Promise<void> {
    const challenge = error instanceof SourceBlockedError && error.refusal === 'CHALLENGE'
    // A challenge may arrive as a 200 or a 503 (`refusalKind`): it bans as the 403 it means.
    const status = challenge ? 403 : error instanceof SourceBlockedError ? error.status : 429
    banCode = status === 429 ? 'RATE_LIMIT' : 'ACCESS_POLICY'
    // LATCH FIRST (SR-M-21): every further reserve / markSent / fetchText is refused from here.
    // The signal is aborted by `fetchText` once this refusal has reached the adapter; aborting
    // here would make the request lose the race to its own close.
    closed ??= 'BANNED'
    if (banTargetOf(input.banScope, status) !== 'HOST') return
    const ban: HostBan = {
      hostKey: input.hostKey,
      reason: challenge ? 'ANTI_BOT_CHALLENGE' : `HTTP_${status}`,
      sourceId: run.sourceId,
      retryAfter: error.retryAfter,
      floorHours: input.floorHours,
    }
    let hurried = false
    let endWait = () => {}
    writing.add(ban)
    const first = recordWithRetry(ban).finally(() => writing.delete(ban))
    const ended = first
      .then(async (failed) => {
        if (failed === null) return
        if (!drained) unrecordedBan = failed
        // Late, or the process stops: nobody else will retry this ban.
        if (!drained && !hurried) return
        if (!hurried) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, LATE_BAN_RETRY_MS).unref()
            endWait = () => {
              clearTimeout(timer)
              resolve()
            }
          })
        }
        if ((await recordWithRetry(ban)) !== null) {
          logger?.error(
            `host ${ban.hostKey}: ban ${ban.reason} for run ${run.runId} remains unrecorded after its late retry`,
          )
        }
      })
      .finally(() => deps.lateBans?.delete(finish))
    const finish = () => {
      hurried = true
      endWait()
      return ended
    }
    deps.lateBans?.add(finish)
    await first
  }

  /** The ban, or null once written; after the last failed attempt the ban itself, logged. */
  async function recordWithRetry(ban: HostBan): Promise<HostBan | null> {
    for (let attempt = 1; attempt <= BAN_WRITE_ATTEMPTS; attempt += 1) {
      try {
        await deps.recordBan(ban)
        return null
      } catch {
        // retried; the exception text is not logged (it may carry connection details)
      }
      if (attempt < BAN_WRITE_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, attempt * BAN_WRITE_BACKOFF_MS))
      }
    }
    logger?.error(
      `host ${ban.hostKey}: ban ${ban.reason} could not be recorded after ${BAN_WRITE_ATTEMPTS} attempts`,
    )
    return ban
  }

  /**
   * One request through the run's gate, for either body shape (`fetchText` / `fetchBytes`): the
   * deadline, the lease, the ceiling, the send permit and the ban latch are checked here once, so
   * the two fetches cannot drift apart. `sizeOf` is the body's byte count for the run metrics.
   */
  type Sent<T> =
    | { status: 200; body: T }
    | {
        status: number
        body: null
        headers: Record<string, string>
        etag: null
        conditional?: true
      }
  async function send<T>(
    request: FetchRequest,
    via: (url: string, opts: BoundedFetchOptions) => Promise<T>,
    sizeOf: (body: T) => number,
  ): Promise<Sent<T>> {
    assertOpen()
    // Backlog 343 (i): a routine run that saved its `pageCap` pages reads no further.
    assertPageCap()
    if (now().getTime() >= input.deadline.getTime()) {
      close('DEADLINE')
      throw new ContextRefusedError('DEADLINE', 'the run`s deadline passed before this request')
    }
    // SR-L-22: the lease is re-validated before a permit is consumed.
    assertLease()
    // U11 (SR-H-1): a true upper bound. The run may send at most its declared `requestsPerRun`
    // requests; the next one is refused BEFORE any I/O and before a permit is consumed, so the
    // per-host budget (which counts a STARTED run as that figure) can never be breached.
    assertCeiling()
    if (meter !== null) {
      if (permits < 1) {
        throw new ContextRefusedError(
          'NOT_MARKED_SENT',
          'a metered request was attempted without a committed markSent',
        )
      }
      permits -= 1
    }
    // The refusal handler rides on the TRANSPORT promise, not on the race (SR-M-2): a request
    // already on the wire when the run closes (deadline, lost lease, cancel) can still be refused
    // by the host, and that ban is recorded even though nobody awaits the answer any more. When
    // the request is still awaited, the pause is written BEFORE the adapter sees the refusal.
    const first = requestCount === 0
    requestCount += 1
    const conditional =
      first &&
      storedValidators !== null &&
      request.method !== 'POST' &&
      request.url === storedValidators.url
    const options = transportOptionsFor(request)
    let shown: StoredValidators | null = null
    let answeredStatus = 200
    const answer = via(request.url, {
      allowedHosts: input.allowedHosts,
      ...options,
      ...(conditional && {
        headers: { ...options.headers, ...conditionalHeadersOf(storedValidators) },
      }),
      onValidators: (seen, validators, status) => {
        answeredStatus = status
        validatorsSeen ||= seen
        shown = validatorsOf(request.url, validators)
      },
      // SR-M-4: each redirect hop is a real request. Count it against the ceiling and refuse the
      // hop that would exceed it BEFORE the transport sends it (the initial hop is counted above).
      // Only a budget host (non-null ceiling) counts hops; a host with no budget behaves as pre-U11
      // (one count per `fetchText`, redirects free) so T7/U2 multi-request runs are untouched.
      ...(input.requestsPerRun !== null
        ? {
            onHop: () => {
              assertCeiling()
              requestCount += 1
            },
          }
        : {}),
    }).then(
      (body) => {
        bytesRead += sizeOf(body)
        lastHttpStatus = answeredStatus
        if (first) {
          answeredFirst = { shown }
          // Unless the loop calls `observeSinglePage`, this run stores nothing and drops the old.
          nextValidators = null
        }
        return body
      },
      async (error: unknown) => {
        if (error instanceof SourceHttpStatusError) lastHttpStatus = error.status
        if (isRefusal(error)) {
          lastHttpStatus = error instanceof SourceBlockedError ? error.status : 429
          await track(onRefusal(error))
        }
        throw error
      },
    )
    // When the race below is lost to a close, nobody awaits `answer`: its failure is expected.
    answer.catch(() => undefined)
    try {
      return { status: 200, body: await Promise.race([answer, aborted]) }
    } catch (error) {
      // Any other status is the adapter's answer (T6): its status, never its body.
      if (error instanceof SourceHttpStatusError) {
        // U6b: a 304 to the validators WE sent is a conditional answer; the stored ones stand.
        const asked = error.status === 304 && conditional
        return {
          status: error.status,
          body: null,
          headers: {},
          etag: null,
          ...(asked && { conditional: true as const }),
        }
      }
      // A refusal of THIS request: the run is latched already; now abort its signal too.
      if (isRefusal(error)) controller.abort(closed)
      throw error
    }
  }

  const ctx: CollectionContext = {
    run: {
      sourceId: run.sourceId,
      cycleId: run.cycleId,
      attemptId: run.attemptId,
      fencingEpoch: run.fencingEpoch,
    },
    policyVersion: input.policyVersion,
    signal: controller.signal,
    deadline: input.deadline,
    now,
    secrets: input.secrets,
    ...(deps.heldIdentityKeys === undefined ? {} : { heldIdentityKeys: deps.heldIdentityKeys }),
    observeEnvelope(fingerprint) {
      envelopeFingerprint ??= fingerprint
    },
    observePageBytes(bytes) {
      maxPageBytes = Math.max(maxPageBytes, bytes)
    },
    observeSinglePage() {
      if (answeredFirst !== null && !heldBack) nextValidators = answeredFirst.shown
    },
    async fetchText(request): Promise<FetchedText> {
      const answer = await send(request, transport, (body) => Buffer.byteLength(body))
      if (answer.body !== null)
        return { status: 200, bodyText: answer.body, headers: {}, etag: null }
      const { body: _none, ...status } = answer
      return { ...status, bodyText: '' }
    },
    // Backlog 295: the same gate as `fetchText` (deadline, lease, ceiling, permit, ban latch), the
    // body as bytes with the `Content-Type` that declares their charset.
    async fetchBytes(request): Promise<FetchedBytes> {
      const answer = await send(request, bytesTransport, (body) => body.bytes.byteLength)
      if (answer.body !== null) {
        const { bytes, contentType } = answer.body
        return { status: 200, bytes, contentType, headers: {}, etag: null }
      }
      const { body: _none, ...status } = answer
      return { ...status, bytes: new Uint8Array(0), contentType: null }
    },
    meter: {
      async reserve(unit: JobMeterUnit, amount: number): Promise<MeterReservation | null> {
        assertOpen()
        assertPageCap()
        if (meter === null) return { id: `local-${randomUUID()}`, unit, amount }
        return meter.reserve(unit, amount)
      },
      async markSent(reservation) {
        assertOpen()
        assertPageCap()
        assertLease()
        if (meter === null) return
        await meter.markSent(reservation)
        permits += 1
      },
      async reconcile(reservation, resolution, incurred) {
        // Not closed by a refusal: settling what was already reserved is bookkeeping, not spend.
        if (meter === null) return
        await meter.reconcile(reservation, resolution, incurred)
      },
    },
    checkpoints: {
      async load(): Promise<ValidatedCheckpoint | null> {
        const parsed = validatedCheckpointSchema.safeParse(run.checkpoint)
        return parsed.success ? parsed.data : null
      },
      async savePage(page) {
        await deps.savePage(handle, page, {
          timeoutMs: input.pageWriteTimeoutMs,
          onHeldBack: () => {
            heldBack = true
          },
        })
        pagesSaved += 1
      },
    },
    // shortcut: a per-run in-memory cache, so a 304 can only reuse a body of the same run; a
    // durable response cache arrives with T6's conditional requests (the transport surfaces no
    // validators before it).
    cache: {
      async get(key) {
        return cache.get(key) ?? null
      },
      async put(key, value) {
        cache.set(key, value)
      },
    },
  }

  return {
    ctx,
    close,
    renewLease: (sentAt) => {
      // From when the heartbeat was SENT, not when it answered: the database extended the lease
      // at some instant after `sentAt`, so this deadline is never later than the real one.
      leaseDeadline = Math.max(leaseDeadline, sentAt + input.leaseMs)
    },
    monotonicNow: mono,
    metrics: () => ({
      requestCount,
      bytesRead,
      lastHttpStatus,
      envelopeFingerprint,
      validatorsSeen,
      maxPageBytes,
      nextValidators,
    }),
    drain: async (timeoutMs) => {
      // CR-M-1: bounded. A write that never settles must not keep the run from `finish`.
      let timer: ReturnType<typeof setTimeout> | undefined
      const expired = new Promise<'EXPIRED'>((resolve) => {
        timer = setTimeout(() => resolve('EXPIRED'), timeoutMs)
        timer.unref()
      })
      try {
        // A write that finishes may not start another, but loop anyway: the set is the truth.
        while (pending.size > 0) {
          if ((await Promise.race([Promise.allSettled([...pending]), expired])) === 'EXPIRED') {
            // Still writing: flag it, so the worker's HOST_BAN_UNRECORDED path writes it again.
            unrecordedBan ??= [...writing][0] ?? null
            break
          }
        }
      } finally {
        clearTimeout(timer)
        drained = true
      }
    },
    state: {
      get closed() {
        return closed
      },
      get banCode() {
        return banCode
      },
      get unrecordedBan() {
        return unrecordedBan
      },
      get pageCapped() {
        return pageCapped
      },
    },
  }
}
