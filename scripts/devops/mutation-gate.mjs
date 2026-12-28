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
 *                   why timeoutMS below is generous rather than tight. This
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
 * to. `readReport()` above returns `null` for a run like this exactly as it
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
 * `parseInstrumentedMutantCount()` below reads that count straight out of the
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
 *   MUTATION_CHUNK             `k/N`: mutate only chunk k of the changed files
 *                              (see chunkFiles), or with --full only part k of the
 *                              rotation slice (see sliceParts). Every chunk is its
 *                              own run with its own dry run and its own budget. A
 *                              malformed value fails the gate; an empty chunk says
 *                              so and passes with --changed, and fails with --full.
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
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { cpus } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { classifyMutant } from './lib/mutation-classify.mjs'

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SELF_DIR, '../..')

const STRYKER_BIN = path.join(REPO_ROOT, 'node_modules/@stryker-mutator/core/bin/stryker.js')
const VITEST_RUNNER_PLUGIN = path.join(SELF_DIR, 'lib/stryker-vitest-load-errors.mjs')
const REPORT_DIR = path.join(REPO_ROOT, 'reports/mutation')
// The api build cache's cross-process lock (apps/api/src/test/__test-helpers__/compiled-api.ts,
// withBuildLock in ../build-lock.ts): the pre-push hook's `pnpm test` and a gate run share it.
const API_BUILD_LOCK_DIR = path.join(REPO_ROOT, 'apps/api/.build-cache/.lock')

/**
 * The three Vitest-run packages. `apps/e2e` is deliberately absent: every mutant
 * there would cost a full browser run, which is not a gate, it is a night.
 * `apps/landing` is absent for a smaller reason — it has no unit specs of its own
 * worth mutating yet; add it here the day it does.
 *
 * `exclude` mirrors the coverage `exclude` lists already living in each package's
 * vitest config, plus generated files. Everything excluded here is excluded
 * because a UNIT suite structurally cannot kill mutants in it (DI wiring, the
 * Drizzle schema, generated route trees), not because it is unimportant — those
 * paths are guarded by the integration suite, the prod-DDL guard and E2E.
 */
const PACKAGES = [
  {
    name: '@crm/shared',
    dir: 'packages/shared',
    globs: ['src/**/*.ts'],
    exclude: [
      'src/**/*.spec.ts',
      'src/**/*.test.ts',
      'src/**/*.d.ts',
      // Test data the specs import, as in @crm/inference below (backlog 261).
      'src/**/__fixtures__/**',
    ],
  },
  {
    // Added by backlog 461 (2026-11-19): the package existed since #1008 and was
    // NOT in this list, so every change under `packages/inference/src` passed the
    // gate with zero mutants of its own — PR #1396 had to substitute a red-then-
    // green test log for the proof rule of `FLAG_REJECTED` and the `CREDIT` probe
    // scope. Its vitest config (`packages/inference/vitest.config.mts`) is the same
    // node-environment shape `@crm/shared` already runs under, so no per-package
    // Stryker config of its own is needed: `writeConfig()` below generates one.
    name: '@crm/inference',
    dir: 'packages/inference',
    globs: ['src/**/*.ts'],
    exclude: [
      'src/**/*.spec.ts',
      'src/**/*.test.ts',
      'src/**/*.d.ts',
      // Provider response fixtures + the fake-provider helper: test-only inputs the
      // specs import, never product behaviour. Mutating them mutates the test's own
      // data, which cannot be killed by that test.
      'src/**/__fixtures__/**',
    ],
  },
  {
    name: '@crm/api',
    dir: 'apps/api',
    globs: ['src/**/*.ts'],
    exclude: [
      'src/**/*.spec.ts',
      'src/**/*.test.ts',
      'src/**/*.d.ts',
      'src/main.ts',
      'src/**/*.module.ts',
      'src/test/**',
      // ATS suite fixtures + helpers (verified-base-resume Task 7): test-only, run by `test:ats`, not the unit suite.
      'src/**/__ats__/**',
      // Test doubles the specs import, as `__fixtures__` in @crm/shared below (backlog 261).
      // check-api-test-only-imports.mjs fails when product code imports from such a folder.
      'src/**/__test-helpers__/**',
      'src/db/**',
      // ── DECLARATIVE DRIZZLE SCHEMA DEFINITIONS — PATH-SCOPED EXCLUSION ────────
      // OWNER DECISION 2026-10-13 ("Исключить schema/** из mutation-гейта").
      // These files are pure declarations (`pgTable` / `pgEnum` / `relations`).
      // Their mutants (column-name strings, defaults, enum literals) are COVERED —
      // the tables are imported by tests everywhere — yet UNKILLABLE by a unit
      // assertion. Schema correctness is gated elsewhere: drizzle-kit (no-diff
      // against the migrations) + the integration suite. Applies to BOTH
      // `--changed` and `--full`, because both derive from this one list.
      // Trigger: the schema.ts split (#1003) exposed ~213 covered-but-unkillable
      // definition mutants.
      //
      // THIS IS NOT `ignoreStatic`. The owner rejected `ignoreStatic` globally on
      // 2026-09-03 because it hid module-level SECURITY-LOGIC constants (XSS
      // defenses) in ANY file. This exclusion names ONE directory + its barrel;
      // every module-level const anywhere else (services, validation, guards)
      // stays fully mutated. Do NOT widen this to a wildcard outside
      // `database/schema` — tests/test-mutation-gate-schema-exclude.sh pins it.
      'src/database/schema/**',
      'src/database/schema.ts',
    ],
    // Backlog 238: `src/test/**` stays excluded wholesale (the integration globalSetup guard,
    // fixtures and mocks are unkillable by a unit suite), but the live-database guard is product
    // behaviour with its own unit spec, and a diff confined to it used to exit 0 on "nothing to
    // mutate". A NARROW, NAMED re-include — never a wildcard; test-mutation-gate-schema-exclude.sh
    // pins it. Read by isExcludedFromMutation() (--changed) and planFull() (--full).
    reinclude: ['src/test/assert-not-live-db.ts'],
  },
  {
    name: '@crm/web',
    dir: 'apps/web',
    globs: ['app/**/*.ts', 'app/**/*.tsx'],
    exclude: [
      'app/**/*.spec.ts',
      'app/**/*.spec.tsx',
      'app/**/*.test.ts',
      'app/**/*.test.tsx',
      'app/**/__tests__/**',
      'app/**/*.d.ts',
      'app/routeTree.gen.ts',
      'app/client.tsx',
      'app/test/**',
    ],
  },
]

// ── tiny helpers ──────────────────────────────────────────────────────────────

/** Minimal glob → RegExp (`**`, `*`, `?`). Enough for the patterns above. */
function globToRegExp(glob) {
  let out = '^'
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        // `**/` swallows the slash so `a/**/b` also matches `a/b`
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?'
          i += 2
        } else {
          out += '.*'
          i += 1
        }
      } else {
        out += '[^/]*'
      }
    } else if (c === '?') {
      out += '[^/]'
    } else if ('.+^${}()|[]\\'.includes(c)) {
      out += '\\' + c
    } else {
      out += c
    }
  }
  return new RegExp(out + '$')
}

function matchesAny(relPath, globs) {
  return globs.some((g) => globToRegExp(g).test(relPath))
}

/** True when `rel` (path relative to the package dir) is on the package's never-mutate list. */
function isExcludedFromMutation(pkg, rel) {
  if (matchesAny(rel, pkg.reinclude ?? [])) return false
  return matchesAny(rel, pkg.exclude)
}

/** True when a package mutates this file (path relative to the repository root). */
function isMutated(repoPath) {
  return PACKAGES.some((pkg) => {
    const rel = repoPath.slice(pkg.dir.length + 1)
    return (
      repoPath.startsWith(`${pkg.dir}/`) &&
      matchesAny(rel, pkg.globs) &&
      !isExcludedFromMutation(pkg, rel)
    )
  })
}

/**
 * git quotes a name that holds a tab, a quote or a backslash, and no package matches it then.
 * `name` is what git printed, without the `b/` of a diff header.
 */
function refuseQuotedName(name) {
  if (name.startsWith('"') && isMutated(name.slice(1, -1))) {
    fail(`${name} holds a character that git quotes, so it cannot be mutated. Rename the file.`)
  }
}

function git(args, { allowFail = false } = {}) {
  // quotePath off: a non-ASCII path stays as it is, else no package matches it and the file is skipped.
  const res = spawnSyncCapture('git', ['-c', 'core.quotePath=false', ...args])
  if (res.code !== 0 && !allowFail) {
    fail(`git ${args.join(' ')} failed (exit ${res.code}):\n${res.output}`)
  }
  return res
}

/** Runs a command to completion, returning its exit code AND its output. */
function spawnSyncCapture(cmd, args) {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { code: 0, output: stdout }
  } catch (err) {
    return {
      code: typeof err.status === 'number' ? err.status : 1,
      output: `${err.stdout ?? ''}${err.stderr ?? ''}${err.message ?? ''}`,
    }
  }
}

function fail(message) {
  console.error(`::error::mutation-gate: ${message}`)
  process.exit(2)
}

/**
 * Pin the runtime BEFORE anything else (2026-10-17 follow-up to PR #1016).
 *
 * The gate drives Stryker over the vitest specs, and the shared i18n specs only run on
 * the project's Node (.nvmrc major + engines.node minimum): on Node 20 the compiled
 * catalog fails to load with "Cannot use import statement outside a module". The
 * harness hook pre:bash:mutation-gate runs `node mutation-gate.mjs --changed` on the
 * SHELL's node BEFORE git starts husky, so .husky/pre-push's pin never gets a chance;
 * the old outcome was an unmutated dry run that was red for a reason unrelated to the
 * diff, reported as "the suite itself is red" and downgraded to a SKIP.
 *
 * The rule lives in scripts/devops/lib/ensure-node.sh (ONE implementation, shared with
 * .husky/pre-push). This probes it with the RUNNING node first on PATH, so it judges
 * the node actually executing this file:
 *   - acceptable            -> action 'continue';
 *   - a satisfying nvm node -> action 'reexec' (node + the PATH to run it with);
 *   - none / undeterminable -> action 'refuse', message = the lib's own explanation
 *     (names the version found and the version required). Exit 2, the gate's existing
 *     "could not run" contract -- never a silent run on the wrong runtime.
 *
 * Pure of process-level side effects (no exit, no re-exec) so it is testable by import;
 * pinNodeOrExit() below is the single entry-point caller.
 */
function resolveNodePin({ execPath = process.execPath, env = process.env, cwd = REPO_ROOT } = {}) {
  const lib = path.join(SELF_DIR, 'lib/ensure-node.sh')
  const probe = spawnSync(
    'sh',
    [
      '-c',
      // Git Bash prints /c/x paths, which a native Windows node can neither compare nor spawn.
      '. "$1" && ensure_node && n=$(command -v node) && ' +
        'if command -v cygpath >/dev/null 2>&1; then cygpath -w "$n" && cygpath -wp "$PATH"; ' +
        'else printf "%s\\n" "$n" "$PATH"; fi',
      'sh',
      lib,
    ],
    {
      cwd,
      encoding: 'utf8',
      env: {
        ...env,
        PATH: `${path.dirname(execPath)}${path.delimiter}${env.PATH ?? ''}`,
        ENSURE_NODE_TAG: 'mutation-gate',
      },
    },
  )
  const notice = probe.stderr ?? ''
  if (probe.error || probe.status !== 0) {
    return {
      action: 'refuse',
      message: (notice.trim() || String(probe.error ?? `probe exited ${probe.status}`))
        .replace(/^mutation-gate: /gm, '')
        .trim(),
    }
  }
  let [nodePath, pinnedPath] = (probe.stdout ?? '').split('\n').filter(Boolean)
  if (!nodePath || !pinnedPath) {
    return { action: 'refuse', message: 'node pin probe returned no node path' }
  }
  nodePath = withExe(process.platform, nodePath, existsSync)
  if (samePath(nodePath, execPath)) return { action: 'continue', notice }
  return { action: 'reexec', node: nodePath, path: pinnedPath, notice }
}

/** win32: `command -v node` has no extension; spawn the node.exe beside it when it exists. */
function withExe(platform, nodePath, exists) {
  if (platform !== 'win32' || /\.exe$/i.test(nodePath)) return nodePath
  return exists(`${nodePath}.exe`) ? `${nodePath}.exe` : nodePath
}

/** Same executable? win32 paths are case-insensitive and `node` may stand for `node.exe`. */
function samePath(a, b, platform = process.platform) {
  const norm = (p) => {
    let r = p
    try {
      r = realpathSync(p)
    } catch {
      /* not on disk: compare as given */
    }
    return platform === 'win32' ? r.replace(/\.exe$/i, '').toLowerCase() : r
  }
  return norm(a) === norm(b)
}

/**
 * Returns 'continue' when this process may go on to main(); returns 'reexec' when a
 * child under the pinned node has taken over (the parent must NOT run main() -- the
 * child's exit code becomes the parent's); exits 2 (fail) when no acceptable node exists.
 *
 * MUTATION_GATE_NODE_PINNED=1 marks "this process was already re-executed under the
 * node the lib chose". It is NOT a bypass: the running node is still judged, and the
 * only accepted answer is 'continue'. A preset variable on a wrong Node (or a child
 * that somehow still runs on one) therefore refuses, with the reason, instead of either
 * running unpinned or re-executing forever.
 *
 * Re-exec details, each deliberate:
 *   - async spawn (not spawnSync) so SIGTERM and SIGHUP reach the child. A parent killed
 *     with one of those no longer orphans a Node 22 Stryker run. SIGINT is deliberately
 *     NOT forwarded: parent and child share a process group, so a terminal Ctrl-C already
 *     reaches the child, and forwarding it as well delivers it TWICE (a second SIGINT is
 *     a force-quit to many tools). The parent keeps a no-op SIGINT handler so it stays
 *     alive to relay the child's exit code. Residual: a SIGINT sent to the parent's pid
 *     ALONE (`kill -INT <pid>`, no group) does not reach the child; detaching the child
 *     into its own group would fix that but costs it its controlling terminal (POSIX
 *     detached == setsid), a larger behaviour change than this gate should make.
 *     SIGKILL cannot be intercepted by any process; that residual case is the harness's
 *     process-group cleanup, not something this file can close.
 *   - process.execArgv is forwarded, so `node --max-old-space-size=... mutation-gate.mjs`
 *     keeps its flags under the pinned node.
 *   - a spawn failure or a signal-killed child is reported by name and exits 2 (the
 *     gate's "could not run" contract), never a bare exit with no message.
 */
function pinNodeOrExit(opts = {}) {
  const env = opts.env ?? process.env
  const pin = resolveNodePin(opts)
  if (env.MUTATION_GATE_NODE_PINNED === '1') {
    if (pin.action === 'continue') return 'continue'
    if (pin.action === 'reexec') {
      const found = (pin.notice ?? '').replace(/^mutation-gate: /gm, '').split('\n')[0]
      fail(
        `MUTATION_GATE_NODE_PINNED=1 is set but the running node is not acceptable (${found}); ` +
          'refusing instead of re-executing again.',
      )
    }
    fail(pin.message)
  }
  if (pin.action === 'refuse') fail(pin.message)
  if (pin.notice) process.stderr.write(pin.notice)
  if (pin.action === 'continue') return 'continue'

  // The handlers go in BEFORE spawn: the child can signal us the moment it exists, and a
  // signal landing between spawn() and a later process.on() takes the default action --
  // the parent dies silently and orphans the child. A handler runs on the event loop,
  // after this function returns, so `child` is always assigned by then.
  let child
  // SIGINT: see the docblock -- the shared process group already delivers a terminal
  // Ctrl-C to the child, so only stay alive here (default action would kill the parent
  // and lose the child's exit code).
  process.on('SIGINT', () => {})
  for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => child.kill(sig))
  child = spawn(pin.node, [...process.execArgv, process.argv[1], ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...env, PATH: pin.path, MUTATION_GATE_NODE_PINNED: '1' },
  })
  child.on('error', (err) => fail(`could not start ${pin.node}: ${err.message}`))
  child.on('exit', (code, signal) => {
    if (signal) fail(`${pin.node} was terminated by ${signal}`)
    process.exit(code ?? 2)
  })
  return 'reexec'
}

function summary(lines) {
  const file = process.env.GITHUB_STEP_SUMMARY
  if (!file) return
  try {
    appendFileSync(file, lines.join('\n') + '\n')
  } catch {
    /* a summary that cannot be written must not fail the gate */
  }
}

// ── diff → changed line ranges ────────────────────────────────────────────────

/**
 * Resolve the commit to diff against. Order matters and every branch is loud:
 * "I could not work out what changed" must never look like "nothing changed".
 *
 *  1. MUTATION_BASE_SHA — what CI passes explicitly.
 *  2. HEAD^1 when HEAD is a merge commit AND the event is `pull_request`. There
 *     GitHub checks out the merge commit, so HEAD^1 is the base branch tip and
 *     HEAD^1..HEAD is exactly the PR's net change — available with the
 *     fetch-depth: 2 that ci.yml already uses. Anywhere else HEAD^1 of a merge
 *     is the developer's own tip before `git merge origin/main`, and diffing
 *     against it drops the whole task from the gate (backlog 73).
 *  3. merge-base with MUTATION_BASE_REF (default origin/main) — the local case.
 */
function resolveBase() {
  const explicit = process.env.MUTATION_BASE_SHA?.trim()
  if (explicit) {
    const check = git(['cat-file', '-e', `${explicit}^{commit}`], { allowFail: true })
    if (check.code !== 0) {
      fail(
        `MUTATION_BASE_SHA=${explicit} is not a commit in this checkout. ` +
          `Fetch it first (git fetch --depth=1 origin <sha>) — refusing to guess a base, ` +
          `because guessing wrong means mutating nothing and reporting green.`,
      )
    }
    return { sha: explicit, how: 'MUTATION_BASE_SHA' }
  }

  const parents = git(['rev-list', '--parents', '-n', '1', 'HEAD']).output.trim().split(/\s+/)
  if (parents.length === 3 && process.env.GITHUB_EVENT_NAME === 'pull_request') {
    return { sha: parents[1], how: 'HEAD^1 (merge commit — PR merge ref)' }
  }

  const ref = process.env.MUTATION_BASE_REF?.trim() || 'origin/main'
  const mb = git(['merge-base', ref, 'HEAD'], { allowFail: true })
  if (mb.code !== 0 || !mb.output.trim()) {
    fail(
      `cannot resolve a diff base: no merge-base between '${ref}' and HEAD. ` +
        `Fetch the base branch (git fetch origin main) or pass MUTATION_BASE_SHA.`,
    )
  }
  return { sha: mb.output.trim(), how: `merge-base with ${ref}` }
}

/**
 * Changed line ranges per file, from `git diff --unified=0`.
 * Only ADDED/modified lines on the new side count — a hunk that only deletes
 * lines has nothing left to mutate.
 */
function changedRanges(baseSha) {
  // Every option spelled out, so that a user's git config or an attribute cannot change the text:
  // `diff.mnemonicPrefix` writes `w/` for `b/`, `diff.renames` turns moves off or adds copies, and
  // a NUL byte, `-diff` or a textconv leaves out the hunks. Sources only: `--text` prints images too.
  const res = git(
    [
      ...['diff', '--unified=0', '--no-color', '--no-ext-diff', '--text', '--no-textconv'],
      ...['--find-renames', '--src-prefix=a/', '--dst-prefix=b/', baseSha, '--', '*.ts', '*.tsx'],
    ],
    { allowFail: true },
  )
  if (res.code !== 0) {
    // Almost always one thing in CI: a shallow checkout that has the base
    // COMMIT but not its tree. Worth naming, because the raw git message
    // ("bad object" / "could not read") sends people looking at the gate
    // instead of at `fetch-depth`.
    fail(
      `git diff against ${baseSha.slice(0, 12)} failed. If this is CI, the checkout is ` +
        `probably too shallow to hold that commit's tree — raise \`fetch-depth\` on the ` +
        `actions/checkout step (2 is enough for a pull_request merge ref, since the base ` +
        `is HEAD^1). Refusing to continue: an unreadable base is not an empty diff.\n${res.output}`,
    )
  }
  const diff = res.output
  const byFile = new Map()
  let current = null
  let inHeader = false
  let movedFrom = ''

  for (const line of diff.split('\n')) {
    // The names are read only between `diff --git` and the first `@@`. After that a changed content
    // line can look like a header: `-- old` replaced by `++ new` prints `--- old` and `+++ new`.
    if (line.startsWith('diff --git ')) {
      inHeader = true
      current = null
      continue
    }
    if (line.startsWith('@@')) inHeader = false
    if (inHeader) {
      if (line.startsWith('rename from ')) movedFrom = line.slice('rename from '.length)
      if (line.startsWith('rename to ')) {
        const to = line.slice('rename to '.length)
        refuseQuotedName(to)
        // Never mutated where it was, so the whole file is new to the gate, not only its edits.
        if (!isMutated(movedFrom) && isMutated(to)) {
          const text = readFileSync(path.join(REPO_ROOT, to), 'utf8')
          byFile.set(to, [[1, text.replace(/\n$/, '').split('\n').length]])
        }
      }
      if (line.startsWith('+++ ')) {
        const p = line.slice(4).trim()
        refuseQuotedName(p.replace(/^"b\//, '"'))
        current = p === '/dev/null' ? null : p.replace(/^b\//, '')
        if (current && !byFile.has(current)) byFile.set(current, [])
      }
      continue
    }
    if (!current || !line.startsWith('@@')) continue
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (!m) continue
    const start = Number(m[1])
    const count = m[2] === undefined ? 1 : Number(m[2])
    if (count === 0) continue // pure deletion
    byFile.get(current).push([start, start + count - 1])
  }

  for (const [file, ranges] of byFile) {
    if (ranges.length === 0) {
      byFile.delete(file)
      continue
    }
    ranges.sort((a, b) => a[0] - b[0])
    const merged = [ranges[0]]
    for (const r of ranges.slice(1)) {
      const last = merged[merged.length - 1]
      // Merge touching/adjacent ranges — fewer, wider patterns cost Stryker less
      // to match and read better in the log.
      if (r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1])
      else merged.push(r)
    }
    byFile.set(file, merged)
  }
  return byFile
}

/**
 * Parse MUTATION_ONLY_FILES into `path → ranges | null` (null = whole file).
 * Applied as an INTERSECTION with what the diff says changed, never as a
 * replacement — see the env docs at the top for why that distinction matters.
 */
function parseOnlyFiles() {
  const raw = (process.env.MUTATION_ONLY_FILES || '').trim()
  if (!raw) return null
  const map = new Map()
  for (const item of raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const m = /^(.*?):(\d+)-(\d+)$/.exec(item)
    if (m) {
      const list = map.get(m[1]) ?? []
      list.push([Number(m[2]), Number(m[3])])
      map.set(m[1], list)
    } else {
      map.set(item, null)
    }
  }
  return map
}

function intersectRanges(changed, filter) {
  if (filter === null) return changed
  const out = []
  for (const [cFrom, cTo] of changed) {
    for (const [fFrom, fTo] of filter) {
      const from = Math.max(cFrom, fFrom)
      const to = Math.min(cTo, fTo)
      if (from <= to) out.push([from, to])
    }
  }
  return out
}

/** Group changed files into per-package Stryker `mutate` patterns. */
function planChanged(baseSha) {
  const ranges = changedRanges(baseSha)
  const onlyFiles = parseOnlyFiles()
  if (onlyFiles) {
    for (const file of [...ranges.keys()]) {
      if (!onlyFiles.has(file)) {
        ranges.delete(file)
        continue
      }
      const narrowed = intersectRanges(ranges.get(file), onlyFiles.get(file))
      if (narrowed.length === 0) ranges.delete(file)
      else ranges.set(file, narrowed)
    }
    console.log(
      `mutation-gate: MUTATION_ONLY_FILES narrowed the scope to ${ranges.size} file(s) — ` +
        `this run is NOT a full check of the diff.`,
    )
  }
  const plan = []
  const skipped = []

  for (const pkg of PACKAGES) {
    const byFile = []
    for (const [repoPath, fileRanges] of ranges) {
      if (!repoPath.startsWith(pkg.dir + '/')) continue
      const rel = repoPath.slice(pkg.dir.length + 1)
      if (!matchesAny(rel, pkg.globs)) continue
      if (isExcludedFromMutation(pkg, rel)) {
        skipped.push(`${repoPath} (excluded from mutation — see PACKAGES in mutation-gate.mjs)`)
        continue
      }
      if (!existsSync(path.join(REPO_ROOT, repoPath))) continue // deleted file
      byFile.push({
        rel,
        patterns: fileRanges.map(([from, to]) => `${rel}:${from}-${to}`),
        lines: fileRanges.reduce((sum, [from, to]) => sum + to - from + 1, 0),
      })
    }
    if (byFile.length > 0) plan.push(planEntry(pkg, byFile))
  }
  return { plan, skipped }
}

function planEntry(pkg, byFile) {
  return {
    pkg,
    byFile,
    patterns: byFile.flatMap((f) => f.patterns),
    files: byFile.length,
    lines: byFile.reduce((sum, f) => sum + f.lines, 0),
  }
}

/**
 * Splits changed files (`{ rel, lines }`) into n chunks: every file is in exactly one.
 *
 * Stryker's dry run executes every test that imports a mutated file, directly or not, so
 * one widely imported file (`app/lib/axios-utils.ts`) costs its chunk nearly the whole
 * suite. Those files live outside `components/` and `routes/`: they go first, so they
 * share a chunk instead of making every chunk heavy. The ordered list (then by path, which
 * keeps files with the same tests together) is cut into n runs of about equal changed lines.
 * On five real web diffs this matched an order by true import reach (runbook, "Web chunks").
 */
function chunkFiles(files, n) {
  const narrow = (f) => Number(/^app\/(components|routes)\//.test(f.rel))
  const ordered = [...files].sort((a, b) => narrow(a) - narrow(b) || (a.rel < b.rel ? -1 : 1))
  const total = ordered.reduce((sum, f) => sum + f.lines, 0)
  const chunks = Array.from({ length: n }, () => [])
  let before = 0
  for (const f of ordered) {
    // The chunk that holds the middle of this file's share of the changed lines.
    chunks[Math.floor(((before + f.lines / 2) / total) * n)].push(f)
    before += f.lines
  }
  return chunks
}

/** FNV-1a 32-bit over the UTF-8 bytes of `str`, as an unsigned integer. */
function fnv1a32(str) {
  let h = 0x811c9dc5
  for (const byte of Buffer.from(str, 'utf8')) {
    h ^= byte
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h
}

/**
 * The rotation slice k of n (1-based k): the files with
 * `fnv1a32(prefix + file) % n + 1 === k`; planFull passes `<package dir>/`, so
 * the key is the repo-relative path. A file's slice depends only on its own path,
 * so adding or removing other files never moves it, and every file present all
 * week lands in exactly one of the n nights. Slice sizes are uneven (hash).
 * Pure — the rotation test imports it.
 */
function rotationSlice(files, k, n, prefix = '') {
  return [...files].sort().filter((f) => (fnv1a32(prefix + f) % n) + 1 === k)
}

/**
 * Cuts a slice (`{ rel, lines }`) into n parts of about equal length for n jobs of one night:
 * longest file first, each into the shortest part so far. Every file is in exactly one part.
 * On five measured sweeps the slowest of three parts took 36 to 49% of the time (runbook,
 * "Nightly rotation"); by file count or path hash it took up to 51%.
 */
function sliceParts(files, n) {
  const parts = Array.from({ length: n }, () => ({ lines: 0, files: [] }))
  for (const f of [...files].sort((a, b) => b.lines - a.lines || (a.rel < b.rel ? -1 : 1))) {
    const part = parts.reduce((min, p) => (p.lines < min.lines ? p : min))
    part.files.push(f.rel)
    part.lines += f.lines
  }
  return parts.map((p) => p.files.sort())
}

/**
 * Whole-package plan for the nightly run. With `rotation` ({k, n}, from
 * MUTATION_ROTATION) each package mutates only its k-th slice of n of the
 * tracked, eligible files, so a 7-night cycle sweeps every file once. With
 * `chunk` ({k, n}, from MUTATION_CHUNK) only part k of that slice. An empty
 * slice stays in the plan (`files: 0`); main() fails on it after the
 * MUTATION_PACKAGES filter.
 */
function planFull(rotation = null, chunk = null) {
  if (!rotation) {
    return {
      plan: PACKAGES.map((pkg) => ({
        pkg,
        // `reinclude` LAST: Stryker applies `mutate` patterns in order, so a later positive
        // pattern re-adds a file an earlier `!` removed (project-reader.js resolveFileDescriptions).
        patterns: [...pkg.globs, ...pkg.exclude.map((e) => `!${e}`), ...(pkg.reinclude ?? [])],
        files: -1,
        lines: -1,
      })),
      skipped: [],
    }
  }
  const plan = []
  const skipped = []
  for (const pkg of PACKAGES) {
    const listed = git(['ls-files', '--', pkg.dir]).output.split('\n')
    listed.forEach(refuseQuotedName)
    const eligible = listed
      .filter((repoPath) => repoPath.startsWith(pkg.dir + '/'))
      .map((repoPath) => repoPath.slice(pkg.dir.length + 1))
      .filter((rel) => matchesAny(rel, pkg.globs) && !isExcludedFromMutation(pkg, rel))
    if (pkg.globs.length > 0 && eligible.length === 0) {
      fail(
        `enumerated 0 files for ${pkg.name} — git ls-files saw nothing; refusing to report a clean sweep`,
      )
    }
    let slice = rotationSlice(eligible, rotation.k, rotation.n, pkg.dir + '/')
    if (chunk) {
      const lines = (rel) =>
        readFileSync(path.join(REPO_ROOT, pkg.dir, rel), 'utf8').split('\n').length
      slice = sliceParts(
        slice.map((rel) => ({ rel, lines: lines(rel) })),
        chunk.n,
      )[chunk.k - 1]
    }
    plan.push({ pkg, patterns: slice, files: slice.length, filesTotal: eligible.length, lines: -1 })
  }
  return { plan, skipped }
}

// ── running Stryker ───────────────────────────────────────────────────────────

function writeConfig(
  pkg,
  patterns,
  reportPath,
  concurrency,
  dryRunTimeoutMinutes,
  nameSuffix = '',
  extra = {},
) {
  const cfg = {
    testRunner: 'vitest',
    // No `files` / `ignorePatterns` on purpose (backlog #138): Stryker's sandbox copy is every
    // file under the package dir minus ALWAYS_IGNORE (node_modules, .git, *.tsbuildinfo,
    // /stryker.log, .next, .nuxt, .svelte-kit) and the tempDir/report files —
    // @stryker-mutator/core 9.6.1 dist/src/fs/project-reader.js. No extension filter, so `.sql`
    // migrations the api integration needs ARE copied; adding `files` would only risk dropping them.
    // Stryker's own default (5) times out the `@crm/web` leg's initial,
    // unmutated dry run before it can finish — task-mutation-gate-dryrun-
    // timeout, 2026-09-24 (PR #706). Configurable via
    // MUTATION_DRY_RUN_TIMEOUT_MINUTES; see the ENV section in this file's
    // header for the incident this default (20) is calibrated against.
    dryRunTimeoutMinutes,
    // Absolute path rather than the bare name: Stryker resolves bare plugin
    // names from the CWD, and the CWD here is the package being mutated, which
    // (pnpm workspace, no hoisting) has no @stryker-mutator/* of its own.
    plugins: [VITEST_RUNNER_PLUGIN],
    coverageAnalysis: 'perTest',
    // `ignoreStatic` (Stryker's flag to skip load-time-only mutants) was
    // proposed for `--changed`, prototyped, and REJECTED by the owner,
    // 2026-09-03 — see "PR GATE vs NIGHTLY" in this file's header for why.
    // Left OFF, unconditionally, in both modes.
    reporters: ['json', 'clear-text', 'progress-append-only'],
    // progress-append-only (packages/core/src/reporters/progress-append-only-reporter.ts
    // in @stryker-mutator/core, matches the pin in package.json) writes one
    // plain, ANSI-free line to stdout every 10s instead of redrawing a bar in
    // place — the bar (reporter 'progress') uses cursor control that either
    // does not render or prints garbage in a non-TTY CI log. runStryker()
    // below forwards the child's stdout to ours as each chunk arrives, so
    // these lines show up live in the Actions log instead of going silent
    // until the run ends. Reporters run independently of each other
    // (broadcast-reporter.ts calls each in its own try/catch), so this does
    // not touch the JSON report the gate's own verdict is read from.
    jsonReporter: { fileName: reportPath },
    concurrency,
    // Our own verdict is computed from the JSON report (Stryker's break
    // threshold cannot tell Survived from NoCoverage, and this gate must).
    thresholds: { high: 100, low: 100, break: null },
    // An empty match is a legitimate outcome here (a diff that touches only
    // comments); it is reported as such instead of crashing the run.
    allowEmpty: true,
    // Generous on purpose: Stryker counts a timeout as KILLED, so a tight
    // timeout silently converts survivors into false greens.
    timeoutMS: 20000,
    timeoutFactor: 2,
    mutate: patterns,
    // No ANSI in either the reporter or Stryker's own logger: this output is
    // pasted into PR bodies and read out of CI logs as evidence.
    allowConsoleColors: false,
    clearTextReporter: { allowColor: false, maxTestsToLog: 2 },
    // `extra` is for the retry config and nothing else (see
    // retryToolFailures()); last, so a caller cannot silently weaken a key
    // above by accident — it has to be stated.
    ...extra,
  }
  const file = path.join(
    REPORT_DIR,
    `stryker-${pkg.name.replace(/[^a-z0-9]+/gi, '-')}${nameSuffix}.json`,
  )
  writeFileSync(file, JSON.stringify(cfg, null, 2))
  return file
}

/**
 * The `mutate` patterns that re-verify exactly the given zero-test mutants and
 * nothing else — pure, exported and tested, because getting the RANGE wrong
 * here does not fail loudly: Stryker's range filter includes only mutants
 * CONTAINED in the range, so a too-narrow range silently mutates nothing,
 * writes no report, and (through `retryToolFailures()`) reads as "still
 * unverified". Measured 2026-11-19: the reproduced mutant spans lines 361-365
 * and `...content-gates.ts:361-361` produced `0 mutant(s)`.
 */
function retryMutatePatterns(toolFailures) {
  return [
    ...new Set(
      toolFailures
        .filter((t) => t.rel && t.line)
        .map((t) => `${t.rel}:${t.line}-${t.endLine ?? t.line}`),
    ),
  ]
}

/**
 * Re-runs, ONCE and in isolation, every mutant the first pass could not verify
 * — backlog 465 (2026-11-19).
 *
 * WHY A RETRY AND NOT A HARD FAIL. The cause of a zero-test mutant is known and
 * sits in the dependency chain, not in this gate (full derivation in
 * mutation-gate-runbook.md, "the mechanism, read out of the installed
 * sources"): the vitest runner asks Vitest which specs are "related" to the
 * sandboxed copy of the mutated file; Vitest answers by walking each spec's
 * import graph through `moduleGraph.getModuleById(f)?.transformResult`, which
 * **returns early when that result is absent**, truncating the walk; with no
 * spec left, `ctx.start()` throws `FILES_NOT_FOUND`, which the runner catches
 * and continues from (`// No tests found, this isn't a problem`), reporting a
 * completed run with an empty test list — which Stryker reads as `Survived`,
 * `testsCompleted: 0`.
 *
 * That graph is per-process mutable state, so the trigger depends on run order
 * and concurrency, never on the changed code. Measured 2026-11-19 on
 * `content-gates.ts` (317 mutants, two runs): one zero-test mutant per run, at
 * different lines each time, and the first carried `coveredBy: 69` —
 * Stryker's own perTest analysis had measured 69 tests covering the mutant it
 * then ran none of. Re-mutating that same mutant alone KILLED it in 80s
 * (`361-365 ObjectLiteral`, `testsCompleted: 2`). So the first sighting says
 * nothing about the code, and failing on it is a red a re-run clears — exactly
 * the learned mistrust a mutation gate exists to avoid.
 *
 * The discriminator is the FRESH PROCESS whose module graph is built for these
 * lines alone: the truncation needs a graph that was already populated in some
 * other order. It is not a proof — the same dice are re-rolled once — and the
 * deterministic alternative (`vitest.related: false`) was measured and
 * rejected because it un-narrows Stryker's initial dry run; see the call to
 * writeConfig below for that measurement. A mutant that ran zero tests in both
 * a shared run and a run of its own is therefore reported as unverified and
 * fails the build: not certainty, but the strongest claim available without
 * patching the runner.
 *
 * Returns `{ confirmed, resolved, survivors, seconds }`: `confirmed` are the
 * mutants that ran zero tests TWICE, PLUS any the retry could not address at
 * all (no file or no line — see `unaddressable` below); the caller fails the
 * build on these, by file:line. `survivors` are mutants the retry actually
 * executed and did not kill (real survivors, blocking for the ordinary reason),
 * `resolved` is the rest — the mutants the retry KILLED or timed out, and the
 * only ones the "the re-run cleared it" notice may be printed for. A mutant is
 * never in both `resolved` and `survivors`.
 */
async function retryToolFailures(
  pkg,
  toolFailures,
  concurrency,
  dryRunTimeoutMinutes,
  remainingMs,
  firstPassSurvivors = [],
) {
  const { addressable, unaddressable } = splitAddressable(toolFailures)
  if (addressable.length === 0) return null
  const patterns = retryMutatePatterns(addressable)
  const slug = pkg.name.replace(/[^a-z0-9]+/gi, '-')
  // NOT `*.report.json`: scripts/devops/check-mutation-tally.mjs counts every
  // file matching that suffix in the uploaded artifact, so a retry report
  // named like a leg report would double-count its mutants in the nightly
  // verdict.
  const reportPath = path.join(REPORT_DIR, `${slug}.retry.json`)
  console.log(
    `\n=== mutation-gate: ${pkg.name} — re-verifying ${addressable.length} unverified ` +
      `mutant(s) in isolation (${patterns.length} line range(s)) ===`,
  )
  for (const p of patterns) console.log(`    mutate ${p}`)
  const configFile = writeConfig(
    pkg,
    patterns,
    reportPath,
    concurrency,
    dryRunTimeoutMinutes,
    '-retry',
    // `vitest: { related: false }` BELONGS HERE AND IS DELIBERATELY ABSENT.
    // It would make the second zero deterministic — with `related` off the
    // runner leaves `ctx.config.related` undefined
    // (`@stryker-mutator/vitest-runner`'s `vitest-test-runner.js`:
    // `this.ctx.config.related = this.options.vitest.related && relatedFiles ?
    // ... : undefined`), so the truncated import-graph walk cannot occur at
    // all. Measured 2026-11-19 and REJECTED: the flag also un-narrows
    // Stryker's INITIAL DRY RUN, which then executes every spec in the
    // package. On `@crm/api` that run died with `ConfigError: There were
    // failed tests in the initial test run` (specs that need a database are
    // not in any mutated file's related set and are never meant to run here),
    // Stryker wrote no report, and the retry turned a flap into a red for an
    // unrelated reason. A fresh process is therefore the discriminator we
    // actually have: measured, the reproduced mutant was KILLED by its
    // isolated re-run in 80s (`testsCompleted: 2`).
  )
  const started = Date.now()
  const res = await runStryker(pkg, configFile, remainingMs)
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const parsed = readReport(reportPath, pkg)
  if (!parsed) {
    // No report from the retry is NOT "the mutants are fine": it is the gate
    // failing to re-verify, and `verification-integrity.md` puts that on the
    // same footing as any other could-not-run — exit 2, not a quiet pass.
    fail(
      retryNoReportMessage({
        pkgName: pkg.name,
        addressable,
        code: res.code,
        timedOut: res.timedOut,
        remainingMs,
      }),
    )
  }
  return {
    ...retryOutcome({
      addressable,
      unaddressable,
      verifiedKeys: parsed.verifiedKeys,
      retrySurvivors: parsed.survivors,
      firstPassSurvivors,
    }),
    seconds,
  }
}

/**
 * Splits the first pass's unverified mutants into the ones the retry can
 * re-mutate and the ones it cannot — CR-M-2 / SR-LOW. A mutant with no file or
 * no line has no `mutate` pattern, so the retry says nothing about it; it used
 * to be dropped on the floor, which turned an unverifiable mutant into a pass
 * as soon as ANY of its neighbours was addressable.
 */
function splitAddressable(toolFailures) {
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
function retryOutcome({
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
function retryNoReportMessage({ pkgName, addressable, code, timedOut, remainingMs }) {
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
function partitionRetriedToolFailures(first, verifiedKeys) {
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
function mutantKey(rec) {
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
function retrySurvivorsForFirstPass(retrySurvivors, firstPassSurvivors = []) {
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
function toolFailureExitCode(confirmed) {
  return (confirmed ?? []).length > 0 ? 1 : 0
}

/** The GitHub annotation for one mutant that ran zero tests twice. */
function toolFailureAnnotation(t) {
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

/**
 * Removes a killed run's `.stryker-tmp` sandbox WITHOUT ever throwing — backlog 493. On Windows
 * the SIGKILLed workers still hold files in it, so `rmSync` raises EBUSY; uncaught inside the
 * child `close` handler that ended the process with exit 1, which pre:bash:mutation-gate reads
 * as a real finding (BLOCK) instead of the timeout's exit 2 (SKIP). The leftover is logged and
 * the next run's Stryker clears it. `rm` / `log` are injected so a test can throw on demand.
 */
function cleanupSandbox(dir, rm = rmSync, log = console.warn) {
  try {
    rm(dir, { recursive: true, force: true })
    return true
  } catch (err) {
    log(
      `::warning::mutation-gate: could not remove the sandbox ${dir} (${err?.code ?? err}); ` +
        `leftover files are cleared by the next run`,
    )
    return false
  }
}

/**
 * Backlog 486: a gate run during a `git push` (or any concurrent `pnpm test`) shares the api
 * build-cache lock with it and used to die with a confusing "failed tests in the initial test
 * run". Returns the live holder's pid when the lock directory exists and its `holder.json` pid
 * is alive (and not us), else null. A dead / unreadable holder is NOT reported: build-lock.ts
 * reclaims those itself. `isAlive` is injected for tests.
 */
function liveBuildLockHolder(lockDir = API_BUILD_LOCK_DIR, isAlive = defaultIsAlive) {
  let pid
  try {
    pid = JSON.parse(readFileSync(path.join(lockDir, 'holder.json'), 'utf8')).pid
  } catch {
    return null
  }
  return Number.isInteger(pid) && pid !== process.pid && isAlive(pid) ? pid : null
}

function defaultIsAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM' // exists, just not ours to signal
  }
}

/** True when Stryker's output shows it lost to a held build/cache lock (build-lock.ts timeout, EBUSY). */
function isBuildLockFailure(out) {
  return /\[build-lock\] gave up waiting|EBUSY|resource busy or locked/i.test(out ?? '')
}

function buildLockMessage(detail) {
  return (
    `another build is running (${detail}). The mutation gate shares the api build-cache lock ` +
    `with \`pnpm test\` / the pre-push hook; nothing was verified. Wait for that run to ` +
    `finish and re-run the gate.`
  )
}

function runStryker(pkg, configFile, remainingMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [STRYKER_BIN, 'run', configFile], {
      cwd: path.join(REPO_ROOT, pkg.dir),
      // GITHUB_STEP_SUMMARY emptied for Stryker only: Vitest's `github-actions` reporter
      // (on by default under GITHUB_ACTIONS) appends a job summary on EVERY vitest run, and
      // Stryker runs vitest once per mutant, so a whole-package sweep wrote 1-2 MB and GitHub
      // dropped the step summary (limit 1024k). The gate's own summary() still writes it.
      env: { ...process.env, FORCE_COLOR: '0', GITHUB_STEP_SUMMARY: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true, // own process group → we can kill Stryker's children too
    })

    let out = ''
    const capture = (chunk) => {
      const s = chunk.toString()
      out += s
      process.stdout.write(s)
    }
    child.stdout.on('data', capture)
    child.stderr.on('data', capture)

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    }, remainingMs)

    child.on('close', (code) => {
      clearTimeout(timer)
      if (timedOut) {
        // Stryker cleans its own sandbox on a normal exit but never gets the
        // chance when we SIGKILL it. Left behind, `.stryker-tmp` is a full copy
        // of the package (gitignored, but it confuses the next `pnpm test` run
        // and can be gigabytes on a repeated timeout).
        cleanupSandbox(path.join(REPO_ROOT, pkg.dir, '.stryker-tmp'))
      }
      resolve({ code: code ?? 1, out, timedOut })
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ code: 1, out: out + String(err), timedOut })
    })
  })
}

/**
 * Reads Stryker's OWN instrumenter count straight out of the captured log —
 * task-mutation-gate-zero-mutants (2026-09-01). See the module header,
 * "NOTHING TO MUTATE vs A REPORT-LESS TOOL FAILURE", for why this is the only
 * fact that tells a legitimate zero-mutant run apart from the already-
 * documented report-less tool failure: both leave `readReport()` with nothing
 * to read, but only one of them means there was nothing to verify.
 * `@stryker-mutator/instrumenter` logs this line UNCONDITIONALLY, immediately
 * after instrumenting and before the dry run that decides whether a report
 * ever gets written, with `mutants.length` — the total across every file the
 * run touched, not per file. Returns `null` when the line is not present at
 * all (a different failure — Stryker never got that far), never `0` for
 * "could not tell": a caller that cannot distinguish "zero" from "unknown"
 * here would silently pass exactly the crash this function exists to keep
 * red.
 */
function parseInstrumentedMutantCount(out) {
  const m = /Instrumented \d+ source file\(s\) with (\d+) mutant\(s\)/.exec(out)
  return m ? Number(m[1]) : null
}

/** The zero-valued shape of a per-package mutant tally — one definition, used
 * both for the running `totals` accumulator and for a package that turned out
 * to have nothing to mutate (see `parseInstrumentedMutantCount` above), so the
 * per-package summary table's columns always line up with `totals`'s. */
function zeroCounts() {
  return {
    Killed: 0,
    Timeout: 0,
    Survived: 0,
    ToolFailure: 0,
    NoCoverage: 0,
    Ignored: 0,
    CompileError: 0,
    RuntimeError: 0,
  }
}

// ── report → verdict ──────────────────────────────────────────────────────────

const MIN_REASON_LENGTH = 12

/**
 * Stryker's own placeholder when a `// Stryker disable` comment carries NO
 * reason (@stryker-mutator/instrumenter, directive-bookkeeper.js:
 * `const DEFAULT_REASON = 'Ignored using a comment'`). It has to be rejected by
 * exact value, not by length: it is 22 alphanumerics long, so a plain
 * "the reason must be at least N characters" check passes it happily. That was
 * not a hypothetical — the first version of this file had exactly that check,
 * and a reasonless `Stryker disable next-line ArrowFunction` sailed through
 * it green. A suppression guard that accepts a reasonless suppression is the
 * very disease this gate exists to treat, reproduced inside the gate.
 */
const STRYKER_DEFAULT_IGNORE_REASON = 'Ignored using a comment'

function readReport(reportPath, pkg) {
  if (!existsSync(reportPath)) return null
  const report = JSON.parse(readFileSync(reportPath, 'utf8'))
  const counts = {
    Killed: 0,
    Timeout: 0,
    Survived: 0,
    // A Stryker STATUS is never "ToolFailure" — this bucket is OURS, carved
    // out of Survived per-mutant (see the module header, "TOOL FAILURE vs a
    // surviving mutant"), never out of Killed/Timeout/NoCoverage/etc. It
    // exists so the per-package table below can show a total that still adds
    // up: Killed+Timeout+Survived+ToolFailure+NoCoverage+Ignored+errors is
    // every mutant Stryker generated, same as before this bucket existed.
    ToolFailure: 0,
    NoCoverage: 0,
    Ignored: 0,
    CompileError: 0,
    RuntimeError: 0,
  }
  const survivors = []
  // Same shape as `survivors` ({ where, mutator, replacement }) — deliberately,
  // so every place that already knows how to print a survivor (the PR-body
  // list, the ::error/::warning annotation) can print one of these with the
  // same code, just a different label and a different verb ("NOT VERIFIED",
  // not "SURVIVED").
  const toolFailures = []
  // Same shape again, collected for the same reason: task-mutation-gate-
  // timeout-visibility. Stryker counts a Timeout as Killed for the exit code
  // (module header, "VERDICT RULES") — that does not change here — but until
  // this list existed, the number of timeouts was added into "killed" at BOTH
  // places that print it (the per-package table and the console summary) and
  // never printed on its own anywhere. A run with 16 of 34 mutants timing out
  // read as a plain, undifferentiated "killed 34" — indistinguishable from 34
  // mutants an assertion actually caught.
  const timeouts = []
  const uncovered = []
  const badSuppressions = []
  // EVERY Ignored mutant, not just the reasonless ones — this is what AC2 of
  // task-mutation-gate-mechanical needs: the actual per-directive COUNT, read
  // back out of Stryker's own report rather than reasoned about from the diff.
  // See groupSuppressions() below for why "line × mutator" is the right key.
  const suppressed = []
  // `mutantKey()` of every mutant this report POSITIVELY verified: a test
  // actually ran against it. Needed by partitionRetriedToolFailures(), which
  // must not read a mutant's ABSENCE from a report as good news — a mutant the
  // retry never re-ran at all is absent too (measured 2026-11-19: a narrowed
  // run whose range missed its mutant reported `0 mutant(s)` and exit 0).
  const verifiedKeys = new Set()

  for (const [file, entry] of Object.entries(report.files ?? {})) {
    for (const mutant of entry.mutants ?? []) {
      const where = `${pkg.dir}/${file}:${mutant.location?.start?.line ?? '?'}`
      // The identity fields every consumer of a mutant record needs: the retry
      // pattern builder wants the line span, and mutantKey() wants the whole
      // span plus the mutator and the replacement. Collected once, here, so a
      // record cannot be half-identified downstream.
      const identity = {
        rel: file,
        line: mutant.location?.start?.line ?? null,
        column: mutant.location?.start?.column ?? null,
        endLine: mutant.location?.end?.line ?? mutant.location?.start?.line ?? null,
        endColumn: mutant.location?.end?.column ?? null,
        mutator: mutant.mutatorName,
        replacement: mutant.replacement,
      }
      if (
        (mutant.testsCompleted ?? 0) > 0 ||
        mutant.status === 'Killed' ||
        mutant.status === 'Timeout'
      ) {
        verifiedKeys.add(mutantKey(identity))
      }

      // Reclassify BEFORE the generic tally below, and PER MUTANT — never by
      // file, package, or "this run looked suspicious": Stryker's own
      // `testsCompleted` (mutation-test-report-helper.js:
      // `testsCompleted: result.nrOfTests`, written for every Survived
      // mutant) is the one fact that tells "the runner executed zero tests"
      // apart from "tests ran and missed it". A mutant on the SAME line
      // that a test DID execute stays a real survivor two lines down.
      // The rule itself lives in lib/mutation-classify.mjs (backlog #122) so the
      // nightly tally applies the same one.
      if (classifyMutant(mutant) === 'tool-failure') {
        counts.ToolFailure++
        toolFailures.push({
          where,
          ...identity,
          // `rel`, `line` and `endLine` exist only so retryToolFailures() can
          // rebuild a `mutate` pattern for exactly this mutant
          // (`rel:line-endLine`) without re-parsing `where`, whose shape
          // (`pkg.dir/file:line`) is a display string the PR body and the
          // annotations already depend on.
          //
          // `endLine` is NOT redundant: Stryker's range filter includes only
          // mutants CONTAINED in the range, and a mutant can span several
          // lines. Measured 2026-11-19: the reproduced zero-test mutant spans
          // 361-365, and a narrowed run over `...content-gates.ts:361-361`
          // reported `0 mutant(s) in 119.7s` and wrote no report at all — i.e.
          // a start-line-only pattern would have turned every multi-line
          // mutant's re-verification into a false red.
          //
          // Stryker's OWN perTest coverage analysis for this mutant. A
          // non-zero count here beside `testsCompleted: 0` is the decisive
          // evidence that the runner, not the test suite, is at fault:
          // measured 2026-11-19 on content-gates.ts:361 (ObjectLiteral),
          // `coveredBy` 69 tests, `testsCompleted` 0. Reported, never used
          // for the verdict — the isolated re-run decides that.
          coveredBy: mutant.coveredBy?.length ?? 0,
        })
        continue
      }

      counts[mutant.status] = (counts[mutant.status] ?? 0) + 1
      if (mutant.status === 'Survived') {
        // Identity fields too: retrySurvivorsForFirstPass() matches a retry
        // survivor against the first pass BY MUTANT, and a survivor carrying
        // only `where` + mutator cannot be told from its neighbour.
        survivors.push({ where, ...identity })
      } else if (mutant.status === 'Timeout') {
        timeouts.push({ where, mutator: mutant.mutatorName, replacement: mutant.replacement })
      } else if (mutant.status === 'NoCoverage') {
        uncovered.push({ where, mutator: mutant.mutatorName })
      } else if (mutant.status === 'Ignored') {
        const reason = (mutant.statusReason ?? '').trim()
        const written =
          reason !== STRYKER_DEFAULT_IGNORE_REASON &&
          reason.replace(/[^\p{L}\p{N}]/gu, '').length >= MIN_REASON_LENGTH
        suppressed.push({ where, mutator: mutant.mutatorName, reason })
        if (!written) badSuppressions.push({ where, mutator: mutant.mutatorName, reason })
      }
    }
  }
  return {
    counts,
    survivors,
    toolFailures,
    timeouts,
    uncovered,
    badSuppressions,
    suppressed,
    verifiedKeys,
  }
}

/**
 * Formats the "killed" figure so a timeout is visible without being counted
 * separately — task-mutation-gate-timeout-visibility. `killedCount` already
 * includes `timeoutCount` (Stryker's own convention: Timeout counts as Killed
 * for the exit code, and that is NOT changed here — see the module header,
 * "VERDICT RULES"). This only changes what is PRINTED: `killed N (M timeout)`
 * when there were any, plain `killed N` when there were none, so a run with
 * zero timeouts reads exactly as it did before this task and does not grow a
 * "(0 timeout)" nobody asked for.
 */
function formatKilled(killedCount, timeoutCount) {
  return timeoutCount > 0 ? `${killedCount} (${timeoutCount} timeout)` : `${killedCount}`
}

/**
 * Groups Ignored mutants by (file:line, mutator) — task-mutation-gate-mechanical
 * AC2. That pair is the actual unit a `// Stryker disable next-line <mutator>`
 * directive silences, and it is NOT the same thing as "the one mutant the author
 * was looking at": the same mutator can rewrite several distinct AST nodes on one
 * line (e.g. two comparisons in one `if`), and every one of them goes quiet under
 * a single comment. Measured three times on this repo, always higher than the
 * author expected: #531 (eight silenced, two intended — six were already killed
 * by tests that existed), #554 (four silenced, one intended, author already knew
 * the rule and still miscounted). The fix is not a sharper memory of the rule —
 * it is printing the number Stryker itself recorded, so nobody has to reason
 * about it by reading the diff.
 */
function groupSuppressions(suppressed) {
  const map = new Map()
  for (const s of suppressed) {
    const key = `${s.where}\0${s.mutator}`
    let g = map.get(key)
    if (!g) {
      g = { where: s.where, mutator: s.mutator, count: 0, reasons: new Set() }
      map.set(key, g)
    }
    g.count++
    if (s.reason) g.reasons.add(s.reason)
  }
  // Worst offenders (most silenced mutants under one directive) first — that is
  // the ordering a reviewer needs, not file order.
  return [...map.values()].sort((a, b) => b.count - a.count)
}

/**
 * Generic names that would make the integration-spec heuristic below noise
 * rather than signal: almost every package has an `index.ts`, and "utils" or
 * "types" says nothing about which ONE file's coverage is in question. Treated
 * as "no hint either way", not as "definitely not integration-only" — the
 * heuristic can only ever ADD confidence, never subtract it.
 */
const INTEGRATION_HINT_STOPLIST = new Set([
  'index',
  'types',
  'type',
  'utils',
  'util',
  'helpers',
  'helper',
  'constants',
  'common',
  'base',
  'main',
  'module',
  'config',
])

const _integrationCorpusCache = new Map()

/**
 * The combined text of every `*.integration.spec.ts` in the given root, read
 * once and cached per root — task-mutation-gate-mechanical AC3/AC4. Backing for
 * looksIntegrationOnly() below. `root` defaults to REPO_ROOT but is an explicit
 * parameter so the test for this function can point it at a throwaway fixture
 * tree instead of grep-ing the real repository (same discipline the guard tests
 * in scripts/devops/tests/ already hold themselves to: exercise the real code,
 * against a FAKE root, never the repo being verified).
 */
function integrationSpecCorpus(root = REPO_ROOT) {
  if (_integrationCorpusCache.has(root)) return _integrationCorpusCache.get(root)
  let text = ''
  const res = git(['-C', root, 'ls-files', '--', '*.integration.spec.ts'], { allowFail: true })
  if (res.code === 0) {
    for (const rel of res.output.split('\n').filter(Boolean)) {
      try {
        text += readFileSync(path.join(root, rel), 'utf8') + '\n'
      } catch {
        /* an unreadable spec file just contributes nothing to the corpus */
      }
    }
  }
  _integrationCorpusCache.set(root, text)
  return text
}

/**
 * HEURISTIC, not proof (task-mutation-gate-mechanical AC3): true when a source
 * file's basename shows up somewhere in the text of the integration-spec corpus,
 * as a whole word. That is a much weaker claim than "this file is imported ONLY
 * by an integration spec" — it does not parse imports, it cannot tell a real
 * reference from a coincidental name collision, and it says nothing about
 * whether a UNIT test also covers the same line. What it is good for: triage.
 * A `NoCoverage` entry the gate cannot execute (the whole reason this gate runs
 * only the unit suite — vitest.config.mts structurally excludes
 * `*.integration.spec.ts` from a non-integration run, see
 * .claude/rules/common/mutation-gate-integration-specs.md) is unsurprising when
 * its file is also mentioned in an integration spec; it is worth a first, closer
 * look when it is not.
 */
function looksIntegrationOnly(repoRelPath, root = REPO_ROOT) {
  const base = path.basename(repoRelPath).replace(/\.(ts|tsx)$/, '')
  if (!base || INTEGRATION_HINT_STOPLIST.has(base.toLowerCase())) return false
  const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\b${escaped}\\b`).test(integrationSpecCorpus(root))
}

/** Splits a list of `{ where, mutator }` NoCoverage entries by the heuristic above. */
function splitUncoveredByIntegrationHint(uncovered, root = REPO_ROOT) {
  const likely = []
  const real = []
  for (const u of uncovered) {
    const file = u.where.slice(0, u.where.lastIndexOf(':'))
    ;(looksIntegrationOnly(file, root) ? likely : real).push(u)
  }
  return { likely, real }
}

/**
 * Parses MUTATION_DRY_RUN_TIMEOUT_MINUTES — task-mutation-gate-dryrun-timeout,
 * 2026-09-24. A pure function (no env/console access) so
 * scripts/devops/tests/test-mutation-gate-dry-run-timeout.sh can exercise the
 * validation directly, the same discipline every other exported helper in this
 * file already holds itself to. `raw` is `undefined`/empty/whitespace-only →
 * the default, no warning (that is simply "not set"). Anything present but not
 * a positive integer → the default WITH a warning, never a hard `fail()`: an
 * operator typo in this one knob must not turn into "the whole gate could not
 * run" when a safe, generous default is right there.
 */
const DRY_RUN_TIMEOUT_MINUTES_DEFAULT = 20

function parseDryRunTimeoutMinutes(raw) {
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
function parseKofN(name, raw) {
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
  if (mode === 'full' && planOnly) fail('--plan-only works with --changed only')
  // A part of the whole package: slice 1 of 1.
  if (mode === 'full' && chunk && !rotation) rotation = { k: 1, n: 1 }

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
    planned = planFull(rotation, chunk)
  }

  let { plan } = planned
  const { skipped } = planned
  if (only.length > 0) plan = plan.filter((p) => only.includes(p.pkg.name))

  if (chunk && mode === 'changed') {
    plan = plan.flatMap(({ pkg, byFile }) => {
      const chunks = chunkFiles(byFile, chunk.n)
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
    const label = rotation.n === 1 ? 'full' : `${rotation.k}/${rotation.n}`
    const partOf = chunk ? `, part ${chunkRaw}` : ''
    const lines = plan.map(
      (p) =>
        `mutation-gate: rotation ${label}${partOf} — ${p.pkg.name}: ${p.files} of ${p.filesTotal} file(s)`,
    )
    for (const l of lines) console.log(l)
    summary(['### Mutation rotation', '', ...lines.map((l) => `- ${l}`), ''])
    // An empty slice mutates nothing, so it can only ever read as clean: refuse it.
    const empty = plan.filter((p) => p.files === 0)
    if (empty.length > 0) {
      const names = empty.map((p) => `${p.pkg.name} (0 of ${p.filesTotal})`).join(', ')
      summary([
        `**Empty rotation slice ${label}${partOf}:** ${names} — nothing to mutate, gate refused.`,
        '',
      ])
      fail(
        `rotation ${label}${partOf} selects 0 files in ${names}; refusing to report a clean sweep`,
      )
    }
    writeFileSync(
      path.join(REPORT_DIR, 'rotation.json'),
      JSON.stringify(
        {
          rotation: label,
          ...(chunk && { part: chunkRaw }),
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
          ? `rotation ${rotation.k}/${rotation.n}${chunk ? `, part ${chunkRaw}` : ''}: ${files} of ${filesTotal} files`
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

  // ── verdict ────────────────────────────────────────────────────────────────
  const totalSeconds = ((Date.now() - startedAt) / 1000).toFixed(1)
  const mutantTotal = Object.values(totals).reduce((a, b) => a + b, 0)

  const lines = []
  lines.push(`### Mutation gate — \`${mode}\``)
  lines.push('')
  if (baseInfo) lines.push(`Base: \`${baseInfo.sha.slice(0, 12)}\` (${baseInfo.how})`)
  lines.push(
    `Budget: ${budgetSeconds}s · used ${totalSeconds}s · ${mutantTotal} mutant(s) · ` +
      `dry-run timeout ${dryRunTimeoutMinutes}min`,
  )
  lines.push('')
  // "survived" here is the REAL count (testsCompleted > 0) — a mutant the
  // runner never actually executed is in "tool" instead, never both, so this
  // row and the ToolFailure section below always add up to what Stryker
  // generated (see readReport()'s reclassification, module header "TOOL
  // FAILURE vs a surviving mutant").
  lines.push('| package | scope | killed | survived | tool | no cov | ignored | errors | time |')
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |')
  for (const p of perPackage) {
    lines.push(
      `| ${p.name} | ${p.scope} | ${formatKilled(
        (p.counts.Killed ?? 0) + (p.counts.Timeout ?? 0),
        p.counts.Timeout ?? 0,
      )} | ` +
        `${p.counts.Survived ?? 0} | ${p.counts.ToolFailure ?? 0} | ${p.counts.NoCoverage ?? 0} | ` +
        `${p.counts.Ignored ?? 0} | ${(p.counts.CompileError ?? 0) + (p.counts.RuntimeError ?? 0)} | ` +
        `${p.seconds}s |`,
    )
  }

  console.log(`\n${'='.repeat(72)}`)
  console.log(
    `mutation-gate: ${mutantTotal} mutant(s) in ${totalSeconds}s — ` +
      `killed ${formatKilled(totals.Killed + totals.Timeout, totals.Timeout)}, ` +
      `survived ${totals.Survived}, ` +
      `tool-failure ${totals.ToolFailure}, no-coverage ${totals.NoCoverage}, ignored ${totals.Ignored}`,
  )

  // ── nothing to mutate (task-mutation-gate-zero-mutants) ────────────────────
  //
  // Said OUT LOUD, its own section, never a silent zero row in the table
  // above — see the module header, "NOTHING TO MUTATE vs A REPORT-LESS TOOL
  // FAILURE". Deliberately worded differently from the early `plan.length ===
  // 0` return above (`no mutable source lines changed vs the base`): THAT one
  // means there was no changed line at all in any mutation-eligible file;
  // THIS one means there was a changed line, Stryker instrumented it, and
  // found nothing mutable there (a class name, a comment, whitespace). Never
  // affects the exit code — a package here already contributed nothing to
  // `totals`.
  if (zeroMutantPackages.length > 0) {
    const names = zeroMutantPackages.map((p) => p.name).join(', ')
    lines.push('', `#### Nothing to mutate (${zeroMutantPackages.length} package(s))`)
    lines.push(
      '',
      `Stryker instrumented the changed line(s) in **${names}** and found ZERO mutants — ` +
        `the diff touches no mutable code there (class names, comments, whitespace, ...). ` +
        `Verified nothing, because there was nothing to verify; not a tool failure.`,
    )
    for (const p of zeroMutantPackages) lines.push(`- \`${p.name}\` — ${p.scope}`)
    console.log(`mutation-gate: nothing to mutate in ${names} — 0 mutants generated, 0 to verify.`)
  }

  let exitCode = 0

  // ── tool failures (Survived mutants the runner executed ZERO tests for) ────
  //
  // Printed FIRST, ahead of every other section, and never folded into the
  // Survived list below — see the module header ("TOOL FAILURE vs a surviving
  // mutant") for the mechanism. Loud on purpose: this run verified NOTHING
  // for these mutants, which is worse than an ordinary NoCoverage entry (that
  // one at least means "expected — an integration-only path", see
  // mutation-gate-integration-specs.md); a ToolFailure entry means the gate
  // itself could not do its job on code that DOES have tests. Not red,
  // though — see the "does not block" reasoning in the module header: the
  // defect is in the runner's per-mutant test-file resolution, not in the
  // changed code, and reds belong to the code.
  if (allToolFailures.length > 0) {
    lines.push(
      '',
      `#### ⚠️ ${allToolFailures.length} mutant(s) NOT VERIFIED — the test runner executed ZERO tests for them, TWICE`,
    )
    lines.push(
      '',
      `Stryker's own report says \`testsCompleted: 0\` for every one of these, meaning the run ` +
        `completed having tried no test at all. "Ran to completion with no failure" is exactly ` +
        `what Stryker calls Survived whether zero tests ran or a hundred did (see ` +
        `@stryker-mutator/api's \`toMutantRunResult()\`); without this split every entry here ` +
        `would read as a real survivor and block on code nobody actually tested. Every mutant ` +
        `listed here was then **re-verified in isolation** — re-mutated over its own lines ` +
        `alone, in a fresh Stryker run whose module graph is built for those lines only, which ` +
        `is where the known, run-order-dependent truncation of the runner's related-file ` +
        `resolution clears (\`vitest.related\` stays ON, as in the first pass: turning it off ` +
        `also un-narrows Stryker's initial dry run, measured and rejected — see ` +
        `\`retryToolFailures()\`) — and no test was recorded against it even then. ` +
        `**It fails the build** (backlog 465): ` +
        `nothing about this code was verified. ` +
        `See \`scripts/devops/mutation-gate-runbook.md\` "Tool failure vs a surviving mutant" ` +
        `for the mechanism and for what to do next.`,
    )
    const shownTF = allToolFailures.slice(0, 100)
    if (shownTF.length < allToolFailures.length) {
      console.log(
        `::notice::showing the first ${shownTF.length} of ${allToolFailures.length} tool-failure mutants; the full list is in reports/mutation/*.report.json`,
      )
    }
    console.log('')
    for (const t of shownTF) {
      console.log(toolFailureAnnotation(t))
      const replacement = (t.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      lines.push(
        `- \`${t.where}\` — **${t.mutator}** → \`${replacement}\` (coveredBy: ${t.coveredBy ?? 0})`,
      )
    }
    console.log(
      `::error::${allToolFailures.length} mutant(s) could not be verified — the test runner ` +
        `ran ZERO tests for each of them, twice (package run + isolated re-run). NOTHING was ` +
        `checked for this code, so the gate is red: see mutation-gate-runbook.md "Tool failure ` +
        `vs a surviving mutant".`,
    )
    if (toolFailureExitCode(confirmedToolFailures) === 1) exitCode = 1
  }

  // ── timeouts (task-mutation-gate-timeout-visibility) ───────────────────────
  //
  // Same treatment as the tool-failure section above, for a DIFFERENT reason:
  // these mutants WERE executed, and Stryker's own convention counts a Timeout
  // as Killed for the exit code (module header, "VERDICT RULES") — that verdict
  // is unchanged here, on purpose. What changed is visibility: before this
  // section (and before formatKilled() above), a Timeout was invisible inside
  // "killed" at both places that print it, so a run where roughly half the
  // "killed" total was actually a timeout read as an ordinary clean pass. See
  // `scripts/devops/mutation-gate-runbook.md` "Zero survivors with timeouts"
  // for why a HIGH timeout count on an otherwise-clean run is itself worth a
  // second look (observed live on this repo: the same code, same commit, gave
  // 7 survivors on a loaded host and 0 on an idle one).
  if (allTimeouts.length > 0) {
    lines.push(
      '',
      `#### ⏱ ${allTimeouts.length} mutant(s) TIMED OUT — counted as killed by Stryker's own convention`,
    )
    lines.push(
      '',
      `Stryker treats Timeout the same as Killed for the exit code (module header, "VERDICT ` +
        `RULES") — a mutant that made the suite hang, or simply run long enough to trip ` +
        `\`timeoutMS\`/\`timeoutFactor\`, is not told apart from one an assertion actually caught. ` +
        `\`timeoutMS\` is deliberately generous rather than tight for exactly this reason: a TIGHT ` +
        `timeout would turn real survivors into a false green. This section does **NOT** fail the ` +
        `build and does not change the verdict — it exists so a clean exit code is not mistaken for ` +
        `"every one of these mutants was actually caught by an assertion". A large count here on an ` +
        `otherwise-clean run is a reason to re-run on an idle machine before trusting it — see ` +
        `\`scripts/devops/mutation-gate-runbook.md\` "Zero survivors with timeouts".`,
    )
    const shownTO = allTimeouts.slice(0, 100)
    if (shownTO.length < allTimeouts.length) {
      console.log(
        `::notice::showing the first ${shownTO.length} of ${allTimeouts.length} timeout mutants; the full list is in reports/mutation/*.report.json`,
      )
    }
    console.log('')
    for (const t of shownTO) {
      const replacement = (t.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      const msg =
        `mutant TIMED OUT (${t.mutator}) — counted as killed by Stryker's own convention, not ` +
        `caught by a failing assertion. Replacement: ${replacement}`
      console.log(`::notice file=${t.where.split(':')[0]},line=${t.where.split(':')[1]}::${msg}`)
      lines.push(`- \`${t.where}\` — **${t.mutator}** → \`${replacement}\``)
    }
    console.log(
      `::notice::${allTimeouts.length} mutant(s) timed out and were counted as killed. Not failing ` +
        `the build — but a notable count here, especially alongside zero survivors, is a reason to ` +
        `re-run on an idle machine before trusting the pass (mutation-gate-runbook.md "Zero ` +
        `survivors with timeouts").`,
    )
  }

  if (allBadSuppressions.length > 0) {
    exitCode = 1
    lines.push('', '#### Suppressions without a reason')
    console.log('')
    for (const s of allBadSuppressions) {
      const msg =
        `suppressed mutant without a usable reason at ${s.where} (${s.mutator}): ` +
        `"${s.reason}". Write it as ` +
        `\`// Stryker disable next-line ${s.mutator}: <why this mutant cannot be killed>\`.`
      console.log(`::error file=${s.where.split(':')[0]},line=${s.where.split(':')[1]}::${msg}`)
      lines.push(`- \`${s.where}\` — ${s.mutator}: "${s.reason}"`)
    }
  }

  // ── suppression counts (task-mutation-gate-mechanical AC2) ─────────────────
  //
  // Printed for EVERY suppression, not only the reasonless ones above: a
  // directive with a written reason can still be silencing more mutants than
  // its author looked at. The count comes from groupSuppressions(), which reads
  // it back out of Stryker's own report — see that function's header for the
  // three times this went wrong when the number lived only in someone's head.
  if (allSuppressed.length > 0) {
    const groups = groupSuppressions(allSuppressed)
    const multi = groups.filter((g) => g.count > 1)
    lines.push(
      '',
      `#### Suppressed (${groups.length} directive(s), ${allSuppressed.length} mutant(s) total)`,
    )
    console.log('')
    for (const g of groups) {
      const flag = g.count > 1 ? ' — COVERS MORE THAN ONE MUTANT, verify each is intended' : ''
      const line = `suppression at ${g.where} (${g.mutator}) silences ${g.count} mutant(s)${flag}`
      console.log(g.count > 1 ? `::warning::${line}` : `mutation-gate: ${line}`)
      lines.push(
        `- \`${g.where}\` — **${g.mutator}**: ${g.count} mutant(s)${
          g.count > 1 ? ' **(more than one — check each)**' : ''
        }`,
      )
    }
    if (multi.length > 0) {
      console.log(
        `::warning::${multi.length} suppression directive(s) cover MORE THAN ONE mutant each. ` +
          `A single "// Stryker disable next-line <mutator>" silences EVERY mutant that mutator ` +
          `produces on that line, not just the one you were looking at. This has under-counted ` +
          `by a factor of 4-8x on this repo before (see groupSuppressions() in mutation-gate.mjs) ` +
          `— the number above is read from Stryker's report, not reasoned about.`,
      )
    }
  }

  // ── NoCoverage vs Survived (task-mutation-gate-mechanical AC3) ─────────────
  //
  // These are different diagnoses and conflating them is expensive (backlog
  // #104): Survived means a test DID run the mutated line and still passed —
  // the suite executed the code and noticed nothing. NoCoverage means no test
  // ran the line AT ALL, which is the more serious of the two in general: zero
  // verification happened, not "verification that missed something". It is not
  // automatically a gap here, though — this gate only ever runs the UNIT suite,
  // and vitest.config.mts structurally excludes every `*.integration.spec.ts`
  // from a non-integration run (see
  // .claude/rules/common/mutation-gate-integration-specs.md). A NoCoverage
  // entry in a file that is ALSO referenced by an integration spec is expected,
  // not a hole — PR #564 spent a full turn re-deriving exactly this by hand
  // for 8 entries that turned out to be exactly that case.
  if (allUncovered.length > 0) {
    const { likely, real } = splitUncoveredByIntegrationHint(allUncovered)
    lines.push('', `#### No coverage (${allUncovered.length})`)
    lines.push(
      '',
      `NoCoverage means the line was never EXECUTED by the unit suite this gate runs — ` +
        `by itself a MORE serious diagnosis than Survived (Survived = a test ran the line and ` +
        `still missed the change; NoCoverage = no test ran it at all). Not automatically a gap: ` +
        `${likely.length} of these also appear in a \`*.integration.spec.ts\` (heuristic — a ` +
        `filename match, not a proof) and are commonly EXPECTED, because this gate cannot execute ` +
        `the integration suite (see mutation-gate-integration-specs.md). The other ${real.length} ` +
        `do not match that heuristic and are the ones worth checking first.`,
    )
    if (real.length > 0) {
      lines.push('', `##### No integration-spec hint (${real.length}) — check these first`)
      for (const u of real.slice(0, 50)) lines.push(`- \`${u.where}\` — ${u.mutator}`)
    }
    if (likely.length > 0) {
      lines.push(
        '',
        `##### Filename also seen in an integration spec (${likely.length}) — likely expected, verify before treating as a gap`,
      )
      for (const u of likely.slice(0, 50)) lines.push(`- \`${u.where}\` — ${u.mutator}`)
    }
    const msg =
      `${allUncovered.length} mutant(s) in changed code are not executed by any test ` +
      `(${real.length} with no integration-spec hint, ${likely.length} likely covered only by ` +
      `an integration spec — see .claude/rules/common/mutation-gate-integration-specs.md). ` +
      `Not failing the build: a coverage threshold on changed lines is a separate task ` +
      `(task-mutation-gate "Границы"). Set MUTATION_NO_COVERAGE_IS_RED=1 to make it red.`
    console.log(noCoverageIsRed ? `::error::${msg}` : `::warning::${msg}`)
    if (noCoverageIsRed) exitCode = 1
  }

  if (allSurvivors.length > survivorBudget) {
    exitCode = 1
    lines.push('', `#### Survived (${allSurvivors.length})`)
    console.log('')
    // GitHub only renders the first handful of annotations anyway; the cap keeps
    // a nightly full run from writing thousands of ::error:: lines into the log.
    const shown = allSurvivors.slice(0, 100)
    if (shown.length < allSurvivors.length) {
      console.log(
        `::notice::showing the first ${shown.length} of ${allSurvivors.length} survivors; the full list is in reports/mutation/*.report.json`,
      )
    }
    for (const s of shown) {
      const [file, line] = [s.where.slice(0, s.where.lastIndexOf(':')), s.where.split(':').pop()]
      const replacement = (s.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      const msg =
        `mutant SURVIVED (${s.mutator}) — the tests pass with this change applied: ` +
        `${replacement}`
      console.log(`::error file=${file},line=${line}::${msg}`)
    }
    for (const s of allSurvivors) {
      const replacement = (s.replacement ?? '').replace(/\s+/g, ' ').slice(0, 160)
      lines.push(`- \`${s.where}\` — **${s.mutator}** → \`${replacement}\``)
    }
    console.log(
      `::error::${allSurvivors.length} surviving mutant(s) in changed code (budget ${survivorBudget}). ` +
        `Each one is a change to your code that every test still accepts. Either add an ` +
        `assertion that fails on it, or — if it genuinely cannot be observed — suppress it ` +
        `WITH a written reason: // Stryker disable next-line <mutator>: <why>`,
    )
  } else if (allSurvivors.length > 0) {
    lines.push('', `#### Survived (${allSurvivors.length}, within budget ${survivorBudget})`)
    for (const s of allSurvivors.slice(0, 200)) lines.push(`- \`${s.where}\` — ${s.mutator}`)
  }

  if (exitCode === 0) console.log('mutation-gate: PASS')
  summary(lines)
  return exitCode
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

export {
  changedRanges,
  PACKAGES,
  resolveBase,
  isExcludedFromMutation,
  fnv1a32,
  planFull,
  rotationSlice,
  sliceParts,
  chunkFiles,
  groupSuppressions,
  looksIntegrationOnly,
  splitUncoveredByIntegrationHint,
  readReport,
  partitionRetriedToolFailures,
  mutantKey,
  retrySurvivorsForFirstPass,
  cleanupSandbox,
  liveBuildLockHolder,
  isBuildLockFailure,
  buildLockMessage,
  splitAddressable,
  retryOutcome,
  retryMutatePatterns,
  retryToolFailures,
  retryNoReportMessage,
  toolFailureExitCode,
  toolFailureAnnotation,
  fail,
  formatKilled,
  parseInstrumentedMutantCount,
  parseDryRunTimeoutMinutes,
  resolveNodePin,
  pinNodeOrExit,
  isEntryPoint,
  samePath,
  withExe,
}
