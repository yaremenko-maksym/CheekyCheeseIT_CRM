/**
 * mutation-classify.mjs — the one place that decides what a StrykerJS mutant
 * record MEANS (backlog #122).
 *
 * Shared by scripts/devops/mutation-gate.mjs (per-PR gate) and
 * scripts/devops/check-mutation-tally.mjs (nightly tally). Before this module
 * the gate reclassified a zero-test survivor as a tool failure while the
 * nightly counted the same mutant as a survivor, so one report gave two
 * verdicts.
 *
 * The rule: a `Survived` mutant with `testsCompleted === 0` (absent counts as
 * 0) is a TOOL FAILURE, not a survivor — the runner executed no test against
 * it, so nothing was verified. Stryker writes `testsCompleted` for every
 * Survived mutant (mutation-test-report-helper.js:
 * `testsCompleted: result.nrOfTests`). The full measured history of this rule
 * lives in mutation-gate.mjs's module header.
 *
 * Returns:
 *   'tool-failure' — Survived with zero tests run
 *   'survived'     — Survived with at least one test run (a real survivor)
 *   'killed'       — Killed or Timeout (Stryker counts a Timeout as detected)
 *   'other'        — every other status (NoCoverage, Ignored, CompileError, …)
 */
export function classifyMutant(m) {
  if (m.status === 'Survived') return (m.testsCompleted ?? 0) === 0 ? 'tool-failure' : 'survived'
  if (m.status === 'Killed' || m.status === 'Timeout') return 'killed'
  return 'other'
}
