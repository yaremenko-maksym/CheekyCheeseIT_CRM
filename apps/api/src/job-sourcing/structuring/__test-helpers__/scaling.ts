import { expect } from 'vitest'

/** A hang, not a slow machine: the only absolute bound, deliberately loose. */
const ABSOLUTE_CAP_MS = 30_000
/** Per-test timeout for a scaling test: it runs the work up to 18 times, under instrumentation too. */
export const SCALING_TEST_TIMEOUT_MS = 120_000
/** Absorbs timer noise and GC when the small input takes a few milliseconds. */
const SLACK_MS = 50
const RUNS = 3
/** Another round is timed only while the bound does not hold. */
const MAX_ROUNDS = 3
/** No further round for a big side this slow: nine runs of both sides have to fit the test timeout. */
const RETRY_BELOW_MS = 5_000

/**
 * CPU milliseconds (user + system) this process spent in `run`. NOT wall clock: on a loaded host
 * a short run fits inside one scheduler slice while a long one is preempted again and again, so a
 * wall-clock ratio of linear work read 2-3x its true value at load ~95 (measured) and failed the
 * factor. Time the process is descheduled is not counted here, so the ratio is the work's own.
 */
export function cpuMs(run: () => unknown): number {
  const started = process.cpuUsage()
  run()
  const { user, system } = process.cpuUsage(started)
  return (user + system) / 1000
}

/** Fastest of a few runs: the minimum filters GC noise; the first run also warms. */
export function fastestMs(run: () => unknown): number {
  let best = Number.POSITIVE_INFINITY
  for (let i = 0; i < RUNS; i += 1) best = Math.min(best, cpuMs(run))
  return best
}

/**
 * The step of the CPU clock: negligible on Linux, 15-16 ms on Windows, where a run that
 * crosses no step reads 0. The smallest of a few, because two busy threads move it twice at once.
 */
function clockStepMs(): number {
  let step = Number.POSITIVE_INFINITY
  for (let i = 0; i < RUNS; i += 1) {
    const started = process.cpuUsage()
    let moved = 0
    while (moved === 0) {
      const { user, system } = process.cpuUsage(started)
      moved = user + system
    }
    step = Math.min(step, moved / 1000)
  }
  return step
}

/**
 * Asserts time(big) <= maxFactor * time(small) + slack, instead of a wall-clock bound that depends
 * on the machine. Build both inputs outside `small` / `big`, so only the work is timed. Linear work
 * on a 4x input takes ~4x; a quadratic one ~16x, so a factor of 8 tells them apart on any machine.
 * The small side counts one clock step more than it reads: it can have cost that much.
 *
 * CPU time still grows when a neighbour shares the core and its cache: linear work once read 8.6x
 * on a loaded host. So a miss is timed again, and the fastest run of each side over all rounds
 * counts. Quadratic work misses the bound in every round.
 */
export function expectScaling(small: () => unknown, big: () => unknown, maxFactor: number): void {
  const stepMs = clockStepMs()
  let smallMs = Number.POSITIVE_INFINITY
  let bigMs = Number.POSITIVE_INFINITY
  const boundMs = (): number => maxFactor * (smallMs + stepMs) + SLACK_MS
  for (let round = 1; round <= MAX_ROUNDS; round += 1) {
    smallMs = Math.min(smallMs, fastestMs(small))
    bigMs = Math.min(bigMs, fastestMs(big))
    if (bigMs <= boundMs() || bigMs >= RETRY_BELOW_MS) break
  }
  expect(bigMs).toBeLessThanOrEqual(boundMs())
  expect(bigMs).toBeLessThan(ABSOLUTE_CAP_MS)
}
