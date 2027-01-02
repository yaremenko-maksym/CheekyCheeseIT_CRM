# Mutation gate — runbook

`task-mutation-gate`, 2026-08-11. Read this when the gate went red, when the
nightly opened an issue, or before changing anything about either.

## Why it exists

Between 2026-08-07 and 2026-08-08 the same defect was found eight times, each
time in a place that was considered covered: **a check that cannot go red.**
Three of its shapes are invisible to a linter because the syntax is perfect —
an assertion compared against the very constant it should pin, an expected value
derived from the actual one through a ternary, a value compared with itself via a
default substitution. Two more had genuine assertions but read the wrong DOM tree
(a dialog renders through a portal; the test queried `container`).

None of them is visible by reading. All of them were found by breaking the code
and watching whether anything went red. That is what mutation testing automates:
it applies a small change to your source, re-runs the tests, and reports whether
they noticed.

## The three halves

|                | Pre-push hook (`.claude/hooks/pre-bash-mutation-gate.sh`) | PR gate (`ci.yml`, `mutation` job — split out of `quality` 2026-09-03, task-infra-split-mutation-gate, so it runs in parallel instead of adding to `quality`'s wall time; further split into a per-package matrix the same day, task-infra-mutation-gate-matrix, so the packages also run in parallel with EACH OTHER instead of sequentially inside one job — `mutation_summary` rolls the legs back into the single `Mutation Gate` required-check context, same shape as `e2e`/`e2e_summary`. Three legs at the split; `@crm/inference` is the fourth, added by backlog 461 on 2026-11-19) | Nightly (`mutation-nightly.yml`) |
| -------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Scope          | same as the PR gate — the LINES this branch changed       | only the LINES this branch changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | whole packages on `main`         |
| Verdict        | BLOCK on a real finding, visible SKIP on anything else    | one survivor → build red                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | inventory → alert issue          |
| Cost           | budget-capped at 120s locally (see the hook's own header) | proportional to the diff (see numbers below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | up to 5h per package leg         |
| Blocks a merge | no — only slows a `git push` locally                      | yes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | no                               |

The PR gate is affordable because it is line-scoped. It is also blind to
everything written before it existed — that is the nightly's job.

The pre-push hook exists because, before it did, the gate ran by memory: the
same session that built it still went red on it in CI twice, because nothing
ran it before push (`task-mutation-gate-mechanical`, 2026-08-18). It runs the
SAME `--changed` command the PR gate does, but only ever BLOCKS on a real
finding — Stryker missing, `packages/shared` not built, or the gate hitting its
own error path are all a visible `SKIP`, never a silent pass and never a hard
block, because CI remains the actual, unskippable check. See the hook's own
header comment for the full BLOCK/SKIP/PASS decision tree and why each branch
lands where it does.

## Reading a red gate

### `mutant SURVIVED (...)`

Someone can make that change to your code and every test still passes. The
annotation names the file, the line and the replacement.

Fix it by adding an assertion that fails on that replacement. Do NOT "fix" it by
asserting the mutant's shape — assert the behaviour the mutant destroys.

If the mutant genuinely cannot be observed by any test (an _equivalent_ mutant —
this repo has a real one: `img: () => null` mutated to `img: () => undefined`
renders identically in React), suppress that one mutant with a written reason:

```ts
// Stryker disable next-line ArrowFunction: React renders nothing for both null and undefined, so no assertion can distinguish the two
img: () => null,
```

The reason is mandatory and is checked twice — by
`scripts/devops/check-mutation-suppressions.mjs` across the whole repo, and by
the gate itself out of Stryker's report. A file-scoped `// Stryker disable`
(without `next-line`) is always rejected: it silences code nobody has written
yet.

### `mutant NOT VERIFIED (...)` — tool failure, not a surviving mutant (re-run once, then red)

**What it means:** the test runner executed **zero tests** for this specific
mutant. Stryker's own report says so directly — `testsCompleted: 0` — and that
field is written for every `Survived` mutant regardless of whether the runner
ran the whole suite or nothing at all
(`@stryker-mutator/core`'s `mutation-test-report-helper.js`:
`testsCompleted: result.nrOfTests`). "Completed, no failure" is the ONLY rule
`@stryker-mutator/api`'s own `toMutantRunResult()` applies to decide
`Survived` — it does not ask how many tests ran first. Before this gate read
`testsCompleted`, a mutant nobody actually tested and a mutant real tests
looked at and missed were the same bucket: `Survived`, blocking either way.

**How this is different from a surviving mutant:** a survivor means a test
DID run the mutated line and still passed — real verification happened and
missed something. A tool failure means NO verification happened at all. The
gate now tells them apart per mutant (not per file, not per package — two
mutants on the very same line can land in different buckets, see the "mixed
report" test case in `scripts/devops/tests/test-mutation-gate-reporting.sh`)
and treats them differently: a real survivor still blocks the build exactly as
before; a tool failure gets a **second chance, then blocks**.

**What the gate does with it (backlog 465, 2026-11-19):** every mutant that ran
zero tests is **re-mutated alone** — a second, narrowed Stryker run over exactly
`rel:line-line` for each of them (`retryToolFailures()` in
`scripts/devops/mutation-gate.mjs`) — and the build fails (exit 1) only for the
ones that ran zero tests **twice**. A mutant that the isolated re-run verified
is reported as a `::notice::` and changes nothing.

**Why a re-run and not a straight red:** the cause (below) is per-process
mutable state in Vitest's module graph, so it depends on run order and
concurrency, never on the changed code. An isolated re-run is therefore the
cheap discriminator: a graph-state flap resolves, while a genuine "no test can
reach this line" reproduces. Blocking on the first occurrence would train
exactly the kind of learned mistrust ("the gate is just flaky, re-run it") that
a mutation gate exists to prevent; never blocking at all — the behaviour until
2026-11-19 — let a real coverage hole ride through on a plausible excuse.

**Why a missing retry report is exit 2, not a pass:** if the narrowed re-run
produces no report, the mutants are still unverified, and "I do not know" is
red (`verification-integrity.md`). The exit-2 message distinguishes a re-run the
gate's own time budget killed from one that crashed, because the next move
differs: raise `MUTATION_BUDGET_SECONDS`, or read the Stryker output above it.

**`NoCoverage` is a different finding from "ran zero tests", and the two must not
be read as synonyms** (SPEC-L-2). Both mean no test executed the mutant, and
that is where the resemblance ends:

|                    | `NoCoverage`                                                                                | tool failure (`Survived` + `testsCompleted: 0`)                   |
| ------------------ | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Who says so        | Stryker's own perTest coverage analysis, BEFORE running anything: no test covers the mutant | the test runner, AFTER a run it reported as complete              |
| `coveredBy`        | empty — that is the finding                                                                 | typically non-zero (measured: 69), which is the contradiction     |
| What it is about   | the test suite: a real gap in it                                                            | the tooling: tests exist and reach the line, and none of them ran |
| What the gate does | warns, and is red only with `MUTATION_NO_COVERAGE_IS_RED=1`                                 | re-verifies in isolation, then red if it is still zero            |
| What fixes it      | write a test                                                                                | nothing in the code — the mutant usually dies on the re-run       |

So a mutant can never be both, and a tool failure is NOT "NoCoverage the gate
was too polite to call": `coveredBy` beside `testsCompleted` is what tells them
apart, which is why every tool-failure annotation prints both.

**Live reproduction (2026-08-25, this repo, before this fix existed):** a
`@crm/web` diff (task 5/6, cascade edit-preview — `cascade-preview.ts` +
`AdminEditTransactionDialog.tsx`, both with real, passing unit specs) produced
33 mutants, ALL status `Survived`, ALL with `testsCompleted: 0`. Stryker's own
clear-text reporter said as much in plain English — `Ran 0.00 tests per mutant
on average` — and the gate still went red, on code the runner had not
executed a single assertion against. After the fix, the identical run: `killed
0, survived 0, tool-failure 33` — `mutation-gate: PASS`, with the same 33
mutants still listed and correctly labeled. (That run predates the isolated
re-run added on 2026-11-19: today the same 33 would be re-mutated one line at a
time, and only the ones that ran zero tests again would turn the gate red.)

**The mechanism, read out of the installed sources (backlog 465, 2026-11-19).**
Three links, each one checkable in the pinned dependencies:

1. `@stryker-mutator/vitest-runner`'s `VitestTestRunner.mutantRun()`
   (`dist/src/vitest-test-runner.js`) asks for the sandbox copy of the mutated
   file by name — `relatedFiles: [options.sandboxFileName]` — and its own
   `run()` in the same class hands that to Vitest by assigning
   `ctx.config.related`.
2. Vitest decides which specs are "related" by walking each spec's import graph
   in `filterTestsBySource()` / `getTestDependencies()`
   (`vitest/dist/chunks/cli-api.*.js`, `getTestDependencies`). That walk reads
   `moduleGraph.getModuleById(filepath)?.transformResult` and **returns early,
   silently, when the result is absent** — so an intermediate module whose
   transform result is not in the graph truncates the walk, the mutated file
   never lands in `deps`, and every spec that reaches it only through that
   module is filtered out. The graph is per-process, mutable state, so which
   modules have a transform result depends on run order, concurrency and
   invalidation — not on the code under test.
3. With no spec left, `ctx.start()` throws `FILES_NOT_FOUND`, and `mutantRun()`
   **catches exactly that code and continues** — its own comment in
   `vitest-test-runner.js` reads `// No tests found, this isn't a problem, we
can continue`. The run then reports `status: Complete` with an empty `tests`
   array, which Stryker reads as `Survived` with `testsCompleted: 0`.

**Reproduced on demand, 2026-11-19, and the decisive field.** The condition does
not reproduce on a small diff: nine full runs over the same `@crm/api` diff (230
mutants each) produced zero of them. It reproduces on a **large single-file**
diff — `apps/api/src/resumes/verification/content-gates.ts` taken against
`3650374b1^`, where the whole file is new, 317 mutants in ~430s. Both runs of
that diff produced exactly one zero-test mutant, at a DIFFERENT line each time
(`361` `ObjectLiteral`, then `312` `ConditionalExpression`) — the run-to-run
drift the mechanism predicts. The first one's report entry settles the cause
without any further argument:

```
status=Survived  testsCompleted=0  static=false  coveredBy=69  killedBy=-
```

**`coveredBy` is Stryker's own perTest coverage analysis**: 69 tests cover that
mutant, and the mutant run executed none of them. A coverage gap cannot look
like that — only a runner that failed to resolve the specs it had already
measured can. The gate now prints `coveredBy` beside every `NOT VERIFIED`
mutant for exactly this reason: a non-zero count says "the runner is at fault",
a zero says "no test reaches this line at all".

This is form (A) of `verification-integrity.md` inside a dependency: the channel
that would have said "I could not find the tests" is discarded, and the silence
is reported as a result. It also explains the shape the warnings take in
practice — **clusters per file, different ones per run**: the truncation happens
at one intermediate module, so the whole set of mutants behind it goes
unverified together. Measured in this repo's own transcripts: 21 distinct
`NOT VERIFIED` mutants across 6 files, up to 7 in a single run
(`resume-typst.service.ts`), none of them repeating run to run.

**Why the runner itself is not fixed, and why `vitest.related` is the wrong
knob.** The one warning the runner emits for this situation
(`"Vitest failed to find test files related to mutated files"`) is logged only
during the DRY run, never during an individual mutant run — so there is nothing
to react to inside the plugin without patching it. The obvious config knob,
`vitest.related: false`, was tried and rejected on two separate grounds, both
measured 2026-11-19:

- **It breaks the run, not just its cost.** The flag also un-narrows Stryker's
  INITIAL DRY RUN, so the whole package suite executes there. On `@crm/api`
  that ended in `ConfigError: There were failed tests in the initial test run`
  (specs that need a database are in no mutated file's related set and are
  never meant to run at the gate), Stryker wrote no report, and a flap became a
  red for an unrelated reason.
- **Globally it is unaffordable anyway.** On one `@crm/api` diff, 139 of 230
  mutants were static (`ignoreStatic` is deliberately off — owner decision
  2026-09-03) and the run averaged `94.23 tests per mutant`; without `related`
  every static mutant runs the full package suite.

So the retry runs with the ordinary config and relies on the fresh process:
measured, the reproduced mutant was KILLED by its isolated re-run in 80s
(`testsCompleted: 2`). That is one narrowed run per affected line, and only
when the condition appears. It is not a proof — the same dice are re-rolled
once — which is why the verdict says "ran zero tests twice" and never "this
code has no test".

**Where this can still hide a real gap:** a tool failure is not proof the code
IS tested elsewhere — it is proof the gate could not verify one way or the
other on this run. Treat the file it names the same way you would treat a
`NoCoverage` entry with no integration-spec hint (see below): worth a look,
not an emergency.

### `N mutant(s) TIMED OUT` — counted as killed, shown separately (non-blocking)

**What it means:** Stryker's own convention counts a `Timeout` mutant as
`Killed` for the exit code — a mutant that made the suite hang, or simply ran
long enough to trip `timeoutMS`/`timeoutFactor`, is not told apart from one an
assertion actually caught (see "VERDICT RULES" in `mutation-gate.mjs`'s module
header). That verdict is **not** changed by this section. What changed is
visibility: before `readReport()` collected `Timeout` mutants into their own
list and `formatKilled()` existed, the timeout count was invisible inside
"killed" at **both** places that print it — the per-package table and the
console summary — so a run where a large share of "killed" was actually
timeouts read as an ordinary, undifferentiated pass.

**What it looks like now:** `killed N (M timeout)` in the table and the
summary line when `M > 0`, plain `killed N` when it is zero — and, if `M > 0`,
its own report section listing every timed-out mutant, the same shape as the
tool-failure list above (`where`, `mutator`, `replacement`), printed with
`::notice::` rather than `::warning::` or `::error::`, since nothing here is
wrong by itself.

**Why it does NOT block:** raising this to a real, exit-code-affecting
distinction would be a decision about `timeoutMS`/`timeoutFactor` themselves —
whether the budget is too generous — and that is deliberately a SEPARATE,
harder decision with its own cost (see "Tuning" below on why `timeoutMS` is
generous on purpose: a too-tight timeout turns real survivors into a false
green, which is a strictly worse failure mode than an over-generous one hiding
a slow mutant inside "killed"). This section only makes the number visible; it
does not touch either constant.

#### Zero survivors with timeouts

Zero survivors alongside a notable timeout count is not, by itself, a clean
pass — it is a reason to re-run on an idle machine before trusting the green,
not proof the code is fine. Observed directly on this repo (historical, dated
so it is not read as a live coordinate): the identical commit produced seven
surviving mutants on a loaded host and zero survivors on an idle one, nothing
about the code having changed between the two runs. A pile of timeouts is one
of the ways a loaded host produces that same false confidence — a mutant that
would have been caught given enough wall-clock time instead trips the timeout
and gets counted as killed. Treat a clean exit code that carries a lot of `⏱`
entries the same way you would treat any other suspiciously convenient
result: worth a second run before it goes into a decision, not an emergency,
but not automatically trusted either.

### `N mutant(s) in changed code are not executed by any test` (warning)

Changed lines no test ever reaches. Reported loudly, does **not** fail the build:
a coverage threshold on changed lines is a separate task, and this one refuses to
smuggle it in. Set `MUTATION_NO_COVERAGE_IS_RED=1` when that task lands.

### `nothing to mutate: N changed line(s) contain no mutable code` (green, not a warning)

**What it means:** the changed lines exist and Stryker instrumented them, but
found zero mutants there — a diff that only touches class names, comments, or
other non-mutable text. Printed as its own report section
(`#### Nothing to mutate`), by package name, and it never affects the exit
code: a package that lands here already contributed nothing to the totals.

**Why this needed a fix, not just a message:** Stryker itself never writes a
JSON report for a run that generates zero mutants —
`MutationTestExecutor.execute()` short-circuits before `reportAll()` runs
whenever its own initial dry run finds no tests to execute AND `allowEmpty` is
set (this gate always sets it), and with zero mutants there is, correctly,
nothing for that dry run to relate tests to. Before this fix, `mutation-gate.mjs`
read "no report" as one thing only — a tool failure — and failed the build
(exit 2) with "Stryker produced no report ... nothing was verified", on a diff
that had no logic in it to verify in the first place.

**Reproduced live, 2026-09-01, PR #620** (a two-line Tailwind-class-only diff to
`apps/web/app/components/layout/notifications-bell.tsx`):

```
INFO Instrumenter Instrumented 1 source file(s) with 0 mutant(s)
INFO DryRunExecutor No tests were found
INFO MutationTestExecutor Done in 4 seconds.

::error::mutation-gate: Stryker produced no report for @crm/web (exit 0).
The run did not complete, so nothing was verified. Full output above.
```

— gate exit 2, on a diff whose only content was `overflow-x-hidden` and
`wrap-anywhere` class names. After the fix, the identical diff:

```
mutation-gate: @crm/web — nothing to mutate: Stryker instrumented the
changed line(s) and generated 0 mutants. [...] This is NOT a tool failure.
mutation-gate: PASS
```

**The trap this had to avoid:** the exact same "no report" shape is also what
the already-documented tool failure above (`mutant NOT VERIFIED`) produces on
code that DOES have real mutants — Stryker's dry run can fail to find related
tests regardless of whether there was anything to mutate. "No report + clean
exit" is therefore not, by itself, proof of a legitimate zero. The fix reads
one more fact, logged by the instrumenter UNCONDITIONALLY and BEFORE the dry
run ever runs: its own count of mutants generated
(`Instrumented %d source file(s) with %d mutant(s)`, `@stryker-mutator/
instrumenter`). Only an EXACT zero there, together with Stryker's own clean
exit code, is read as "legitimately nothing to mutate" — a nonzero count, a
missing line, or a nonzero exit all still fail exactly as before this fix
(`parseInstrumentedMutantCount()` in `mutation-gate.mjs`).

**Mixed diffs (one file with mutants, one without, same package):** this path
is never even reached — Stryker's instrumented-count line covers the WHOLE
package run, not one file at a time, so a diff touching both a CSS-only file
and a file with real logic reports a nonzero total, a report gets written
normally, and the CSS-only file simply contributes no entries to it (nothing
to report for lines with no mutable AST). No mixed-diff run is quoted here,
and `mutation-gate-vacuum-proof.sh` does not cover this case (each of its arms
scopes the gate to a single file); the claim follows from
`parseInstrumentedMutantCount()` reading one package-wide total.

**How this is different from `no mutable source lines changed vs the base`**
(printed earlier, before Stryker even runs): that one means the diff touched
NO file the gate would mutate at all — nothing to hand Stryker in the first
place. This one means a file WAS handed to Stryker, and Stryker itself found
nothing mutable inside the lines it was given. Different fact, deliberately
different wording.

### `the test suite itself is red BEFORE any mutation is applied`

Not a survivor. Stryker refuses to start when the unmutated suite fails, so a
flaky test stops the gate here. Note that mutation testing re-runs the suite
hundreds of times: a timing-sensitive test that passes in `pnpm test` and fails
once in a hundred runs WILL show up here. De-flake it; there is no way to make
mutation testing tolerate a test that is not deterministic.

### `time budget of Ns exhausted`

The gate was killed and **nothing was verified for the remaining packages**. It
is red on purpose — a gate that quietly passes under load is exactly the failure
being treated. Either split the PR, or raise `MUTATION_BUDGET_SECONDS` in
`ci.yml` with a reason in the diff.

## Measured cost (2026-08-11, 4 workers, local)

| Diff                                                           | Mutants |       Wall clock |
| -------------------------------------------------------------- | ------: | ---------------: |
| 2 changed lines (`packages/shared/src/utils/filename.ts`)      |       5 |             3.5s |
| 175 changed lines, 2 files (PR #506 shape)                     |      41 |             7.6s |
| 223 changed lines, 3 files                                     |      55 |            10.2s |
| 4565 changed lines, 16 files (PR #504 — the largest recent PR) |    2220 | budget territory |
| whole `packages/shared` (nightly leg, 36 files)                |    2291 |           139.6s |
| whole `apps/web` (nightly leg, 263 files)                      |   27947 |     not measured |

Startup dominates a small diff (~3s of the 3.5s); after that the cost tracks the
mutant count, which tracks changed lines.

**`@crm/inference` (added to the matrix by backlog 461, measured 2026-11-19, 4
workers, local, load average 21 with another agent's Stryker running):** the diff
of the OpenRouter-router commit (PR #1396 — 12 files, 10 of them under
`src/router`) produced **623 mutants in 170.0s** (Stryker's own `Done in 2
minutes and 48 seconds`), of which 463 were under `src/router` itself: 587
killed, 2 timeout, 32 survived, 2 no-coverage, **0 tool failures**. That is the
largest single-commit diff the package has ever had, so it bounds the PR leg
rather than describing it; the matrix leg is nevertheless given the same
`budget: 3600` / `timeout: 75` as `@crm/shared`, because the cost of a too-small
budget is a SKIP on exactly the change that needed the gate.

The 32 survivors are pre-existing gaps in that historical diff, not a
regression introduced by adding the leg: the gate is diff-scoped, so they only
become red again if a PR changes those same lines.

**What the leg costs on a PR that does not touch the package** (SPEC-M-2 — the
CI number beside the local one): on PR #1424, whose own diff is workflows,
scripts and docs, `Mutation Gate (@crm/inference)` ran **30s** wall
(`00:01:25Z` → `00:01:55Z`), almost all of it install and the whole-repo
suppression scan, ending in `mutation-gate: no mutable source lines changed vs
the base — nothing to mutate.` That is the price every unrelated PR pays for the
leg's existence; it is NOT a mutation-run measurement, because nothing was
mutated. The only CI measurement of a real inference mutation run will come from
the first PR that changes `packages/inference/src` — until then the local 170.0s
figure above is what the budget rests on.

**This table has NO `apps/api` row, and that gap was itself the bug** — the
2026-08-18 pre-push hook (`.claude/hooks/pre-bash-mutation-gate.sh`) shipped
quoting this table's `packages/shared` number (3.5s-10s) as "the" typical cost,
without ever having measured `apps/api` specifically. Filling that gap, and
reporting it as a RANGE rather than a point (review round 3 — three
measurements of the SAME 2-line/4-mutant `apps/api` diff, on different
occasions, came back 39s, 40s, and 53s: a ~1.5x spread from the SAME diff
shape, which makes any single number here a coincidence, not a promise):

| Diff                                                                  | Package       | Mutants |       Wall clock | Load average during measurement           |
| --------------------------------------------------------------------- | ------------- | ------: | ---------------: | ----------------------------------------- |
| 1 changed line (`packages/shared/src/utils/filename.ts`, idempotent)  | `@crm/shared` |       3 |             8.0s | ~20-22 (8-core, shared machine)           |
| 1 changed line (`apps/api/src/users/users.controller.ts`)             | `@crm/api`    |       3 |            24.7s | ~20-22 (same session, same load as above) |
| 2 changed lines (`apps/api`, measured 3 times on different occasions) | `@crm/api`    |       4 | **39-53s range** | 15-23 each time, not identical run to run |

The `@crm/shared` / `@crm/api` (1-line) pair above is from the SAME session,
same load, same-shaped diff — a controlled comparison, not a general
prediction. The 39-53s range is the general prediction: it is what three
INDEPENDENT measurements of one fixed diff shape actually produced, and the
spread between them is the honest answer to "how long will apps/api take" —
not a single number, because **the dominant variable is not the diff, it is
how many other agents are running heavy work on this shared machine at push
time** (this repo's dev environment routinely runs multiple concurrent Coder/
Reviewer/DevOps sessions; `uptime` load averages of 15-23 on 8 cores are the
ordinary case here, not an outlier — see `.claude/rules/common/light-track.md`
"Parallel dispatch" for the wider pattern). Two effects compound into that
range: the ~3x structural gap over `@crm/shared`/`apps/web` (Stryker boots the
full NestJS DI graph once per worker before it can run a single mutant,
roughly 16-20s of the `@crm/api` total, present regardless of mutant count and
regardless of load — neither `@crm/shared` nor `apps/web` has this bootstrap),
and THEN a load multiplier on top of that fixed tax that varies run to run on
this specific machine. An unloaded, dedicated machine would show smaller
absolute numbers across the board, but the same ~3x relative gap between
`@crm/api` and the other two packages.

**Practical consequence for the pre-push hook's 120s budget:** even the low
end of the observed range (~39s) already spends the fixed `apps/api` tax
(~16-20s) plus real per-mutant time before a single extra mutant beyond the
measured 4 is counted; the high end (~53s) is already 44% of the budget on a
2-line diff. Real but not huge margin for the common case, tighter on a
genuinely large `apps/api` diff, and load-dependent rather than fixed — a push
that would comfortably fit the budget on a quiet machine can run noticeably
closer to it when several other agents are active. See "Judgment: is ~25-53s
per `apps/api` push acceptable?" below for the call on whether that is worth
narrowing further.

**The `apps/web` nightly leg is the long pole and its wall clock is NOT known.**
What was measured: 263 files instrument to 27947 mutants, and its unmutated dry
run (1346 tests) takes 63s. Extrapolating from the per-mutant rate seen on
smaller runs puts it in the low hours locally, and a GitHub runner has fewer
cores than the machine those numbers came from — so it may well hit the 5h
budget on the first night. That is a deliberate choice over guessing: exceeding
the budget produces a loud, specific red naming the package and the elapsed
time, which is a real measurement, whereas a number invented here would be a
comfortable fiction. **Read the first nightly run and set
`MUTATION_BUDGET_SECONDS` per leg from what it actually reports.** If `apps/web`
cannot finish in one night, split that leg by directory in the matrix rather
than raising the budget past the 6h job ceiling.

## Judgment: is ~25-53s per `apps/api` push acceptable? (review round 2/3, 2026-08-18)

Asked explicitly by a PR reviewer once the real `apps/api` cost was measured,
rather than left implicit. The answer here is **yes, as shipped, with one
caveat spelled out rather than fixed silently** — this section is that
judgment call, on the record.

**Why yes:** `apps/api` is not an arbitrary expensive package — it is the
EXACT area task-mutation-gate-mechanical's own motivating facts came from
(three independent "test checks the mock, not the code" defects found there
in one session). A push that costs more because it is checking the highest-
risk surface more thoroughly is a real tradeoff paid for real protection, not
waste. 25-53s is noticeable but not disruptive to a normal push cadence
(compare: `pnpm test` for the whole monorepo already runs on every pre-push
via the existing husky hook and costs minutes, not seconds — this hook adds a
fraction of that, and only for pushes that actually touch mutation-relevant
`apps/api` lines). The MUTATION_PREPUSH_BUDGET_SECONDS=120 default leaves real
margin above the measured cost for a typical small diff (a handful of changed
lines), and the budget-exceeded path is verified to fail loud rather than
silent (see "Measured cost" above and the hook's own header).

**The caveat:** margin shrinks fast as a diff grows, because the ~16-20s
NestJS-boot tax is fixed per push, not amortized across a session — every
apps/api push pays it again, whether the diff is 1 line or 50. A genuinely
large apps/api diff (the shape of PR #504, 4565 lines / 2220 mutants) would
hit the 120s local budget WELL before the mutant count alone would explain it,
purely from that one push's own boot cost stacking against whatever margin the
mutant count already used. That push still gets a correct, loud SKIP (verified
above against a REAL overflow, not a stub) — it just means "not verified
locally" happens exactly on the largest, highest-risk apps/api changes, which
is the opposite of where a local first line of defense is most valuable.

**A narrowing option, described but NOT implemented here** (task instruction:
describe rather than silently redo when the fix is non-trivial design work,
not a one-line change) — reuse a warm NestJS `TestingModule` across the dry
run and every mutant within one Stryker worker, instead of paying the DI-graph
boot cost once per worker regardless of mutant count. This is real, scoped
engineering: it means writing or wiring a Stryker-aware test bootstrap for
`apps/api` specifically (Stryker's `vitest-runner` plugin does not do this on
its own — it re-imports the test file per mutant, which is what re-triggers
Nest's bootstrap each time), verifying no state leaks between mutants sharing
one module instance, and confirming the speedup is real under this repo's
actual DI graph size before trusting it. That is `apps/api` source/test-infra
work — outside this task's zone (`.claude/hooks/**`, `scripts/devops/**`) and
a plausible size for its own task if the owner wants it pursued.

A cheaper, in-zone alternative that WOULD fit this task's surface: raise
`MUTATION_PREPUSH_BUDGET_SECONDS`'s default specifically higher when the diff
touches `apps/api` (the fixed boot tax alone already claims a sixth of the
current 120s default), or size-gate very large local `apps/api` diffs into an
immediate, visible SKIP ("this diff is large enough that local verification
would cost minutes — CI will check it for real") rather than spending the
whole budget attempting it. Neither is implemented here: both are judgment
calls about UX (how many false-margin seconds is worth adding, what "large"
means) that belong to the owner's call, not something to guess and ship
silently.

## Running it yourself

```bash
pnpm install --frozen-lockfile
pnpm --filter @crm/shared build          # web/api vitest resolve @crm/shared through dist

pnpm mutation:changed                    # what this branch changed vs origin/main
pnpm mutation:full                       # everything (long)

# narrow while iterating — MUTATION_ONLY_FILES can only SHRINK the scope
MUTATION_ONLY_FILES=apps/api/src/auth/jwt.guard.ts pnpm mutation:changed
```

**A point run is for debugging ONE mutant, never proof before a push.**
PR #623 ran the gate scoped to each round's own files/lines
(`MUTATION_ONLY_FILES`, or a diff base narrowed to that round) seven separate
rounds, and every round reported `survived 0`. CI, running `--changed`
against the FULL branch diff vs `origin/main` with no `MUTATION_ONLY_FILES`,
found **34 surviving mutants** on the same branch. Broken down: **20** were
in files that round's changes never touched at all, and the other **14**
were in files a round DID touch, but on different lines than that round's
own edit. Seven point runs saw zero of the thirty-four between them — not
because the gate missed them, but because a scoped run's "changed" is
whatever you told it to look at, not what the branch actually changed.
Before a push: `pnpm mutation:changed` with NOTHING narrowing it — the
`MUTATION_ONLY_FILES` line above is for iterating on one finding after the
full run already told you where it is, never a substitute for running it.

`reports/mutation/*.report.json` holds the full machine-readable result
(gitignored; uploaded as a CI artifact).

## Proving the gate still has teeth

```bash
bash scripts/devops/mutation-gate-vacuum-proof.sh
```

Four arms against the render-side XSS defence in `PostingMarkdown.tsx`
(`MARKDOWN_URL_TRANSFORM` through the end of `MARKDOWN_COMPONENTS`, including
`NO_IMAGES`). The defence moved there from `JobSuggestionDialog.tsx` in r5 Task
7.3; after task-sources-07c deleted the dialog and its test, `PostingMarkdown.tsx`
is the sole home of the defence and `PostingMarkdown.test.tsx` its primary test.

Every arm plants `export const VACUUM_PROOF_PLANT = 'inert'` just above
`MARKDOWN_COMPONENTS` of the working copy. Nothing reads it, so its one
StringLiteral mutant is a known equivalent survivor for arms 1-3 to go red on
and suppress (the shipped component no longer has one). The plant must not
overlap any defence behaviour: re-planting `img: () => null` adds a second
image ban, which makes emptying `NO_IMAGES` unobservable and turns two real
defence mutants into survivors.

1. the real tests → at least 4 killed, 1 survivor (the plant) → **red**
2. real tests + suppression **with** a reason → **green**
3. real tests + suppression **without** a reason → **red**
4. the vacuous test suite
   (`apps/web/app/test/fixtures/PostingMarkdown.vacuum.tsx.txt`,
   15 passing tests), with the other suite that also pins the defence
   (`JobQueueCard.test.tsx`) set aside →
   **0 killed, every defence mutant survives** → **red**

Arm 4 is the one that matters, and its assertion is deliberately harsh: the
vacuum test must kill **zero**. One of those mutants deletes the entire
`MARKDOWN_COMPONENTS` object, another empties `NO_IMAGES` — the render-side
defence — and that suite stays green through it. If a future change makes the
vacuum arm kill even one mutant, the script fails: either the fixture stopped
reproducing the original state, the gate's configuration drifted, or a new test
now reaches the defence and belongs in the script's `NEWER_DEFENCE_TESTS`.

Arm 4 asserts three counts separately: **killed = 0**, **timed out = 0**, and
**survived = every mutant that finished**. A timeout is not a survival, and
it is no longer read as a missing survivor: from 2026-12-18 to 2026-12-22 the
self-check failed every night with "expected 8, got 6", because two static
mutants (about 50 s each when run alone, one of them the planted constant) ran
out the whole 161 s per-mutant budget while a third worker finished three static
mutants back to back. A timeout in arm 4 now fails under its own name ("no
mutant timed out"). The script therefore defaults to `MUTATION_CONCURRENCY=1`;
set it explicitly to override. `scripts/devops/tests/test-mutation-gate-vacuum-proof.sh`
drives the verdict alone (`--arm4-verdict <report.json> <expected>`, no Stryker)
with fixture reports. Its negative control: a vacuum test that kills one mutant
stays red.

The proof restores every file it touches, including on Ctrl-C, deletes the arms'
report (`reports/mutation/-crm-web.report.json`) so no leg can upload it as the
package's, rejects a non-numeric expected count in `--arm4-verdict`, and runs nightly
in the `@crm/web` sweep leg so it cannot rot.

## The nightly alert

`mutation-nightly.yml` sweeps all four packages, tallies the reports with
`check-mutation-tally.mjs`, and routes the verdict through the existing
`post-merge-alert.sh` (`KIND=mutation`, label `mutants-surviving`) — one open
issue at a time, one comment per night while red, auto-closed when nothing
survives.

**It is expected to be red from the first night.** On the day it shipped, one
386-line component's own (good) test file left 57 mutants alive and the whole of
`packages/shared` left 1061. That backlog is the point; the task that introduced
this deliberately did not fix it. A nightly rigged to be green on day one would
be one more check that cannot fail.

A tally of "all legs green, zero reports produced" is **red**, not green — see
the header of `check-mutation-tally.mjs`.

**The alert text depends on WHETHER the sweep ran, not only on WHAT it found**
(task-mutation-gate nightly-alert-fidelity, 2026-09-03). Before this, every
`KIND=mutation` failure — a leg crashing before Stryker even started, a
corrupt report, zero reports produced, OR real survivors — produced the SAME
issue body ("surviving mutants — here is what to do"). The nightly was red on
every single scheduled run from its first trigger (2026-08-12) through at
least 2026-09-03, and for most of that window the cause was a leg failing
before any mutant ran — yet the open issue read, every night, as ordinary
accumulated mutant debt to work through later. `check-mutation-tally.mjs` now
also prints `reason=incomplete|survivors|cancelled|clean` and
`missing_packages=<comma list>`; `post-merge-alert.sh` uses `reason` to pick
between two genuinely different bodies (see its own header comment on
`MUTATION_REASON` for the exact split) — the `incomplete` one names which
package(s) produced no report, says explicitly that static mutants were not
checked that night, and points at fixing the RUN, not at closing mutants.
Verify both bodies with `DRY_RUN=1 ... MUTATION_REASON=incomplete|survivors
./scripts/devops/post-merge-alert.sh` — pattern and worked example in
`scripts/devops/post-merge-ci-runbook.md` §4.1 (that file, not this one; this
runbook has no numbered sections of its own).

**A failed leg no longer hides the other packages (audit A4, 2026-12-22).**
Before an alert, the job reads the run's jobs API (`actions: read`) for the
first failing step of each `Sweep (<package>)` job and passes it to the tally
as `FAILED_STEPS`. Three cases:

- A package has no report: the alert says "nothing was verified for <package>
  (first failing step: <package>: <step>)", followed by the other packages'
  counts.
- Every package reported but a leg still failed: a night with survivors is a
  `survivors` night, with the failed step named beside the counts.
- Every package reported, nothing survived, and a leg failed: still red, as
  `incomplete`.

**What counts as verified (PR #1769).**

- A package whose leg failed at a step before `Full mutation sweep` is not
  verified, even if it uploaded a report: that report is not the package's. Its
  counts are left out, and the alert names the package. The upload step also runs
  only when the sweep step ran, and the self-check deletes its fixture report on
  exit. Before this, a web leg whose self-check failed uploaded the arm-4 report,
  and the night counted its 8 survivors as `@crm/web`.
- A green sweep with a package's report missing is `incomplete`, not green. A
  `packages` dispatch input that runs fewer than four packages therefore reads red:
  it is a debug tool, not a night.
- A mutant with zero tests on the first pass and on the retry (or with no retry
  report) is **not verified**: red, counted on its own in `detail`, never a
  survivor.
- The retry mutates whole lines, so it also re-runs the tool failure's
  neighbours. A neighbour the first pass killed that survives the retry counts as
  a survivor, as the gate counts it, and leaves its first-pass status. One that
  survived both passes is counted once.
- A report that parses but holds no mutant (`{}`, `{"files":{}}`) is unreadable,
  and the night is `incomplete`.
- The tally prints `survivors=<n>`, `not_verified=<n>` and `unreadable=<n>`. The
  night summary stores them with `missing`. The Monday digest prints one line per
  night:
  - a `survivors` night: `<slice>: <n> survivors`, plus `, <n> not verified`
    when that count is above 0;
  - an `incomplete` night: `<slice>: incomplete, ` and the first cause that holds,
    in this order: `not verified: <packages>`,
    `<n> report(s) unreadable or empty`, `<n> mutant(s) not verified`,
    `a sweep leg failed`. Then
    `; <n> survivors in the rest` when survivors are above 0. A summary written
    before these fields existed reads `a sweep leg failed`.
- A `cancelled` sweep alerts. A leg that hits `timeout-minutes` ends as
  `cancelled` (no run of this repo has timed out yet, so this is the documented
  behaviour, not an observed one). With `cancel-in-progress: false`, nothing else
  cancels a running sweep, so a manual cancel alerts too. Only a `skipped` sweep is
  a no-op.
- The concurrency group is per ref (`mutation-nightly-<ref>`), so a branch
  dispatch never takes the pending slot of a queued nightly on `main`.

**Dispatching the nightly on a branch.** No job pins `ref: main`. The checkout
follows the triggering ref: `main` for the schedule, the chosen branch for a
`workflow_dispatch`. A fix to the sweep can therefore be proven before merge:
`gh workflow run mutation-nightly.yml --ref <branch> -f rotation=1/100`. Off
`main`:

- both alerts run with `DRY_RUN=1` and print their `gh` calls, and a title that
  says "on main" names the branch instead;
- `TELEMETRY_ISSUES_PAT` is replaced by an empty string, and `GH_TOKEN` cannot
  pick it;
- the night summary is not written;
- the Monday digest lists `--branch main` runs only.

**Step summaries stay under GitHub's 1024k limit.** Vitest's `github-actions`
reporter appends a job summary on every vitest run, and Stryker runs vitest once
per mutant. A whole-package sweep therefore wrote 1-2 MB, and GitHub dropped the
step summary (shared 1949k, inference 1041k). The gate empties
`GITHUB_STEP_SUMMARY` for the Stryker child only. Its own summary is unchanged,
and the full report stays in the `mutation-report-<package>` artifact.

## Web chunks (`MUTATION_CHUNK`)

The PR gate runs `@crm/web` as 15 matrix legs, `MUTATION_CHUNK=1/15` to `15/15`. Each leg mutates its own part of
the changed files, with its own initial run and its own budget. `chunkFiles` in `mutation-gate.mjs` makes the
split; every leg computes the same split from the same merge commit, so each file is in exactly one chunk, except a heavy file (below).

The rule: files outside `components/` and `routes/` first, then by path, cut into one part per leg, of about equal
changed lines. Stryker's initial run executes every test that imports a mutated file, directly or through other files.
The most widely imported files (`app/lib/axios-utils.ts`, `app/lib/utils.ts`) are outside those two directories,
so they share a chunk and the other chunks stay light.

Measured in CI with 4 chunks on a PR of real size (wave 2, PR #1857, head `390770722`, base `a18ac8d25`: 129 files, 7605 mutants).
"Initial run" is tests and minutes:seconds; "total" is the whole Stryker run, initial run included:

| chunk | files | mutants | initial run        |  total | killed | survived | no coverage | ignored | errors |
| ----- | ----: | ------: | ------------------ | -----: | -----: | -------: | ----------: | ------: | -----: |
| 1/4   |    63 |    1860 | 11263 tests, 23:24 | 111:29 |   1714 |       49 |           3 |      92 |      2 |
| 2/4   |    30 |    1737 | 1747 tests, 4:49   |  59:22 |   1636 |       22 |           7 |      72 |      0 |
| 3/4   |    25 |    2359 | 2327 tests, 6:26   | 137:35 |   2257 |       19 |           0 |      83 |      0 |
| 4/4   |    11 |    1649 | 729 tests, 2:24    |  38:24 |   1500 |       84 |           1 |      64 |      0 |

- **The initial run needs more than the default limit of 20 minutes:** chunk 1 took 23:24 here, and 29:04 on a larger PR
  (below). The limit of the web chunks is 45 minutes.
- **Chunk 3 has the smallest margin to the budget:** 137:35 of 180 minutes. The slowest chunk is not the one with the
  most tests in its initial run; it is the one with the most mutants.

**Why 13.** Two more runs with 4 chunks. CI run 52008319128, 2026-12-26: 161 files, 10431 mutants:

| chunk | files | mutants | initial run        | result                                             |
| ----- | ----: | ------: | ------------------ | -------------------------------------------------- |
| 1/4   |    55 |    2108 | 12556 tests, 17:28 | finished, 155:55                                   |
| 2/4   |    23 |    2709 | 4617 tests, 9:44   | budget exhausted at 2506 of 2586 tested, no report |
| 3/4   |    40 |    2244 | 4236 tests, 9:20   | finished, 164:27                                   |
| 4/4   |    43 |    3370 | 6121 tests, 11:27  | budget exhausted at 3250 of 3277 tested, no report |

CI run 53142144874, 2027-01-01 (PR #1859: 173 files, 11096 mutants):

| chunk | files | mutants | initial run        | result                                             |
| ----- | ----: | ------: | ------------------ | -------------------------------------------------- |
| 1/4   |    57 |    2402 | 13726 tests, 29:04 | budget exhausted at 1169 of 2140 tested, no report |
| 2/4   |    25 |    2797 | 5509 tests, 16:17  | budget exhausted at 2282 of 2672 tested, no report |
| 3/4   |    42 |    2305 | 5120 tests, 15:56  | budget exhausted at 1891 of 2133 tested, no report |
| 4/4   |    49 |    3592 | 7041 tests, 12:29  | budget exhausted at 3398 of 3458 tested, no report |

A chunk over the 180-minute budget lists no survivors at all. More chunks divide the mutants of the first chunk, but not
its initial run: the widely imported files all stay in it. Nor do all mutants cost the same: Stryker's log of chunk 1/4
says that its 106 static mutants (5%) take 48% of the test time. Estimated time of the slowest chunk of that PR (always
the first one), initial run included, by Stryker's own forecast and with static mutants counted apart:

| chunks | mutants in chunk 1 | static mutants found in it | estimated minutes |
| -----: | -----------------: | -------------------------: | ----------------: |
|      8 |               1252 |                         49 |               224 |
|     10 |               1000 |                         38 |               181 |
|     12 |                799 |                         35 |               162 |
|     13 |                781 |                         34 |               159 |
|     14 |                754 |                         34 |               157 |

13 is the smallest number that keeps every chunk at 160 minutes or less, to leave a reserve to the budget of 180. It stays
an estimate, not a measurement: a static mutant was taken as one outside every function body, which finds 79 of the 106 in
chunk 1/4, and the other 27 were assumed to be spread like these 79. Each chunk that has files costs its own
setup, build and initial run. Chunks are cheap only when they are empty, on a PR with fewer changed web files than
chunks: as many files of equal size as there are chunks already fill them all. The split goes by changed lines, not by mutants, so chunks with
equal lines can still differ in time.

**The budget of a web chunk is 4 hours now, the figures above are from 3.** On 2027-01-02 chunk 1/13 of #1859 used up 3 hours twice, at 704 and at 713 of 715 mutants, 0 survived; the same 715 had taken 2 h 16 min before.
The initial run took 24:30 and 25:55 against 18:23 then, so the runner was slower; 63 static mutants are about 48% of the test time. The other 12 chunks took at most 1 h 56 min.

**Heavy files have chunks of their own.** More time did not help either: on 2027-01-02 chunk 1/13 of #1859 used up 4 hours at 708 of 715 mutants. The report of a run that did finish shows the cause: one file, `app/hooks/use-quiet-start.ts`, had 283 of the 715 mutants and about 71% of the test executions of the chunk.
Every dialog uses that file, so some of its mutants run 3,000 to 6,800 tests each before one fails, and one makes the test runner crash and start three times.
`lib/mutation-heavy-files.mjs` lists such files. When one is in the diff, the other files are split as before over the chunks that are left, and the heavy file is taken out of its chunk and cut into pieces, one in each of the last chunks. With this file that is 13 chunks and 2 pieces.
The pieces hold exactly the changed lines of the file. Stryker takes a mutant only when it lies inside one range, so a file may be cut only before a top-level function: a cut inside a function would lose the mutants that span it.
Estimated on the slowest runner seen, initial run included: 95 minutes for the rest of the old first chunk, 130 and 90 for the two pieces. To find the next heavy file, sum `testsCompleted` per file in the `mutation-report` artifact of a slow chunk.

**What chunks do not fix.** A PR that changes a file imported almost everywhere keeps one chunk with nearly the
full initial run, and that chunk can still hit the initial-run limit (45 minutes, counted inside the budget). No split helps: one such file alone
reached 87-97% of the whole run in four large PRs (#1856, #1857, #1859, #1871; static import graph). The limit of the web chunks is the
`web_dry_run_minutes` line in the matrix of the `mutation` job; set it to 20 to go back to the limit of the other
packages.

**Nothing is green without having looked.** Each leg with changed web files prints its file count and the count of
every chunk. An empty chunk prints `has 0 changed files` and skips install and build (`--plan-only` decides that). On
a push to `main` and on a manual run there is no PR diff: each web leg prints `has no PR diff, so nothing is mutated`
and skips them too. A chunk whose files have mutants and that leaves no report exits 2. A chunk whose changed lines have
no mutants is green without a report, if Stryker itself exited 0. `Mutation Gate` is red unless every leg succeeded.

**`Stryker produced no report` in a chunk whose files have mutants.** When no test imports any file of the chunk, the
initial run finds 0 tests and Stryker writes no report. The red is correct: nothing checked this code. Add a test
that imports the file.

## Nightly rotation (`MUTATION_ROTATION`, backlog 150)

`MUTATION_ROTATION=k/N` (integers, `1 <= k <= N`) makes `--full` mutate only
slice `k` of `N` of each package's eligible files: the tracked files
(`git ls-files`) that match the package globs and are not on its exclude list,
where a file belongs to slice `fnv1a32(<repo-relative path>) % N + 1`
(FNV-1a 32-bit, inline in `mutation-gate.mjs`). A file's slice depends only on
its own path, so adding or removing other files never moves it. Slice sizes
are uneven, because they come from a hash. Unset = whole package, as before. A
malformed value (`0/7`, `8/7`, `x/7`, `7`, `3/0`) fails the gate before
anything runs; in `--changed` mode the variable is ignored with a warning. A
package whose globs enumerate zero files fails the gate instead of reporting a
clean sweep, and so does a selected package whose slice is empty (e.g.
`MUTATION_ROTATION=5/1000`): exit 2, with the package and slice in the job
summary.

- **Schedule.** `mutation-nightly.yml` rotates the `@crm/api` and `@crm/web`
  legs (`rotate: true`): `k = (days since the Unix epoch, UTC) % 7 + 1`, `N = 7`,
  so seven consecutive nights cover every file present for the whole week,
  whatever else is added or removed meanwhile. `@crm/shared` and
  `@crm/inference` finish in minutes and stay full.
- **Manual run.** The `workflow_dispatch` input `rotation`: empty = tonight's
  computed slice, `full` = no rotation, `k/7` = that slice, e.g.
  `gh workflow run mutation-nightly.yml --ref main -f rotation=3/7`.
- **Evidence.** Each rotating leg writes `reports/mutation/rotation.json`
  (`{"rotation":"k/N","packages":[{"name","filesChecked","filesTotal"}]}`)
  before Stryker starts, so it is in the `mutation-report-*` artifact even if
  the sweep dies. The alert job turns those files into one
  `Coverage tonight: rotation 3/7 — @crm/api: X of Y files; ...` line in the
  `mutants-surviving` issue body.
- **Issue lifecycle.** A rotated or package-restricted night is partial, so it
  never closes the `mutants-surviving` issue. A clean partial night comments
  `slice k/7 clean — <coverage>; the issue stays open until a full run is
clean` on the open issue, and does nothing when no issue is open. Survivors
  on a partial night open or comment as usual, with the coverage line. Only a
  full run (`-f rotation=full`, all packages) with 0 survivors closes the
  issue. If `rotation.json` is missing on a night that should have rotated,
  the coverage line says `coverage unknown`, which also keeps the issue open.

## PR gate vs nightly (`ignoreStatic` — considered and rejected)

**Read `mutation-gate.mjs`'s own header section "PR GATE vs NIGHTLY" first;
this is the runbook-side pointer, not a duplicate.** `ignoreStatic`
(Stryker's flag to skip load-time-only mutants — a module-level constant, a
Zod schema default) was proposed for `--changed` only, prototyped, and
**rejected by the owner, 2026-09-03**, after the self-check itself
demonstrated the cost: it hides module-level constants — the exact class of
the 2026-08-07 incident. It is OFF, unconditionally, in both `--changed` and
`--full`.

**The case for it was real — 61 static mutants on PR #623 were 11% of the
mutant count and 84% of the wall time — and that cost is unresolved, not
eliminated by rejecting it.** The cost was re-measured on 2026-12-15 over the
last 40 successful `pull_request` runs of `ci.yml`
(`gh run list --workflow ci.yml --event pull_request --status success --limit 40`,
then the per-run jobs API for each leg's duration): `Mutation Gate (@crm/api)`
median 2.4 min, max 15.4 min; `@crm/web` median 3.3 min, max 18.4 min;
`@crm/shared` 0.9 / 2.0 min; `@crm/inference` 0.9 / 2.1 min. The sample is
successful runs only, so a heavy run that hit the timeout is excluded. The
medians sit under the E2E legs (3.5-6.8 min median), but the api and web
maxima are more than twice the slowest E2E median: on a heavy diff the
mutation leg is the critical path. Sharding the `api` leg by file (backlog
135.1) is decided against while `web` is the slower leg: the gate would not end
sooner. The `web` figures here are from before it ran in chunks ("Web chunks"
above); the reason still holds with them: the slowest chunk took 137:35 on PR
#1857, against the `api` maximum of 15.4 min. That wall time is the measured price of keeping the gate honest instead
of fast.

**What the prototype broke, verified by running `mutation-gate-vacuum-proof.sh`
itself, not by reasoning about it:** with `ignoreStatic` active, 4 of the
self-check's 5 XSS-defence mutants (`MARKDOWN_URL_TRANSFORM` and
`MARKDOWN_COMPONENTS` in `PostingMarkdown.tsx` — module-level bindings, the
first exported, the second a plain module-level const) came back `Ignored`
(static) and were never exercised.
`arm 1`'s "the real test kills the defence mutants (>= 4)" assertion — true
since this file was written — dropped to 1, and the gate reported PASS for a
diff that deletes the render-side XSS defence. The self-check's assertions
were never weakened to accommodate this; the failure stood, and it was the
finding that ended the prototype.

**Current status of each leg, verified live after the revert:**

- `@crm/shared` — green every night since 2026-08-12; its statics have been
  verified throughout.
- `@crm/web` — the self-check's `arm 4` crash (frozen vacuum fixture
  predating `matchScore`/`matchedKeywords` and `SourceBudgetPanel`/
  `useJobSources` from PR #515) was fixed, and following the deletion of
  `JobSuggestionDialog.tsx` in task-sources-07c, retargeted to
  `PostingMarkdown.tsx` and `PostingMarkdown.vacuum.tsx.txt`. With `ignoreStatic` reverted,
  the whole self-check passes end to end again: `mutation-gate-vacuum-proof.sh`
  run fresh — 10/10 assertions (fix round 6 added the arm-1 Timeout check), all 4 arms, reference mutants in arm 4
  actually exercised (0 skipped as static). The `Gate self-check` step no
  longer blocks `Full mutation sweep` for this leg.
- `@crm/api` — still blocked, for a third, unrelated reason: Stryker's
  initial dry run is red on `resume-text-extraction.service.spec.ts`'s 250ms
  stall-ceiling assertion (observed ~1.6s on a shared runner). `*.spec.ts` is
  AutoTest's zone; being fixed in a separate PR as of this writing, not this
  one.
  **Update, Fix-round 1 (review #647 CR-M-1):** the 250ms assertion was
  never actually the wrong number — it fails specifically under Stryker's own
  coverage instrumentation (a real ~1.6s under instrumentation vs. the true,
  uninstrumented cost), so no threshold in the spec file could ever have been
  "right" for both contexts at once. `resume-perf-guard`, a separate job in
  `mutation-nightly.yml` (not inside `sweep`), runs exactly that one test
  on plain `vitest` with `RESUME_PERF=1`, no Stryker — genuine, uninstrumented
  signal on the actual guard, routed through `post-merge-alert.sh`'s
  `KIND=resume-perf`. The `api` leg's Stryker dry run itself is unaffected by
  this and remains red until AutoTest's separate fix lands; `resume-perf-guard`
  is what makes that redness no longer load-bearing for verifying the guard.

So after this revert, a green full nightly needs exactly one thing it did
not need before: AutoTest's `api`-leg fix landing. `@crm/shared` and
`@crm/web` are no longer blockers.

`.claude/tasks/BACKLOG-followups.md` #137 covers a related, separate finding:
even the (previously miscategorized) nightly alert issue went three-plus
weeks and 22 comments without anyone reading it, which is why none of this
was noticed sooner.

**What got a full, non-scoped local verification, and what that does and
does not prove:** the complete local `.husky/pre-push` sequence —
`pnpm typecheck` + `pnpm --filter @crm/shared|@crm/api|@crm/web|@crm/landing
test`, unscoped, not the point-scoped runs §"Running it yourself" warns
against above — ran clean on the commit that reverted `ignoreStatic`: 391
test files, 6616 tests, 0 failures (identical file/test counts to the
pre-revert run — expected, since this revert touches only
`scripts/devops/**` and docs, nothing any of those four suites imports).
That is evidence this repo's OWN test suites are sound on this branch; it is
not, and does not claim to be, evidence about the nightly `--full` sweep's
own survivor count, which is a different question (see "The alert text
depends on WHETHER the sweep ran, not only on WHAT it found" above).

## Tuning

Everything lives in `scripts/devops/mutation-gate.mjs`:

- **`PACKAGES`** — which packages are swept, and the `exclude` list per package.
  `apps/e2e` is absent on purpose (a browser run per mutant). Exclusions mirror
  each package's existing vitest coverage `exclude` plus generated files: they
  are things a UNIT suite structurally cannot kill mutants in (DI wiring, the
  Drizzle schema, generated route trees), not things that do not matter.
- **`timeoutMS` / `timeoutFactor`** — generous on purpose. Stryker counts a
  timeout as _killed_, so a tight timeout converts survivors into false greens.
  Err long.
- **`dryRunTimeoutMinutes`** — Stryker's OWN absolute timeout for the initial
  (unmutated) test run, separate from and nested inside `MUTATION_BUDGET_SECONDS`
  (which bounds the WHOLE per-package Stryker run — dry run and mutation testing
  together — from outside, by killing the child process). Default 20, overridable
  via `MUTATION_DRY_RUN_TIMEOUT_MINUTES` (positive integer; anything else falls
  back to the default with a warning). Task-mutation-gate-dryrun-timeout,
  2026-09-24: Stryker's own built-in default (5) stopped covering the `@crm/web`
  leg's ~2900-test dry run under `coverageAnalysis: perTest` on a shared CI
  runner — PR #706 went red twice on the same commit with `DryRunExecutor
Initial test run timed out!` at exactly 5:00 and zero mutants actually tried.
- Env knobs (`MUTATION_BUDGET_SECONDS`, `MUTATION_DRY_RUN_TIMEOUT_MINUTES`,
  `MUTATION_CONCURRENCY`, `MUTATION_PACKAGES`, `MUTATION_SURVIVOR_BUDGET`, …) are
  documented in the script's header.

## Known limits (stated, not hidden)

- **Line scoping is containment-based.** Stryker only generates a mutant when the
  mutated AST node lies entirely inside a changed line range
  (`@stryker-mutator/instrumenter`, `locationIncluded`). Change one line inside a
  30-line JSX block and you mutate the expressions on that line, not the block.
  The enclosing block is the nightly's business.
- **The gate cannot judge whether an assertion is meaningful**, only whether it
  can fail. A test that kills the mutant for the wrong reason still counts.
- **Suppression reasons are not verified for truthfulness.** Writing a plausible
  lie defeats it — but it is a lie in the diff, where a reviewer reads it. Same
  stopping point as `check-guard-tests-exist.sh`.
- **`apps/landing` is not swept** — no unit specs of its own worth mutating yet.
  Add it to `PACKAGES` the day that changes.
- **`*.integration.spec.ts` is invisible to this gate, structurally.** A
  `NoCoverage` finding in a file exercised only by an integration spec is
  expected, not a hole — see
  `.claude/rules/common/mutation-gate-integration-specs.md` for the mechanism
  and what to do about it (a unit-level double, not an integration spec — the
  gate cannot see either one, but only the double is a tool requirement rather
  than duplication). The gate labels this heuristically
  (`looksIntegrationOnly()` — a filename match, not proof); always look before
  trusting the label either way. There is no second mutation run with the
  integration flag: every mutant would need the real Postgres suite, minutes
  each, and the rule above already asks for a unit double (backlog 47).
- **`apps/api/src/**/*.module.ts` is not mutated.** A module file is decorator
  data, and the unit suite does not boot the application, so its mutants would be
  survivors nobody can kill. Wiring that matters gets a spec that names it, as
  `app.module.spec.ts` does for the order of the global guards (backlog 47).
- **A per-package `vitest.config` that computes its own repo root by a FIXED
  `path.resolve(__dirname, '../..')` walk-up breaks the moment Stryker's
  sandbox reloads it from two levels deeper** (`apps/<pkg>/.stryker-tmp/
sandbox-<id>/`, not `apps/<pkg>/`) — the fixed walk-up lands ON the package
  root instead of the real repo root, and any `@crm/shared` alias built from
  it points at a directory that does not exist. Reproduced live 2026-08-25
  (PR #613): `apps/api/vitest.config.mts` carried exactly this bug, invisibly,
  until `env-git-commit-boot.spec.ts` (added the same day) did a real Node
  `import()` that actually needed the alias to resolve — `mutation-gate: @crm/
api: the test suite itself is red BEFORE any mutation is applied`, with
  Node's own `Cannot find package '@crm/shared'` underneath. `apps/web/
vitest.config.ts` carried the IDENTICAL bug and was NOT observably broken —
  verified live with the same diff's web-side changes (`cascade-preview.ts`,
  a real runtime `@crm/shared` import): Vite's alias resolver falls back to a
  real `node_modules` lookup when the aliased absolute path is missing, where
  plain Node ESM resolution (what `apps/api`'s tests go through) does not.
  That fallback is a resolver ACCIDENT, not a contract to rely on — both
  configs now compute their root the same way `apps/api/vitest.config.mts`
  already had an (until-then-unused) helper for: walk up from `__dirname`
  looking for an actual `.git` entry, which exists only at the true checkout
  root regardless of how deep a tool nests its own working copy beneath it.
  Fail loud (`throw`) if that walk-up finds nothing, rather than falling back
  to a guess — the whole point is that a wrong root here does not error
  immediately, it errors LATER, at an unrelated import site, which is how
  this one went unnoticed as long as it did.
- **A suppression's printed count is per (line, mutator), not per author's
  intent.** `// Stryker disable next-line <mutator>` silences EVERY mutant that
  mutator produces on that line — measured three times higher than expected
  (#531: eight vs. two intended; #554: four vs. one). `groupSuppressions()`
  prints the real count from Stryker's own report specifically so nobody has to
  get this right by memory a fourth time.
- **The tool-failure vs survivor split (above) lives ONLY in `mutation-gate.mjs`
  — `check-mutation-tally.mjs`, which drives the NIGHTLY alert issue, does not
  share it.** That script reads `Survived` straight off the raw Stryker report
  (`counts.Survived`, no `testsCompleted` check) as its own, independent
  codepath — it does not call `readReport()`. A nightly full sweep can hit the
  same runner behavior described above (it mutates whole packages, `apps/web`
  alone is 27947 mutants — see "Measured cost" — so the exposure is larger, not
  smaller) and would still count a tool failure as a real survivor, potentially
  opening or keeping open a `mutants-surviving` issue for mutants nobody's
  tests were ever run against. Noted here rather than fixed silently — carrying
  the same reclassification into the nightly tally is its own scoped follow-up,
  not a one-line change (`check-mutation-tally.mjs` aggregates ACROSS reports
  from multiple sweep-leg jobs, each a separate CI job with its own uploaded
  artifact, which is a different shape of problem than one process reading one
  report path it just wrote).
