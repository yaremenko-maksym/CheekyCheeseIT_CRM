/** What the run worker can be tuned with, and the bounds it refuses to start outside of. */

/**
 * THE RUN WORKER (r5 Task 2.5 T7; ADR 2026-10-24-job-source-run-ownership.md, T7). It runs
 * `REPORTING` adapters, and only through the ledger: `claimDue` / `claimSource` -> `runClaimed`.
 * Nothing else in the codebase runs a reporting adapter (SR-M-23); DOU stays on the legacy path.
 *
 *  - It calls `recoverExpired` ONCE, before its first claim (AC 16).
 *  - A bounded pool: at most `poolSize` runs at once; a claim asks for the free slots, never more.
 *  - Per run: a heartbeat every `H` on its OWN connection (`deps.heartbeat`, pool `N + 1`); a
 *    heartbeat that finds the run fenced closes the context. A per-run deadline aborts the signal,
 *    and after a grace period a run whose adapter has not settled is ended `PARTIAL` / `DEADLINE`
 *    by the worker itself (SR-M-18), so a never-settling request cannot hold the host forever.
 *  - The run row is ended BEFORE anything is summarised: a summary that fails to build leaves the
 *    run terminal with the counts its page writes already wrote (AC 5). One run's failure is caught and
 *    reported, never thrown: it cannot block another (AC 4).
 *  - A ban the context could not write is written again after `finish` (SR-M-21): `recordHostBan`
 *    is monotone and a same-source repeat is a no-op, so the retry is safe.
 *
 * Persisted error messages: a fixed sentence, our own refusal sentences (`ContextRefusedError`,
 * `RunSetupError`), or a failed batch's last request-report message. That last one is built by the
 * adapter loop (`buildRequestReport`, already redacted) and redacted once more against this run's
 * secrets and capped, but it CAN carry text the loop took from an exception, e.g. the meter store's
 * message in a SmartRecruiters `PERSISTENCE` report. A foreign exception thrown out of the adapter
 * itself persists only its class name. Logs carry our sentences and class names only, with ONE
 * exception: the `collector_invalid_samples` line at run end (backlog 481) carries the batch's
 * invalid-item samples. Those are adapter-built (`buildInvalidSample`: redacted, truncated, at most
 * `MAX_SAMPLES`) and are redacted once more here against this run's secrets before they are logged.
 */

export const POOL_SIZE_CEILING = 8

export interface WorkerOptions {
  /** The ledger owner prefix of this process (`[a-z0-9._-]`). */
  readonly owner: string
  /** `N`, the bounded pool (1..`POOL_SIZE_CEILING`). */
  readonly poolSize: number
  /** `H`: the heartbeat interval and a page write's budget; `3 H <= L`. */
  readonly heartbeatMs: number
  /** The per-run deadline (#1138 SR-M-1). With the grace, within the ledger's `RUN_MAX_AGE`. */
  readonly runDeadlineMs: number
  /** How long after the deadline an unsettled adapter is waited for before the worker ends the run. */
  readonly deadlineGraceMs: number
  /**
   * How long Nest's shutdown waits for the runs it cancelled to finish (self-heal 2026-12-12). Must
   * stay under the container's stop grace (`stop_grace_period` of `api` in docker-compose.prod.yml).
   */
  readonly shutdownBudgetMs: number
}

/**
 * How long a shutdown waits for ban writes after the runs: two bounded rounds take 3 s of back-off.
 * `shutdownBudgetMs` plus this must stay under the same stop grace.
 */
export const SHUTDOWN_BAN_BUDGET_MS = 5_000

export const DEFAULT_WORKER_OPTIONS: Omit<WorkerOptions, 'owner'> = Object.freeze({
  poolSize: 2,
  heartbeatMs: 60_000,
  runDeadlineMs: 60 * 60_000,
  deadlineGraceMs: 2 * 60_000,
  shutdownBudgetMs: 45_000,
})

export function validateWorkerOptions(
  o: WorkerOptions,
  ledger: { leaseMs: number; runMaxAgeMs: number },
): void {
  const positive = (n: number) => Number.isSafeInteger(n) && n > 0
  if (!/^[a-z0-9][a-z0-9._-]{0,40}$/.test(o.owner)) throw new RangeError('worker: invalid owner')
  if (!positive(o.poolSize) || o.poolSize > POOL_SIZE_CEILING) {
    throw new RangeError(`worker: poolSize must be 1..${POOL_SIZE_CEILING}`)
  }
  if (!positive(o.heartbeatMs) || 3 * o.heartbeatMs > ledger.leaseMs) {
    throw new RangeError('worker: the heartbeat interval must be at most a third of the lease')
  }
  if (!positive(o.shutdownBudgetMs)) throw new RangeError('worker: the shutdown budget is positive')
  if (!positive(o.runDeadlineMs) || !positive(o.deadlineGraceMs)) {
    throw new RangeError('worker: the deadline and its grace are positive')
  }
  if (o.runDeadlineMs + o.deadlineGraceMs > ledger.runMaxAgeMs) {
    throw new RangeError('worker: the deadline and its grace must end within RUN_MAX_AGE')
  }
}
