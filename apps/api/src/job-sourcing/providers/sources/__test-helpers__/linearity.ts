import { expect } from 'vitest'

/**
 * Load-robust linearity check for hostile-input scans (spec-only helper).
 *
 * An absolute wall-clock budget (`toBeLessThan(100)`) flakes under CPU load even
 * when the scan is linear, because scheduler noise alone can stretch a few-ms
 * scan past the budget. What these specs must catch is super-linear behaviour
 * (ReDoS / quadratic backtracking), not absolute speed — so instead of timing
 * one input size against a fixed budget, time the same generator at size n and
 * 4n (`scaledBytes` is the 4n size) and assert the growth ratio: linear work
 * grows ~4x, quadratic grows ~16x+, hence the < 10 bound
 * (`t(4n) / max(t(n), 1 ms) < 10`). A generous 3000 ms ceiling on the 4n
 * per-run time still fails fast on a catastrophic hang.
 *
 * Under Stryker the assertions are skipped (the measurement still runs):
 * instrumenting every expression stretches the clock with no change to the
 * scan, and a mutant that makes it super-linear is still caught there by
 * Stryker's own timeout. This preserves the guard the nextleveljobs
 * apply-button spec already carried for its absolute budget.
 */
export const LINEAR_SCALING_MAX_RATIO = 10
export const LINEAR_SCALING_CEILING_MS = 3000

const ROUNDS = 3
const SCALE_FACTOR = 4
// Equal-work timed blocks: 10 runs at n vs 3 runs at 4n move ~the same total
// bytes, so both blocks take ~the same wall time and a stretch of machine load
// slows them alike. Timing single runs instead lets the short baseline run
// slip into a quiet gap that the 4x-longer scaled run cannot fit into, which
// inflates the measured ratio of even a linear scan past the bound (measured
// under load: best-of-3 ratios of 11–27 for the linear scans here).
const BASELINE_REPS = 10
const SCALED_REPS = 3

export interface ScalingMeasurement<T> {
  /** Best block's per-run ms at scaledBytes / 4. */
  readonly baselineMs: number
  /** Best block's per-run ms at scaledBytes. */
  readonly scaledMs: number
  /** Median paired-round ratio scaled / max(baseline, 1); linear ~4, quadratic ~16+. */
  readonly ratio: number
  readonly baselineResult: T
  readonly scaledResult: T
}

interface TimedBlock<T> {
  /** Per-run ms: block wall time / reps. */
  ms: number
  result: T
}

const timedBlock = <T>(run: (input: string) => T, input: string, reps: number): TimedBlock<T> => {
  const started = performance.now()
  let result: T | undefined
  for (let i = 0; i < reps; i += 1) {
    result = run(input)
  }
  return { ms: (performance.now() - started) / reps, result: result as T }
}

/**
 * Time `run` over `buildInput` at scaledBytes/4 and at scaledBytes.
 *
 * Each size is timed as equal-work blocks (BASELINE_REPS runs at n vs
 * SCALED_REPS runs at 4n, timed as one block each and divided back to a
 * per-run time), paired in ROUNDS rounds (baseline + scaled back to back,
 * order alternating) so both sizes sample the same stretch of machine load.
 * The asserted ratio is the median of the per-round ratios
 * scaledRound / max(baselineRound, 1), so one round poisoned by a load spike
 * cannot by itself fail a linear scan, and one round with a spiked baseline
 * cannot acquit a quadratic one. `baselineMs` / `scaledMs` report the best
 * block's per-run time at each size (the ceiling applies to the scaled best).
 * One untimed warmup run at each size absorbs JIT/GC cold-start so it cannot
 * inflate a denominator and mask super-linear growth.
 */
export function measureScaling<T>(
  buildInput: (targetBytes: number) => string,
  run: (input: string) => T,
  scaledBytes: number,
): ScalingMeasurement<T> {
  const baselineBytes = scaledBytes / SCALE_FACTOR
  const baselineInput = buildInput(baselineBytes)
  const scaledInput = buildInput(scaledBytes)
  run(baselineInput)
  run(scaledInput)
  let baseline: TimedBlock<T> | undefined
  let scaled: TimedBlock<T> | undefined
  const roundRatios: number[] = []
  for (let round = 0; round < ROUNDS; round += 1) {
    const order = round % 2 === 0 ? ['baseline', 'scaled'] : ['scaled', 'baseline']
    let roundBaseline: TimedBlock<T> | undefined
    let roundScaled: TimedBlock<T> | undefined
    for (const which of order) {
      if (which === 'baseline') {
        roundBaseline = timedBlock(run, baselineInput, BASELINE_REPS)
        if (baseline === undefined || roundBaseline.ms < baseline.ms) baseline = roundBaseline
      } else {
        roundScaled = timedBlock(run, scaledInput, SCALED_REPS)
        if (scaled === undefined || roundScaled.ms < scaled.ms) scaled = roundScaled
      }
    }
    roundRatios.push(
      (roundScaled as TimedBlock<T>).ms / Math.max((roundBaseline as TimedBlock<T>).ms, 1),
    )
  }
  roundRatios.sort((a, b) => a - b)
  const baselineBest = baseline as TimedBlock<T>
  const scaledBest = scaled as TimedBlock<T>
  return {
    baselineMs: baselineBest.ms,
    scaledMs: scaledBest.ms,
    ratio: roundRatios[Math.floor(roundRatios.length / 2)] as number,
    baselineResult: baselineBest.result,
    scaledResult: scaledBest.result,
  }
}

/**
 * `measureScaling` plus the linearity assertions: ratio < 10 and the 4n run
 * under the 3000 ms ceiling. Returns the measurement so callers keep their
 * functional assertions on `scaledResult` (and `baselineResult`).
 */
export function expectLinearScaling<T>(
  buildInput: (targetBytes: number) => string,
  run: (input: string) => T,
  scaledBytes: number,
): ScalingMeasurement<T> {
  const measurement = measureScaling(buildInput, run, scaledBytes)
  if (process.env['STRYKER_MUTATOR_WORKER'] === undefined) {
    expect(
      measurement.ratio,
      `scaling ratio ${measurement.baselineMs.toFixed(2)}ms -> ${measurement.scaledMs.toFixed(2)}ms ` +
        `must stay < ${LINEAR_SCALING_MAX_RATIO} (linear ~4, quadratic ~16+)`,
    ).toBeLessThan(LINEAR_SCALING_MAX_RATIO)
    expect(
      measurement.scaledMs,
      `scaled run must stay under the ${LINEAR_SCALING_CEILING_MS} ms ceiling`,
    ).toBeLessThan(LINEAR_SCALING_CEILING_MS)
  }
  return measurement
}
