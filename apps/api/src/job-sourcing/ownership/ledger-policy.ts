import { COLLECTION_ERROR_CODES, type CollectionErrorCode } from '../providers/reporting-provider'
import { activationOf } from '../registry/activation'
import type { RegisteredAdapter } from '../registry/registered-adapter'
import {
  MAX_CONSECUTIVE_FAILURES,
  MAX_CONSECUTIVE_FAILURES_CEILING,
  PROBE_EXCLUDED_ERROR_CODE,
} from '../scheduling/due-policy'
import { MAX_SLOWDOWN_LEVEL, nextSlot } from '../scheduling/next-slot'
import type { LedgerCatalogEntry } from './ledger-catalog'

/**
 * The pure decisions of the run ledger (r5 Task 2.5 T3; ADR 2026-10-24-job-source-run-ownership.md,
 * "Claiming", "Failure accounting"). `job-run-ledger.ts` applies them in SQL under the row locks;
 * keeping them here is what lets the unit suite, and so the mutation gate, see every branch.
 */

/**
 * The claim's refusal reasons, a closed list written to `job_sources.last_error_code` (ADR T3,
 * "New codes"). `HOST_KEY_MISSING` is T8's own refusal for a NULL or policy-less host key; the ADR's
 * list predates it and it fails closed the same way, so it is carried here rather than dropped.
 */
export const CLAIM_REFUSALS = [
  'MANIFEST_ENTRY_MISSING',
  'NOT_ACTIVATABLE',
  'READINESS_BLOCKED',
  'TRANSPORT_NOT_WIRED',
  'METER_MISSING',
  'HOST_KEY_MISSING',
  'HOST_PAUSED',
  'HOST_BUSY',
  'HOST_RATE_GAP',
  'HOST_DAILY_CAP',
  // U11: the host's request budget would be exceeded by this claim.
  'HOST_REQUEST_BUDGET',
  // U1b: the entry's fetch profile is null (owner, Q8): never claimed by schedule.
  'NOT_SCHEDULED',
] as const
export type ClaimRefusal = (typeof CLAIM_REFUSALS)[number]

export interface GateInput {
  /** The registry's adapter for the row's `type`. */
  readonly adapter: RegisteredAdapter | undefined
  /** The catalog entry the row's `manifest_id` resolves to. */
  readonly entry: LedgerCatalogEntry | undefined
  /** The DATABASE clock, read in the claim transaction (SR-L-21). */
  readonly dbNow: Date
  /** The meter's account key through `account_meter_id`, or null when there is no meter row. */
  readonly meterKey: string | null
  /**
   * U1b: true for a SCHEDULED claim, false for a manual one. Required (CR-M-1): only an explicit
   * `false` skips the null-profile refusal, so a caller that omits it fails closed.
   */
  readonly scheduled: boolean
}

/**
 * Step 2 of a claim, on the locked row (SR-H-5). The KIND comes first: the ledger claims only
 * `REPORTING` adapters, so DOU (`LEGACY`) is refused `NOT_ACTIVATABLE` before its missing manifest
 * entry or NULL host key is even read (AC 18, SR-M-23).
 *
 * T2's activation check (`activationOf`) decides the rest: `NOT_VERIFIED` (an owner decision with no
 * captured evidence, an unverified payload) is `NOT_ACTIVATABLE` -- evidence is not permission; a
 * `BLOCKED` type (a permission, key, deadline or status blocker) or a blocked entry is
 * `READINESS_BLOCKED`.
 */
export function claimGate(input: GateInput): ClaimRefusal | null {
  const { adapter, entry, dbNow } = input
  if (adapter?.contract !== 'REPORTING') return 'NOT_ACTIVATABLE'
  if (entry === undefined || entry.type !== adapter.type) return 'MANIFEST_ENTRY_MISSING'
  const status = activationOf(adapter, entry.activationFacts(dbNow))
  const entryReady = entry.entryReadiness(dbNow) === 'CANDIDATE'
  if (status === 'NOT_VERIFIED') return 'NOT_ACTIVATABLE'
  if (status !== 'ACTIVATABLE' || !entryReady) return 'READINESS_BLOCKED'
  if (!adapter.transportWired || adapter.adapterVersion === null) {
    return 'TRANSPORT_NOT_WIRED'
  }
  if (entry.quotaDeclared && input.meterKey === null) return 'METER_MISSING'
  if (input.scheduled !== false && entry.fetchProfile === null) return 'NOT_SCHEDULED'
  return null
}

/** r5 Task 6.5: why an ADMIN `enabled = true` is refused. */
export type EnableRefusal = 'NOT_READY' | 'AUTH_PAUSED'

/** A1k: the `last_error_code` of a provider's access refusal (auth / entitlement / policy). */
export const AUTH_PAUSE_CODE = PROBE_EXCLUDED_ERROR_CODE

/**
 * r5 Task 6.5: switching a source on never grants readiness and never clears an access refusal
 * (A1k: the provider refused us, which a retry cannot fix). The stored readiness and the claim
 * gate (`claimGate`, manual) must both pass; `ACCESS_POLICY` stays until an ADMIN
 * `resetFailures`, the explicit audited action. Ordinary failures are left to backoff/cooldown.
 */
export function enableRefusal(input: {
  readonly storedReadiness: string
  readonly gate: ClaimRefusal | null
  /** The raw `last_error_code` cell; only an exact `ACCESS_POLICY` pauses. */
  readonly lastErrorCode: unknown
}): EnableRefusal | null {
  if (input.storedReadiness === 'BLOCKED' || input.gate !== null) return 'NOT_READY'
  if (input.lastErrorCode === AUTH_PAUSE_CODE) return 'AUTH_PAUSED'
  return null
}

export { MAX_SLOWDOWN_LEVEL }

/** The endings that slow a source down (ADR section 4): the provider is struggling, not refusing. */
const SLOWING_CODES: ReadonlySet<CollectionErrorCode | null> = new Set<CollectionErrorCode | null>([
  'RATE_LIMIT',
  'UPSTREAM',
  'TRANSIENT_NETWORK',
])

/**
 * U2 (source fetch strategy ADR, section 4): the `job_sources.slowdown_level` a finish writes.
 * +1 when the run ended `RATE_LIMIT`, `UPSTREAM` or `TRANSIENT_NETWORK`; -1 after a clean run (the
 * `SUCCESS` effect); any other ending leaves it. Always within 0..`MAX_SLOWDOWN_LEVEL`, the CHECK
 * `ck_job_sources_slowdown_level_range`.
 */
export function nextSlowdownLevel(
  current: number,
  code: CollectionErrorCode | null,
  effect: EndingEffect,
): number {
  const step = SLOWING_CODES.has(code) ? 1 : effect === 'SUCCESS' ? -1 : 0
  return Math.min(MAX_SLOWDOWN_LEVEL, Math.max(0, current + step))
}

const DAY_MS = 24 * 3_600_000

/**
 * U1b (source fetch strategy ADR, sections 2-3): the `next_attempt_at` a finish writes, from the
 * entry's fetch profile at the database clock `dbNow`, with the provider floor in minutes, the
 * source's slow-down level (U2) and the manifest id as the stagger key. `null` for a null profile:
 * the source has no next scheduled attempt. An entry the catalog does not hold keeps the daily
 * cadence it had before U1b (its claim is refused `MANIFEST_ENTRY_MISSING` anyway).
 * `min_interval_hours` is not an input.
 */
export function nextAttemptAt(
  dbNow: Date,
  manifestId: string,
  entry: LedgerCatalogEntry | undefined,
  slowdownLevel: number,
): Date | null {
  if (entry === undefined) return new Date(dbNow.getTime() + DAY_MS)
  if (entry.fetchProfile === null) return null
  return nextSlot(dbNow, entry.fetchProfile, {
    floorMinutes: entry.floorHours * 60,
    slowdownLevel,
    staggerKey: manifestId,
  })
}

/**
 * Self-heal (2026-12-12): how soon a source is due again after a one-off blip or a run cut short
 * by a shutdown, instead of its full (slowdown-widened) cadence slot.
 */
export const EARLY_RETRY_MS = 30 * 60_000

/** The failure codes of a provider blip a quick retry can fix; never a 4xx-derived refusal. */
const EARLY_RETRY_CODES: ReadonlySet<CollectionErrorCode | null> =
  new Set<CollectionErrorCode | null>(['TRANSIENT_NETWORK', 'UPSTREAM'])

/**
 * Whether a run's ending earns the early retry: the FIRST failure of a streak (`failuresAfter` is
 * the `consecutive_failures` the finish writes) on a transient code, or a `CANCELLED` ending (only
 * the worker's own abort produces one: a shutdown cut a live run). Later failures of a streak keep
 * the cadence, slowdown and backoff.
 */
export function earnsEarlyRetry(
  effect: EndingEffect,
  code: CollectionErrorCode | null,
  failuresAfter: number,
): boolean {
  if (effect === 'FAILURE') return failuresAfter === 1 && EARLY_RETRY_CODES.has(code)
  return effect === 'NEUTRAL' && code === 'CANCELLED'
}

/**
 * The `next_attempt_at` of an early retry: `dbNow + max(EARLY_RETRY_MS, provider floor)`, or the
 * cadence slot when that is sooner (the slot already honours the floor). The floor counts from the
 * ending, later than the attempt's start, so the retry is never inside it. The retry term never goes
 * through `nextSlot`, so the slowdown level cannot widen it. A null slot (a never-scheduled source)
 * stays null, and a window-only profile (a window with no off interval: it fetches only on its
 * window days) keeps its cadence slot, since a retry outside the window would be an off-window fetch.
 */
export function earlyRetryAt(
  dbNow: Date,
  slot: Date | null,
  entry: LedgerCatalogEntry | undefined,
): Date | null {
  if (slot === null) return null
  const profile = entry?.fetchProfile
  if (profile?.window != null && profile.offIntervalMinutes === null) return slot
  const floorMs = (entry?.floorHours ?? 0) * 3_600_000
  const retry = dbNow.getTime() + Math.max(EARLY_RETRY_MS, floorMs)
  return new Date(Math.min(slot.getTime(), retry))
}

/**
 * After an attempt, how long an ADMIN enable neither fetches at once nor arms a slot sooner
 * (SR-H-1): max(profile interval, host floor), whole minutes rounded up; a null profile or an
 * entry the catalog does not hold, 24 h. The enable fetch and the enable slot share it.
 */
export function enableWindowMinutes(
  entry: Pick<LedgerCatalogEntry, 'fetchProfile' | 'floorHours'> | undefined,
): number {
  if (entry === undefined || entry.fetchProfile === null) return DAY_MS / 60_000
  return Math.ceil(Math.max(entry.fetchProfile.intervalMinutes, entry.floorHours * 60))
}

export type RefusalWrite =
  | { readonly kind: 'NONE' }
  /** `next_attempt_at = NULL`: never due by schedule again (a NULL is not due). */
  | { readonly kind: 'NEVER' }
  | { readonly kind: 'RECHECK' }
  | { readonly kind: 'UNTIL'; readonly at: Date }

const HOST_TIMED: ReadonlySet<ClaimRefusal> = new Set([
  'HOST_PAUSED',
  'HOST_RATE_GAP',
  'HOST_DAILY_CAP',
  'HOST_REQUEST_BUDGET',
])

/**
 * What a SCHEDULED refusal commits to `job_sources.next_attempt_at` (ADR "A refusal never stays at
 * the head of the queue"). `HOST_BUSY` sets nothing: the source waits for the host's run to end. A
 * host refusal moves the source to when its slot opens (a database-computed instant, only written
 * back); without one it falls back to the recheck interval, as every persistent refusal does.
 */
export function refusalWrite(reason: ClaimRefusal, opensAt: Date | null): RefusalWrite {
  if (reason === 'HOST_BUSY') return { kind: 'NONE' }
  // U1b, CR-M-2: "a null profile means never scheduled" (ADR section 1). One write, then the row is
  // never picked again; its first slot comes from the finish of the supervised manual run that
  // connects it (U12, section 8a), which computes `nextSlot` from the profile it then has.
  if (reason === 'NOT_SCHEDULED') return { kind: 'NEVER' }
  if (HOST_TIMED.has(reason) && opensAt !== null) return { kind: 'UNTIL', at: opensAt }
  return { kind: 'RECHECK' }
}

/**
 * Source fetch strategy U3: may the 08:00 sweep claim a source of this catalog entry? Only an
 * entry with an interval profile. A `null` profile is never scheduled (owner, Q8); a `fixedSlots`
 * profile is left to the tick (AC 7: Himalayas' 08:00 slot is the sweep's own time, and one side
 * must skip it -- the sweep does, because the tick is the only path to Remotive's 09/13/17 slots).
 * An unknown entry is not sweepable: the sweep fails closed.
 */
export function isSweepable<E extends Pick<LedgerCatalogEntry, 'fetchProfile'>>(
  entry: E | undefined,
): entry is E & { fetchProfile: NonNullable<E['fetchProfile']> } {
  return entry?.fetchProfile != null && entry.fetchProfile.fixedSlots === undefined
}

// ---------------------------------------------------------------------------
// How a run ends
// ---------------------------------------------------------------------------

export type RunEndOutcome = 'SUCCEEDED' | 'PARTIAL' | 'FAILED' | 'CANCELLED'

const PARTIAL_CODES: ReadonlySet<string> = new Set(['PAGE_CAP', 'COST_STOP', 'DEADLINE'])
const KNOWN_CODES: ReadonlySet<string> = new Set(COLLECTION_ERROR_CODES)

/**
 * The closed table "Every way a run ends", for `finish`. `LEASE_EXPIRED` is refused here: only
 * recovery writes it, so a live worker cannot dress its own failure up as a crash.
 */
export function validateEnding(outcome: RunEndOutcome, code: CollectionErrorCode | null): void {
  const ok =
    outcome === 'SUCCEEDED'
      ? code === null
      : outcome === 'PARTIAL'
        ? PARTIAL_CODES.has(String(code))
        : outcome === 'CANCELLED'
          ? code === 'CANCELLED'
          : outcome === 'FAILED' && KNOWN_CODES.has(String(code)) && code !== 'LEASE_EXPIRED'
  if (!ok) throw new RangeError(`a run cannot end ${outcome} / ${String(code)}`)
}

export type EndingEffect = 'SUCCESS' | 'NEUTRAL' | 'COST_STOP' | 'FAILURE'

/**
 * The row of "Failure accounting" a run's ending selects. A `PARTIAL` run that stopped on its page
 * cap or deadline having persisted ZERO pages is a failure (SR-M-22): otherwise a source that never
 * gets a page through would be re-run forever without reaching the cap. Every `FAILED` code counts,
 * `LEASE_EXPIRED` included (SR-L-18), whatever the run persisted before it (SR-H-4).
 */
export function endingEffect(
  outcome: RunEndOutcome,
  code: CollectionErrorCode | null,
  pagesPersisted: boolean,
): EndingEffect {
  if (outcome === 'SUCCEEDED') return 'SUCCESS'
  if (outcome === 'CANCELLED') return 'NEUTRAL'
  if (outcome === 'PARTIAL' && code === 'COST_STOP') return 'COST_STOP'
  if (outcome === 'PARTIAL' && pagesPersisted) return 'NEUTRAL'
  return 'FAILURE'
}

/** The failure backoff after the `failures`-th consecutive failure: base, doubling, capped. */
export function backoffMs(failures: number, baseMs: number, maxMs: number): number {
  if (!Number.isInteger(failures) || failures < 1) {
    throw new RangeError(`backoff: invalid failure count ${failures}`)
  }
  // The exponent is clamped so the product stays finite; the cap is reached long before.
  return Math.min(baseMs * 2 ** Math.min(failures - 1, 30), maxMs)
}

/**
 * The cooldown, in SECONDS, a FAILURE writes: the backoff after the `failuresAfter`-th failure, capped
 * at `EARLY_RETRY_MS` for an early retry, or the cooldown term of the due predicate would hold the
 * source past its `next_attempt_at`. Host gates still apply.
 */
export function failureCooldownS(
  failuresAfter: number,
  early: boolean,
  baseMs: number,
  maxMs: number,
): number {
  const backoff = backoffMs(failuresAfter, baseMs, maxMs)
  return (early ? Math.min(backoff, EARLY_RETRY_MS) : backoff) / 1000
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface LedgerOptions {
  /** `L`: a claim's and a heartbeat's lease. */
  readonly leaseMs: number
  /** `RUN_MAX_AGE` (SR-M-18): no heartbeat extends a lease past `started_at` + this. */
  readonly runMaxAgeMs: number
  /** `REFUSAL_RECHECK`: how far a persistent refusal pushes `next_attempt_at`. */
  readonly refusalRecheckMs: number
  /** `MAX_CLAIM_SCAN`: candidate transactions one `claimDue` call may run. */
  readonly maxClaimScan: number
  /** `claimSource`'s `lock_timeout` (SR-L-16). */
  readonly claimLockTimeoutMs: number
  readonly backoffBaseMs: number
  readonly backoffMaxMs: number
  readonly maxConsecutiveFailures: number
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export const DEFAULT_LEDGER_OPTIONS: LedgerOptions = Object.freeze({
  leaseMs: 5 * MINUTE,
  runMaxAgeMs: 2 * HOUR,
  refusalRecheckMs: 6 * HOUR,
  maxClaimScan: 50,
  claimLockTimeoutMs: 2_000,
  backoffBaseMs: HOUR,
  backoffMaxMs: DAY,
  maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES,
})

/** Ceilings: each option is a config value with a ceiling (ADR "What this ADR does not decide"). */
const CEILINGS: Readonly<Record<keyof LedgerOptions, number>> = {
  leaseMs: HOUR,
  runMaxAgeMs: DAY,
  refusalRecheckMs: 7 * DAY,
  maxClaimScan: 500,
  claimLockTimeoutMs: 30_000,
  backoffBaseMs: 7 * DAY,
  backoffMaxMs: 7 * DAY,
  maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES_CEILING,
}

export function resolveLedgerOptions(over: Partial<LedgerOptions> = {}): LedgerOptions {
  const o: LedgerOptions = { ...DEFAULT_LEDGER_OPTIONS, ...over }
  for (const key of Object.keys(CEILINGS) as (keyof LedgerOptions)[]) {
    const v = o[key]
    if (!Number.isSafeInteger(v) || v < 1 || v > CEILINGS[key]) {
      throw new RangeError(`ledger option ${key} = ${v} is outside 1..${CEILINGS[key]}`)
    }
  }
  if (o.leaseMs > o.runMaxAgeMs) throw new RangeError('the lease must not outlive RUN_MAX_AGE')
  if (o.backoffBaseMs > o.backoffMaxMs) throw new RangeError('the backoff base exceeds its cap')
  return o
}

// ---------------------------------------------------------------------------
// The manual claim's due terms
// ---------------------------------------------------------------------------

/** Why `claimSource` refused, beyond the gates: the due predicate's own terms, a lock, a race. */
export type ManualRefusal =
  | ClaimRefusal
  | 'NOT_FOUND'
  | 'DISABLED'
  | 'NOT_ACTIVE'
  | 'NO_MANIFEST_ENTRY'
  | 'TRIGGER_MODE'
  | 'SOURCE_GONE'
  | 'FAILURE_CAP'
  | 'COOLING_DOWN'
  | 'ALREADY_RUNNING'
  | 'LOCK_TIMEOUT'
  | 'CONFLICT'

/**
 * Why a manual claim is made. `ENABLE_CATCH_UP`: the fetch an ADMIN enable starts on a stale
 * source (PR #1363) -- a system act, not a human "run now", so a SCHEDULED-only source takes it
 * too. It relaxes ONLY the trigger-mode term; absent, the claim is the human one.
 */
export type ClaimPurpose = 'ENABLE_CATCH_UP'

/**
 * The first failing term of the MANUAL due predicate, in `isDue`'s order, or null when all pass.
 * Each `t_*` is a boolean the claim's SQL computed on the locked row against the database clock;
 * anything but a literal `true` refuses (a NULL included). `ENABLE_CATCH_UP` skips `t_trigger`.
 */
export function manualTermRefusal(
  row: Readonly<Record<string, unknown>>,
  purpose?: ClaimPurpose,
): ManualRefusal | null {
  if (row['t_enabled'] !== true) return 'DISABLED'
  if (row['t_active'] !== true) return 'NOT_ACTIVE'
  if (row['t_manifest'] !== true) return 'NO_MANIFEST_ENTRY'
  if (purpose !== 'ENABLE_CATCH_UP' && row['t_trigger'] !== true) return 'TRIGGER_MODE'
  if (row['t_not_gone'] !== true) return 'SOURCE_GONE'
  if (row['t_cap'] !== true) return 'FAILURE_CAP'
  if (row['t_cool'] !== true) return 'COOLING_DOWN'
  if (row['t_idle'] !== true) return 'ALREADY_RUNNING'
  // The host term of the predicate: a NULL key, or a paused host.
  if (row['t_due'] !== true) return row['host_key'] === null ? 'HOST_KEY_MISSING' : 'HOST_PAUSED'
  return null
}

/**
 * sources-09: the increments the terminal write adds to a run's counters, and whether the attempt
 * answered with anything at all.
 *
 * `refused` is what the attempt read and would not keep (the schema refused it, or its page was
 * discarded); `quarantined` (backlog 471) is what the identity / observation seam quarantined;
 * `lost` is what it read, accepted and failed to store. They are ADDED, never
 * assigned: `received` is also the base the page write's `duplicates = received - unique` was
 * computed from. The run's two CHECK constraints reduce to "every increment of `received` is
 * matched by exactly one disposition increment" -- `refused` matches `invalid`, `quarantined` matches
 * `quarantined`, `lost` matches `persistence_errors` -- so an absent field (0) changes nothing.
 *
 * `run` is the run row read BEFORE the increment, so its `received` is only what the page writes
 * persisted. `nonEmpty` is the value the row will carry AFTER it: a run that read items and kept
 * none of them did answer with something, so `last_nonempty_at` must move for it too.
 */
export function terminalCounters(
  ending: Readonly<{ refused?: number; quarantined?: number; lost?: number }>,
  run: Readonly<Record<string, unknown>>,
): {
  received: number
  invalid: number
  quarantined: number
  persistenceErrors: number
  nonEmpty: boolean
} {
  const refused = ending.refused ?? 0
  const quarantined = ending.quarantined ?? 0
  const lost = ending.lost ?? 0
  const received = refused + quarantined + lost
  return {
    received,
    invalid: refused,
    quarantined,
    persistenceErrors: lost,
    nonEmpty: Number(run['received']) + received > 0,
  }
}
