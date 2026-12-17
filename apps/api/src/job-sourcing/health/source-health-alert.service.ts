/**
 * Source-fetch-strategy U5a — the ADMIN alert on a source ENTERING a bad health state
 * (ADR 2026-10-25 section 11).
 *
 * Called by the detector pass INSIDE the transaction that writes the `TRANSITION` event, so the
 * event and its alerts commit together. What it decides, in order:
 *  1. is this transition an alerting target at all (`alertStateOf`)? Cheap exit, no lock;
 *  2. LOCK the source (`pg_advisory_xact_lock`) and re-read its latest other TRANSITION from the
 *     log. Two passes that raced (two replicas, overlapping ticks) each wrote their own event from
 *     the same stale "previous state"; behind the lock the second one sees the first one's event as
 *     its predecessor, finds no ENTRY, and sends nothing. The state before is therefore taken from
 *     the log under the lock, never from the pass's earlier read;
 *  3. who: active ADMIN users only (`activeAdminIds`);
 *  4. email or in-app only: at most 3 alert emails per source per Kyiv day, counted from the alerts
 *     actually raised (this source's events of the same Kyiv day that carry an alert notification,
 *     streak alerts included, under the same lock, so two alerts cannot both take the third slot).
 *
 * The whole body runs under `NotificationsService.emitInTx`, a savepoint: a failure here is logged
 * and reported, and never rolls back the health event.
 */
import { Inject, Injectable } from '@nestjs/common'
import { sql, type SQL } from 'drizzle-orm'
import { NOTIFICATION_TITLES } from '@crm/shared'
import type { DrizzleTx } from '../../database/types'
import { NotificationsService } from '../../notifications/notifications.service'
import { activeAdminIds } from '../../common/active-admins'
import { alertStateOf, emailBudgetLeft, isAlertEntry, type StateRef } from './health-alert-policy'

export interface AlertTransition {
  readonly eventId: string
  readonly at: Date
  readonly sourceId: string
  /** The manifest id (or the type) — an object name, never a URL. */
  readonly sourceName: string
  /** `to.failures` is the consecutive-failure count; a CAPPED alert carries it. */
  readonly to: StateRef
  /** When the first failing run began; carried by a CAPPED alert. */
  readonly since: Date | null
}

const KYIV = 'Europe/Kyiv'

/** An alert's dedupe key is this prefix plus the id of the event it belongs to. */
export const ALERT_DEDUPE_PREFIX = 'SOURCE_HEALTH_ALERT:'

/** One lock per source, held to the end of the alert transaction. */
export function sourceLockSql(sourceId: string): SQL {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended(${sourceId}, 0))`
}

/**
 * The latest TRANSITION of the source other than this event: the state it was really in. `near_cap`
 * is whether that event ALERTED as near-cap growth: entered near the cap (`evidence.nearCap`), or
 * alerted later by the repeat pass (a notification keyed on it). Under the source lock a racing
 * duplicate PAYLOAD_GROWTH event therefore sees the alert already raised and sends none.
 */
export function stateBeforeSql(t: AlertTransition): SQL {
  return sql`
    SELECT e.to_state, e.reason_code, (e.evidence->>'consecutiveFailures')::int AS failures,
           ((e.evidence->>'nearCap')::boolean
            OR EXISTS (SELECT 1 FROM notifications n
                        WHERE n.type = 'SOURCE_HEALTH_ALERT'
                          AND n.dedupe_key = ${ALERT_DEDUPE_PREFIX}::text || e.id::text)) AS near_cap
      FROM job_source_health_events e
     WHERE e.source_id = ${t.sourceId} AND e.kind = 'TRANSITION' AND e.id <> ${t.eventId}
     ORDER BY e.at DESC, e.id DESC LIMIT 1`
}

/**
 * How many alerts this source raised earlier on the Kyiv day of `t.at` (this event excluded): its
 * events that carry a `SOURCE_HEALTH_ALERT` notification SENT that day. Notifications carry no source
 * id, so the key is the event id inside the dedupe key. Counting raised alerts, not entries rebuilt
 * from the log, is what makes a FAILING streak alert count: it is raised on a pass that writes no
 * event, keyed on the FAILING event before it. The day is the alert's send moment (`data.sentAt`,
 * #1638), so an alert raised today for an older event (a streak or a repeat-pass near-cap alert)
 * counts against today's email cap. A row written before `sentAt` existed falls back to its event's
 * Kyiv day. One event has one alert (deduplicated per event), so its rows share one `sentAt`.
 * Exported so a unit spec can pin the statement; its behaviour is
 * `source-health-alerts.integration.spec.ts`.
 */
export function alertsTodaySql(t: AlertTransition): SQL {
  const midnight = sql`(date_trunc('day', ${t.at}::timestamptz AT TIME ZONE ${KYIV}) AT TIME ZONE ${KYIV})`
  // Bounds the scan: an alert is sent at or after its event, so an event after today cannot carry
  // one sent today. No start bound: an older event alerted today counts (#1638).
  return sql`
    SELECT count(*)::int AS alerts FROM job_source_health_events e
     WHERE e.source_id = ${t.sourceId} AND e.id <> ${t.eventId}
       AND e.at < ${midnight} + interval '1 day'
       AND EXISTS (SELECT 1 FROM notifications n
                    WHERE n.type = 'SOURCE_HEALTH_ALERT'
                      AND n.dedupe_key = ${ALERT_DEDUPE_PREFIX}::text || e.id::text
                      AND coalesce((n.data->>'sentAt')::timestamptz, e.at) >= ${midnight}
                      AND coalesce((n.data->>'sentAt')::timestamptz, e.at) < ${midnight} + interval '1 day')`
}

type Row = Record<string, string | null>

@Injectable()
export class SourceHealthAlertService {
  // Explicit token: the test transformer emits no `design:paramtypes`.
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  /** Enqueues the alerts for one transition; resolves once they are written (or swallowed). */
  async alertOnTransition(tx: DrizzleTx, t: AlertTransition): Promise<void> {
    if (alertStateOf(t.to) === null) return
    await this.notifications.emitInTx(tx, async (sp) => {
      await sp.execute(sourceLockSql(t.sourceId))
      const entered = isAlertEntry(await this.stateBefore(sp, t), t.to)
      if (entered === null) return
      const emailAllowed = emailBudgetLeft(await this.alertsToday(sp, t))
      const admins = await activeAdminIds(sp)
      const capped = entered === 'CAPPED'
      await this.notifications.createManyInTx(
        sp,
        admins.map((userId) => ({
          userId,
          type: 'SOURCE_HEALTH_ALERT' as const,
          title: NOTIFICATION_TITLES.SOURCE_HEALTH_ALERT,
          data: {
            sourceName: t.sourceName,
            state: entered,
            // The cause rides along so a DEGRADED alert names it (sources-10 N1).
            reason: t.to.reason,
            failures: capped ? (t.to.failures ?? null) : null,
            since: capped && t.since !== null ? t.since.toISOString() : null,
            // The send moment: `alertsTodaySql` buckets the email budget by it (a streak alert's
            // `t.at` is the pass clock, not its older event's). Stored as written; the data schema ignores the extra key.
            sentAt: t.at.toISOString(),
          },
          // One alert per transition event; a redelivery of the same event finds the row.
          dedupeKey: `${ALERT_DEDUPE_PREFIX}${t.eventId}`,
          skipEmail: !emailAllowed,
        })),
      )
    })
  }

  private async stateBefore(sp: DrizzleTx, t: AlertTransition): Promise<StateRef> {
    const row = (await sp.execute(stateBeforeSql(t))).rows[0] as Row | undefined
    return {
      state: row?.['to_state'] ?? null,
      reason: row?.['reason_code'] ?? null,
      failures: countOf(row?.['failures']),
      nearCap: isTrue(row?.['near_cap']),
    }
  }

  private async alertsToday(sp: DrizzleTx, t: AlertTransition): Promise<number> {
    const row = (await sp.execute(alertsTodaySql(t))).rows[0] as Row
    return Number(row['alerts'])
  }
}

/** A `::boolean` column: pg hands over a boolean (text `t` from some drivers). An event written before
 * `nearCap` existed has null, which reads as below the cap. */
function isTrue(value: unknown): boolean {
  return value === true || value === 't'
}

/** A failure count from a `::int` column: `null` stays `null`; the driver may hand it over as text. */
function countOf(value: string | null | undefined): number | null {
  // Stryker disable next-line ConditionalExpression: Number(null) is 0, and a 0 count and a null count give the same alert key (a FAILING under 2 never alerts), so dropping the null test is an equivalent mutant; undefined is still covered by the unit spec
  return value === null || value === undefined ? null : Number(value)
}
