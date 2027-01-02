#!/usr/bin/env node
/**
 * mutation-gate.mjs — a test has to prove it can fail (task-mutation-gate, 2026-08-11).
 *
 * WHY THIS EXISTS
 * ---------------
 * On 2026-08-07/08 the same defect was found EIGHT times in this repo, every time
 * in a place that was considered covered: a check that cannot go red. Three of its
 * shapes are invisible to every linter, because the syntax is flawless:
 *
 *   1. the assertion compares a value against the very constant it should be
 *      pinning  — raise the constant and the bar rises with it;
 *   2. the expected value is derived from the actual one through a ternary;
 *   3. a value is compared with itself via a default-substitution (`?? actual`).
 *
 * Add to that the two that DID have real assertions but read the wrong DOM tree
 * (a dialog renders through a portal; the test queried `container`), and the
 * common property is the same: deleting the behaviour under test changes nothing.
 * That is exactly what mutation testing measures — it deletes the behaviour for
 * you and reports whether anything went red.
 *
 * The reference case ships with the repo:
 * apps/web/app/test/fixtures/PostingMarkdown.vacuum.tsx.txt is a
 * vacuous copy of the PostingMarkdown test (retargeted in task-sources-07c
 * after JobSuggestionDialog.tsx was deleted). Every one of its tests
 * passes against the CURRENT, hardened component, and it kills ZERO of the
 * mutants in its XSS defence in
 * `apps/web/app/components/job-sourcing/PostingMarkdown.tsx`
 * — including the mutant that empties `MARKDOWN_COMPONENTS` outright.
 * `scripts/devops/mutation-gate-vacuum-proof.sh` reproduces that A/B on demand.
 *
 * WHAT IT DOES
 * ------------
 *   --changed   (PR gate)   mutate ONLY the lines this branch changed vs its base.
 *                           A SURVIVING mutant in changed code fails the build.
 *   --full      (nightly)   mutate whole packages on `main`; the survivor
 *                           inventory is what accumulated before the gate existed.
 *
 * WHY LINE-SCOPED AND NOT FILE-SCOPED: mutating whole changed FILES is not
 * proportional to the diff and would be unusable today — a single 386-line
 * component in this repo carries 162 mutants and its (good, real) test file
 * leaves 57 of them alive. Scoping to changed LINES is what makes "one survivor
 * = red" affordable; the backlog is the nightly's job, not the PR's.
 *
 * HOW STRYKER INTERPRETS A LINE RANGE (measured, not assumed — see
 * @stryker-mutator/instrumenter `locationIncluded`): a mutant is generated only
 * when the mutated AST node lies ENTIRELY inside the range. Editing one line in
 * the middle of a 30-line JSX block therefore mutates the expressions on THAT
 * line, not the whole block. That is the intended granularity ("did you test what
 * you changed"), and it is also a real limit: the enclosing block's own mutants
 * are only ever reached by the nightly full run.
 *
 * PR GATE vs NIGHTLY — ignoreStatic considered and rejected (owner decision, 2026-09-03)
 * ----------------------------------------------------------------
 * `ignoreStatic` — Stryker's own flag to skip mutants whose ONLY coverage is
 * at module load time (a constant, a Zod schema default, never inside a
 * per-test run) — was PROPOSED for `--changed` only, prototyped, and
 * REJECTED. It is OFF here, unconditionally, in both `--changed` and
 * `--full`. This section exists so nobody re-proposes it without reading why
 * first.
 *
 * The case for it was real, and the cost of not having it is unresolved, not
 * eliminated by rejecting it: Stryker's own summary on PR #623 (61 static
 * mutants) put them at 11% of the mutant count and 84% of the wall time —
 * killing a static mutant costs the FULL suite regardless of which one test
 * would matter, and that is the single biggest time lever this gate has.
 * Re-measured 2026-12-15 over the last 40 successful `pull_request` runs of
 * `ci.yml` (`gh run list --workflow ci.yml --event pull_request --status
 * success --limit 40` + the per-run jobs API): `Mutation Gate (@crm/api)`
 * median 2.4 min, max 15.4 min; `@crm/web` median 3.3 / max 18.4;
 * `@crm/shared` 0.9 / 2.0; `@crm/inference` 0.9 / 2.1. The sample is
 * successful runs only, so a heavy run that hit the timeout is not in it. The
 * medians sit under the E2E legs (3.5-6.8 min median), but the api and web
 * maxima are more than twice the slowest E2E median: on a heavy diff the
 * mutation leg is the critical path. Sharding the `api` leg by file
 * (backlog 135.1) is decided against: `web` is the slower leg, so the gate would
 * not end sooner (still so with the web chunks, MUTATION_CHUNK). Same figures as `mutation-gate-runbook.md` "PR gate vs
 * nightly". That wall time is the measured price of keeping this gate honest
 * instead of fast.
 *
 * Why rejected: turning it on for `--changed` was verified — by actually
 * running `mutation-gate-vacuum-proof.sh`, not by reasoning about it — to
 * hide exactly the class of object the 2026-08-07 incident was about. With
 * `ignoreStatic` active, 4 of the vacuum-proof's 5 XSS-defence mutants came
 * back `Ignored` (static) and were never exercised at all — both
 * `MARKDOWN_URL_TRANSFORM` and `MARKDOWN_COMPONENTS` in
 * PostingMarkdown.tsx are module-level `export const`s, exactly the
 * shape `ignoreStatic` is built to skip. Only 1 of 5 was actually tested, and
 * arm 1's "the real test kills the defence mutants (>= 4)" assertion — true
 * since this file was written — dropped to 1 while the gate itself reported
 * PASS: green, for a diff that deletes the render-side XSS defence. In the
 * owner's own words, deciding against it: it hides module-level constants —
 * the exact class of the 2026-08-07 incident. A gate that cannot see the one
 * thing it was built to catch is not a gate this repo keeps, whatever time it
 * would have bought.
 *
 * `mutation-gate-vacuum-proof.sh`'s own assertions were never weakened to
 * accommodate the prototype — arm 1 still expects the real test to kill all
 * 4 killable defence mutants — and with `ignoreStatic` off (as it is now,
 * unconditionally), it does: verified live, 5/5 reference mutants exercised,
 * 0 skipped.
 *
 * Separately from the ignoreStatic question, the `web` leg's self-check used
 * to crash before any of this: the frozen vacuum fixture
 * (2026-08-07-JobSuggestionDialog.vacuum.tsx.txt) predated
 * `matchScore`/`matchedKeywords` on `JobSuggestionDto` and the
 * `SourceBudgetPanel`/`useJobSources` render path added by PR #515
 * (2026-08-12) — nothing type-checks a `.txt` fixture before it is copied
 * over the real test file and run. That crash is fixed independently of the
 * ignoreStatic decision above (the fixture's mock now satisfies the current
 * module surface, with historically-accurate inert values — see the
 * fixture's own comments), and with it fixed AND ignoreStatic off, the
 * self-check passes end to end again — verified live, all 4 arms, all 9
 * assertions.
 *
 * The `api` leg remains blocked, for a third, unrelated reason: Stryker's
 * initial (unmutated) dry run is red before mutation starts, because of an
 * existing test — `resume-text-extraction.service.spec.ts`'s "PDF
 * content-stream guard (HIGH-2) … without stalling" asserts a 250ms stall
 * ceiling that a shared CI runner does not reliably meet (observed: ~1.6s).
 * NOT fixed here — `*.spec.ts` is AutoTest's zone
 * (`.claude/rules/common/zone-of-write.md`) — and being fixed in a separate
 * PR as of this writing.
 *
 * See mutation-gate-runbook.md "PR gate vs nightly" for the fuller history
 * (including the alert-template defect that let the nightly stay red for
 * 20+ nights unnoticed — `.claude/tasks/BACKLOG-followups.md` #137) and the
 * current, precise status of each leg.
 *
 * VERDICT RULES
 * -------------
 *   Survived      → RED, UNLESS Stryker's own report says zero tests ran for
 *                   that specific mutant (`testsCompleted === 0`) — see
 *                   "TOOL FAILURE vs a surviving mutant" below. A genuine
 *                   survivor (tests ran, none failed) is still red, and still
 *                   not a percentage: the eight findings above were single
 *                   mutants each, and any percentage threshold would have
 *                   passed them.
 *   Ignored       → allowed ONLY with a reason (`// Stryker disable next-line
 *                   <mutator>: <why>`). The reason is read back out of Stryker's
 *                   own report, so a suppression without one is red HERE too, not
 *                   only in check-mutation-suppressions.mjs. Equivalent mutants are
 *                   real (this repo has one — `img: () => null` mutated to
 *                   `() => undefined` renders identically), so a suppression
 *                   mechanism is not optional: without one, the gate gets
 *                   switched off wholesale. A suppression with no stated reason,
 *                   though, is a silent bypass — the same disease one level up.
 *   NoCoverage    → WARNING, not red, and printed loudly. "Changed lines must be
 *                   covered" is a coverage threshold, which task-mutation-gate
 *                   explicitly leaves to a separate task. Flip with
 *                   MUTATION_NO_COVERAGE_IS_RED=1 when that task lands.
 *   CompileError / RuntimeError → not red per se (Stryker could not build that
 *                   mutant); counted and printed.
 *   Timeout       → counted as killed, which is Stryker's own convention. Note
 *                   the direction of the risk: a too-TIGHT timeout turns
 *                   survivors into false "killed", i.e. a false GREEN. That is
 *                   why timeoutMS (lib/mutation-stryker.mjs) is generous rather than tight. This
 *                   verdict is unchanged, but the COUNT is no longer hidden
 *                   inside "killed": both places that print a killed figure
 *                   show it as `N (M timeout)` when M > 0, and every timeout
 *                   mutant is also listed in its own, non-blocking report
 *                   section — see "Zero survivors with timeouts" in
 *                   mutation-gate-runbook.md for why that count matters even
 *                   though it never fails the build.
 *
 * TOOL FAILURE vs A SURVIVING MUTANT
 * -----------------------------------
 * @stryker-mutator/api's own toMutantRunResult() (run-result-helpers.js) has
 * exactly one rule for a completed mutant run: no failing test → Survived.
 * It does not ask HOW MANY tests ran first — a run that executed zero tests
 * and a run that executed the whole suite both read as "no failure", so both
 * come back Survived. The one field that tells them apart is written into
 * Stryker's own JSON report for every Survived mutant regardless
 * (mutation-test-report-helper.js: `testsCompleted: result.nrOfTests`), and
 * this gate was not reading it. A mutant the runner never actually exercised
 * was therefore reported, and blocked, exactly like one real tests looked at
 * and missed — accusing the CODE of a gap that was actually the TOOL's.
 *
 * This is not hypothetical: reproduced live on this repo, 2026-08-25 — a
 * `@crm/web` diff (task 5/6, cascade edit-preview) generated 33 mutants,
 * Stryker's own clear-text reporter printed "Ran 0.00 tests per mutant on
 * average", and all 33 carried `testsCompleted: 0` in the JSON report despite
 * real, passing unit specs existing for that code. See
 * scripts/devops/mutation-gate-runbook.md "Tool failure vs a surviving
 * mutant" for the reproduction, and for the mechanism read out of the
 * installed sources (backlog 465, 2026-11-19): `vitest-test-runner.js`
 * passes the mutated sandbox file as Vitest's `related`, Vitest's
 * `getTestDependencies()` walks each spec's import graph and RETURNS EARLY
 * when a module has no cached `transformResult`, so the mutated file is
 * absent from `deps`, every spec is filtered out, `ctx.start()` throws
 * `FILES_NOT_FOUND`, and the runner swallows that as "no tests found" and
 * reports `Complete` with an empty `tests` array. The module graph is
 * per-process mutable state, so the trigger is run order and concurrency,
 * never the changed code. Reproduced on demand 2026-11-19 on a LARGE
 * single-file diff (`content-gates.ts` vs `3650374b1^`, 317 mutants): both
 * runs produced one zero-test mutant, at DIFFERENT lines (361 then 312), and
 * the first one's report entry settles the cause by itself —
 * `testsCompleted: 0` next to `coveredBy: 69`, i.e. Stryker's own perTest
 * analysis had already measured 69 tests covering it. A small diff does not
 * reproduce it (nine clean runs, 230 mutants each) while the repo's
 * transcripts hold 21 instances across 6 files.
 *
 * Two things follow, and the second is the one that affects the exit code:
 *
 * 1. A per-mutant reclassification: a `Survived` mutant with
 *    `testsCompleted === 0` is read into `toolFailures` instead of
 *    `survivors`. A `Survived` mutant on the very same line with
 *    `testsCompleted > 0` is a real survivor and blocks exactly as before;
 *    nothing here raises the bar for genuine coverage, it only stops the gate
 *    from inventing a defect out of its own inability to run a test.
 * 2. Every such mutant is then RE-MUTATED ALONE (`retryToolFailures()`, a
 *    second Stryker run narrowed to `rel:line-endLine`) and the build FAILS
 *    (exit 1) only for the ones that ran zero tests TWICE. Because the cause
 *    is per-process graph state, an isolated re-run is the cheap
 *    discriminator: a flap resolves, a genuine "no test can reach this line"
 *    does not. A retry that produces no report at all is exit 2 — an
 *    unverified mutant is never silently accepted. This replaces the earlier
 *    behaviour, where the tool failure was reported loudly and never counted
 *    toward the exit code; the warning-only form let a real coverage hole ride
 *    through the gate on a plausible-looking excuse.
 *
 * NOTHING TO MUTATE vs A REPORT-LESS TOOL FAILURE
 * -------------------------------------------------
 * A diff that changes only comments, class names, or other non-mutable text
 * generates ZERO mutants — and Stryker never writes a JSON report for that
 * run at all. `@stryker-mutator/core`'s `MutationTestExecutor.execute()`
 * (`4-mutation-test-executor.js`) short-circuits BEFORE `reportAll()` ever
 * runs whenever its own INITIAL dry run finds no tests to execute
 * (`dryRunResult.tests.length === 0 && this.options.allowEmpty`) — and with
 * zero mutants there is, correctly, nothing for that dry run to relate tests
 * to. `readReport()` returns `null` for a run like this exactly as it
 * would for a genuine crash, and before this fix `main()` treated the two the
 * same: RED, "Stryker produced no report ... nothing was verified" — which
 * accuses the code of an unverified change when nothing in the diff was
 * verifiable in the first place. Reproduced live, 2026-09-01, on a two-line
 * Tailwind-class-only diff (PR #620,
 * apps/web/app/components/layout/notifications-bell.tsx): `Instrumenter
 * Instrumented 1 source file(s) with 0 mutant(s)`, Stryker exit 0, no report
 * file written, gate exit 2 on a diff with no logic in it at all.
 *
 * The trap, stated correctly (code-review CR-M-1 on PR #621 corrected an
 * earlier version of this comment): the danger is NOT the "vitest.related
 * found no tests" failure documented above — that one DOES write a report,
 * with its mutants marked Survived and testsCompleted 0, which is exactly
 * why the per-mutant reclassification catches it. It never reaches here.
 *
 * The danger is any OTHER whole-run failure that also ends with no report
 * and a clean exit code. Such a failure is indistinguishable from a
 * legitimate zero by those two facts alone, so "no report + Stryker exited
 * 0" is NOT by itself proof there was nothing to check. The one fact that tells the two
 * apart is written to Stryker's own log unconditionally, before either path
 * is even reached: the instrumenter's own mutant count
 * (`@stryker-mutator/instrumenter`'s `instrumenter.js`: `this.logger.info(
 * 'Instrumented %d source file(s) with %d mutant(s)', files.length,
 * mutants.length)`, logged during instrumentation, step 2 of 4, well before
 * the dry run in step 3 that decides whether a report gets written at all).
 * `parseInstrumentedMutantCount()` reads that count straight out of the
 * captured log; only an EXACT zero, combined with Stryker's own exit code 0,
 * is read as "legitimately nothing to mutate" and passes with a loud,
 * explicit message. A nonzero count, a missing line, or a nonzero exit still
 * fails exactly as before this fix — this widens nothing else.
 *
 * TIME BUDGET
 * -----------
 * The run is killed at MUTATION_BUDGET_SECONDS and the gate goes RED with an
 * explicit message naming the budget, what had been mutated so far, and how to
 * raise it. It must never degrade to "skipped because it was slow": a gate that
 * quietly passes under load reproduces precisely the failure this task is about.
 *
 * ENV
 * ---
 *   MUTATION_BASE_SHA          explicit diff base (wins over everything)
 *   MUTATION_BASE_REF          fallback ref for merge-base (default: origin/main)
 *   MUTATION_BUDGET_SECONDS    wall-clock budget for the whole gate (default:
 *                              7200 for --changed, 14400 for --full; a large
 *                              local diff did not fit in the old 900. CI and
 *                              the pre-push hook pass their own)
 *   MUTATION_DRY_RUN_TIMEOUT_MINUTES  Stryker's OWN dryRunTimeoutMinutes — an
 *                              absolute timeout for the INITIAL (unmutated)
 *                              test run only, separate from and nested inside
 *                              MUTATION_BUDGET_SECONDS above (default: 20).
 *                              Stryker's own default is 5 — task-mutation-
 *                              gate-dryrun-timeout, 2026-09-24: the `@crm/web`
 *                              leg's ~2900-test dry run under
 *                              `coverageAnalysis: perTest` on a shared CI
 *                              runner no longer reliably finishes inside 5
 *                              minutes (PR #706, two consecutive CI failures
 *                              on the same commit: "DryRunExecutor Initial
 *                              test run timed out!" at exactly 5:00, report
 *                              never written, gate exit 1 with zero mutants
 *                              actually tried). Must be a positive integer;
 *                              an invalid value falls back to the default
 *                              with a loud warning rather than silently using
 *                              Stryker's own (too-tight) built-in default.
 *   MUTATION_CONCURRENCY       Stryker workers (default: min(4, cpus-1))
 *   MUTATION_PACKAGES          comma list to restrict packages (default: all)
 *   MUTATION_ONLY_FILES        comma list of `path[:from-to]` NARROWING filters,
 *                              INTERSECTED with the changed ranges — it can only
 *                              ever shrink the scope, never add to it, so a run
 *                              that is green with it set is not evidence of
 *                              anything and a run that is red with it set is
 *                              genuinely red. For local iteration ("re-check just
 *                              this file") and for mutation-gate-vacuum-proof.sh.
 *                              Never set in the PR gate.
 *   MUTATION_ROTATION          `k/N` (integers, 1 <= k <= N), --full only
 *                              (backlog 150): mutate only the files whose
 *                              stable path hash puts them in slice k of N (see
 *                              rotationSlice). Ignored with a warning in
 *                              --changed; a malformed value fails the gate; a
 *                              selected package whose slice is empty fails it
 *                              too (exit 2), never a quiet skip.
 *   MUTATION_CHUNK             `k/N`, --changed only: mutate only chunk k of the
 *                              changed files (see chunkFiles). Every chunk is its
 *                              own run with its own dry run and its own budget. A
 *                              malformed value, or --full, fails the gate; an
 *                              empty chunk says so and passes.
 *   MUTATION_NO_COVERAGE_IS_RED  1 → NoCoverage mutants fail the build too
 *   MUTATION_SURVIVOR_BUDGET   allowed survivors before going red (default 0;
 *                              the nightly workflow sets this deliberately)
 *
 * `--changed --plan-only` prints the plan, writes `empty=true|false` to GITHUB_OUTPUT and
 * exits before Stryker is needed, so CI can skip install + build for an empty chunk.
 *
 * EXIT CODES
 * ----------
 *   0  gate passed (possibly with warnings, possibly nothing to mutate)
 *   1  survivors / reasonless suppressions — the gate did its job
 *   2  the gate could not run (bad base ref, Stryker crash, budget exceeded).
 *      Deliberately NOT 0: "we could not check" is not "it is fine".
 */

import { appendFileSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fail, REPORT_DIR, summary } from './lib/mutation-common.mjs'
import { pinNodeOrExit } from './lib/mutation-node-pin.mjs'
import {
  defaultBudgetSeconds,
  parseDryRunTimeoutMinutes,
  parseKofN,
} from './lib/mutation-options.mjs'
import {
  chunkFiles,
  PACKAGES,
  planChanged,
  planEntry,
  planFull,
  resolveBase,
} from './lib/mutation-plan.mjs'
import { parseInstrumentedMutantCount, readReport, zeroCounts } from './lib/mutation-report.mjs'
import {
  API_BUILD_LOCK_DIR,
  buildLockMessage,
  isBuildLockFailure,
  liveBuildLockHolder,
  retryToolFailures,
  runStryker,
  STRYKER_BIN,
  writeConfig,
} from './lib/mutation-stryker.mjs'
import { reportVerdict } from './lib/mutation-verdict.mjs'

// ── main ──────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2)
  const mode = args.includes('--full') ? 'full' : 'changed'
  if (!args.includes('--full') && !args.includes('--changed')) {
    fail('pass --changed (PR gate) or --full (nightly). Refusing to guess.')
  }

  // MUTATION_ROTATION=k/N (backlog 150): parsed first, so a malformed value
  // fails before any other setup. Honoured only in --full.
  const rotationRaw = (process.env.MUTATION_ROTATION || '').trim()
  let rotation = null
  if (rotationRaw && mode === 'changed') {
    console.warn('::warning::MUTATION_ROTATION is ignored in --changed mode')
  } else if (rotationRaw) {
    rotation = parseKofN('MUTATION_ROTATION', rotationRaw)
  }

  const chunkRaw = (process.env.MUTATION_CHUNK || '').trim()
  const chunk = chunkRaw ? parseKofN('MUTATION_CHUNK', chunkRaw) : null
  const planOnly = args.includes('--plan-only')
  if (mode === 'full' && (chunk || planOnly)) {
    fail('MUTATION_CHUNK and --plan-only work with --changed only')
  }

  const budgetSeconds = Number(process.env.MUTATION_BUDGET_SECONDS || defaultBudgetSeconds(mode))
  if (!Number.isFinite(budgetSeconds) || budgetSeconds <= 0) {
    fail(
      `MUTATION_BUDGET_SECONDS must be a positive number, got '${process.env.MUTATION_BUDGET_SECONDS}'`,
    )
  }
  if (!planOnly) console.log(`mutation-gate: budget ${budgetSeconds}s`)
  const concurrency = Number(
    process.env.MUTATION_CONCURRENCY || Math.max(1, Math.min(4, cpus().length - 1)),
  )
  const { value: dryRunTimeoutMinutes, warning: dryRunTimeoutWarning } = parseDryRunTimeoutMinutes(
    process.env.MUTATION_DRY_RUN_TIMEOUT_MINUTES,
  )
  if (dryRunTimeoutWarning) console.warn(`::warning::mutation-gate: ${dryRunTimeoutWarning}`)
  const survivorBudget = Number(process.env.MUTATION_SURVIVOR_BUDGET || 0)
  const noCoverageIsRed = process.env.MUTATION_NO_COVERAGE_IS_RED === '1'
  const only = (process.env.MUTATION_PACKAGES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  // An unknown name would filter every package out and read as "nothing to mutate" (backlog 579).
  const known = PACKAGES.map((p) => p.name)
  const unknown = only.filter((name) => !known.includes(name))
  if (unknown.length > 0) {
    fail(
      `MUTATION_PACKAGES names unknown package(s): ${unknown.join(', ')}. ` +
        `Known: ${known.join(', ')}`,
    )
  }

  rmSync(REPORT_DIR, { recursive: true, force: true })
  mkdirSync(REPORT_DIR, { recursive: true })

  let planned
  let baseInfo = null
  if (mode === 'changed') {
    baseInfo = resolveBase()
    console.log(`mutation-gate: diff base ${baseInfo.sha.slice(0, 12)} (${baseInfo.how})`)
    planned = planChanged(baseInfo.sha)
  } else {
    planned = planFull(rotation)
  }

  let { plan } = planned
  const { skipped } = planned
  if (only.length > 0) plan = plan.filter((p) => only.includes(p.pkg.name))

  if (chunk) {
    const { chunkWithHeavyFiles } = await import('./lib/mutation-heavy-files.mjs')
    plan = plan.flatMap(({ pkg, byFile }) => {
      const chunks = chunkWithHeavyFiles(pkg, byFile, chunk.n, chunkFiles)
      const mine = chunks[chunk.k - 1]
      console.log(
        `mutation-gate: chunk ${chunkRaw} — ${pkg.name}: ${mine.length} of ${byFile.length} ` +
          `changed file(s); files per chunk: ${chunks.map((c) => c.length).join(' / ')}`,
      )
      return mine.length > 0 ? [planEntry(pkg, mine)] : []
    })
  }

  if (rotation) {
    // Written before Stryker starts, so the "checked X of Y" note survives a dead sweep.
    const label = `${rotation.k}/${rotation.n}`
    const lines = plan.map(
      (p) =>
        `mutation-gate: rotation ${label} — ${p.pkg.name}: ${p.files} of ${p.filesTotal} file(s)`,
    )
    for (const l of lines) console.log(l)
    summary(['### Mutation rotation', '', ...lines.map((l) => `- ${l}`), ''])
    // An empty slice mutates nothing, so it can only ever read as clean: refuse it.
    const empty = plan.filter((p) => p.files === 0)
    if (empty.length > 0) {
      const names = empty.map((p) => `${p.pkg.name} (0 of ${p.filesTotal})`).join(', ')
      summary([
        `**Empty rotation slice ${label}:** ${names} — nothing to mutate, gate refused.`,
        '',
      ])
      fail(`rotation ${label} selects 0 files in ${names}; refusing to report a clean sweep`)
    }
    writeFileSync(
      path.join(REPORT_DIR, 'rotation.json'),
      JSON.stringify(
        {
          rotation: label,
          packages: plan.map((p) => ({
            name: p.pkg.name,
            filesChecked: p.files,
            filesTotal: p.filesTotal,
          })),
        },
        null,
        2,
      ) + '\n',
    )
  }

  for (const s of skipped) console.log(`mutation-gate: skipping ${s}`)

  if (planOnly) {
    const files = plan.reduce((sum, p) => sum + p.files, 0)
    console.log(`mutation-gate: plan only — ${files} file(s) to mutate in this run`)
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(process.env.GITHUB_OUTPUT, `empty=${files === 0}\n`)
    return 0
  }

  if (plan.length === 0) {
    const note = chunk
      ? `chunk ${chunkRaw} has 0 changed files — nothing to mutate in this chunk.`
      : mode === 'changed'
        ? 'no mutable source lines changed vs the base — nothing to mutate.'
        : 'no packages selected.'
    console.log(`mutation-gate: ${note}`)
    summary(['### Mutation gate', '', `\`${mode}\` — ${note}`])
    return 0
  }

  // Checked HERE, not before the two early-returns above (task-mutation-gate-
  // mechanical, AC1/AC5). Stryker is only actually needed once there is at least
  // one mutant to generate: a docs-only push, or one that only touches excluded
  // paths, must be able to say "nothing to mutate" without requiring Stryker to
  // be installed at all. The pre-push hook (.claude/hooks/pre-bash-mutation-
  // gate.sh) relies on exactly this ordering to distinguish "nothing changed"
  // (fast, infra-independent) from "Stryker missing" (a real, separate SKIP
  // reason) — checking this first would have collapsed both into one message.
  if (!existsSync(STRYKER_BIN)) {
    fail(`StrykerJS is not installed (${STRYKER_BIN} missing). Run pnpm install first.`)
  }

  if (plan.some((p) => p.pkg.dir === 'apps/api')) {
    const holder = liveBuildLockHolder()
    if (holder !== null) fail(buildLockMessage(`pid ${holder} holds ${API_BUILD_LOCK_DIR}`))
  }

  const startedAt = Date.now()
  const totals = zeroCounts()
  const allSurvivors = []
  const allToolFailures = []
  // The subset of `allToolFailures` that ran zero tests TWICE — once in the
  // package run, once in its own isolated re-run (backlog 465). Only these
  // fail the build; a first-sighting zero-test mutant never does.
  const confirmedToolFailures = []
  const allTimeouts = []
  const allUncovered = []
  const allBadSuppressions = []
  const allSuppressed = []
  const perPackage = []
  // Packages where Stryker instrumented the changed lines and found ZERO
  // mutants — task-mutation-gate-zero-mutants. Tracked separately from
  // `perPackage` (which already carries one row per package regardless) so
  // the verdict section can call this out explicitly, by name, instead of
  // it reading as an ordinary all-zero row that happens to look clean.
  const zeroMutantPackages = []

  for (const { pkg, patterns, files, filesTotal, lines } of plan) {
    const elapsed = Date.now() - startedAt
    const remainingMs = budgetSeconds * 1000 - elapsed
    if (remainingMs <= 0) {
      budgetExceeded(pkg, budgetSeconds, elapsed, perPackage)
    }

    const scope =
      mode === 'changed'
        ? `${chunk ? `chunk ${chunkRaw}: ` : ''}${files} file(s), ${lines} changed line(s)`
        : rotation
          ? `rotation ${rotation.k}/${rotation.n}: ${files} of ${filesTotal} files`
          : 'whole package'
    console.log(`\n=== mutation-gate: ${pkg.name} — ${scope} ===`)
    if (mode === 'changed') for (const p of patterns) console.log(`    mutate ${p}`)

    const reportPath = path.join(REPORT_DIR, `${pkg.name.replace(/[^a-z0-9]+/gi, '-')}.report.json`)
    const configFile = writeConfig(pkg, patterns, reportPath, concurrency, dryRunTimeoutMinutes)
    const pkgStarted = Date.now()
    const res = await runStryker(pkg, configFile, remainingMs)
    const pkgSeconds = ((Date.now() - pkgStarted) / 1000).toFixed(1)

    if (res.timedOut) {
      budgetExceeded(pkg, budgetSeconds, Date.now() - startedAt, perPackage)
    }

    const parsed = readReport(reportPath, pkg)
    if (!parsed) {
      // Legitimately nothing to mutate — task-mutation-gate-zero-mutants. See
      // the module header, "NOTHING TO MUTATE vs A REPORT-LESS TOOL FAILURE",
      // for the full mechanism. The check is deliberately narrow and BOTH
      // halves are required: Stryker's own exit code must be clean AND its
      // own instrumenter log must say EXACTLY zero mutants — a nonzero count,
      // a missing line (`parseInstrumentedMutantCount` returns `null`, which
      // `=== 0` never matches), or a nonzero exit all fall through to the
      // existing fail() paths below, unchanged.
      const instrumentedMutants = parseInstrumentedMutantCount(res.out)
      if (res.code === 0 && instrumentedMutants === 0) {
        console.log(
          `mutation-gate: ${pkg.name} — nothing to mutate: Stryker instrumented the ` +
            `changed line(s) and generated 0 mutants. The diff has no mutable code here ` +
            `(comments, class names, whitespace, ...) — verified nothing, because there ` +
            `was nothing to verify. This is NOT a tool failure.`,
        )
        perPackage.push({ name: pkg.name, seconds: pkgSeconds, counts: zeroCounts(), scope })
        zeroMutantPackages.push({ name: pkg.name, scope })
        continue
      }

      console.error(res.out.split('\n').slice(-40).join('\n'))
      if (isBuildLockFailure(res.out))
        fail(`${pkg.name}: ${buildLockMessage('lock or EBUSY in the Stryker output above')}`)
      // Stryker refuses to mutate anything when the UNMUTATED suite is already
      // red, and says so in one specific sentence. Worth naming explicitly:
      // otherwise this reads as "the mutation gate is broken" when what actually
      // happened is that a test failed — most likely a flaky one, since the same
      // suite ran green in the `pnpm test` step a few minutes earlier. Sending
      // someone to debug the gate instead of their test costs an afternoon.
      if (res.out.includes('failed tests in the initial test run')) {
        fail(
          `${pkg.name}: the test suite itself is red BEFORE any mutation is applied, so ` +
            `Stryker refused to start (see the failing test named above). This is not a ` +
            `surviving mutant — fix or de-flake that test. Mutation testing re-runs the ` +
            `suite many times, so a timing-sensitive test that passes once and fails once ` +
            `will stop the gate here.`,
        )
      }
      fail(
        `Stryker produced no report for ${pkg.name} (exit ${res.code}). The run did not ` +
          `complete, so nothing was verified. Full output above.`,
      )
    }

    // A mutant that ran zero tests is re-run once, in isolation, before the
    // gate says anything about it — backlog 465. See retryToolFailures() for
    // why a retry and not a hard fail on the first sighting.
    let retry = null
    if (parsed.toolFailures.length > 0) {
      retry = await retryToolFailures(
        pkg,
        parsed.toolFailures,
        concurrency,
        dryRunTimeoutMinutes,
        budgetSeconds * 1000 - (Date.now() - startedAt),
        parsed.survivors,
      )
    }

    for (const k of Object.keys(totals)) totals[k] += parsed.counts[k] ?? 0
    allSurvivors.push(...parsed.survivors)
    if (retry) {
      console.log(
        `mutation-gate: ${pkg.name} — re-verification in ${retry.seconds}s: ` +
          `${retry.confirmed.length} still ran ZERO tests, ${retry.resolved.length} verified ` +
          `on the second run`,
      )
      // Real survivors the retry found are survivors for the ordinary reason:
      // a test executed the mutated line and passed. They block.
      allSurvivors.push(...retry.survivors)
      allToolFailures.push(...retry.confirmed)
      confirmedToolFailures.push(...retry.confirmed)
      for (const r of retry.resolved) {
        console.log(
          `::notice file=${r.where.split(':')[0]},line=${r.where.split(':')[1]}::mutant ` +
            `${r.mutator} ran zero tests on the first pass and was verified by the isolated ` +
            `re-run — a truncated related-file resolution, not a coverage gap (backlog 465).`,
        )
      }
    } else {
      // Either there were no tool failures at all (the common case, nothing to
      // push), or none of them carried a file and a line — a mutant the gate
      // cannot even address is a mutant it cannot re-verify, and that counts as
      // confirmed rather than quietly tolerated.
      allToolFailures.push(...parsed.toolFailures)
      confirmedToolFailures.push(...parsed.toolFailures)
    }
    allTimeouts.push(...parsed.timeouts)
    allUncovered.push(...parsed.uncovered)
    allBadSuppressions.push(...parsed.badSuppressions)
    allSuppressed.push(...parsed.suppressed)
    perPackage.push({ name: pkg.name, seconds: pkgSeconds, counts: parsed.counts, scope })
  }

  return reportVerdict({
    mode,
    baseInfo,
    budgetSeconds,
    dryRunTimeoutMinutes,
    survivorBudget,
    noCoverageIsRed,
    startedAt,
    totals,
    perPackage,
    zeroMutantPackages,
    allSurvivors,
    allToolFailures,
    confirmedToolFailures,
    allTimeouts,
    allUncovered,
    allBadSuppressions,
    allSuppressed,
  })
}

function budgetExceeded(pkg, budgetSeconds, elapsedMs, perPackage) {
  const done = perPackage.map((p) => `${p.name} (${p.seconds}s)`).join(', ') || 'none'
  summary([
    '### Mutation gate — BUDGET EXCEEDED',
    '',
    `Budget ${budgetSeconds}s exhausted after ${(elapsedMs / 1000).toFixed(1)}s while mutating \`${pkg.name}\`.`,
    `Completed before the cut-off: ${done}.`,
  ])
  fail(
    `time budget of ${budgetSeconds}s exhausted after ${(elapsedMs / 1000).toFixed(1)}s while ` +
      `mutating ${pkg.name}. Completed before the cut-off: ${done}. NOTHING was verified for ` +
      `the remaining packages — this is red on purpose rather than a silent skip. Either cut ` +
      `the diff, or raise MUTATION_BUDGET_SECONDS in the workflow with a reason.`,
  )
}

// A template string `file://${argv[1]}` never equals file:///C:/... on Windows, so the
// gate exited 0 there without running; and import.meta.url is the RESOLVED file, so a
// symlink / junction in argv[1] is resolved first (test-mutation-gate-windows-paths.sh).
function isEntryPoint(metaUrl, argv1, windows = process.platform === 'win32') {
  if (!argv1) return false
  let p = argv1
  try {
    p = realpathSync(argv1)
  } catch {
    /* not on disk (the pure tests): compare as given */
  }
  return metaUrl === pathToFileURL(p, { windows }).href
}

// Guarded so scripts/devops/tests/test-mutation-gate-reporting.sh can `import`
// groupSuppressions() / looksIntegrationOnly() / splitUncoveredByIntegrationHint()
// (task-mutation-gate-mechanical AC2/AC3/AC6) / formatKilled() (task-mutation-
// gate-timeout-visibility) / parseInstrumentedMutantCount() (task-mutation-
// gate-zero-mutants) without triggering a real Stryker run —
// `node mutation-gate.mjs --changed` is unaffected, since argv[1] there IS this
// file.
const isMain = isEntryPoint(import.meta.url, process.argv[1])
if (isMain) {
  // 'reexec': a child under the pinned node owns the run and the exit code, so the
  // parent must not also run main().
  if (pinNodeOrExit() === 'continue') {
    main().then(
      (code) => process.exit(code),
      (err) => fail(`unexpected failure: ${err?.stack ?? err}`),
    )
  }
}

// The guard tests import the whole gate from this file.
export { defaultBudgetSeconds, fail, isEntryPoint, parseDryRunTimeoutMinutes }
export { pinNodeOrExit, resolveNodePin, samePath, withExe } from './lib/mutation-node-pin.mjs'
export {
  changedRanges,
  chunkFiles,
  fnv1a32,
  isExcludedFromMutation,
  PACKAGES,
  planFull,
  resolveBase,
  rotationSlice,
} from './lib/mutation-plan.mjs'
export {
  formatKilled,
  groupSuppressions,
  looksIntegrationOnly,
  parseInstrumentedMutantCount,
  readReport,
  splitUncoveredByIntegrationHint,
} from './lib/mutation-report.mjs'
export {
  mutantKey,
  partitionRetriedToolFailures,
  retryMutatePatterns,
  retryNoReportMessage,
  retryOutcome,
  retrySurvivorsForFirstPass,
  splitAddressable,
  toolFailureAnnotation,
  toolFailureExitCode,
} from './lib/mutation-retry.mjs'
export {
  buildLockMessage,
  cleanupSandbox,
  isBuildLockFailure,
  liveBuildLockHolder,
  retryToolFailures,
} from './lib/mutation-stryker.mjs'
