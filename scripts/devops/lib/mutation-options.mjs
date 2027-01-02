/** Parses the gate's environment knobs (see ENV in mutation-gate.mjs's header). */
import { fail } from './mutation-common.mjs'

/**
 * Parses MUTATION_DRY_RUN_TIMEOUT_MINUTES — task-mutation-gate-dryrun-timeout,
 * 2026-09-24. A pure function (no env/console access) so
 * scripts/devops/tests/test-mutation-gate-dry-run-timeout.sh can exercise the
 * validation directly, the same discipline every other exported helper of
 * the gate already holds itself to. `raw` is `undefined`/empty/whitespace-only →
 * the default, no warning (that is simply "not set"). Anything present but not
 * a positive integer → the default WITH a warning, never a hard `fail()`: an
 * operator typo in this one knob must not turn into "the whole gate could not
 * run" when a safe, generous default is right there.
 */
const DRY_RUN_TIMEOUT_MINUTES_DEFAULT = 20

export function parseDryRunTimeoutMinutes(raw) {
  const trimmed = raw?.trim()
  if (!trimmed) return { value: DRY_RUN_TIMEOUT_MINUTES_DEFAULT, warning: null }
  const parsed = Number(trimmed)
  if (Number.isInteger(parsed) && parsed > 0) {
    return { value: parsed, warning: null }
  }
  return {
    value: DRY_RUN_TIMEOUT_MINUTES_DEFAULT,
    warning:
      `MUTATION_DRY_RUN_TIMEOUT_MINUTES='${trimmed}' is not a positive integer — ` +
      `falling back to the default (${DRY_RUN_TIMEOUT_MINUTES_DEFAULT}).`,
  }
}

/** Parses a `k/N` env value; anything else fails the gate. */
export function parseKofN(name, raw) {
  const m = /^(\d+)\/(\d+)$/.exec(raw)
  const k = m ? Number(m[1]) : NaN
  const n = m ? Number(m[2]) : NaN
  if (!m || n < 1 || k < 1 || k > n) {
    fail(`${name} must be k/N with integers 1 <= k <= N, got '${raw}'`)
  }
  return { k, n }
}

/** The budget when MUTATION_BUDGET_SECONDS is not set. */
export const defaultBudgetSeconds = (mode) => (mode === 'full' ? 14400 : 7200)
