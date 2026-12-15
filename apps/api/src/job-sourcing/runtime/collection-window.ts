import type { JobSourceType } from '@crm/shared'
import type { Logger } from '@nestjs/common'
import { type JobRunLedger, NoOpenCycleError } from '../ownership/job-run-ledger'
import type { ClaimRefusal } from '../ownership/ledger-policy'
import type { JobRunWorker, RunReport } from './job-run-worker'

/**
 * The bounded collection window of one daily handler (r5 Task 2.5 T5; ADR
 * 2026-10-24-job-source-run-ownership.md, T5, SR-M-19, SR-L-19).
 *
 * Each pass: `recoverExpired` (EVERY iteration, so a run killed mid-window is recovered inside it),
 * then one claim for the free slots, for this handler's type set only, then a bounded wait that
 * ends early when a run finishes. The window ends when nothing was claimed, nothing runs and nothing
 * of the set is still due (`DRAINED`), or `windowMs` after `startedAt` (`WINDOW`), whichever comes first, and then closes
 * the cycle. Runs still in flight at the end keep their own deadline; the window does not wait for
 * them, so no slow run, hung ban store or hung database call can stretch it past `windowMs`. The
 * closing call gets `CLOSE_GRACE_MS` more, no longer. NOT covered here: the handler's steps BEFORE
 * the window (`openCycle`, `recoverExpired`, `sweepOrphanReservations`, the 05:00 DOU collection)
 * are unbounded; their time is spent out of the window (it is measured from the handler's start).
 * A source refused `HOST_RATE_GAP` whose gap opens within the ledger's 10-minute look-ahead keeps
 * the window open and is claimed once it opens; a gap further out, a paused host and a persistent
 * refusal (`NOT_ACTIVATABLE`, `TRANSPORT_NOT_WIRED`) do not.
 *
 * Every step is in its own try/catch and the function never rejects. The monotonic clock here is
 * the handler's own: the ledger takes no clock.
 */

export interface WindowDeps {
  readonly ledger: Pick<JobRunLedger, 'recoverExpired' | 'closeCycle' | 'countDue'>
  readonly worker: Pick<JobRunWorker, 'startDue' | 'activeRuns'>
  readonly logger: Pick<Logger, 'log' | 'warn' | 'error'>
  /** Monotonic milliseconds. Default `performance.now`. */
  readonly monotonicNow?: () => number
}

export interface CollectionWindowInput {
  readonly cycleId: string
  readonly types: readonly JobSourceType[]
  /** Measured from `startedAt`. */
  readonly windowMs: number
  /** The longest wait between two claims. */
  readonly intervalMs: number
  /** Spec seam only (the ledger's `onlyIds`): a spec on a shared database claims its own rows. */
  readonly onlyIds?: readonly string[] | undefined
  /** The handler's start, on the same clock as `monotonicNow`. Default: now. */
  readonly startedAt?: number
  /**
   * Source fetch strategy U3: claim and count with the SWEEP predicate (every enabled scheduled
   * source once in this cycle, whatever its slot). A source refused in this window is skipped for
   * the rest of it, unless the refusal is one a later pass can outlive (`SWEEP_RETRIED`).
   */
  readonly sweep?: boolean
  /**
   * SFS U10 (ADR 6a, step 3): claim and count with the DETAIL_ONLY-pass predicate (detail-capable
   * sources with a pending DETAIL_FETCH row, once per cycle) AND run every claim with scope
   * `DETAIL_ONLY` (no list request). Mutually exclusive with `sweep`.
   */
  readonly detailPass?: boolean
  /**
   * Backlog 343 (i): the tick's window. Its runs read only the fetch profile's `routinePages`;
   * every other window (sweep, detail pass, daily HTML) reads every page.
   */
  readonly routine?: boolean
}

/** Refusals that end when another run ends or a host gap opens: the sweep tries those again. */
export const SWEEP_RETRIED: ReadonlySet<ClaimRefusal> = new Set(['HOST_BUSY', 'HOST_RATE_GAP'])

export interface WindowSummary {
  readonly ended: 'DRAINED' | 'WINDOW'
  readonly iterations: number
  readonly claimed: number
  readonly cycleClosed: boolean
}

const TIMED_OUT = Symbol('timed out')

/** What the final `closeCycle` may take once the window is spent (a hung connection must not hold the handler). */
export const CLOSE_GRACE_MS = 5_000

/** `promise`, or `TIMED_OUT` after `ms` (unref-ed, always cleared). The promise itself is not cancelled. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, ms))
    timer.unref()
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

const nameOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e)

export async function runCollectionWindow(
  deps: WindowDeps,
  input: CollectionWindowInput,
): Promise<WindowSummary> {
  const now = deps.monotonicNow ?? (() => performance.now())
  const startedAt = input.startedAt ?? now()
  const remaining = (): number => input.windowMs - (now() - startedAt)
  const pending = new Set<Promise<unknown>>()
  // Sweep OR detail pass: sources refused in this window, never re-picked or counted in it (CR-M-2).
  const skipped = new Set<string>()
  const sweep = (): { sweep: { cycleId: string; skipIds: string[] } } | Record<string, never> =>
    input.sweep === true ? { sweep: { cycleId: input.cycleId, skipIds: [...skipped] } } : {}
  // U10: the detail pass's claim/count scope and (for the claim only) the DETAIL_ONLY run scope.
  // CR-M-2: carries the same skip set as the sweep, so a refused source is not re-picked or counted.
  const detailPass = ():
    { detailPass: { cycleId: string; skipIds: string[] } } | Record<string, never> =>
    input.detailPass === true
      ? { detailPass: { cycleId: input.cycleId, skipIds: [...skipped] } }
      : {}
  let iterations = 0
  let claimed = 0
  let ended: WindowSummary['ended'] = 'WINDOW'

  // A step that throws or hangs is logged and skipped; it never stops the next step.
  const step = async <T>(label: string, work: () => Promise<T>): Promise<T | undefined> => {
    try {
      const out = await within(work(), remaining())
      if (out === TIMED_OUT) {
        deps.logger.warn(`collection window: ${label} did not settle within the window`)
        return undefined
      }
      return out
    } catch (error) {
      deps.logger.error(`collection window: ${label} failed (${nameOf(error)})`)
      return undefined
    }
  }

  while (remaining() > 0) {
    iterations += 1
    await step('recoverExpired', () => deps.ledger.recoverExpired())
    let claimedNow = 0
    let cycleGone = false
    const started = await step('claim', () =>
      deps.worker
        .startDue({
          cycleId: input.cycleId,
          onlyTypes: input.types,
          ...(input.onlyIds === undefined ? {} : { onlyIds: input.onlyIds }),
          ...sweep(),
          ...detailPass(),
          ...(input.detailPass === true ? { scope: 'DETAIL_ONLY' as const } : {}),
          ...(input.routine === true ? { routine: true as const } : {}),
        })
        .catch((error: unknown) => {
          // Backlog 341 (a) / 404: the cycle is closed (another replica's window, or this trigger
          // key's earlier run: `openCycle` hands back a CLOSED row's id). Nothing more can be
          // claimed under it. An expected end, not a failure: it was logged as
          // `claim failed (RangeError)` before.
          if (!(error instanceof NoOpenCycleError)) throw error
          cycleGone = true
          return undefined
        }),
    )
    if (cycleGone) {
      deps.logger.log('collection window: the cycle is no longer open; nothing more to claim')
      ended = 'DRAINED'
      break
    }
    if (started !== undefined) {
      // CR-M-2: both cadence-free passes skip a source they refused with a reason a later pass
      // cannot outlive; a host-timed refusal (SWEEP_RETRIED) is left claimable for when its gap opens.
      if (input.sweep === true || input.detailPass === true) {
        for (const r of started.refused) if (!SWEEP_RETRIED.has(r.reason)) skipped.add(r.sourceId)
      }
      claimedNow = started.claimed
      claimed += claimedNow
      // Only a claim that started runs is waited on: a pass that claimed nothing hands back an
      // already-settled promise, and racing on it would wake the loop at once, every pass.
      if (claimedNow > 0) {
        const settled: Promise<RunReport[]> = started.settled.finally(() => pending.delete(settled))
        pending.add(settled)
        settled.catch(() => undefined)
      }
    }
    if (claimedNow === 0 && deps.worker.activeRuns === 0) {
      // Nothing of ours runs. Sources still due but not claimable (behind another replica's run on
      // their host) are waited for; a failed count counts as none, so a sick database ends the window.
      const due = await step('countDue', () =>
        deps.ledger.countDue({
          onlyTypes: input.types,
          lookaheadMs: remaining(),
          ...(input.onlyIds === undefined ? {} : { onlyIds: input.onlyIds }),
          ...sweep(),
          ...detailPass(),
        }),
      )
      if (due === undefined || due === 0) {
        ended = 'DRAINED'
        break
      }
    }
    const wait = Math.min(input.intervalMs, remaining())
    // Early wake-up: the next claim can use the slot (and the host) a finished run frees.
    await within(Promise.race([...pending]), wait)
  }

  let cycleClosed = false
  try {
    const closed = await within(deps.ledger.closeCycle(input.cycleId), CLOSE_GRACE_MS)
    if (closed === TIMED_OUT) {
      deps.logger.warn('collection window: closing the cycle did not settle within its grace')
    } else {
      cycleClosed = closed
    }
  } catch (error) {
    deps.logger.error(`collection window: closing the cycle failed (${nameOf(error)})`)
  }
  deps.logger.log(
    `collection window ${ended}: iterations=${iterations}, claimed=${claimed}, running=${deps.worker.activeRuns}`,
  )
  return { ended, iterations, claimed, cycleClosed }
}
