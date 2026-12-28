#!/usr/bin/env bash
# test-check-mutation-tally.sh — proves scripts/devops/check-mutation-tally.mjs
# reports `result=failure` for every way a night can be unverified
# (task-mutation-gate, 2026-08-11).
#
# Like check-backup-freshness.sh, this guard's failure signal is a STDOUT
# CONTRACT rather than an exit code — the nightly workflow needs the verdict AND
# the human detail as step outputs — so its negative cases use
# `assert_red_signal` (exit 0, but `result=failure` in the output).
#
# The two cases that carry the weight are `no-reports` and `unreadable`: all
# sweep legs green and nothing measured, and reports that exist but cannot be
# parsed. Both are "we do not know", and the whole point of the task this belongs
# to is that "we do not know" must never be rendered as "it is fine". A tally
# that answered `success` there would be a check that cannot fail sitting on top
# of the machinery built to find checks that cannot fail.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/check-mutation-tally.mjs"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = case name, $2 = mutant status list (space separated). Writes one
# StrykerJS-shaped report and echoes the directory to tally. Every mutant
# carries `testsCompleted: 1`, as real Stryker reports do for a Survived one;
# the pseudo-status `Survived0` writes a Survived mutant with
# `testsCompleted: 0` — a tool failure (backlog #122). The report carries
# @crm/shared's real basename, and each of the other three packages gets one
# Killed mutant of its own: since PR #1769 (CR-L-3) a green night with a
# package missing is red, which is not what these count-only cases test.
new_reports() {
  local name="$1"
  shift
  local root="$WS/$name/mutation-report-shared"
  mkdir -p "$root"
  {
    printf '{"schemaVersion":"1.0","files":{"src/thing.ts":{"language":"typescript","source":"","mutants":['
    local first=1 status tests
    for status in "$@"; do
      [ "$first" = "1" ] || printf ','
      first=0
      tests=1
      if [ "$status" = "Survived0" ]; then
        status=Survived
        tests=0
      fi
      printf '{"id":"%s","mutatorName":"ConditionalExpression","replacement":"true","status":"%s","testsCompleted":%s,"location":{"start":{"line":1,"column":1},"end":{"line":1,"column":2}}}' "$status$RANDOM" "$status" "$tests"
    done
    printf ']}}}\n'
  } >"$root/-crm-shared.report.json"
  local other
  for other in inference api web; do
    printf '{"schemaVersion":"1.0","files":{"src/%s.ts":{"language":"typescript","source":"","mutants":[{"id":"k%s","mutatorName":"ConditionalExpression","replacement":"true","status":"Killed","testsCompleted":1,"location":{"start":{"line":1,"column":1},"end":{"line":1,"column":2}}}]}}}\n' "$other" "$RANDOM" >"$root/-crm-$other.report.json"
  done
  printf '%s' "$WS/$name"
}

# $1 = case dir (from new_reports), $2 = status. Writes the gate's isolated-retry
# report (`<slug>.retry.json`) with ONE mutant at the same file, span, mutator and
# replacement as new_reports' mutants — the identity the gate and the tally match on.
new_retry() {
  local tests=1
  [ "$2" = "Survived0" ] && tests=0
  printf '{"schemaVersion":"1.0","files":{"src/thing.ts":{"language":"typescript","source":"","mutants":[{"id":"retry%s","mutatorName":"ConditionalExpression","replacement":"true","status":"%s","testsCompleted":%s,"location":{"start":{"line":1,"column":1},"end":{"line":1,"column":2}}}]}}}\n' \
    "$RANDOM" "${2%0}" "$tests" >"$1/mutation-report-shared/-crm-shared.retry.json"
}

ALL_KILLED="$(new_reports all-killed Killed Killed Timeout)"
ONE_SURVIVED="$(new_reports one-survived Killed Survived Killed)"
ONLY_NOCOV="$(new_reports only-nocov Killed NoCoverage NoCoverage)"
SUPPRESSED="$(new_reports suppressed Killed Ignored)"
TF_RETRY_SURVIVED="$(new_reports tf-retry-survived Killed Survived0)"
new_retry "$TF_RETRY_SURVIVED" Survived
TF_RETRY_KILLED="$(new_reports tf-retry-killed Killed Survived0)"
new_retry "$TF_RETRY_KILLED" Killed
TF_RETRY_ZERO="$(new_reports tf-retry-zero Killed Survived0)"
new_retry "$TF_RETRY_ZERO" Survived0
TF_NO_RETRY="$(new_reports tf-no-retry Killed Survived0)"
TOOL_FAILURE_AND_SURVIVOR="$(new_reports tool-failure-and-survivor Killed Survived Survived0)"
new_retry "$TOOL_FAILURE_AND_SURVIVOR" Killed

NO_REPORTS="$WS/no-reports"
mkdir -p "$NO_REPORTS/mutation-report-shared"

UNREADABLE="$WS/unreadable/mutation-report-shared"
mkdir -p "$UNREADABLE"
printf '{"files":{"src/thing.ts":{"mutants":[{"status":"Kil' >"$UNREADABLE/shared.report.json"

echo "== test-check-mutation-tally.sh =="
echo

assert_green "everything killed → success, and the detail says so" \
  --contains "result=success" \
  --contains "no surviving mutants" \
  --contains "reason=clean" \
  -- node "$GUARD" "$ALL_KILLED"

assert_green "suppressed mutants alone do not make a night red" \
  --contains "result=success" \
  --contains "1 suppressed" \
  --contains "reason=clean" \
  -- node "$GUARD" "$SUPPRESSED"

assert_green "mutants nobody covers are counted but are not, by themselves, red" \
  --contains "result=success" \
  --contains "2 never executed" \
  --contains "reason=clean" \
  -- node "$GUARD" "$ONLY_NOCOV"

assert_red_signal "ONE survivor is enough — this is not a percentage" \
  --contains "result=failure" \
  --contains "1 surviving mutant(s)" \
  --contains "reason=survivors" \
  -- node "$GUARD" "$ONE_SURVIVED"

# backlog #122 — the nightly applies mutation-gate.mjs's own rule (shared
# lib/mutation-classify.mjs): a Survived mutant with `testsCompleted: 0` is a
# tool failure, counted on its own line and never as a survivor.
# CR-M-1 / SPEC-M-2 (PR #1648): the nightly leg exits 0 even when the retry finds
# a real survivor (MUTATION_SURVIVOR_BUDGET=999999), so a green leg proves
# nothing. The tally reads the retry report itself: one verdict per mutant.
assert_red_signal "a first-pass zero-test mutant the retry SURVIVED is a survivor, not a tool failure" \
  --contains "result=failure" \
  --contains "1 surviving mutant(s)" \
  --contains "tool failures: 0" \
  --contains "reason=survivors" \
  -- node "$GUARD" "$TF_RETRY_SURVIVED"

assert_green "a first-pass zero-test mutant the retry KILLED is a tool failure, not a survivor" \
  --contains "result=success" \
  --contains "tool failures: 1" \
  --contains "1 tool failure(s)" \
  --contains "reason=clean" \
  -- node "$GUARD" "$TF_RETRY_KILLED"

# PR #1769 (CR-M-1): a mutant no test ran against on either pass is NOT
# VERIFIED — red, counted on its own, and never named as a survivor.
assert_red_signal "zero tests on the retry too: not verified, red, and not a survivor" \
  --contains "result=failure" \
  --contains "reason=incomplete" \
  --contains "1 not verified (zero tests on both passes)" \
  --contains "survivors=0" \
  --contains "not_verified=1" \
  -- node "$GUARD" "$TF_RETRY_ZERO"

assert_red_signal "no retry report at all: the tool failure is not verified, not a survivor" \
  --contains "result=failure" \
  --contains "reason=incomplete" \
  --contains "1 not verified" \
  --contains "survivors=0" \
  -- node "$GUARD" "$TF_NO_RETRY"

assert_red_signal "a real survivor beside a tool failure: survivors 1, tool failures 1" \
  --contains "result=failure" \
  --contains "1 surviving mutant(s)" \
  --contains "tool failures: 1" \
  --contains "reason=survivors" \
  -- node "$GUARD" "$TOOL_FAILURE_AND_SURVIVOR"

assert_green "a night without tool failures prints 'tool failures: 0'" \
  --contains "tool failures: 0" \
  --not-contains "tool failure(s)" \
  -- node "$GUARD" "$ALL_KILLED"

assert_red_signal "THE CHEAT: every leg green and NOT ONE report produced" \
  --contains "result=failure" \
  --contains "NO report files" \
  --contains "reason=incomplete" \
  --not-contains "result=success" \
  -- node "$GUARD" "$NO_REPORTS"

assert_red_signal "reports exist but cannot be parsed — unverified, not clean" \
  --contains "result=failure" \
  --contains "could not be parsed" \
  --contains "reason=incomplete" \
  -- node "$GUARD" "$UNREADABLE"

assert_red_signal "a failed sweep leg is red even when the reports it did upload are clean" \
  --contains "result=failure" \
  --contains "sweep did not complete (result=failure) — the night is unverified" \
  --contains "reason=incomplete" \
  -- env SWEEP_RESULT=failure node "$GUARD" "$ALL_KILLED"

assert_green "a skipped sweep is a no-op, not a finding" \
  --contains "result=cancelled" \
  --contains "reason=cancelled" \
  -- env SWEEP_RESULT=skipped node "$GUARD" "$ALL_KILLED"

# PR #1769: a leg that hits `timeout-minutes` ends as `cancelled`, and with
# `cancel-in-progress: false` only a hand cancels a running sweep, so a
# cancelled sweep alerts.
assert_red_signal "a cancelled sweep (a timed-out leg) alerts, it is not a no-op" \
  --contains "result=failure" \
  --contains "result=cancelled)" \
  --not-contains "reason=cancelled" \
  -- env SWEEP_RESULT=cancelled node "$GUARD" "$ALL_KILLED"

# task-mutation-gate nightly-alert-fidelity, 2026-09-03 — `reason` and
# `missing_packages` exist so post-merge-alert.sh can tell "a leg crashed
# before Stryker ran" apart from "the sweep completed and found survivors"
# without parsing this script's prose `detail` string. The eight cases above
# already prove `reason` tracks `result` correctly; the two below prove
# `missing_packages` — informational only, never changes `result`/`reason`
# (see this script's own comment above `missingPackages`) — names exactly the
# expected package(s) with NO report at all, using the REAL basenames
# writeConfig() in mutation-gate.mjs produces
# (`pkg.name.replace(/[^a-z0-9]+/gi, '-')` + `.report.json`), not the
# `shared.report.json` shorthand `new_reports()` above uses for the
# count-only cases (irrelevant there — walk() matches any `*.report.json`
# regardless of basename; only EXPECTED_REPORTS's exact-basename lookup
# cares).

# $1 = case name, remaining args = exact report basenames to write (each with
# one Killed mutant — the counts do not matter for this pair of assertions,
# only which basenames exist at all).
new_named_reports() {
  local name="$1"
  shift
  local root="$WS/$name/mutation-report-x"
  mkdir -p "$root"
  local basename
  for basename in "$@"; do
    printf '{"schemaVersion":"1.0","files":{"src/thing.ts":{"language":"typescript","source":"","mutants":[{"id":"k%s","mutatorName":"ConditionalExpression","replacement":"true","status":"%s","testsCompleted":3,"location":{"start":{"line":1,"column":1},"end":{"line":1,"column":2}}}]}}}\n' "$RANDOM" "${STATUS:-Killed}" >"$root/$basename"
  done
  printf '%s' "$WS/$name"
}

THREE_OF_FOUR="$(new_named_reports three-of-four -crm-shared.report.json -crm-inference.report.json -crm-api.report.json)"
ALL_FOUR="$(new_named_reports all-four -crm-shared.report.json -crm-inference.report.json -crm-api.report.json -crm-web.report.json)"
ALL_FOUR_SURVIVED="$(STATUS=Survived new_named_reports all-four-survived -crm-shared.report.json -crm-inference.report.json -crm-api.report.json -crm-web.report.json)"

assert_red_signal "missing_packages names the ONE package with no report at all — the web leg died before uploading" \
  --contains "reason=incomplete" \
  --contains "missing_packages=@crm/web" \
  -- env SWEEP_RESULT=failure node "$GUARD" "$THREE_OF_FOUR"

assert_green "missing_packages is empty when every expected package reported — no stray '()' in the alert body" \
  --contains "missing_packages=" \
  --not-contains "missing_packages=@" \
  -- node "$GUARD" "$ALL_FOUR"

# Audit A4 (2026-12-22): a night where three packages reported and one leg died must say
# WHICH package was not verified and at WHICH step, and must not hide the others' counts; a
# night where every package reported but a leg failed is a survivors night, not "nothing ran".
WEB_STEP='@crm/web: Gate self-check (catches the 2026-08-07 vacuum test)'

assert_red_signal "a leg that died before its report names the package and its first failing step" \
  --contains "reason=incomplete" \
  --contains "nothing was verified for @crm/web (first failing step: @crm/web: Gate self-check" \
  --contains "the packages that did report: 0 surviving mutant(s) across 3 report(s)" \
  -- env SWEEP_RESULT=failure FAILED_STEPS="$WEB_STEP" node "$GUARD" "$THREE_OF_FOUR"

assert_red_signal "every package reported, survivors found, a leg still failed: a survivors night, not 'nothing ran'" \
  --contains "reason=survivors" \
  --contains "detail=4 surviving mutant(s) across 4 report(s)" \
  --contains "a sweep leg still failed (result=failure) (first failing step: @crm/api: Full mutation sweep)" \
  --not-contains "nothing was verified" \
  -- env SWEEP_RESULT=failure FAILED_STEPS="@crm/api: Full mutation sweep" node "$GUARD" "$ALL_FOUR_SURVIVED"

assert_red_signal "every package reported, nothing survived, a leg failed: still red, and says so" \
  --contains "reason=incomplete" \
  --contains "detail=sweep did not complete (result=failure) — the night is unverified: a failed leg's report can be partial, so mutants it did not reach are unknown; reported so far: 0 surviving" \
  --not-contains "nothing was verified" \
  --not-contains "nothing survived" \
  -- env SWEEP_RESULT=failure node "$GUARD" "$ALL_FOUR"

# Audit J7: a failed sweep where every package has a report but one is unparsed: the
# unparsed one is the unknown, and "nothing was verified" would be false.
dir="$(new_named_reports j7-unparsed -crm-inference.report.json -crm-api.report.json -crm-web.report.json)"
printf '{}\n' >"$dir/mutation-report-x/-crm-shared.report.json"
assert_red_signal "a failed sweep with one unparsed report names that as the unknown, not 'nothing was verified'" \
  --contains "reason=incomplete" \
  --contains "detail=sweep did not complete (result=failure) — the night is unverified: what the unparsed report(s) measured is unknown; the packages that did report: 0 surviving mutant(s) across 3 report(s)" \
  --contains "; 1 report(s) could not be parsed" \
  --not-contains "nothing was verified" \
  -- env SWEEP_RESULT=failure node "$GUARD" "$dir"

assert_green "FAILED_STEPS does not change a green night" \
  --contains "result=success" \
  --not-contains "first failing step" \
  -- env FAILED_STEPS="@crm/api: Full mutation sweep" node "$GUARD" "$ALL_FOUR"

# PR #1769 (CR-H-1 + SPEC-M-1): exactly what a web leg whose self-check failed
# uploaded before the fix — the vacuum proof's arm-4 report (8 Survived mutants,
# tests ran) left at reports/mutation/-crm-web.report.json. The leg never ran its
# sweep, so that report is not @crm/web's and its survivors are not counted.
CRH1="$(new_named_reports cr-h-1 -crm-shared.report.json -crm-inference.report.json -crm-api.report.json)"
mkdir -p "$CRH1/mutation-report-web"
{
  printf '{"schemaVersion":"1.0","files":{"apps/web/src/components/ui/markdown-message.tsx":{"language":"typescript","source":"","mutants":['
  for i in 1 2 3 4 5 6 7 8; do
    [ "$i" = 1 ] || printf ','
    printf '{"id":"%s","mutatorName":"ArrowFunction","replacement":"() => undefined","status":"Survived","testsCompleted":2,"location":{"start":{"line":%s,"column":1},"end":{"line":%s,"column":9}}}' "$i" "$i" "$i"
  done
  printf ']}}}\n'
} >"$CRH1/mutation-report-web/-crm-web.report.json"

assert_red_signal "a leg that failed at its self-check: the fixture report it left is not @crm/web's survivors" \
  --contains "reason=incomplete" \
  --contains "missing_packages=@crm/web" \
  --contains "nothing was verified for @crm/web" \
  --contains "survivors=0" \
  --not-contains "reason=survivors" \
  -- env SWEEP_RESULT=failure FAILED_STEPS="$WEB_STEP" node "$GUARD" "$CRH1"

# PR #1769 (CR-L-3): every leg green, one package with no report — not green.
assert_red_signal "a green sweep with a package's report missing is red, and names it" \
  --contains "result=failure" \
  --contains "reason=incomplete" \
  --contains "every sweep leg reported success, but nothing was verified for @crm/web" \
  --contains "missing_packages=@crm/web" \
  -- node "$GUARD" "$THREE_OF_FOUR"

# PR #1769 (SO-2 + SO-1): survivors in three of four packages; the count is a
# number of its own, so the night summary parses no prose.
THREE_SURVIVED="$(STATUS=Survived new_named_reports three-survived -crm-shared.report.json -crm-inference.report.json -crm-api.report.json)"
assert_red_signal "three of four packages with one survivor each: the count is 3 and survivors=3" \
  --contains "reason=incomplete" \
  --contains "3 surviving mutant(s) across 3 report(s)" \
  --contains "survivors=3" \
  --contains "missing_packages=@crm/web" \
  -- env SWEEP_RESULT=failure FAILED_STEPS="$WEB_STEP" node "$GUARD" "$THREE_SURVIVED"

assert_green "a clean night prints survivors=0 and not_verified=0" \
  --contains "survivors=0" \
  --contains "not_verified=0" \
  -- node "$GUARD" "$ALL_FOUR"

# PR #1769 round 2 (SO3-1): the retry mutates whole LINES, so it re-generates
# neighbours of the tool failure. A neighbour the first pass KILLED that survives
# the retry is a survivor, as the gate counts it (`retrySurvivorsForFirstPass`);
# it leaves its first-pass status. One that also survived the first pass is not
# counted twice. (new_reports writes every mutant at one identity key, and
# new_retry writes one Survived mutant at that same key.)
RETRY_NEIGHBOUR="$(new_reports retry-neighbour Killed)"
new_retry "$RETRY_NEIGHBOUR" Survived
assert_red_signal "a retry survivor the first pass killed is a survivor, as the gate counts it" \
  --contains "result=failure" \
  --contains "reason=survivors" \
  --contains "detail=1 surviving mutant(s) across 4 report(s); 3 killed" \
  --contains "survivors=1" \
  -- node "$GUARD" "$RETRY_NEIGHBOUR"

RETRY_DUPLICATE="$(new_reports retry-duplicate Survived)"
new_retry "$RETRY_DUPLICATE" Survived
assert_red_signal "a retry survivor that also survived the first pass is counted once" \
  --contains "reason=survivors" \
  --contains "detail=1 surviving mutant(s) across 4 report(s); 3 killed" \
  --contains "survivors=1" \
  -- node "$GUARD" "$RETRY_DUPLICATE"

# PR #1769 round 2 (SO3-2): a report that parses but holds no mutant measured
# nothing. It is unreadable, the night is incomplete, and a file entry that is
# not an object does not throw.
# $1 = case name, $2 = the literal JSON of @crm/shared's report; the other three
# packages get one Killed mutant each.
empty_shared() {
  local dir
  dir="$(new_named_reports "$1" -crm-inference.report.json -crm-api.report.json -crm-web.report.json)"
  printf '%s\n' "$2" >"$dir/mutation-report-x/-crm-shared.report.json"
  printf '%s' "$dir"
}
for body in '{}' '{"files":{}}' '{"files":{"src/a.ts":null}}' 'null' '{"files":{"src/a.ts":{"mutants":"x"}}}'; do
  dir="$(empty_shared "empty-$RANDOM" "$body")"
  assert_red_signal "a report with no mutant in it ($body) is unreadable, not a verified package" \
    --contains "result=failure" \
    --contains "reason=incomplete" \
    --contains "1 mutation report(s) could not be parsed or held no mutants" \
    --contains "unreadable=1" \
    --not-contains "TypeError" \
    -- node "$GUARD" "$dir"
done

NON_OBJECT_BESIDE_REAL="$(empty_shared non-object-beside-real '{"files":{"src/a.ts":null,"src/b.ts":{"mutants":[{"id":"1","mutatorName":"ConditionalExpression","replacement":"true","status":"Killed","testsCompleted":1,"location":{"start":{"line":1,"column":1},"end":{"line":1,"column":2}}}]}}}')"
assert_green "a non-object file entry beside a real one is skipped, not a crash" \
  --contains "result=success" \
  --contains "unreadable=0" \
  --not-contains "TypeError" \
  -- node "$GUARD" "$NON_OBJECT_BESIDE_REAL"

# ── A package swept in parts: one job per part, and a number only from all of them ──

# $1 = case name. Every package has a report; @crm/web comes in 3 parts with one survivor each.
web_in_parts() {
  local root src k
  src="$(new_reports "$1" Killed)"
  root="$src"
  rm -rf "$root/mutation-report-web"
  for k in 1 2 3; do
    mkdir -p "$root/mutation-report-web-$k"
    printf '{"rotation":"4/7","part":"%s/3","packages":[{"name":"@crm/web","filesChecked":1,"filesTotal":9}]}' "$k" \
      >"$root/mutation-report-web-$k/rotation.json"
    printf '{"files":{"src/w%s.ts":{"mutants":[{"id":"1","mutatorName":"BooleanLiteral","status":"Survived","testsCompleted":1,"replacement":"false","location":{"start":{"line":1,"column":1},"end":{"line":1,"column":5}}}]}}}' "$k" \
      >"$root/mutation-report-web-$k/-crm-web.report.json"
  done
  printf '%s' "$root"
}
PARTS="$(web_in_parts parts-all)"
assert_red_signal "all three parts reported: the package's survivors are the sum of its parts" \
  --contains "reason=survivors" --contains "survivors=3" --contains "missing_packages=" \
  --not-contains "missing_packages=@" -- node "$GUARD" "$PARTS"

PARTS_CUT="$(web_in_parts parts-cut)"
rm "$PARTS_CUT/mutation-report-web-2/-crm-web.report.json"
assert_red_signal "a part that was cut: no number for the package, the other parts' survivors are not counted" \
  --contains "reason=incomplete" --contains "@crm/web (no readable report for part 2/3)" \
  --contains "survivors=0" --not-contains "survivors=2" \
  -- env SWEEP_RESULT=failure FAILED_STEPS='@crm/web 2/3: Full mutation sweep' node "$GUARD" "$PARTS_CUT"

PARTS_GONE="$(web_in_parts parts-gone)"
rm -r "$PARTS_GONE/mutation-report-web-3"
assert_red_signal "a part whose job left nothing at all is missing too, also when the jobs are green" \
  --contains "reason=incomplete" --contains "part 3/3" --contains "survivors=0" -- node "$GUARD" "$PARTS_GONE"

PARTS_BROKEN="$(web_in_parts parts-broken)"
printf '{' >"$PARTS_BROKEN/mutation-report-web-1/-crm-web.report.json"
assert_red_signal "an unreadable part: no number for the package" \
  --contains "reason=incomplete" --contains "part 1/3" --contains "survivors=0" -- node "$GUARD" "$PARTS_BROKEN"

assert_red_signal "a part that died before its sweep step: the package is not verified, the step is named" \
  --contains "reason=incomplete" --contains "missing_packages=@crm/web" \
  --contains "@crm/web 2/3: Set up job" --contains "survivors=0" \
  -- env SWEEP_RESULT=failure FAILED_STEPS='@crm/web 2/3: Set up job' node "$GUARD" "$PARTS"

guard_test_summary "test-check-mutation-tally.sh"
