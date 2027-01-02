/** Decisions about mutants that ran zero tests: what to re-run, and what the re-run proved. */

/**
 * The `mutate` patterns that re-verify exactly the given zero-test mutants and
 * nothing else — pure, exported and tested, because getting the RANGE wrong
 * here does not fail loudly: Stryker's range filter includes only mutants
 * CONTAINED in the range, so a too-narrow range silently mutates nothing,
 * writes no report, and (through `retryToolFailures()`) reads as "still
 * unverified". Measured 2026-11-19: the reproduced mutant spans lines 361-365
 * and `...content-gates.ts:361-361` produced `0 mutant(s)`.
 */
export function retryMutatePatterns(toolFailures) {
  return [
    ...new Set(
      toolFailures
        .filter((t) => t.rel && t.line)
        .map((t) => `${t.rel}:${t.line}-${t.endLine ?? t.line}`),
    ),
  ]
}

/**
 * Splits the first pass's unverified mutants into the ones the retry can
 * re-mutate and the ones it cannot — CR-M-2 / SR-LOW. A mutant with no file or
 * no line has no `mutate` pattern, so the retry says nothing about it; it used
 * to be dropped on the floor, which turned an unverifiable mutant into a pass
 * as soon as ANY of its neighbours was addressable.
 */
export function splitAddressable(toolFailures) {
  return {
    addressable: toolFailures.filter((t) => t.rel && t.line),
    unaddressable: toolFailures.filter((t) => !(t.rel && t.line)),
  }
}

/**
 * The whole decision the retry's report drives, as one pure function so that
 * every branch of it is testable without a Stryker run: who is still
 * unverified, who the re-run cleared, and which of the re-run's survivors
 * belong to this first pass at all.
 */
export function retryOutcome({
  addressable,
  unaddressable = [],
  verifiedKeys,
  retrySurvivors = [],
  firstPassSurvivors = [],
}) {
  const { confirmed, resolved } = partitionRetriedToolFailures(addressable, verifiedKeys)
  const survivors = retrySurvivorsForFirstPass(retrySurvivors, firstPassSurvivors)
  // A mutant the retry ran tests against AND did not kill is a real survivor,
  // and it is NOT `resolved` (panel finding on PR #1424): `resolved` is what
  // `main()` prints its `::notice ... not a coverage gap` for, so leaving the
  // mutant in both lists made the gate state, about one mutant, that the
  // re-run cleared it while simultaneously blocking on it as a survivor. The
  // notice is now printed only for mutants the retry KILLED or timed out.
  const survivorKeys = new Set(survivors.map(mutantKey))
  return {
    confirmed: [...confirmed, ...unaddressable],
    resolved: resolved.filter((t) => !survivorKeys.has(mutantKey(t))),
    survivors,
  }
}

/**
 * The exit-2 message for a re-verification that produced no report — and it
 * states WHICH of the two causes it was, because the operator's next move
 * differs: a retry the budget cut short is re-run with a larger
 * `MUTATION_BUDGET_SECONDS`, while a retry that crashed needs the Stryker
 * output above it read (LOW finding on PR #1424: both used to read "produced no
 * report", which sent the reader looking for a crash that never happened).
 */
export function retryNoReportMessage({ pkgName, addressable, code, timedOut, remainingMs }) {
  const first = addressable[0]
  const why =
    timedOut || remainingMs <= 0
      ? `the isolated re-verification hit the gate's remaining time budget ` +
        `(${Math.max(0, Math.round(remainingMs / 1000))}s left of MUTATION_BUDGET_SECONDS when it ` +
        `started) and was killed before Stryker wrote a report`
      : `the isolated re-verification produced no report (exit ${code})`
  return (
    `${pkgName}: ${addressable.length} mutant(s) ran zero tests and ${why}, so they are still ` +
    `unverified. First unverified mutant: ${first.where} (${first.mutator}).`
  )
}

/**
 * Splits the first pass's unverified mutants by what the isolated re-run said
 * about them — backlog 465. A pure function so its own test can drive both
 * sides of the decision (the retry still reports zero tests → red; the retry
 * verified it → green) without a Stryker run.
 *
 * Keyed on `mutantKey()` — the mutant's full span plus mutator and replacement,
 * because a killed SIBLING of the same mutator on the same line must not absolve
 * the mutant that ran zero tests (CR-H-1; see mutantKey() below).
 *
 * THE RULE IS POSITIVE EVIDENCE, NOT ABSENCE. `verifiedKeys` holds the mutants
 * the retry report shows a test actually ran against; a mutant is `resolved`
 * only if it is IN that set. Everything else is `confirmed`, which covers both
 * "the retry reported zero tests again" and "the retry never re-ran it at all"
 * — the second is the dangerous one, because an absence looks exactly like a
 * clean result (`verification-integrity.md`, form A).
 */
export function partitionRetriedToolFailures(first, verifiedKeys) {
  const verified = verifiedKeys instanceof Set ? verifiedKeys : new Set(verifiedKeys ?? [])
  return {
    confirmed: first.filter((t) => !verified.has(mutantKey(t))),
    resolved: first.filter((t) => verified.has(mutantKey(t))),
  }
}

/**
 * The identity of ONE mutant, stable across runs — CR-H-1 / SR-M-1 on PR #1424.
 *
 * Stryker's own mutant ids are per-run, so the retry's ids never equal the
 * first pass's; the match therefore has to be rebuilt out of what both reports
 * state about the same source construct: the file, the FULL span
 * (start line:column to end line:column), the mutator and the replacement.
 *
 * Location plus mutator alone is NOT enough, and that was a real defect rather
 * than a theoretical one: a single line commonly carries several mutants of the
 * same mutator (`a && b` yields two `ConditionalExpression`s; an object literal
 * nested in another yields two `ObjectLiteral`s). Under the looser key, a
 * SIBLING the retry happened to kill marked its unkilled neighbour `resolved`,
 * i.e. the gate went green on a mutant that ran zero tests twice — the exact
 * outcome backlog 465 exists to prevent. The same looseness let a first-pass
 * survivor re-generated by the retry's line range be counted a second time.
 *
 * Two mutants identical in ALL of these fields are indistinguishable here, and
 * Stryker does not generate such a pair: a mutator applied to one construct
 * yields one replacement per span.
 */
export function mutantKey(rec) {
  const span = `${rec.line ?? '?'}:${rec.column ?? '?'}-${rec.endLine ?? '?'}:${rec.endColumn ?? '?'}`
  return `${rec.rel ?? '?'}|${span}|${rec.mutator ?? '?'}|${rec.replacement ?? ''}`
}

/**
 * The retry's survivors that the first pass did not already report — CR-M-1 + backlog 500.
 * The retry's `mutate` range is LINES, not mutants, so it re-generates every neighbour on those
 * lines; a neighbour the first pass already counted as a survivor would be pushed a second time
 * (deduped here against `firstPassSurvivors`). A mutant that survived ONLY on the retry — a
 * neighbour the first pass killed, or the unverified target itself — is a real survivor and is
 * kept: this used to keep only the first pass's tool-failure mutants and silently dropped the
 * rest (PR #1559 round 10). Pure and exported so both halves are pinned by a test.
 */
export function retrySurvivorsForFirstPass(retrySurvivors, firstPassSurvivors = []) {
  const seen = new Set(firstPassSurvivors.map(mutantKey))
  return retrySurvivors.filter((srv) => !seen.has(mutantKey(srv)))
}

/**
 * The gate's verdict on the re-verified mutants, as a function rather than a
 * line buried in `main()` — CR-M-4 / SPEC-M-1 (AC 2). `main()` needs a real
 * Stryker run and cannot be driven from a test, so the two halves AC 2 asks for
 * are pulled out here and tested directly: a confirmed zero-test mutant makes
 * the gate exit 1, and the annotation names the file, the line and the mutator
 * so the failure is actionable from the CI log alone.
 *
 * The other half of AC 2 — a missing retry report is exit 2, never a pass — is
 * `retryNoReportMessage()` plus `fail()`, which exits 2 by construction.
 */
export function toolFailureExitCode(confirmed) {
  return (confirmed ?? []).length > 0 ? 1 : 0
}

/** The GitHub annotation for one mutant that ran zero tests twice. */
export function toolFailureAnnotation(t) {
  const replacement = (t.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
  // `coveredBy` is Stryker's own perTest verdict on this mutant, printed beside
  // `testsCompleted: 0` because the two together say which of the two possible
  // causes this is: a non-zero count means tests DO reach the line and the
  // runner failed to run them; zero means no test reaches it.
  const msg =
    `mutant NOT VERIFIED (${t.mutator}) — the test runner executed ZERO tests for it ` +
    `(testsCompleted: 0) on the package run AND on an isolated re-run of its own lines. ` +
    `Stryker's perTest analysis says ${t.coveredBy ?? 0} test(s) cover it. ` +
    `Nothing was checked here: this fails the build (backlog 465). Replacement: ${replacement}`
  const [file, line] = String(t.where).split(':')
  return `::error file=${file},line=${line}::${msg}`
}
