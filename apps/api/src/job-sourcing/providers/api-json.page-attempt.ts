/** The steps of one page attempt that need no loop state: build, decode, read the cost, classify a failure. */

import type { JobSourceType } from '@crm/shared'
import {
  ALLOWLISTED_BYTE_CAP_SOURCES,
  ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING,
  DEFAULT_MAX_BYTES,
  MAX_RESPONSE_BYTES_CEILING,
} from '../http/bounded-fetch'
import { SourcePayloadTooLargeError, listGoneCode } from '../http/source-errors'
import { isSendableValidator } from '../http/stored-validators'
import {
  buildRequestReport,
  type CachedResponse,
  type CollectionContext,
  type CollectionCounts,
  type CollectionErrorCode,
  collectionCodeOf,
  type FetchRequest,
  type RequestReport,
  type ResumePosition,
  type SourceConfigFields,
  type SourceCoverageScope,
  type ValidatedCheckpoint,
} from './reporting-provider'
import type { CheckpointDecision } from './reporting-checkpoint'
import type { PageTarget, PageRequest, DecodedEnvelope, PagedSourceSpec } from './api-json.types'
import type { PageCounts } from './api-json.observe'
import { isEmployerBoard } from './employer-board'
import { CacheSlotError, assertCacheSlot } from './api-json.credential-cache-key'

/**
 * A request URL that was never built, because the adapter threw while building it. A valid URL (so
 * the report's structural redaction parses it) that is obviously not an endpoint.
 */
export const UNBUILT_REQUEST_URL = 'about:request-not-built'

export const emptyAttemptCounts = (): CollectionCounts => ({
  raw: 0,
  normalized: 0,
  invalid: 0,
  quarantined: 0,
  discarded: 0,
})

/**
 * WHERE ONE PAGE'S DISPOSITIONS JOIN THE ATTEMPT'S, in two functions because there are two
 * answers and the difference is one line.
 *
 * `observePage` used to increment the attempt's counts in place, which meant the choice was made
 * before its outcome was known: items observed on a page that then failed stayed counted as
 * `normalized` while their observations were thrown away, so `counts.normalized` and
 * `observations.length` disagreed on exactly the pages that failed (CR-M-5 = SPEC-M-3). A page's
 * counts are PROVISIONAL until the page lands, and "lands" means its `savePage` resolved — not
 * merely that its items parsed.
 *
 * WHY TWO FUNCTIONS RATHER THAN ONE WITH A `'KEPT' | 'DISCARDED'` PARAMETER: the mutation gate
 * reported the parameter's two call sites as surviving mutants, and it was right. `'DISCARDED'`
 * mutated to `''` behaves identically, because the only value the function tested for was
 * `'KEPT'` — so the union had one observable member and one catch-all, which is a boolean wearing
 * a vocabulary. Suppressing that would have hidden a shape that invites a third member nothing
 * would branch on. Split, there is no argument to get wrong and both lines that differ are
 * reachable and asserted.
 */
function addReceived(total: CollectionCounts, page: PageCounts): void {
  // Unaffected by which of the two follows: we did receive these items, and the reason each was
  // refused does not change because the page later failed.
  total.raw += page.raw
  total.invalid += page.invalid
  total.quarantined += page.quarantined
}

/** The page landed. Its observations are in the batch, so they are what the batch `normalized`. */
export function keepPageCounts(total: CollectionCounts, page: PageCounts): void {
  addReceived(total, page)
  total.normalized += page.normalized
}

/** The page did not land. Its observations were thrown away, so they are `discarded`. */
export function discardPageCounts(total: CollectionCounts, page: PageCounts): void {
  addReceived(total, page)
  total.discarded += page.normalized
}

export function widenScope(scope: SourceCoverageScope, overlapMs: number): SourceCoverageScope {
  if (scope.window === null) return scope
  return {
    ...scope,
    window: {
      from: new Date(scope.window.from.getTime() - overlapMs),
      to: scope.window.to,
    },
  }
}

type BuiltPageRequest =
  | { ok: true; value: PageRequest }
  | { ok: false; code: 'PARSE_DRIFT' | 'ADAPTER_INVARIANT'; message: string }

/**
 * What happens after a page has been observed — decided BEFORE the page is persisted, because the
 * decision includes whether the provider's next cursor is usable at all, and that must be known
 * before it is written to the database (SR-H-3).
 *
 * A union rather than three nullable locals. The nullable form is what produced two branches no
 * input could enter and three separate `at.page + 1` sites; here each arm carries exactly the
 * fields its own case needs, so the compiler supplies `request` and `cursor` on the arm that has
 * them and no caller has to re-check a condition already settled.
 */
export type PageAdvance =
  /**
   * The trail continues, and the next request is already built and known good.
   *
   * `position` is the PARSED checkpoint position, not one assembled again later: the cursor was
   * validated against `resumePositionSchema` (`reporting-checkpoint.ts`) before the adapter was
   * handed it, and carrying the parsed value is what keeps the thing we store and the thing we
   * checked from being two different objects (SR-M-2).
   */
  | {
      kind: 'CONTINUE'
      cursor: string
      target: PageTarget
      request: PageRequest
      position: Extract<ResumePosition, { kind: 'CURSOR' }>
    }
  /** The provider returned a cursor the adapter cannot build a request from. */
  | { kind: 'UNUSABLE_CURSOR'; page: number; message: string }
  /** The provider's inventory ran out. */
  | { kind: 'EXHAUSTED' }

/** What a report says this page's URL was. */
export function reportedUrl(page: PageRequest): string {
  return page.reportUrl ?? page.request.url
}

/**
 * Ask the adapter for a page request, and treat a throw as data.
 *
 * Called in TWO places, which is the point. Once for the page about to be fetched, and once for
 * the page a cursor would lead to — BEFORE that cursor is persisted. A cursor the adapter cannot
 * build a request from is unusable, and persisting it makes every later attempt reject before any
 * fetch, with nothing in the batch to say why.
 */
export function buildPageRequest<TConfig extends SourceConfigFields, TEnvelope, TItem>(
  spec: PagedSourceSpec<TConfig, TEnvelope, TItem>,
  config: TConfig,
  at: PageTarget,
): BuiltPageRequest {
  try {
    const value = spec.pageRequest(config, at)
    // Checked here, BEFORE the meter is reserved, rather than where the key is built: a throw
    // there would leave a reservation with nothing to resolve it.
    // Stryker disable next-line ConditionalExpression: assertCacheSlot(undefined) passes, since RegExp#test reads it as "undefined", a valid slot.
    if (value.cacheKey !== undefined) assertCacheSlot(value.cacheKey)
    return { ok: true, value }
  } catch (error) {
    return {
      ok: false,
      code: error instanceof CacheSlotError ? 'ADAPTER_INVARIANT' : 'PARSE_DRIFT',
      message: error instanceof Error ? error.message : 'the page request could not be built',
    }
  }
}

/**
 * Decode a body through the adapter's slot, and treat a throw as data — the same guard
 * `buildPageRequest` gives `pageRequest`.
 *
 * `decodeEnvelope` is contracted to RETURN a refusal, and both shipped decoders are total, so this
 * is latent today. But it was the only adapter slot left unguarded, and a throw from it rejected
 * `collectPages` outright: no batch, and every page already persisted went unreported (CR-M-1). A
 * decoder that throws has broken its own contract, so it is `ADAPTER_INVARIANT` — the code for
 * "our adapter is wrong", not the provider's drift.
 */
export function decodePage<TConfig extends SourceConfigFields, TEnvelope, TItem>(
  spec: PagedSourceSpec<TConfig, TEnvelope, TItem>,
  bodyText: string,
): DecodedEnvelope<TEnvelope> {
  try {
    return spec.decodeEnvelope(bodyText)
  } catch (error) {
    return {
      ok: false,
      code: 'ADAPTER_INVARIANT',
      message: `decodeEnvelope threw outside its contract: ${error instanceof Error ? error.message : 'a non-Error value'}`,
    }
  }
}

/**
 * The request headers that revalidate a cached response — one per validator the entry holds.
 *
 * A validator that is absent sends NO header rather than an empty one: `If-None-Match: ` with no
 * value is a malformed precondition. The loop writes an entry only when a validator arrived, but
 * the cache is a port and an entry with none can still come back from it; the caller treats an
 * empty result as "nothing cached", so such an entry never licenses a 304.
 *
 * A validator is a value that can be SENT, judged by `isSendableValidator` (`stored-validators.ts`),
 * the same rule the run checkpoint applies. Absent and empty are the same answer: an empty
 * `Last-Modified` used to be stored and replayed as `if-modified-since: ""` — exactly the malformed
 * precondition the comment above promised never to send, because the check it relied on was
 * `!== undefined` and an empty header is defined (CR-M-3). A value past its field's bound, or with
 * bytes illegal in a header (CR/LF, non-ASCII), is refused the same way (backlog 296): a host chose
 * it, and it would otherwise be persisted and replayed into our own next request. Used on BOTH
 * sides — what is worth storing and what is sent — so the two cannot disagree about what a
 * validator is.
 */
export function conditionalHeaders(cached: CachedResponse): Record<string, string> {
  const headers: Record<string, string> = {}
  if (isSendableValidator(cached.etag, 'etag')) headers['if-none-match'] = cached.etag
  // Stryker disable next-line StringLiteral: isSendableValidator tests `field === 'etag'`, so any other field string gets the same Last-Modified bound.
  if (isSendableValidator(cached.lastModified, 'lastModified')) {
    headers['if-modified-since'] = cached.lastModified
  }
  return headers
}

/**
 * The cost an adapter read off a successful response, or `undefined` for "charge the whole
 * reservation". Only an integer in `0..reserved` is believed: a cost past the reservation is
 * drift in the adapter's reading, and settling it at face value would either be refused by the
 * store (leaving the hold unresolved) or, worse, understate what the page was reserved at.
 * Falling back to the whole reservation cannot overspend the reservation; it does NOT make a
 * billing basis safe, in either direction. A reading inside `0..reserved` is always believed, so a
 * wrong-but-in-range reading is settled at face value and frees the difference.
 */
export function readIncurred(
  read: (bodyText: string) => number | null,
  bodyText: string,
  reserved: number,
): number | undefined {
  const amount = read(bodyText)
  if (!isWholeNumber(amount)) return undefined
  if (amount < 0 || amount > reserved) return undefined
  // The store cannot record a USED reservation of zero (its `used_settled` CHECK), so a free
  // request is reported as the smallest cost it can hold.
  return Math.max(amount, 1)
}

/** `Number.isSafeInteger` as a type guard: false for null, undefined, NaN, fractions and huge values. */
function isWholeNumber(value: number | null): value is number {
  return Number.isSafeInteger(value)
}

/**
 * A source's declared response cap must be a whole number of bytes the transport will accept:
 * refused here, with nothing yet reserved or sent, rather than discovered as a failed fetch.
 * Allow-listed sources (Arbeitnow, owner decision 2026-11-20) may declare up to 24 MiB
 * (ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING); every other source remains capped at 10 MiB.
 */
export function assertByteCap(maxBytes: number, sourceType?: JobSourceType): void {
  const ceiling =
    // Stryker disable next-line ConditionalExpression: type narrowing only; ALLOWLISTED_BYTE_CAP_SOURCES[undefined] is undefined, so the outcome is identical
    sourceType !== undefined && ALLOWLISTED_BYTE_CAP_SOURCES[sourceType] !== undefined
      ? ALLOWLISTED_MAX_RESPONSE_BYTES_CEILING
      : MAX_RESPONSE_BYTES_CEILING
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > ceiling) {
    throw new Error(`invalid maxBytes: ${maxBytes} (must be 1..${ceiling})`)
  }
}

/**
 * The request as the transport must see it. A cap equal to the transport's own default is NOT
 * attached: it would change nothing, and every current caller keeps the request it had.
 */
export function withByteCap(request: FetchRequest, maxBytes: number): FetchRequest {
  return maxBytes === DEFAULT_MAX_BYTES ? request : { ...request, maxBytes }
}

/** A cost hook that threw: our adapter is wrong, not the network. */
class CostHookError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'the cost hook threw a non-Error value')
  }
}

export function readCostOrFlag(
  read: ((bodyText: string) => number | undefined) | undefined,
  bodyText: string,
): number | undefined {
  try {
    return read?.(bodyText)
  } catch (error) {
    throw new CostHookError(error)
  }
}

/** A throw out of the fetch seam, as a page failure. */
export function failureOfThrown(error: unknown, aborted: boolean): PageAttemptFailure {
  // A programming error in an adapter is `ADAPTER_INVARIANT`, which no retry policy acts on; it
  // must never wear the code of a network blink.
  if (error instanceof CostHookError) {
    return { code: 'ADAPTER_INVARIANT', message: error.message, status: null }
  }
  // The transport refused the body at its cap and kept none of it: say so, not "network".
  if (error instanceof SourcePayloadTooLargeError) {
    return { code: 'PAYLOAD_TOO_LARGE', message: error.message, status: null }
  }
  // T7: a refusal of the production context already names its cause (NOT_MARKED_SENT, ...).
  const coded = collectionCodeOf(error)
  if (coded !== null) return { code: coded, message: (error as Error).message, status: null }
  return {
    code: aborted ? 'CANCELLED' : 'TRANSIENT_NETWORK',
    message: error instanceof Error ? error.message : 'the request failed',
    status: null,
  }
}

/** HTTP status -> our typed code. Classified from the STATUS, never from the body text. */
export function classifyStatus(status: number, type: JobSourceType): CollectionErrorCode | null {
  if (status >= 200 && status < 300) return null
  if (status === 304) return null
  if (status === 401 || status === 403) return 'ACCESS_POLICY'
  if (status === 429) return 'RATE_LIMIT'
  // No separate 5xx branch: it returned exactly what the fall-through returns, so it was four
  // mutants no test could ever distinguish. A 5xx and a 4xx differ in RETRY policy, which is Task
  // 2.2's and reads the status from the report — not in how this seam classifies them.
  // Every request of this loop is a LIST page, so a 410 of an employer board says the board was
  // removed (342b). The owner named boards only: a feed that answers 410 stays an UPSTREAM failure.
  return (isEmployerBoard(type) ? listGoneCode(status) : null) ?? 'UPSTREAM'
}

export interface PageAttemptFailure {
  code: CollectionErrorCode
  message: string
  status: number | null
}

/** Where the attempt begins and over which window, from what the stored checkpoint allows. */
export function attemptStart(
  decision: CheckpointDecision,
  scope: SourceCoverageScope,
  overlapMs: number,
): { scope: SourceCoverageScope; at: PageTarget; checkpoint: ValidatedCheckpoint | null } {
  let at: PageTarget = { page: 1, cursor: null, window: scope.window }
  let checkpoint: ValidatedCheckpoint | null = null

  if (decision.kind === 'RESTART_WITH_OVERLAP') {
    // The cursor belonged to a config / policy / adapter that no longer exists (or did not parse
    // at all), so discovery starts over — and over a WIDER window, because whatever moved across
    // the old boundary while the config changed would otherwise never be read again.
    scope = widenScope(scope, overlapMs)
    // The widened window goes into the TARGET too, so the adapter asks the provider for the window
    // we are claiming to have covered. Assigning it only to `scope` is SPEC-H-1.
    at = { page: 1, cursor: null, window: scope.window }
  } else if (decision.kind === 'RESUME') {
    // Only a `CURSOR` position reaches here: `decideCheckpoint` turns a `RESTART` into `FRESH`.
    const position = decision.from.position
    at = { page: position.page + 1, cursor: position.cursor, window: scope.window }
    checkpoint = decision.from
  }

  return { scope, at, checkpoint }
}

/** The report of an attempt that stopped at its own page bound. */
export function pageCapReport(
  page: number,
  maxPages: number,
  ctx: CollectionContext,
): RequestReport {
  return buildRequestReport(
    {
      attempt: 1,
      page,
      url: UNBUILT_REQUEST_URL,
      status: null,
      startedAt: ctx.now(),
      endedAt: ctx.now(),
      cost: null,
      error: {
        code: 'PAGE_CAP',
        message: `the attempt reached its ${maxPages}-page bound`,
      },
    },
    ctx.secrets,
  )
}

/** The report of an attempt whose every record the store gate refused. */
export function storeRefusedReport(
  storeRefused: number,
  storeRefusedPage: number,
  ctx: CollectionContext,
): RequestReport {
  return buildRequestReport(
    {
      attempt: 1,
      page: storeRefusedPage,
      url: UNBUILT_REQUEST_URL,
      status: null,
      startedAt: ctx.now(),
      endedAt: ctx.now(),
      cost: null,
      error: {
        code: 'PERSISTENCE',
        message: `the store refused ${storeRefused} observation(s), the last on page ${storeRefusedPage}; none was stored`,
      },
    },
    ctx.secrets,
  )
}
