/** The shared page loop: reserve, fetch, validate, observe, persist, and report what happened. */

import { Logger } from '@nestjs/common'
import {
  ALLOWLISTED_BYTE_CAP_SOURCES,
  DEFAULT_MAX_BYTES,
  NEAR_CAP_WARNING_RATIO,
} from '../http/bounded-fetch'
import { isSendableValidator } from '../http/stored-validators'
import { isRunFenced } from '../ownership/run-ownership'
import { type SourceObservation } from '../normalize/observation'
import {
  buildCollectionBatch,
  buildInvalidSample,
  buildRequestReport,
  type CollectionBatch,
  type CollectionContext,
  type CollectionCounts,
  decideCheckpoint,
  type FetchRequest,
  type InvalidSample,
  MAX_SAMPLES,
  type MeterReservation,
  type RequestReport,
  type ReservationResolution,
  type ResumePosition,
  cursorPositionSchema,
  type SourceConfigFields,
  type StopReason,
  type ValidatedCheckpoint,
} from './reporting-provider'
import type { PageTarget, PagedSourceSpec } from './api-json.types'
import { observePage } from './api-json.observe'
import { responseCacheKey } from './api-json.credential-cache-key'
import {
  emptyAttemptCounts,
  keepPageCounts,
  discardPageCounts,
  UNBUILT_REQUEST_URL,
  attemptStart,
  pageCapReport,
  storeRefusedReport,
  reportedUrl,
  buildPageRequest,
  decodePage,
  conditionalHeaders,
  readIncurred,
  assertByteCap,
  withByteCap,
  readCostOrFlag,
  failureOfThrown,
  classifyStatus,
  type PageAdvance,
  type PageAttemptFailure,
} from './api-json.page-attempt'

/** How far back a restart-with-overlap widens a windowed scope (AC4). */
export const DEFAULT_OVERLAP_MS = 24 * 60 * 60 * 1000

// Stryker disable next-line StringLiteral: the logger context is a cosmetic label in log output only; no behaviour depends on it, so there is nothing to assert
const logger = new Logger('JobSourcePages')

/**
 * Collect every page the bounds allow, and report what happened.
 *
 * The ORDER of the three things that happen per page is the contract, not an implementation
 * detail: reserve -> fetch -> validate -> observe -> PERSIST, and the loop does not advance until
 * the persist resolves (AC4). `api-json.provider.spec.ts` asserts the recorded call order rather
 * than each call's presence, because a loop that made both calls in the wrong order would satisfy
 * every per-call assertion.
 */
export async function collectPages<TConfig extends SourceConfigFields, TEnvelope, TItem>(
  spec: PagedSourceSpec<TConfig, TEnvelope, TItem>,
  config: TConfig,
  ctx: CollectionContext,
): Promise<CollectionBatch> {
  const limits = spec.limits
  const overlapMs = spec.overlapMs ?? DEFAULT_OVERLAP_MS
  // At config time, at the seam that consumes the field: before the checkpoint is read, a
  // reservation is taken or a request is built, whichever binding set it.
  const requestMaxBytes = spec.requestMaxBytes ?? DEFAULT_MAX_BYTES
  assertByteCap(requestMaxBytes, spec.type)

  const stored = await ctx.checkpoints.load()
  const decision = decideCheckpoint(stored, {
    configVersion: config.configVersion,
    policyVersion: ctx.policyVersion,
    adapterVersion: spec.adapterVersion,
  })

  const resumed = decision.kind === 'RESUME'
  const start = attemptStart(decision, spec.scopeOf(config, ctx.now()), overlapMs)
  const scope = start.scope
  let { at, checkpoint } = start

  /**
   * THE PAGE BOUND IS PER ATTEMPT, measured from where this attempt started.
   *
   * It used to compare the ABSOLUTE page against `maxPages`, which this file's own doc calls "pages
   * per attempt". Measured: run 1 completed 10 pages and stored page 10; run 2 resumed at page 11,
   * found `11 > 10`, made ZERO fetches and reported SUCCEEDED — and would do so for every run
   * after it, forever. The source froze at page 10, page 1 was never read again, and the outcome
   * claimed success (SR-H-1). An attempt must always be able to make progress.
   */
  const startPage = at.page

  const observations: SourceObservation[] = []
  const requests: RequestReport[] = []
  const samples: InvalidSample[] = []
  const counts: CollectionCounts = emptyAttemptCounts()
  // Seeding the RESUMED cursor is what makes a provider handing it straight back a cycle, and a
  // test asserts exactly that. (The suppression that used to sit here claimed the `null` half was
  // unobservable; the mutant it hid is killed by that same test, so it is gone — CR-M-2.)
  // Keyed on the DECISION, not on `at.cursor !== null`. The latter reads the same but its mutants
  // are unobservable: on a fresh run `at.cursor` is null, and adding a null to the set changes
  // nothing, because `has()` is only ever asked about a cursor the provider returned. Keyed this
  // way both halves bite — `RESUME` narrows the position to a `CURSOR`, so the cursor is a string
  // the compiler can see, and skipping the seed makes the cycle test fail.
  const seenCursors = new Set<string>(
    // Stryker disable next-line ArrayDeclaration: seeding this set with any non-cursor string is unobservable, because membership is only ever tested against a cursor the provider actually returned, and those are non-empty strings that cannot equal a placeholder.
    decision.kind === 'RESUME' ? [decision.from.position.cursor] : [],
  )
  const nativeIdByIdentityKey = new Map<string, string>()
  // Backlog 298: per-entry quarantines on LANDED pages, by cause, logged once per run below.
  const entryCausesOfRun = new Map<string, number>()
  // Backlog 470: the quarantined items that do not cost the inventory claim (`deriveCoverage`).
  const presence = { held: [], quarantined: [] as string[], notOpen: 0, listingComplete: false }

  let pagesCompleted = 0
  // Store refusals on LANDED pages only, and the last page one came from (for the failure report).
  let storeRefused = 0
  let storeRefusedPage = 0
  // NO INITIALIZER, deliberately: the compiler now proves every path out of the loop assigns it.
  // It used to read `= 'EXHAUSTED'` under a suppression whose stated reason was that an
  // unrecognised value would throw in `deriveOutcome` — but `'EXHAUSTED'` is RECOGNISED, and it is
  // the one value that carries SUCCEEDED, so a path that forgot to assign would have reported a
  // silent success. Removing the initializer still typechecks, which means the proof was available
  // all along (CR-M-1).
  let stop: StopReason

  const addSample = (page: number, reason: string, raw: unknown): void => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: the OBSERVABLE cap is
    // `buildCollectionBatch`'s slice, asserted on both sides in reporting-provider.spec.ts. This
    // early return bounds MEMORY while a 10 000-item page is being refused; it cannot change the
    // reported samples, so there is nothing for a test to catch here.
    if (samples.length >= MAX_SAMPLES) return
    samples.push(buildInvalidSample(page, reason, raw, ctx.secrets))
  }

  while (true) {
    if (at.page - startPage >= limits.maxPages) {
      stop = 'PAGE_CAP'
      // A bound we chose is still a reason the inventory is short, and `PAGE_CAP` is in
      // `COLLECTION_ERROR_CODES` precisely so it can be reported. It used to stop silently, so an
      // operator reading the reports saw a clean run that had simply stopped early.
      requests.push(pageCapReport(at.page, limits.maxPages, ctx))
      break
    }

    const startedAt = ctx.now()
    // IN a try: `spec.pageRequest` is adapter code and it throws. It used to sit outside every
    // catch, so a cursor the adapter could not parse escaped `collectJsonPages` as a raw
    // `TypeError` — measured: no `CollectionBatch` at all, no outcome, no error code, nothing, and
    // permanently, because the cursor was already persisted (SR-H-3).
    const built = buildPageRequest(spec, config, at)
    if (!built.ok) {
      stop = 'ERROR'
      requests.push(
        buildRequestReport(
          {
            attempt: 1,
            page: at.page,
            url: UNBUILT_REQUEST_URL,
            status: null,
            startedAt,
            endedAt: ctx.now(),
            cost: null,
            error: { code: built.code, message: built.message },
          },
          ctx.secrets,
        ),
      )
      break
    }
    const pageRequest = built.value

    if (ctx.signal.aborted) {
      stop = 'CANCELLED'
      requests.push(
        buildRequestReport(
          {
            attempt: 1,
            page: at.page,
            url: reportedUrl(pageRequest),
            status: null,
            startedAt,
            endedAt: ctx.now(),
            cost: null,
            error: { code: 'CANCELLED', message: 'the run was cancelled before this page' },
          },
          ctx.secrets,
        ),
      )
      break
    }

    if (ctx.now().getTime() >= ctx.deadline.getTime()) {
      stop = 'ERROR'
      requests.push(
        buildRequestReport(
          {
            attempt: 1,
            page: at.page,
            url: reportedUrl(pageRequest),
            status: null,
            startedAt,
            endedAt: ctx.now(),
            cost: null,
            error: { code: 'DEADLINE', message: 'the attempt deadline passed before this page' },
          },
          ctx.secrets,
        ),
      )
      break
    }

    // The binding's own admission (robots, host policy, pacing), asked BEFORE anything is reserved:
    // a request refused here never touches the meter. Absent for every binding but the HTML base.
    // An admission may WAIT (the HTML host gap), outlasting the two checks above: they are asked
    // again after it, so a page past its deadline is never reserved.
    const refusal =
      spec.beforeSend &&
      ((await spec.beforeSend(pageRequest.request)) ??
        (ctx.signal.aborted
          ? { code: 'CANCELLED' as const, message: 'the run was cancelled before this page' }
          : ctx.now().getTime() >= ctx.deadline.getTime()
            ? { code: 'DEADLINE' as const, message: 'the attempt deadline passed before this page' }
            : null))
    if (refusal) {
      stop = refusal.code === 'CANCELLED' ? 'CANCELLED' : 'ERROR'
      requests.push(
        buildRequestReport(
          {
            attempt: 1,
            page: at.page,
            url: reportedUrl(pageRequest),
            status: null,
            startedAt,
            endedAt: ctx.now(),
            cost: null,
            error: refusal,
          },
          ctx.secrets,
        ),
      )
      break
    }

    // RESERVED before any I/O. A refusal is a cost stop, not an error: nothing went wrong, we are
    // simply out of budget, and everything already persisted stands.
    let reservation: MeterReservation | null = null
    // How this source reads the cost off a response; set with the reservation, absent otherwise.
    let costReader: ((bodyText: string) => number | undefined) | undefined
    if (spec.meter !== undefined) {
      const { incurredAmount, amountPerRequest } = spec.meter
      if (incurredAmount !== undefined) {
        costReader = (body) => readIncurred(incurredAmount, body, amountPerRequest)
      }
      reservation = await ctx.meter.reserve(spec.meter.unit, spec.meter.amountPerRequest)
      if (reservation === null) {
        stop = 'COST_STOP'
        requests.push(
          buildRequestReport(
            {
              attempt: 1,
              page: at.page,
              url: reportedUrl(pageRequest),
              status: null,
              startedAt,
              endedAt: ctx.now(),
              cost: null,
              error: { code: 'COST_STOP', message: 'the meter refused a reservation' },
            },
            ctx.secrets,
          ),
        )
        break
      }
    }

    let cost = reservation === null ? null : { unit: reservation.unit, amount: reservation.amount }

    // The failure paths below deliberately do NOT assign this: `failure !== null` short-circuits
    // before anything parses the body, so no test can observe what it holds on those paths.
    // Stryker disable next-line StringLiteral: unobservable for the reason above.
    let bodyText = ''
    let status: number
    let failure: PageAttemptFailure | null = null
    // U6b: the context sent validators and the host answered 304 — nothing changed, nothing to read.
    let notModified = false
    // A `let` because a cached validator rewrites it, and it is read by the reports below — which
    // are outside the span, so it cannot live inside the try.
    let request: FetchRequest = withByteCap(pageRequest.request, requestMaxBytes)

    /**
     * THE WHOLE RESERVE -> RECONCILE SPAN IS ONE TRY, WITH `reconcile` IN A `finally`.
     *
     * The hole was not the fetch — that was already caught — but the CACHE READ beside it.
     * `ctx.cache.get` sat outside every catch and after the reservation, so a cache that threw
     * left the meter log at `['reserve']` and rejected `collectJsonPages` outright: a reservation
     * held with no resolution. That is money, not telemetry (SR-M-1).
     *
     * Patching that one call would leave the same hole open for the next `await` anyone adds
     * between the reserve and the reconcile. A reservation is a RESOURCE — acquired on one line,
     * released on every path out — and in JavaScript that is spelled `finally`.
     *
     * `resolution` says WHICH release, and it advances WITH the request rather than being decided
     * inside the catch, where the catch cannot tell how far we got:
     *
     *   RELEASED  — nothing has left the process yet, so nothing can have been billed
     *   UNCERTAIN — the request is in flight; a timeout may already have been billed, and
     *               claiming RELEASED would understate what we owe
     *   USED      — a response provably arrived, whatever its status
     *
     * All three are reachable and asserted, so the `finally` is not a guard without a failing test.
     */
    let resolution: ReservationResolution = 'RELEASED'
    // The cost the provider actually charged, read off a FRESH successful response only.
    let incurred: number | undefined
    // True from the moment `markSent` is called: with `resolution` still RELEASED, a throw can only
    // have come from `markSent` itself, so the request was NEVER sent.
    let markSentStarted = false
    // True when that `markSent` was refused with RUN_FENCED (T7): no reconcile is attempted.
    let fenced = false
    const cacheKey =
      pageRequest.cacheKey === undefined
        ? undefined
        : responseCacheKey(pageRequest.cacheKey, spec, pageRequest.request)

    try {
      const stored = cacheKey === undefined ? null : await ctx.cache.get(cacheKey)
      // An entry is only USABLE when it holds a validator to send: a 304 is an answer to a
      // precondition, and without one there was no question for it to answer.
      const validators = stored === null ? {} : conditionalHeaders(stored)
      const cached = Object.keys(validators).length > 0 ? stored : null
      if (cached !== null) {
        request = {
          ...request,
          headers: { ...request.headers, ...validators },
        }
      }

      /**
       * SENT is recorded BEFORE the request leaves, and awaited: the store releases only cost it
       * can prove unsent, and "provably unsent" means this write COMMITTED first. It sits after
       * the cache read (which can still fail without anything having left) and before the
       * `UNCERTAIN` assignment, so a `markSent` that fails leaves `RELEASED` — the request is not
       * sent, and the reservation is freed rather than held.
       */
      if (reservation !== null) {
        markSentStarted = true
        await ctx.meter.markSent(reservation)
      }
      resolution = 'UNCERTAIN'
      const response = await ctx.fetchText(request)
      resolution = 'USED'
      status = response.status
      const statusCode = classifyStatus(status, spec.type)
      if (statusCode !== null) {
        failure = { code: statusCode, message: `provider answered HTTP ${status}`, status }
      } else if (status === 304 && cached !== null) {
        // A valid 304 reuses the stored body rather than refetching it.
        bodyText = cached.bodyText
      } else if (status === 304 && response.conditional === true) {
        notModified = true
      } else if (status === 304) {
        failure = {
          code: 'PARSE_DRIFT',
          message: 'provider answered 304 for a request that carried no validator',
          status,
        }
      } else {
        bodyText = response.bodyText
        // LOAD-BEARING PLACEMENT: `incurred` is set only here, in the final `else` of the status
        // chain, so a 304 (which never reaches this line) settles the whole reservation. The hazard
        // is a SHARED cost read placed AFTER the chain: by then the 304 branch has run
        // `bodyText = cached.bodyText`, and a read of it would settle a 304 at the CACHED body's
        // record count (an under-count). Moving the read ABOVE the 304 branch is not that hazard
        // (`bodyText` is still empty there, so it reads nothing and charges the whole reservation).
        // No test fails either way: there is no metered-304 test (TheirStack is a POST source, so a
        // 304 is barely reachable there).
        incurred = readCostOrFlag(costReader, bodyText)
        // Each validator is kept only if it could be sent back (backlog 296); one that could not is
        // dropped at storage rather than stored and filtered on every later read.
        const etag = isSendableValidator(response.etag, 'etag') ? response.etag : null
        const rawLastModified = response.headers['last-modified']
        // Stryker disable next-line StringLiteral: isSendableValidator tests `field === 'etag'`, so any other field string gets the same Last-Modified bound.
        const lastModified = isSendableValidator(rawLastModified, 'lastModified')
          ? rawLastModified
          : undefined
        if ((etag !== null || lastModified !== undefined) && cacheKey !== undefined) {
          /**
           * THE CACHE'S TWO FAILURES ARE NOT THE SAME FAILURE, AND DIRECTION IS WHAT DECIDES.
           *
           * A READ fails before anything was sent: we have no page, so the attempt reports it and
           * stops with its completed pages intact (the branch above).
           *
           * A WRITE fails AFTER a 200 whose body is already in hand. The page is complete and
           * valid; the only thing lost is the validator that would have saved a refetch next
           * time. Letting it reach the span's catch is CR-M-4: measured, a `put` rejecting after
           * a good 200 dropped the page entirely and reported `TRANSIENT_NETWORK` — a cache
           * outage blamed on the provider's network, with the page gone.
           *
           * So the write degrades and the page stands. The reservation is still resolved by the
           * `finally`, which is why this does not reopen SR-M-1.
           */
          try {
            await ctx.cache.put(cacheKey, {
              etag,
              lastModified,
              bodyText,
            })
          } catch {
            // Deliberately nothing: see above. There is no report slot for "the page is fine but
            // the cache is not", and inventing one would mean a request report describing a
            // subrequest that succeeded.
          }
        }
      }
    } catch (error) {
      status = 0
      // T7: `markSent` refused because this executor no longer owns its run. Nothing was sent, the
      // cause is ownership rather than our storage, and a `reconcile` would be refused as well:
      // the run's end-of-run settlement releases the reservation.
      fenced = resolution === 'RELEASED' && markSentStarted && isRunFenced(error)
      failure = fenced
        ? {
            code: 'RUN_FENCED',
            message: 'the request was not sent: the run is fenced out',
            status: null,
          }
        : // `RELEASED` is still set only while nothing has left the process — which is precisely
          // the condition under which the throw CANNOT be the provider's. It is our own storage,
          // so it is `PERSISTENCE`, the code this module already reserves for our fault (AC3).
          resolution === 'RELEASED'
          ? {
              code: 'PERSISTENCE',
              message: markSentStarted
                ? `the request was not sent, its reservation could not be marked sent: ${error instanceof Error ? error.message : 'the meter failed'}`
                : `the response cache could not be read: ${error instanceof Error ? error.message : 'the cache failed'}`,
              status: null,
            }
          : failureOfThrown(error, ctx.signal.aborted)
    } finally {
      // A fenced-out executor attempts no reconcile (the store would refuse it): the run's
      // end-of-run settlement releases the reservation.
      if (reservation !== null && !fenced) {
        /**
         * THE RECONCILE ITSELF CAN THROW, and that was the last way out of this span that lost
         * the attempt. Not one of the round's findings — found while re-reading the `finally` the
         * findings produced — but the same defect exactly one line further on: the meter port
         * rejecting left `collectJsonPages` rejecting, so every page already persisted went
         * unreported, and the reservation was unresolved either way.
         *
         * There is nothing to do about the unresolved reservation from here: the one call that
         * could resolve it is the call that failed. What CAN be saved is the batch, so the
         * attempt ends reporting a `PERSISTENCE` failure (our storage, not the provider's) and
         * the pages already persisted stand. Reporting beats rejecting, because an operator
         * needs to know the meter is unresolved precisely when it is.
         *
         * A failure already set is NOT overwritten: it says why the page failed, which is more
         * informative than the bookkeeping that failed afterwards.
         */
        try {
          await ctx.meter.reconcile(reservation, resolution, incurred)
          cost = { unit: reservation.unit, amount: incurred ?? reservation.amount }
        } catch (error) {
          failure ??= {
            code: 'PERSISTENCE',
            message: `the reservation could not be reconciled: ${error instanceof Error ? error.message : 'the meter failed'}`,
            status: null,
          }
        }
        reservation = null
      }
    }

    if (notModified) {
      requests.push(
        buildRequestReport(
          {
            attempt: 1,
            page: at.page,
            url: reportedUrl(pageRequest),
            status,
            startedAt,
            endedAt: ctx.now(),
            cost,
            error: null,
          },
          ctx.secrets,
        ),
      )
      stop = 'NOT_MODIFIED'
      break
    }

    if (failure === null) {
      const decodedBytes = Buffer.byteLength(bodyText)
      ctx.observePageBytes?.(decodedBytes)
      // Only for a source with a declared (allow-listed) cap, today Arbeitnow: a source on a default
      // cap would log at 80% of it on every large page, which is noise, not the owner's signal.
      if (
        ALLOWLISTED_BYTE_CAP_SOURCES[spec.type] !== undefined &&
        decodedBytes >= NEAR_CAP_WARNING_RATIO * requestMaxBytes
      ) {
        // Stryker disable next-line StringLiteral: log text is human-readable diagnostic output only; the threshold condition and warning event are asserted
        logger.warn(
          `[JobSourcePages] ${spec.type} page ${at.page} response size ${decodedBytes} bytes is at or above 80% of declared cap ${requestMaxBytes} bytes`,
        )
      }
      const envelope = decodePage(spec, bodyText)
      if (!envelope.ok) {
        failure = { code: envelope.code, message: envelope.message, status }
      } else {
        // A resumed walk starts mid-sequence (HN: thread page, Jobicy: last page), whose envelope
        // differs from page 1's; fingerprinting it would raise a false SCHEMA_DRIFT (CR-M-1, #1478).
        if (envelope.fingerprint !== undefined && !resumed) {
          ctx.observeEnvelope?.(envelope.fingerprint)
        }
        const pageResult = await observePage(
          spec,
          config,
          ctx,
          envelope.value,
          at,
          nativeIdByIdentityKey,
          presence,
          addSample,
          limits,
        )
        if (!pageResult.ok) {
          // The page's items were received and then thrown away with the page.
          discardPageCounts(counts, pageResult.counts)
          failure = { ...pageResult.failure, status }
        } else {
          /**
           * THE CURSOR IS VERIFIED BEFORE IT IS PERSISTED.
           *
           * `savePage` used to store whatever `nextCursor` returned, and the loop then handed it
           * to `spec.pageRequest` on the NEXT iteration. A cursor the adapter cannot build a
           * request from therefore became permanent poison: measured with an adapter doing
           * `new URL(cursor)`, every later run threw before any fetch and produced no batch at
           * all (SR-H-3). So the next page's request is built HERE, on this side of the persist,
           * and an unusable cursor is stored as a `RESTART` instead — observations land, the
           * attempt ends with the drift reported, and the next attempt starts over rather than
           * replaying a rejection.
           */
          /**
           * ONE value answering "what happens after this page", as a union rather than three
           * nullable locals. The nullable form forced two branches nothing could enter — a
           * `nextTarget ?? {…}` fallback and a `nextRequest === null ? … : …` ternary, both
           * unreachable because the guards above already settled them — and it spread
           * `at.page + 1` over three sites, which is the arithmetic an off-by-one in would
           * reproduce SR-H-1 (a resumed attempt reporting SUCCEEDED after zero fetches). Now it
           * appears once, and every arm below is reachable and asserted.
           */
          const nextPage = at.page + 1
          const advance: PageAdvance =
            pageResult.nextCursor === null
              ? { kind: 'EXHAUSTED' }
              : ((): PageAdvance => {
                  const cursor = pageResult.nextCursor
                  /**
                   * THE CURSOR IS PARSED BEFORE THE ADAPTER IS HANDED IT, against the very
                   * schema the checkpoint will have to satisfy on the way back in.
                   *
                   * A cursor is the ONE value in this loop chosen entirely by the provider, and
                   * it was stored unparsed: `ValidatedCheckpoint` was built as an object
                   * literal, whose name is a claim and whose construction checks nothing.
                   * Measured, a 1 MiB cursor was persisted verbatim (SR-M-2).
                   *
                   * Parsed FIRST, before `buildPageRequest`, for two reasons: handing a
                   * megabyte of provider-chosen text to 25 adapters' URL builders is work
                   * nobody asked for, and a cursor we cannot store is unusable whether or not
                   * an adapter can build a request from it.
                   *
                   * The whole position is parsed rather than the cursor's length compared to
                   * `MAX_CURSOR_CHARS` here: one guard, one bound, declared in one place. The
                   * `RESTART` position below is deliberately NOT parsed — its only field is a
                   * page the loop itself bounded, so the parse would be a branch no input can
                   * enter.
                   */
                  const stored = cursorPositionSchema.safeParse({
                    kind: 'CURSOR',
                    page: at.page,
                    cursor,
                  })
                  if (!stored.success) {
                    return {
                      kind: 'UNUSABLE_CURSOR',
                      page: nextPage,
                      // Stryker disable next-line OptionalChaining: a Zod result with
                      // `success: false` always carries an issue, as elsewhere in this file;
                      // the fallback's absence is what the test asserts.
                      message: `it cannot be stored (${stored.error.issues[0]?.message ?? 'refused'})`,
                    }
                  }
                  const position = stored.data
                  const target: PageTarget = { page: nextPage, cursor, window: at.window }
                  const probe = buildPageRequest(spec, config, target)
                  return probe.ok
                    ? { kind: 'CONTINUE', cursor, target, request: probe.value, position }
                    : { kind: 'UNUSABLE_CURSOR', page: nextPage, message: probe.message }
                })()

          const position: ResumePosition =
            // The PARSED position on the continuing arm — the one the schema accepted, rather
            // than a second literal built from the same parts and checked by nothing.
            advance.kind === 'CONTINUE' && spec.restartsEveryRun !== true
              ? advance.position
              : { kind: 'RESTART', page: at.page }

          const next: ValidatedCheckpoint = {
            configVersion: config.configVersion,
            policyVersion: ctx.policyVersion,
            adapterVersion: spec.adapterVersion,
            position,
            completedAt: ctx.now(),
          }
          try {
            // Observations AND checkpoint, together, before the loop may continue.
            await ctx.checkpoints.savePage({
              observations: pageResult.observations,
              checkpoint: next,
            })
            observations.push(...pageResult.observations)
            // AFTER the persist resolved, which is the only moment at which "kept" is true. A
            // page whose `savePage` rejects is the SECOND instance of CR-M-5 — the reviewer
            // named the observe-failure path, and this one has the same shape — and it is why
            // the merge lives here rather than beside `observePage`.
            keepPageCounts(counts, pageResult.counts)
            for (const [cause, n] of pageResult.entryCauses) {
              entryCausesOfRun.set(cause, (entryCausesOfRun.get(cause) ?? 0) + n)
            }
            if (pageResult.storeRefused > 0) {
              storeRefused += pageResult.storeRefused
              storeRefusedPage = at.page
            }
            checkpoint = next
            pagesCompleted += 1
          } catch (error) {
            // OUR failure, not the provider's: it is PERSISTENCE and it never touches
            // `counts.invalid` (AC3) — those items go to `discarded`, the bucket for "received,
            // observed, then lost with the page". The page is not counted as completed, so the
            // checkpoint still names the last page that really landed.
            discardPageCounts(counts, pageResult.counts)
            failure = {
              code: 'PERSISTENCE',
              message: error instanceof Error ? error.message : 'the page could not be persisted',
              status,
            }
          }

          // Inside the branch where `pageResult` is known to have succeeded: the cursor it
          // carries only exists on that branch, and reading it from outside was what forced a
          // redundant re-check of a condition no test could falsify.
          if (failure === null) {
            requests.push(
              buildRequestReport(
                {
                  attempt: 1,
                  page: at.page,
                  url: reportedUrl(pageRequest),
                  status,
                  startedAt,
                  endedAt: ctx.now(),
                  cost,
                  error: null,
                },
                ctx.secrets,
              ),
            )
            if (advance.kind === 'EXHAUSTED') {
              stop = 'EXHAUSTED'
              break
            }
            if (advance.kind === 'UNUSABLE_CURSOR') {
              // The page is persisted and its position is a `RESTART`, so nothing is poisoned.
              // The attempt ends reporting WHY, which is the part that used to be missing.
              stop = 'ERROR'
              requests.push(
                buildRequestReport(
                  {
                    attempt: 1,
                    page: advance.page,
                    url: UNBUILT_REQUEST_URL,
                    status: null,
                    startedAt: ctx.now(),
                    endedAt: ctx.now(),
                    cost: null,
                    error: {
                      code: 'PARSE_DRIFT',
                      message: `the provider's next cursor is unusable: ${advance.message}`,
                    },
                  },
                  ctx.secrets,
                ),
              )
              break
            }
            if (seenCursors.has(advance.cursor)) {
              stop = 'CURSOR_CYCLE'
              // `CURSOR_CYCLE` is in `COLLECTION_ERROR_CODES`, and the stop used to push no
              // report carrying it — so a cycle was indistinguishable from a clean finish in
              // everything except the coverage axis (SR-L-4).
              requests.push(
                buildRequestReport(
                  {
                    attempt: 1,
                    page: advance.target.page,
                    // The request the cycle WOULD have sent — available by TYPE on this arm,
                    // which is what removed a `nextRequest === null ? …` ternary whose null
                    // branch no input could reach.
                    url: reportedUrl(advance.request),
                    status: null,
                    startedAt: ctx.now(),
                    endedAt: ctx.now(),
                    cost: null,
                    error: {
                      code: 'CURSOR_CYCLE',
                      message: 'the provider handed back a cursor this attempt had already seen',
                    },
                  },
                  ctx.secrets,
                ),
              )
              break
            }
            seenCursors.add(advance.cursor)
            // The very target whose request was validated before the persist.
            at = advance.target
            continue
          }
        }
      }
    }

    // Any failure that reached here ends the attempt, having kept every page already persisted.
    requests.push(
      buildRequestReport(
        {
          attempt: 1,
          page: at.page,
          url: reportedUrl(pageRequest),
          status: failure.status,
          startedAt,
          endedAt: ctx.now(),
          cost,
          error: { code: failure.code, message: failure.message },
        },
        ctx.secrets,
      ),
    )
    stop = failure.code === 'CANCELLED' ? 'CANCELLED' : 'ERROR'
    break
  }

  // A clean stop that stored NOTHING while the store refused items is not a success: every record
  // the run read was lost to our own gate. It fails loudly as PERSISTENCE, the class a store
  // refusal had before the gate asked first. A partly-refused run still stores observations and
  // stays SUCCEEDED (with PARTIAL coverage, from `deriveCoverage`). Set before the validator store
  // below, so an all-refused single page cannot leave validators behind for a later 304.
  const noneStored = observations.length === 0 && storeRefused > 0
  if (noneStored && (stop === 'EXHAUSTED' || stop === 'PAGE_CAP' || stop === 'CURSOR_CYCLE')) {
    stop = 'ERROR'
    requests.push(storeRefusedReport(storeRefused, storeRefusedPage, ctx))
  }

  // Backlog 298: structured drift, once per run and cause, never per entry.
  for (const [cause, count] of entryCausesOfRun) {
    logger.warn({ event: 'feed_entry_quarantined', source: spec.type, cause, count })
  }

  // U6b: only a fresh run that read the whole resource in one page may have its validators stored.
  if (stop === 'EXHAUSTED' && pagesCompleted === 1 && !resumed) ctx.observeSinglePage?.()

  return buildCollectionBatch({
    observations,
    facts: { stop, pagesCompleted, counts, scope, resumed, presence },
    requests,
    checkpoint,
    invalidSamples: samples,
  })
}
