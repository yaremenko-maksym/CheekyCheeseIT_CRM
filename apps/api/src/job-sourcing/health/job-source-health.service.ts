/**
 * Source-fetch-strategy U4 — the detector pass.
 *
 * Runs at the end of each tick window (`JobSourcingCronService.handleTick`). It reads a 14-day
 * window of runs for every reporting source in one query, classifies each source with the pure
 * detectors + `classifyHealth`, and appends a `TRANSITION` event ONLY when the source's
 * `(state, reason)` differs from its latest event — so the log grows with change, not with time
 * (ADR 2026-10-25 section 10).
 *
 * The detectors are pure (`detectors.ts`); this is the only part that touches the database.
 *
 * The three manifest-derived facts (`isEmployerBoard`, `freshnessMaxAgeMs`, `policyDeadline`) are
 * wired from the source's `type` via `provider-facts.ts` (CR-M-4), so `BOARD_GONE`, `STALE_FEED`
 * and `DEADLINE_NEAR` are live in production, not dead. A provider with no freshness/deadline fact
 * declared simply does not fire those two — conservative, and widened by a one-line table edit.
 */
import { HttpException, HttpStatus, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import { DatabaseService } from '../../database/database.service'
import { withDeadlockRetry } from '../../database/pg-errors'
// Import schema tables through the barrel, never the individual modules: a single schema file
// imported out of order triggers the `public` circular-init (`transactions.deletedAt` undefined),
// which broke job-sourcing.cron.spec once this service was wired into the cron.
import {
  jobCollectionRuns,
  jobSourceHealthEvents,
  jobSourceHosts,
  jobSources,
} from '../../database/schema'
import type { DrizzleTx } from '../../database/types'
import { productionLedgerCatalog } from '../runtime/production-catalog'
import { MAX_CONSECUTIVE_FAILURES, SOURCE_GONE_ERROR_CODE } from '../scheduling/due-policy'
import { classifyHealth } from './classify-health'
import { runDetectors } from './detectors'
import { alertStateOf, type StateRef } from './health-alert-policy'
import { cadenceMsOf, isAlertingNearCap } from './near-cap-alert'
import { SourceHealthAlertService } from './source-health-alert.service'
import { declaredCapBytesFor, freshnessMaxAgeMsFor, policyDeadlineFor } from './provider-facts'
import { isEmployerBoard } from '../providers/employer-board'
import { REPORTING_TYPES } from './reporting-types'
import { buildEvidence, firstBadRunId, lastGoodRunId, type PassRun } from './run-provenance'
import type { HealthSnapshot, HealthStateFacts } from './types'

const WINDOW_DAYS = 14
const DAY_MS = 86_400_000
const ERROR_SAMPLE_MAX = 500

export interface DetectorPassResult {
  readonly sources: number
  readonly eventsWritten: number
}

/** A source's latest TRANSITION: the state it is in, and the event that put it there. */
interface LatestState {
  readonly toState: string | null
  readonly reasonCode: string | null
  readonly eventId: string
  readonly at: Date
}

@Injectable()
export class JobSourceHealthService {
  private readonly logger = new Logger(JobSourceHealthService.name)

  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    // U5a: optional like the cron's collaborators — a unit context without it writes events only.
    @Optional()
    @Inject(SourceHealthAlertService)
    private readonly alerts?: SourceHealthAlertService,
  ) {}

  /**
   * One pass over every reporting source. Returns how many sources were classified and how many
   * TRANSITION events were written (0 when nothing changed). Idempotent over unchanged data: a
   * second call right after writes nothing (AC 3).
   */
  async runDetectorPass(now: Date = new Date()): Promise<DetectorPassResult> {
    const db = this.database.db
    const sources = await db
      .select({
        id: jobSources.id,
        type: jobSources.type,
        adminState: jobSources.adminState,
        readiness: jobSources.readiness,
        consecutiveFailures: jobSources.consecutiveFailures,
        hostKey: jobSources.hostKey,
        manifestId: jobSources.manifestId,
        lastErrorCode: jobSources.lastErrorCode,
      })
      .from(jobSources)
      .where(inArray(jobSources.type, REPORTING_TYPES))
    if (sources.length === 0) return { sources: 0, eventsWritten: 0 }

    const sourceIds = sources.map((s) => s.id)
    const windowStart = new Date(now.getTime() - WINDOW_DAYS * DAY_MS)
    const runRows = await db
      .select({
        runId: jobCollectionRuns.id,
        sourceId: jobCollectionRuns.sourceId,
        startedAt: jobCollectionRuns.startedAt,
        endedAt: jobCollectionRuns.endedAt,
        outcome: jobCollectionRuns.outcome,
        received: jobCollectionRuns.received,
        created: jobCollectionRuns.created,
        invalid: jobCollectionRuns.invalid,
        bytesRead: jobCollectionRuns.bytesRead,
        requestCount: jobCollectionRuns.requestCount,
        lastHttpStatus: jobCollectionRuns.lastHttpStatus,
        newestItemPublishedAt: jobCollectionRuns.newestItemPublishedAt,
        envelopeFingerprint: jobCollectionRuns.envelopeFingerprint,
        errorCode: jobCollectionRuns.errorCode,
        errorMessage: jobCollectionRuns.errorMessage,
        adapterVersion: jobCollectionRuns.adapterVersion,
        configVersion: jobCollectionRuns.configVersion,
      })
      .from(jobCollectionRuns)
      .where(
        and(
          inArray(jobCollectionRuns.sourceId, sourceIds),
          gte(jobCollectionRuns.startedAt, windowStart),
        ),
      )
      .orderBy(jobCollectionRuns.sourceId, desc(jobCollectionRuns.startedAt))

    const runsBySource = new Map<string, PassRun[]>()
    const startedAtByRun = new Map<string | null, Date>()
    for (const r of runRows) {
      startedAtByRun.set(r.runId, r.startedAt)
      const list = runsBySource.get(r.sourceId) ?? []
      list.push({
        runId: r.runId,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        outcome: r.outcome,
        received: r.received,
        created: r.created,
        invalid: r.invalid,
        bytesRead: r.bytesRead,
        requestCount: r.requestCount,
        lastHttpStatus: r.lastHttpStatus,
        newestItemPublishedAt: r.newestItemPublishedAt,
        envelopeFingerprint: r.envelopeFingerprint,
        errorCode: r.errorCode,
        adapterVersion: r.adapterVersion,
        configVersion: r.configVersion,
        errorMessage: r.errorMessage,
      })
      runsBySource.set(r.sourceId, list)
    }

    const hostKeys = [
      ...new Set(sources.map((s) => s.hostKey).filter((k): k is string => k !== null)),
    ]
    const hosts =
      hostKeys.length === 0
        ? []
        : await db
            .select({ hostKey: jobSourceHosts.hostKey, pausedUntil: jobSourceHosts.pausedUntil })
            .from(jobSourceHosts)
            .where(inArray(jobSourceHosts.hostKey, hostKeys))
    const pausedHosts = new Set(
      hosts.filter((h) => h.pausedUntil !== null && h.pausedUntil > now).map((h) => h.hostKey),
    )

    // The CURRENT state of each source is its latest TRANSITION. ONE bounded query (CR-H-1):
    // `DISTINCT ON (source_id) … ORDER BY source_id, at DESC` returns exactly one row per source —
    // the newest — served by the `(source_id, at DESC)` index, so the read does not grow with the
    // append-only log's row count. `latestStates` is pinned by the integration spec (a source with
    // many events yields a single current-state row).
    const latestBySource = new Map<string, LatestState>()
    for (const t of await this.latestStates(sourceIds)) {
      latestBySource.set(t.sourceId, {
        toState: t.toState,
        reasonCode: t.reasonCode,
        eventId: t.eventId,
        at: t.at,
      })
    }

    const alerts = this.alerts
    let eventsWritten = 0
    // The fetch profiles live in code (the manifest snapshot), read once per pass.
    const catalog = productionLedgerCatalog()
    for (const source of sources) {
      const runs = runsBySource.get(source.id) ?? []
      const declaredCapBytes = declaredCapBytesFor(source.type)
      const snapshot: HealthSnapshot = {
        now,
        runs,
        isEmployerBoard: isEmployerBoard(source.type),
        freshnessMaxAgeMs: freshnessMaxAgeMsFor(source.type),
        policyDeadline: policyDeadlineFor(source.type),
        declaredCapBytes,
      }
      const facts: HealthStateFacts = {
        adminState: source.adminState,
        blocked: source.readiness === 'BLOCKED',
        atFailureCap: source.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES,
        hostPaused: source.hostKey !== null && pausedHosts.has(source.hostKey),
        consecutiveFailures: source.consecutiveFailures,
        // A gone source is never due, so its 410 run leaves the window; its code stays (backlog 573).
        reasons:
          source.lastErrorCode === SOURCE_GONE_ERROR_CODE
            ? ['BOARD_GONE', ...runDetectors(snapshot)]
            : runDetectors(snapshot),
      }
      // Only near-cap PAYLOAD_GROWTH alerts (`alertStateOf`); growth over the median is recorded only.
      // A run older than one cadence (after a long 304 streak) is not near-cap evidence any more.
      // Stryker disable next-line ConditionalExpression: the `false` variant is equivalent (entry(null) is a Map miss, undefined); the `true` variant is the EqualityOperator mutant, killed by the streak spec's cadence case
      const entry = source.manifestId === null ? undefined : catalog.entry(source.manifestId)
      const nearCap = isAlertingNearCap(snapshot, cadenceMsOf(entry))
      const verdict = classifyHealth(facts)
      const prev = latestBySource.get(source.id)
      const prevState = prev?.toState ?? null
      if (
        prev !== undefined &&
        verdict.state === prev.toState &&
        verdict.reasonCode === prev.reasonCode
      ) {
        // An unchanged state writes no event, so the second consecutive failure of a FAILING streak
        // would never alert from the log. It alerts here, keyed on the FAILING event it belongs to:
        // the repeat passes at the same count find that dedupe key and send nothing.
        const streak: StateRef = {
          state: verdict.state,
          reason: verdict.reasonCode,
          failures: source.consecutiveFailures,
          nearCap,
        }
        // The same for PAYLOAD_GROWTH entered by median growth that later reaches the cap: no new
        // event, so it alerts here, keyed on the PAYLOAD_GROWTH event (one alert per event).
        // `streak.nearCap` is this pass's snapshot; the stored event evidence keeps its entry-time value.
        const repeat = alertStateOf(streak)
        if (
          alerts !== undefined &&
          (repeat === 'FAILING' || (repeat === 'DEGRADED' && streak.reason === 'PAYLOAD_GROWTH'))
        ) {
          await this.writeForSource(source.id, (tx) =>
            alerts.alertOnTransition(tx, {
              eventId: prev.eventId,
              // The daily email budget is the day this alert is sent, not the day of the event it
              // is keyed on (possibly days earlier); the dedupe key stays the event id.
              at: now,
              sourceId: source.id,
              sourceName: source.manifestId ?? source.type,
              to: streak,
              since: null,
            }),
          )
        }
        continue
      }

      const latestRun = runs[0]
      const firstBad = firstBadRunId(runs)
      // The event and its ADMIN alerts (U5a) commit together; the alert path is a savepoint inside
      // (`emitInTx`), so a failure there never rolls the event back. A deadlock does, and both run again.
      const recordEvent = async (tx: DrizzleTx): Promise<void> => {
        const [event] = await tx
          .insert(jobSourceHealthEvents)
          .values({
            sourceId: source.id,
            kind: 'TRANSITION',
            fromState: prevState,
            toState: verdict.state,
            reasonCode: verdict.reasonCode,
            // The metric values against the baseline, plus the reasons and run ids (ADR section
            // 10). Small by construction (a handful of short codes + a few scalars), so always
            // within the 8192-char evidence CHECK; no truncation branch to leave untested.
            // `nearCap` is read back by the alert's state-before query, so a racing duplicate of a
            // near-cap PAYLOAD_GROWTH event is no new entry.
            evidence: {
              ...buildEvidence(
                runs,
                facts.reasons,
                source.consecutiveFailures,
                now,
                declaredCapBytes,
              ),
              nearCap,
            },
            firstBadRunId: firstBad,
            lastGoodRunId: lastGoodRunId(runs),
            adapterVersion: latestRun?.adapterVersion ?? null,
            configVersion: latestRun?.configVersion ?? null,
            httpStatus: latestRun?.lastHttpStatus ?? null,
            errorSample: latestRun?.errorMessage?.slice(0, ERROR_SAMPLE_MAX) ?? null,
          })
          .returning({ id: jobSourceHealthEvents.id, at: jobSourceHealthEvents.at })
        if (event === undefined || this.alerts === undefined) return
        await this.alerts.alertOnTransition(tx, {
          eventId: event.id,
          at: event.at,
          sourceId: source.id,
          sourceName: source.manifestId ?? source.type,
          to: {
            state: verdict.state,
            reason: verdict.reasonCode,
            failures: source.consecutiveFailures,
            nearCap,
          },
          since: startedAtByRun.get(firstBad) ?? null,
        })
      }
      if (await this.writeForSource(source.id, recordEvent)) eventsWritten++
    }
    this.logger.log(`health detector pass: ${sources.length} sources, ${eventsWritten} event(s)`)
    return { sources: sources.length, eventsWritten }
  }

  /**
   * One source's write. A deadlock on every try (the retry's 409) skips this source, not the ones
   * after it: nothing was written, so the next pass finds the same change again. Any other error
   * stops the pass.
   */
  private async writeForSource(
    sourceId: string,
    write: (tx: DrizzleTx) => Promise<void>,
  ): Promise<boolean> {
    try {
      await withDeadlockRetry(() => this.database.db.transaction(write))
      return true
    } catch (err: unknown) {
      if (!(err instanceof HttpException) || err.getStatus() !== HttpStatus.CONFLICT) throw err
      this.logger.error(
        `health detector pass: source ${sourceId} skipped until the next pass, a deadlock every try`,
      )
      return false
    }
  }

  /**
   * The current state of each source — its latest TRANSITION — in ONE query (CR-H-1). `DISTINCT ON
   * (source_id)` with `ORDER BY source_id, at DESC` returns a single row per source regardless of
   * how many events it has accumulated, served by the `(source_id, at DESC)` index.
   */
  private async latestStates(
    sourceIds: readonly string[],
  ): Promise<(LatestState & { sourceId: string })[]> {
    return this.database.db
      .selectDistinctOn([jobSourceHealthEvents.sourceId], {
        sourceId: jobSourceHealthEvents.sourceId,
        eventId: jobSourceHealthEvents.id,
        at: jobSourceHealthEvents.at,
        toState: jobSourceHealthEvents.toState,
        reasonCode: jobSourceHealthEvents.reasonCode,
      })
      .from(jobSourceHealthEvents)
      .where(
        and(
          inArray(jobSourceHealthEvents.sourceId, [...sourceIds]),
          eq(jobSourceHealthEvents.kind, 'TRANSITION'),
        ),
      )
      .orderBy(jobSourceHealthEvents.sourceId, desc(jobSourceHealthEvents.at))
  }
}
