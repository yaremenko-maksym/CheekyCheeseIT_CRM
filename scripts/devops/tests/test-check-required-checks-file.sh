#!/usr/bin/env bash
# test-check-required-checks-file.sh — proves scripts/devops/check-required-checks-file.py goes RED
# when .github/required-checks.json is malformed, names a check no pull-request workflow produces,
# or when a merge workflow stops using the shared scripts, drops the head pin, uses --admin, keeps its
# own list or can squash without a passed wait; GREEN on a correct fixture and on the real repository
# (task-audit-hardening §M2, Follow-up #1862).
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="check-required-checks-file.py"
WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

LIST_OK='["Lint", "E2E Tests"]'
CI_OK="name: CI
on:
  pull_request:
  push:
jobs:
  lint:
    name: Lint
    runs-on: x
    steps:
      - name: E2E Tests
        run: echo step names are not checks
  e2e:
    name: 'E2E Tests'
    runs-on: x
"
AUTO_OK="name: Auto-Merge
on: [pull_request]
jobs:
  merge:
    runs-on: x
    permissions:
      actions: write
      checks: read
    steps:
      # branches/main/protection in a comment is fine
      - id: required_contexts
        run: bash scripts/devops/resolve-required-checks.sh
      - id: wait_checks
        env:
          REQUIRED_CONTEXTS: \${{ steps.required_contexts.outputs.list }}
        run: bash scripts/devops/wait-required-checks.sh
      - if: steps.pipeline_files.outputs.touches_workflows == 'false' && steps.wait_checks.outcome == 'success'
        env:
          MATCH_HEAD: abc
          PRE_ATTEMPT: scripts/devops/wait-required-checks.sh scripts/devops/merge-approval-recheck.sh
          REPORT_FILE: \${{ runner.temp }}/merge-report.txt
          REQUIRED_CONTEXTS: \${{ steps.required_contexts.outputs.list }}
        run: bash scripts/devops/gh-merge-pr-with-retry.sh
"
OWNER_OK="name: Owner Verdict Merge
on:
  workflow_run:
    workflows: [CI, Lint]
permissions:
  actions: read # a trailing comment is fine
  checks: read
jobs:
  merge:
    runs-on: x
    steps:
      - uses: actions/checkout@x
        with:
          sparse-checkout: |
            /scripts/devops/
            /.github/required-checks.json
      - id: required_contexts
        run: bash scripts/devops/resolve-required-checks.sh
      - id: wait_checks
        continue-on-error: true
        env:
          REQUIRED_CONTEXTS: \${{ steps.required_contexts.outputs.list }}
        run: bash scripts/devops/wait-required-checks.sh
      - if: steps.wait_checks.outcome == 'success'
        env:
          PRE_ATTEMPT: scripts/devops/wait-required-checks.sh scripts/devops/owner-verdict-recheck.sh
          REPORT_FILE: \${{ runner.temp }}/merge-report.txt
          REQUIRED_CONTEXTS: \${{ steps.required_contexts.outputs.list }}
        run: |
          MATCH_HEAD=\"\$HEAD_SHA\" \\
            bash scripts/devops/gh-merge-pr-with-retry.sh
      - run: |
          printf 'merge it by hand (\`gh pr merge --squash\`)'
"

# $1 case name; $2 list; $3 ci.yml; $4 auto-merge; $5 owner-verdict ("-" = leave the file out).
make_case() {
  local root="$WS/$1"
  guard_test_fake_repo "$root" "$GUARD"
  [ "$2" = "-" ] || printf '%s' "$2" >"$root/.github/required-checks.json"
  [ "$3" = "-" ] || printf '%s' "$3" >"$root/.github/workflows/ci.yml"
  [ "$4" = "-" ] || printf '%s' "$4" >"$root/.github/workflows/auto-merge-on-label.yml"
  [ "$5" = "-" ] || printf '%s' "$5" >"$root/.github/workflows/owner-verdict-merge.yml"
}
run_guard() { python3 "$WS/$1/scripts/devops/$GUARD"; }
# $1 case name, then the four contents; the case runs the guard.
case_of() { make_case "$@" && printf '%s' "$1"; }
# $1 with the first $2 in it replaced by $3. Not `${1/"$2"/"$3"}`: bash 3.2 (macOS) leaves the quotes of a
# quoted replacement in the text. A $2 that is not there leaves the case empty, so its assertion fails.
swap() {
  case "$1" in *"$2"*) printf '%s' "${1%%"$2"*}$3${1#*"$2"}" ;; esac
}

echo "== test-check-required-checks-file.sh =="

assert_green "a correct list and merge workflows" --contains "OK: 2 required checks" \
  -- run_guard "$(case_of ok "$LIST_OK" "$CI_OK" "$AUTO_OK" "$OWNER_OK")"

# The list file itself.
assert_red "no list file" --contains "cannot read it as JSON" \
  -- run_guard "$(case_of nofile - "$CI_OK" "$AUTO_OK" "$OWNER_OK")"
assert_red "an empty file" --contains "cannot read it as JSON" \
  -- run_guard "$(case_of empty "" "$CI_OK" "$AUTO_OK" "$OWNER_OK")"
assert_red "an empty array" --contains "non-empty JSON array" \
  -- run_guard "$(case_of emptyarr "[]" "$CI_OK" "$AUTO_OK" "$OWNER_OK")"
assert_red "an object" --contains "non-empty JSON array" \
  -- run_guard "$(case_of obj '{"a":1}' "$CI_OK" "$AUTO_OK" "$OWNER_OK")"
assert_red "a duplicate name" --contains "duplicate name 'Lint'" \
  -- run_guard "$(case_of dup '["Lint","E2E Tests","Lint"]' "$CI_OK" "$AUTO_OK" "$OWNER_OK")"
assert_red "a blank name" --contains "non-blank single-line name" \
  -- run_guard "$(case_of blank '["Lint"," "]' "$CI_OK" "$AUTO_OK" "$OWNER_OK")"

# Every name is produced by a pull-request workflow.
assert_red "a name no job carries -> refused" --contains "'Typo Gate' is not the name of a job" \
  -- run_guard "$(case_of typo '["Lint","Typo Gate"]' "$CI_OK" "$AUTO_OK" "$OWNER_OK")"
PUSH_ONLY="${CI_OK/  pull_request:
/}"
assert_red "a job only in a push-only workflow -> refused" --contains "'Lint' is not the name of a job" \
  -- run_guard "$(case_of pushonly "$LIST_OK" "$PUSH_ONLY" "$AUTO_OK" "$OWNER_OK")"
JOB_LINE="    name: 'E2E Tests'"
STEP_ONLY="${CI_OK/"$JOB_LINE"/}"
assert_red "a step name is not a job name -> refused" --contains "'E2E Tests' is not the name of a job" \
  -- run_guard "$(case_of steponly "$LIST_OK" "$STEP_ONLY" "$AUTO_OK" "$OWNER_OK")"
PRT="${CI_OK/  pull_request:/  pull_request_target:}"
assert_green "pull_request_target counts as a pull-request workflow" --contains "OK: 2" \
  -- run_guard "$(case_of prt "$LIST_OK" "$PRT" "$AUTO_OK" "$OWNER_OK")"

# The merge workflows use the shared scripts and keep no list of their own.
assert_red "a merge workflow is missing" --contains "auto-merge-on-label.yml: cannot read" \
  -- run_guard "$(case_of nowf "$LIST_OK" "$CI_OK" - "$OWNER_OK")"
assert_red "auto-merge without the resolver" --contains "missing \`bash scripts/devops/resolve-required-checks.sh\`" \
  -- run_guard "$(case_of nores "$LIST_OK" "$CI_OK" "${AUTO_OK/resolve-required-checks/x}" "$OWNER_OK")"
assert_red "owner-verdict without the SHA waiter" --contains "missing \`bash scripts/devops/wait-required-checks.sh\`" \
  -- run_guard "$(case_of nowait "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/wait-required-checks/x}")"
assert_red "auto-merge without the head pin" --contains "missing \`MATCH_HEAD\`" \
  -- run_guard "$(case_of nopin "$LIST_OK" "$CI_OK" "${AUTO_OK/MATCH_HEAD: abc/X: abc}" "$OWNER_OK")"
assert_red "a head pin only in a comment does not count" --contains "missing \`MATCH_HEAD\`" \
  -- run_guard "$(case_of pincomment "$LIST_OK" "$CI_OK" "${AUTO_OK/MATCH_HEAD: abc/X: abc # MATCH_HEAD}" "$OWNER_OK")"
assert_red "--admin in a merge workflow" --contains "contains \`--admin\`" \
  -- run_guard "$(case_of admin "$LIST_OK" "$CI_OK" "${AUTO_OK/gh-merge-pr-with-retry.sh/gh-merge-pr-with-retry.sh --admin}" "$OWNER_OK")"
assert_red "a merge workflow reads branch protection itself" --contains "\`branches/main/protection\`" \
  -- run_guard "$(case_of api "$LIST_OK" "$CI_OK" "$AUTO_OK
      - run: gh api repos/x/branches/main/protection
" "$OWNER_OK")"
assert_red "a merge workflow lists a required check itself" --contains "names the required check 'E2E Tests'" \
  -- run_guard "$(case_of inline "$LIST_OK" "$CI_OK" "$AUTO_OK
      - env:
          REQUIRED_CONTEXTS: \"E2E Tests\"
" "$OWNER_OK")"
SPARSE_LINE="            /.github/required-checks.json"
assert_green "a workflow named like a check in workflows: [...] is not a list" --contains "OK: 2" \
  -- run_guard "$(case_of wfname "$LIST_OK" "$CI_OK" "$AUTO_OK" "$OWNER_OK")"
assert_red "owner-verdict's sparse checkout without the list file" --contains "does not include /.github/required-checks.json" \
  -- run_guard "$(case_of sparse "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/"$SPARSE_LINE"/}")"

# Token scopes the waiter reads with (SR-M-1 / CR-M-3).
assert_red "auto-merge without checks: read" --contains "auto-merge-on-label.yml: the merge job has no \`checks: read\` permission" \
  -- run_guard "$(case_of nochecks "$LIST_OK" "$CI_OK" "${AUTO_OK/      checks: read
/}" "$OWNER_OK")"
assert_red "owner-verdict without actions: read" --contains "owner-verdict-merge.yml: the merge job has no \`actions: read\` permission" \
  -- run_guard "$(case_of noactions "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/  actions: read # a trailing comment is fine
/}")"
assert_red "a scope only in a comment does not count" --contains "no \`checks: read\` permission" \
  -- run_guard "$(case_of scopecomment "$LIST_OK" "$CI_OK" "${AUTO_OK/      checks: read/      # checks: read}" "$OWNER_OK")"
assert_red "checks: none does not count" --contains "no \`checks: read\` permission" \
  -- run_guard "$(case_of scopenone "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/  checks: read/  checks: none}")"
assert_red "a scope only in another job does not count (SR-L-7)" \
  --contains "auto-merge-on-label.yml: the merge job has no \`checks: read\` permission" \
  -- run_guard "$(case_of scopeotherjob "$LIST_OK" "$CI_OK" "${AUTO_OK/      checks: read
/}  other:
    runs-on: x
    permissions:
      checks: read
" "$OWNER_OK")"

# Every pull request into main runs a workflow that produces a required name (SO-3a).
for key in paths paths-ignore branches-ignore; do
  assert_red "the pull_request trigger of a producing workflow has $key -> refused" \
    --contains "ci.yml: the pull_request trigger has \`$key\`" \
    -- run_guard "$(case_of "f-$key" "$LIST_OK" "${CI_OK/  pull_request:/  pull_request:
    $key: ['apps/**']}" "$AUTO_OK" "$OWNER_OK")"
done
assert_red "branches without main -> refused" --contains "ci.yml: the pull_request trigger has \`branches\` without main" \
  -- run_guard "$(case_of nomain "$LIST_OK" "${CI_OK/  pull_request:/  pull_request:
    branches: [develop]}" "$AUTO_OK" "$OWNER_OK")"
assert_green "branches with main (inline or as a list) are fine" --contains "OK: 2" \
  -- run_guard "$(case_of withmain "$LIST_OK" "${CI_OK/  pull_request:/  pull_request:
    branches:
      - 'main'
      - develop}" "$AUTO_OK" "$OWNER_OK")"
assert_green "a filter on a push trigger is not read" --contains "OK: 2" \
  -- run_guard "$(case_of pushpaths "$LIST_OK" "${CI_OK/  push:/  push:
    paths: ['x/**']}" "$AUTO_OK" "$OWNER_OK")"

# F1: correct forms of `branches` (#1862).
# $1 case name; $2 the lines under `pull_request:`.
trigger_case() {
  case_of "$1" "$LIST_OK" "$(swap "$CI_OK" '  pull_request:' "  pull_request:
$2")" "$AUTO_OK" "$OWNER_OK"
}
assert_green "branches as a list at the indent of its key" --contains "OK: 2" \
  -- run_guard "$(trigger_case sameindent "    branches:
    - 'develop'
    - main # the default branch")"
assert_green "a glob that covers main" --contains "OK: 2" \
  -- run_guard "$(trigger_case globall "    branches: ['**']")"
NO_MAIN="ci.yml: the pull_request trigger has \`branches\` without main"
assert_red "globs that do not cover main -> refused" --contains "$NO_MAIN" \
  -- run_guard "$(trigger_case globother "    branches: ['release/**', 'main-*']")"
assert_red "main excluded by a later pattern -> refused" --contains "$NO_MAIN" \
  -- run_guard "$(trigger_case globnot "    branches: ['**', '!main']")"
assert_green "a glob with a literal part that covers main" --contains "OK: 2" \
  -- run_guard "$(trigger_case globm "    branches: ['m*']")"
assert_red "main excluded by a glob with a literal part -> refused" --contains "$NO_MAIN" \
  -- run_guard "$(trigger_case globmnot "    branches: ['**', '!m*']")"
# Patterns the guard does not evaluate: they never cover main, and with \`!\` they exclude it.
NOT_READ="'mai?n', 'mai+n', '[m]ain', '\\main'"
assert_red "branches with only patterns that are not evaluated -> refused" --contains "$NO_MAIN" \
  -- run_guard "$(trigger_case patonly "    branches: [$NOT_READ]")"
assert_green "main next to patterns that are not evaluated" --contains "OK: 2" \
  -- run_guard "$(trigger_case patmain "    branches: [main, $NOT_READ]")"
assert_red "an excluding pattern that is not evaluated -> refused" --contains "$NO_MAIN" \
  -- run_guard "$(trigger_case patnot "    branches: ['**', '!mai?n']")"

# F2: `types`, and the forms of `on:` that cannot be read (#1862).
for type in opened synchronize reopened; do
  ALL="opened, synchronize, reopened, "
  assert_red "types without $type -> refused" --contains "ci.yml: the pull_request trigger has \`types\` without $type" \
    -- run_guard "$(trigger_case "types-$type" "    types: [${ALL/"$type, "/}labeled]")"
done
assert_green "types with the three defaults (a flow list on its own line)" --contains "OK: 2" \
  -- run_guard "$(trigger_case typesok "    types:
      [opened, synchronize, reopened, labeled]")"
# CR-M-1: prettier wraps a long flow list like this, with a comma after the last item.
assert_green "a types list wrapped by prettier" --contains "OK: 2" \
  -- run_guard "$(trigger_case typeswrap "    types:
      [
        opened,
        synchronize,
        reopened,
        ready_for_review,
      ]
    branches: [main,]")"
assert_red "an empty item inside a list -> refused" --contains "ci.yml: cannot read \`types\` of the pull_request trigger" \
  -- run_guard "$(trigger_case typeshole "    types: [opened, , synchronize, reopened]")"
assert_red "a quoted key in the trigger -> refused" --contains "ci.yml: cannot read the pull_request trigger" \
  -- run_guard "$(trigger_case prquoted "    'paths': [x]")"
ON_BLOCK="on:
  pull_request:
  push:"
ON_FLOW="on: {pull_request: {branches: [develop]}}"
ON_INDENT="on:
    pull_request:
        paths: [x]"
PR_FLOW="  pull_request: {branches: [develop]}"
assert_red "a flow-style on: mapping -> refused" --contains "ci.yml: cannot read the \`on:\` block" \
  -- run_guard "$(case_of onflow "$LIST_OK" "$(swap "$CI_OK" "$ON_BLOCK" "$ON_FLOW")" "$AUTO_OK" "$OWNER_OK")"
assert_red "an on: block at another indent -> refused" --contains "ci.yml: cannot read the \`on:\` block" \
  -- run_guard "$(case_of onindent "$LIST_OK" "$(swap "$CI_OK" "$ON_BLOCK" "$ON_INDENT")" "$AUTO_OK" "$OWNER_OK")"
assert_red "a flow-style pull_request: mapping -> refused" --contains "ci.yml: cannot read the pull_request trigger" \
  -- run_guard "$(case_of prflow "$LIST_OK" "$(swap "$CI_OK" '  pull_request:' "$PR_FLOW")" "$AUTO_OK" "$OWNER_OK")"

# The squash runs only after a successful wait (SO-3b, CR-M-7).
IF_MSG="auto-merge-on-label.yml: the squash step's \`if\` may hold only"
WAIT_MSG="the squash step's \`if\` does not require \`steps.<wait id>.outcome == 'success'\`"
AND_WAIT=" && steps.wait_checks.outcome == 'success'"
SQUASH_IF="steps.pipeline_files.outputs.touches_workflows == 'false'$AND_WAIT"
# $1 case name; $2 what replaces the squash `if` value of auto-merge.
if_case() { case_of "$1" "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$SQUASH_IF" "$2")" "$OWNER_OK"; }
assert_red "auto-merge's squash without the wait outcome -> refused" --contains "auto-merge-on-label.yml: $WAIT_MSG" \
  -- run_guard "$(if_case nooutcomeauto "steps.a.outcome == 'x'")"
assert_red "owner-verdict's squash not gated on the wait outcome -> refused" --contains "owner-verdict-merge.yml: $WAIT_MSG" \
  -- run_guard "$(case_of nooutcome "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/steps.wait_checks.outcome/steps.other.outcome}")"
assert_red "a wait step without an id -> refused" --contains "auto-merge-on-label.yml: $WAIT_MSG" \
  -- run_guard "$(case_of noid "$LIST_OK" "$CI_OK" "${AUTO_OK/- id: wait_checks/- name: wait}" "$OWNER_OK")"
# These conditions name the wait outcome too; each case asserts the message about their form.
assert_red "|| in the squash if -> refused" --contains "$IF_MSG" \
  -- run_guard "$(if_case ifor "steps.a.outcome == 'x' || steps.b.outcome == 'x'$AND_WAIT")"
assert_red "|| on the second line of the squash if -> refused" --contains "$IF_MSG" \
  -- run_guard "$(if_case ifor2 "$SQUASH_IF
          || steps.a.outcome == 'x'")"
assert_red "!= in the squash if -> refused" --contains "$IF_MSG" \
  -- run_guard "$(if_case ifne "steps.a.outcome != 'x'$AND_WAIT")"
assert_red "a leading ! in the squash if -> refused" --contains "$IF_MSG" \
  -- run_guard "$(if_case ifnot "!steps.a.outcome$AND_WAIT")"
assert_red "always() in the squash if -> refused" --contains "$IF_MSG" \
  -- run_guard "$(if_case ifalways "always()$AND_WAIT")"
assert_red "\${{ }} in the squash if -> refused" --contains "$IF_MSG" \
  -- run_guard "$(if_case ifexpr "\${{ steps.a.outcome == 'x' }}$AND_WAIT")"
assert_green "the squash if as a block" --contains "OK: 2" \
  -- run_guard "$(if_case ifblock "|
          steps.a.outcome == 'x' &&
          steps.wait_checks.outcome == 'success'")"
assert_red "the wait outcome in another key of the step does not count" --contains "auto-merge-on-label.yml: $WAIT_MSG" \
  -- run_guard "$(if_case ifother "|
          steps.a.outcome == 'x'
        with:
          x: x$AND_WAIT")"
assert_red "a second squash step without the wait outcome -> refused" --contains "auto-merge-on-label.yml: $WAIT_MSG" \
  -- run_guard "$(case_of twosquash "$LIST_OK" "$CI_OK" "$AUTO_OK
      - run: bash scripts/devops/gh-merge-pr-with-retry.sh
" "$OWNER_OK")"
# The exit status of the wait script is the outcome of the wait step (SR-M-1).
WAIT_SH="bash scripts/devops/wait-required-checks.sh"
BARE_MSG="the wait step's \`run\` must be exactly \`$WAIT_SH\`"
assert_red "auto-merge's wait with || true -> refused" --contains "auto-merge-on-label.yml: $BARE_MSG" \
  -- run_guard "$(case_of waittrue "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$WAIT_SH" "$WAIT_SH || true")" "$OWNER_OK")"
assert_red "owner-verdict's wait with a line after it -> refused" --contains "owner-verdict-merge.yml: $BARE_MSG" \
  -- run_guard "$(case_of waitblock "$LIST_OK" "$CI_OK" "$AUTO_OK" "$(swap "$OWNER_OK" "$WAIT_SH" "|
          $WAIT_SH
          echo waited")")"

# A raw `gh pr merge` or another form of the shared script is refused; `gh api` is not recognised (SR-M-2).
RAW_MSG="runs \`gh pr merge\` itself"
FORM_MSG="names gh-merge-pr-with-retry.sh in another form"
assert_red "a raw gh pr merge step -> refused" --contains "$RAW_MSG" \
  -- run_guard "$(case_of rawmerge "$LIST_OK" "$CI_OK" "$AUTO_OK      - run: gh pr merge 1 --squash
" "$OWNER_OK")"
assert_red "a raw gh pr merge in a second job -> refused" --contains "$RAW_MSG" \
  -- run_guard "$(case_of rawjob "$LIST_OK" "$CI_OK" "$AUTO_OK" "$OWNER_OK  second:
    runs-on: x
    steps:
      - run: gh pr merge 1 --squash
")"
assert_red "the merge script run by sh -> refused" --contains "$FORM_MSG" \
  -- run_guard "$(case_of shmerge "$LIST_OK" "$CI_OK" "$AUTO_OK      - run: sh scripts/devops/gh-merge-pr-with-retry.sh
" "$OWNER_OK")"
SQUASH_RUN="        run: bash scripts/devops/gh-merge-pr-with-retry.sh"
assert_green "comments at a lower indent stay in their step" --contains "OK: 2" \
  -- run_guard "$(case_of comment "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$SQUASH_RUN" "    # a comment
# another one: bash scripts/devops/wait-required-checks.sh
$SQUASH_RUN")" "$OWNER_OK")"
assert_red "a comment does not hide the rest of the squash step" --contains "owner-verdict-merge.yml: $WAIT_MSG" \
  -- run_guard "$(case_of commentred "$LIST_OK" "$CI_OK" "$AUTO_OK" "$(swap "$OWNER_OK" "steps.wait_checks.outcome == 'success'" "steps.a.outcome == 'x'
    # a comment")")"
assert_red "steps at an indent that is not read -> refused" \
  --contains "auto-merge-on-label.yml: cannot find the resolve, wait and squash steps" \
  -- run_guard "$(case_of stepindent "$LIST_OK" "$CI_OK" "${AUTO_OK//      - /     - }" "$OWNER_OK")"

# F4: the wait step takes its list from the resolve step (#1862).
LIST_ENV="steps.required_contexts.outputs.list"
LIST_MSG="the wait step must set REQUIRED_CONTEXTS once, from the \`list\` output of the resolve step"
assert_red "REQUIRED_CONTEXTS from another step -> refused" --contains "auto-merge-on-label.yml: $LIST_MSG" \
  -- run_guard "$(case_of listother "$LIST_OK" "$CI_OK" "${AUTO_OK/"$LIST_ENV"/steps.other.outputs.list}" "$OWNER_OK")"
LIST_LINE="          REQUIRED_CONTEXTS: \${{ $LIST_ENV }}
        run: bash scripts/devops/wait"
assert_red "a wait step without REQUIRED_CONTEXTS -> refused" --contains "auto-merge-on-label.yml: $LIST_MSG" \
  -- run_guard "$(case_of listmissing "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$LIST_LINE" "        run: bash scripts/devops/wait")" "$OWNER_OK")"
WAIT_RUN="run: bash scripts/devops/wait"
assert_red "REQUIRED_CONTEXTS set again in the wait command -> refused" --contains "owner-verdict-merge.yml: $LIST_MSG" \
  -- run_guard "$(case_of listagain "$LIST_OK" "$CI_OK" "$AUTO_OK" "$(swap "$OWNER_OK" "$WAIT_RUN" "run: REQUIRED_CONTEXTS=x bash scripts/devops/wait")")"

# F3: comments are not code (#1862).
MERGE_SH="gh-merge-pr-with-retry.sh"
assert_green "--admin only in comments is fine" --contains "OK: 2" \
  -- run_guard "$(case_of admincomment "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$MERGE_SH" "$MERGE_SH # no --admin
        # don't add --admin here")" "$OWNER_OK")"
assert_red "--admin after a # inside quotes is code" --contains "contains \`--admin\`" \
  -- run_guard "$(case_of adminquoted "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$MERGE_SH" "$MERGE_SH 'a # b' --admin")" "$OWNER_OK")"
assert_green "a comment after a job name is not part of the name" --contains "OK: 2" \
  -- run_guard "$(case_of namecomment "$LIST_OK" "$(swap "$CI_OK" "$JOB_LINE" "$JOB_LINE # it's required")" "$AUTO_OK" "$OWNER_OK")"
assert_red "a # inside a quoted job name is part of the name" --contains "'Lint' is not the name of a job" \
  -- run_guard "$(case_of namehash "$LIST_OK" "$(swap "$CI_OK" '    name: Lint' "    name: 'Lint # 2'")" "$AUTO_OK" "$OWNER_OK")"

# Each name is the name of exactly one pull-request job (F2).
assert_red "two jobs of one workflow carry a required name -> refused" \
  --contains "'Lint' is the name of 2 pull-request jobs (ci.yml, ci.yml)" \
  -- run_guard "$(case_of dupjob "$LIST_OK" "$CI_OK  lint2:
    name: Lint
    runs-on: x
" "$AUTO_OK" "$OWNER_OK")"
make_case dupwf "$LIST_OK" "$CI_OK" "$AUTO_OK" "$OWNER_OK"
printf 'name: Other\non: pull_request_target\njobs:\n  e2e:\n    name: E2E Tests\n    runs-on: x\n' \
  >"$WS/dupwf/.github/workflows/other.yml"
assert_red "a second pull-request workflow with a job of a required name -> refused" \
  --contains "'E2E Tests' is the name of 2 pull-request jobs (ci.yml, other.yml)" -- run_guard dupwf
make_case dupnonpr "$LIST_OK" "$CI_OK" "$AUTO_OK" "$OWNER_OK"
printf 'name: Other\non: push\njobs:\n  e2e:\n    name: E2E Tests\n    runs-on: x\n' \
  >"$WS/dupnonpr/.github/workflows/other.yml"
assert_green "the same job name in a push-only workflow does not count" --contains "OK: 2" -- run_guard dupnonpr

# Every merge attempt re-checks the required checks, and a stop leaves its reason for the comment.
PRE_MSG="the squash step must run scripts/devops/wait-required-checks.sh before each attempt"
WAIT_FIRST="PRE_ATTEMPT: scripts/devops/wait-required-checks.sh"
assert_red "auto-merge's squash without the re-check -> refused" --contains "auto-merge-on-label.yml: $PRE_MSG" \
  -- run_guard "$(case_of nopre "$LIST_OK" "$CI_OK" "${AUTO_OK/"$WAIT_FIRST"/X: x}" "$OWNER_OK")"
assert_red "owner-verdict re-checks only the verdict -> refused" --contains "owner-verdict-merge.yml: $PRE_MSG" \
  -- run_guard "$(case_of preverdict "$LIST_OK" "$CI_OK" "$AUTO_OK" "$(swap "$OWNER_OK" "$WAIT_FIRST " "PRE_ATTEMPT: ")")"
assert_red "a re-check named only in a comment does not count" --contains "auto-merge-on-label.yml: $PRE_MSG" \
  -- run_guard "$(case_of precomment "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$WAIT_FIRST" "X: x # $WAIT_FIRST")" "$OWNER_OK")"
assert_red "owner-verdict without the verdict re-read -> refused" \
  --contains "owner-verdict-merge.yml: the squash step must also run scripts/devops/owner-verdict-recheck.sh" \
  -- run_guard "$(case_of noverdict "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/ scripts\/devops\/owner-verdict-recheck.sh/}")"
LAST_MSG="auto-merge-on-label.yml: the squash step must run scripts/devops/merge-approval-recheck.sh as the last check"
assert_red "auto-merge without the re-read of the label -> refused" --contains "$LAST_MSG" \
  -- run_guard "$(case_of nolabel "$LIST_OK" "$CI_OK" "${AUTO_OK/ scripts\/devops\/merge-approval-recheck.sh/}" "$OWNER_OK")"
assert_red "auto-merge re-reads the label before the wait -> refused" --contains "$LAST_MSG" \
  -- run_guard "$(case_of labelfirst "$LIST_OK" "$CI_OK" \
    "$(swap "$AUTO_OK" "$WAIT_FIRST scripts/devops/merge-approval-recheck.sh" "PRE_ATTEMPT: scripts/devops/merge-approval-recheck.sh scripts/devops/wait-required-checks.sh")" "$OWNER_OK")"
SQUASH_LIST="          REQUIRED_CONTEXTS: \${{ $LIST_ENV }}
        run: bash scripts/devops/gh-merge"
assert_red "the re-check with another list -> refused" \
  --contains "auto-merge-on-label.yml: the squash step must set REQUIRED_CONTEXTS once" \
  -- run_guard "$(case_of prelist "$LIST_OK" "$CI_OK" "$(swap "$AUTO_OK" "$SQUASH_LIST" "          REQUIRED_CONTEXTS: x
        run: bash scripts/devops/gh-merge")" "$OWNER_OK")"
assert_red "a squash step without REPORT_FILE -> refused" \
  --contains "owner-verdict-merge.yml: the squash step must set REPORT_FILE" \
  -- run_guard "$(case_of noreport "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/REPORT_FILE:/X:}")"

# The PR comment names the real reason of a stopped merge: the real `run` of the comment step.
WF_DIR="$REPO_ROOT/.github/workflows"
# macOS has no timeout; no fake gh here hangs.
command -v timeout >/dev/null || guard_test_shim "$WS/no-timeout" timeout '#!/usr/bin/env bash
shift 3
exec "$@"'
PATH="$PATH:$WS/no-timeout/bin"
guard_test_shim "$WS" gh '#!/usr/bin/env bash
if [ "$1 $2" = "pr comment" ]; then [ -z "${COMMENT_FAILS:-}" ] || exit 1; while [ $# -gt 1 ]; do shift; done; printf "%s\n" "$1" >"$COMMENT"; exit; fi
if [ "$1" = api ]; then while [ $# -gt 1 ] && [ "$1" != --jq ]; do shift; done; jq -r "$2" "${COMMENTS:-/dev/null}"; fi'
comment_of() { # <workflow> <start of the step name> [env…]: runs the step and prints its PR comment
  awk -v name="      - name: $2" '
    index($0, name) == 1 { step = 1; next }
    step && /^      - / { exit }
    run && $0 != "" && !/^          / { exit }
    run { print substr($0, 11) }
    step && $0 == "        run: |" { run = 1 }' "$WF_DIR/$1" >"$WS/step.sh"
  [ -s "$WS/step.sh" ] || { echo "no such step: $2"; return 1; }
  rm -f "$WS/pr-comment.txt"
  env PATH="$WS/bin:$PATH" COMMENT="$WS/pr-comment.txt" PR_NUMBER=1 REPO=a/b HEAD_SHA=abc RUN_URL=u "${@:3}" \
    bash "$WS/step.sh" >"$WS/step.log" 2>&1 || { cat "$WS/step.log"; return 1; }
  cat "$WS/pr-comment.txt" 2>/dev/null || echo "no comment posted"
}
printf 'pass Lint\n' >"$WS/passed.txt"
# The reports of a stopped merge come from the real scripts, so a case never holds a line that the
# waiter does not print.
cat >"$WS/gh-lint" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *check-runs*) echo "{\"name\":\"Lint\",\"status\":\"$LINT_STATUS\",\"conclusion\":$LINT_CONCLUSION,\"started_at\":\"2026-01-01T00:00:01Z\",\"app_id\":15368,\"suite\":1}" ;;
  *actions/runs*) echo "{\"id\":1,\"event\":\"pull_request\",\"status\":\"$LINT_STATUS\",\"workflow\":1,\"suite\":1,\"started\":\"2026-01-01T00:00:00Z\"}" ;;
esac
STUB
chmod +x "$WS/gh-lint"
merge_report() { # <status> <conclusion as JSON> <report file>
  env LINT_STATUS="$1" LINT_CONCLUSION="$2" REPORT_FILE="$3" GH_BIN="$WS/gh-lint" REPO=a/b PR_NUMBER=1 \
    HEAD_SHA=1111111111111111111111111111111111111111 REQUIRED_CONTEXTS=Lint TIMEOUT_SECONDS=0 INTERVAL_SECONDS=0 \
    PRE_ATTEMPT="$GUARD_DIR/wait-required-checks.sh" bash "$GUARD_DIR/gh-merge-pr-with-retry.sh" >/dev/null 2>&1
  cat "$3"
}
assert_green "the report of a merge that waits for a check" --contains "pending Lint (in_progress)" \
  -- merge_report in_progress null "$WS/refused.txt"
assert_green "the report of a merge that a failed check stopped" --contains "fail:failure Lint" \
  -- merge_report completed '"failure"' "$WS/failed.txt"
AUTO_STEP="Explain why auto-merge did not complete"
OWNER_STEP="Say what is pending or failed"
assert_green "auto-merge: a refused re-check is named in the PR comment" \
  --contains "refused attempt 1/4" --contains "pending Lint (in_progress)" --not-contains "after the checks passed" \
  -- comment_of auto-merge-on-label.yml "$AUTO_STEP" SQUASH_OUTCOME=failure WAIT_CHECKS_OUTCOME=success \
  REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/refused.txt"
assert_green "auto-merge: a merge step without a reason points at its log" --contains "left no reason" \
  -- comment_of auto-merge-on-label.yml "$AUTO_STEP" SQUASH_OUTCOME=failure WAIT_CHECKS_OUTCOME=success \
  REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/none.txt"
assert_green "auto-merge: a failed first wait still prints its own report" --contains "pass Lint" \
  -- comment_of auto-merge-on-label.yml "$AUTO_STEP" SQUASH_OUTCOME=skipped WAIT_CHECKS_OUTCOME=failure \
  REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/none.txt"
assert_green "auto-merge: an unreadable file list is named" --contains "could not read the file list" \
  -- comment_of auto-merge-on-label.yml "$AUTO_STEP" PIPELINE_FILES_OUTCOME=failure SQUASH_OUTCOME=skipped \
  WAIT_CHECKS_OUTCOME=skipped REPORT_FILE="$WS/none.txt" MERGE_REPORT_FILE="$WS/none.txt"
assert_green "owner-verdict: a refused re-check is named in the PR comment" \
  --contains "refused attempt 1/4" --contains "pending Lint (in_progress)" --not-contains "pass Lint" \
  -- comment_of owner-verdict-merge.yml "$OWNER_STEP" SQUASH_OUTCOME=failure REQUIRED_CONTEXTS_OUTCOME=success \
  VERDICT_STATE=completed/success REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/refused.txt"

# One comment per head and kind. A stop that only waits for a check is `pending`, so it does not use
# up the comment of a real stop; only the bot's own comment counts as "already said".
printf 'gh pr merge failed: failed to merge\n' >"$WS/error.txt"
owner_comment() { # <merge report> [<login> <kind of its comment>]…
  local report="$1" json='[]' login kind
  shift
  while [ $# -gt 0 ]; do
    login=$1 kind=$2
    shift 2
    json=$(jq -c --arg l "$login" --arg b "<!-- owner-verdict-merge:abc:$kind -->"$'\n\ntext' \
      '. + [{id: (length + 1), user: {login: $l}, body: $b}]' <<<"$json")
  done
  printf '%s\n' "$json" >"$WS/comments.json"
  comment_of owner-verdict-merge.yml "$OWNER_STEP" SQUASH_OUTCOME="${SQUASH:-failure}" REQUIRED_CONTEXTS_OUTCOME=success \
    VERDICT_STATE=completed/success REPORT_FILE="${WAITED:-$WS/passed.txt}" MERGE_REPORT_FILE="$report" COMMENTS="$WS/comments.json"
}
first_wait_comment() { WAITED="$1" SQUASH=skipped owner_comment "$WS/none.txt" "${@:2}"; }
BOT='github-actions[bot]'
assert_green "owner-verdict: a stop that only waits is of the kind pending" --contains ":pending -->" \
  --contains "merges automatically when the pending workflow" -- owner_comment "$WS/refused.txt"
assert_green "owner-verdict: a real failure after a pending stop is still posted" --contains ":check-failed -->" \
  --contains "fail:failure Lint" -- owner_comment "$WS/failed.txt" "$BOT" pending
assert_green "owner-verdict: a check that failed after a merge error is still posted" --contains ":check-failed -->" \
  -- owner_comment "$WS/failed.txt" "$BOT" merge-stopped
assert_green "owner-verdict: a check that fails in the first wait after a pending comment is still posted" \
  --contains ":check-failed -->" -- first_wait_comment "$WS/failed.txt" "$BOT" pending
assert_green "owner-verdict: a merge error is of the kind merge-stopped" --contains ":merge-stopped -->" \
  -- owner_comment "$WS/error.txt" "$BOT" pending
assert_green "owner-verdict: the bot's comment of the same kind -> no second one" --contains "no comment posted" \
  -- owner_comment "$WS/error.txt" "$BOT" merge-stopped
assert_green "owner-verdict: the marker in another user's comment does not count" --contains ":merge-stopped -->" \
  -- owner_comment "$WS/error.txt" somebody merge-stopped
jq -nc --arg l "$BOT" '[{id: 1, user: {login: $l}, body: "quoted: <!-- owner-verdict-merge:abc:merge-stopped -->"}]' >"$WS/quoted.json"
assert_green "owner-verdict: a marker that does not start the comment does not count" --contains ":merge-stopped -->" \
  -- comment_of owner-verdict-merge.yml "$OWNER_STEP" SQUASH_OUTCOME=failure REQUIRED_CONTEXTS_OUTCOME=success \
  VERDICT_STATE=completed/success REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/error.txt" COMMENTS="$WS/quoted.json"

# No promise of an automatic merge when nothing is known to be pending: the report of the real waiter
# after a failed API read.
env REPORT_FILE="$WS/unread.txt" GH_BIN=false REPO=a/b HEAD_SHA=1111111111111111111111111111111111111111 \
  REQUIRED_CONTEXTS=Lint TIMEOUT_SECONDS=0 INTERVAL_SECONDS=0 bash "$GUARD_DIR/wait-required-checks.sh" >/dev/null 2>&1
printf '[]\n' >"$WS/comments.json"
assert_green "owner-verdict: a first wait that ends on a failed read promises no merge" \
  --contains "read failed" --contains ":nothing-pending -->" --contains "no automatic merge is promised" \
  --not-contains "merges automatically" -- first_wait_comment "$WS/unread.txt"
verdict_comment() { # <state of the Owner Verdict check>: the wait for the other checks never ran
  comment_of owner-verdict-merge.yml "$OWNER_STEP" SQUASH_OUTCOME=skipped REQUIRED_CONTEXTS_OUTCOME=skipped \
    VERDICT_STATE="$1" REPORT_FILE="$WS/none.txt" MERGE_REPORT_FILE="$WS/none.txt"
}
assert_green "owner-verdict: an Owner Verdict check that could not be read promises no merge" \
  --contains "no automatic merge is promised" --not-contains "merges automatically" -- verdict_comment error
assert_green "owner-verdict: an Owner Verdict check still running is pending" --contains ":pending -->" \
  --contains "merges automatically" -- verdict_comment in_progress/null

# A cancelled merge step that did merge gets no "not merged" comment. The `landed` step says so, and
# only when it stands before the comment step.
owner_comment_if() {
  awk '/name: See whether a cancelled merge landed/ { landed = 1 }
    /name: Say what is pending or failed/ { say = 1; if (!landed) exit 1 }
    say && /^        if: / { print; exit }' "$WF_DIR/owner-verdict-merge.yml"
}
assert_green "owner-verdict: a merge that landed is not commented as unmerged" \
  --contains "steps.squash.outcome != 'success' && steps.landed.outputs.merged != 'true'" -- owner_comment_if
# A run that was cancelled says so, and does not promise a retry of itself.
assert_green "owner-verdict: a cancelled run is of the kind cancelled" --contains ":cancelled -->" \
  --contains "this run was cancelled before it saw a merge" --contains "gh workflow run deploy.yml --ref main" \
  --not-contains "No check is known to be pending" \
  -- comment_of owner-verdict-merge.yml "$OWNER_STEP" SQUASH_OUTCOME=cancelled LANDED_OUTCOME=success \
  JOB_STATUS=cancelled REQUIRED_CONTEXTS_OUTCOME=success VERDICT_STATE=completed/success \
  REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/none.txt"
assert_green "owner-verdict: ...also when the merge step never started" --contains ":cancelled -->" \
  -- comment_of owner-verdict-merge.yml "$OWNER_STEP" SQUASH_OUTCOME=skipped JOB_STATUS=cancelled \
  REQUIRED_CONTEXTS_OUTCOME=success VERDICT_STATE=completed/success REPORT_FILE="$WS/passed.txt" \
  MERGE_REPORT_FILE="$WS/none.txt"
printf '#!/usr/bin/env bash\n[ "$1 $2" = "pr merge" ] && { sleep 30; exit 1; }\necho false\n' >"$WS/gh-open"
chmod +x "$WS/gh-open"
env MAX_ATTEMPTS=1 CALL_TIMEOUT_SECONDS=1 REPORT_FILE="$WS/open.txt" GH_BIN="$WS/gh-open" REPO=a/b PR_NUMBER=1 \
  bash "$GUARD_DIR/gh-merge-pr-with-retry.sh" >/dev/null 2>&1
assert_green "owner-verdict: a hung call on a PR that reads as not merged is a stopped merge" \
  --contains ":merge-stopped -->" --contains "but the PR is not merged" --contains "may still finish" \
  -- comment_of owner-verdict-merge.yml "$OWNER_STEP" SQUASH_OUTCOME=failure REQUIRED_CONTEXTS_OUTCOME=success \
  VERDICT_STATE=completed/success REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/open.txt"
# When nobody could tell whether it merged, the comment says that and what to run if it did.
printf '#!/usr/bin/env bash\n[ "$1 $2" = "pr merge" ] && sleep 30\nexit 1\n' >"$WS/gh-hung"
chmod +x "$WS/gh-hung"
env MAX_ATTEMPTS=1 CALL_TIMEOUT_SECONDS=1 REPORT_FILE="$WS/unknown.txt" GH_BIN="$WS/gh-hung" REPO=a/b PR_NUMBER=1 \
  bash "$GUARD_DIR/gh-merge-pr-with-retry.sh" >/dev/null 2>&1
unknown_comment() { # <merge report> [env…]
  comment_of owner-verdict-merge.yml "$OWNER_STEP" REQUIRED_CONTEXTS_OUTCOME=success VERDICT_STATE=completed/success \
    REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$1" "${@:2}"
}
for unknown in "a cancelled merge that cannot be read|$WS/none.txt|cancelled|failure" \
  "an unanswered last merge call|$WS/unknown.txt|failure|skipped"; do
  IFS='|' read -r what file squash landed_outcome <<<"$unknown"
  assert_green "owner-verdict: $what is not commented as unmerged" --contains ":outcome-unknown -->" \
    --contains "whether the PR is merged is not known" --contains "gh workflow run deploy.yml --ref main" \
    --not-contains "the PR is not merged" \
    -- unknown_comment "$file" SQUASH_OUTCOME="$squash" LANDED_OUTCOME="$landed_outcome"
done

# A merge that was called off is said on the PR, in words that do not read as a failure.
printf 'the merge was called off: the label merge-approved was removed from PR #1.\n' >"$WS/off.txt"
assert_green "auto-merge: a called-off merge is said on the PR" --contains "stopped before merging" \
  --contains "the label merge-approved was removed" --contains "Nothing failed" --not-contains "did NOT complete" \
  -- comment_of auto-merge-on-label.yml "Say that the merge was called off" MERGE_REPORT_FILE="$WS/off.txt"
# A stop that could not be said on the PR ends the run red, and the failure step tries to say it again.
CALLED_OFF_STEP="Say that the merge was called off"
assert_red "auto-merge: a called-off merge whose comment fails ends red" \
  --contains "called off and the comment on the PR failed" --contains "the label merge-approved was removed" \
  -- comment_of auto-merge-on-label.yml "$CALLED_OFF_STEP" MERGE_REPORT_FILE="$WS/off.txt" COMMENT_FAILS=1
printf 'the merge was called off: PR #1 is already merged.\n' >"$WS/landed.txt"
assert_green "auto-merge: a failed comment on a merged PR is only a warning" --contains "no comment posted" \
  -- comment_of auto-merge-on-label.yml "$CALLED_OFF_STEP" MERGE_REPORT_FILE="$WS/landed.txt" COMMENT_FAILS=1
assert_green "auto-merge: ...and the failure step then says why nothing was merged" \
  --contains "stopped before merging" --contains "the label merge-approved was removed" \
  --not-contains "did NOT complete" --not-contains "cause could not be told" \
  -- comment_of auto-merge-on-label.yml "$AUTO_STEP" SQUASH_OUTCOME=success WAIT_CHECKS_OUTCOME=success \
  REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/off.txt"
assert_green "  ...with the called-off tail, not the failure one" --contains 'set `merge-approved` on the open PR' \
  --not-contains "not a routine red check" --not-contains "to run this again remove it" -- cat "$WS/pr-comment.txt"
assert_green "  ...and a notice, not a failure annotation" --contains "::notice::" --not-contains "::error::" \
  -- cat "$WS/step.log"
assert_green "auto-merge: a real failure keeps its tail" --contains "not a routine red check" \
  --contains "to run this again remove it" \
  -- comment_of auto-merge-on-label.yml "$AUTO_STEP" SQUASH_OUTCOME=failure WAIT_CHECKS_OUTCOME=success \
  REPORT_FILE="$WS/passed.txt" MERGE_REPORT_FILE="$WS/off.txt"
assert_green "  ...and its error annotation" --contains "::error::Auto-merge did not complete" -- cat "$WS/step.log"
# The merge step ends green without a merge then, so what follows a merge reads the `merged` output.
squash_followers() { # prints every step condition that follows a successful squash
  grep -nE "^        if: .*steps\.squash\.outcome == 'success'" "$WF_DIR/auto-merge-on-label.yml" "$WF_DIR/owner-verdict-merge.yml" |
    sed 's/.*if: //' | sort | uniq -c
}
assert_green "what follows a merge requires merged == 'true'" \
  --contains "4 always() && ((steps.squash.outcome == 'success' && steps.squash.outputs.merged == 'true') || steps.landed.outputs.merged == 'true')" \
  --contains "1 steps.squash.outcome == 'success' && steps.squash.outputs.merged != 'true'" \
  --not-contains " always() && steps.squash.outcome == 'success'" -- squash_followers
# A merge step that was cancelled may have merged: the runs after a merge start from what the PR says.
mkdir -p "$WS/after-bin"
cat >"$WS/after-bin/gh" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  # PR_STATE holds one word per read, the last one repeats; `fail` and an empty word are failed reads.
  *"--json state"*) n=$(($(cat "$READS") + 1)); echo "$n" >"$READS"
    state=$(awk -v n="$n" '{ print $(n < NF ? n : NF) }' <<<"$PR_STATE")
    [ -n "$state" ] && [ "$state" != fail ] || exit 1; echo "$state" ;;
  *"--json mergeCommit"*) echo 1111111111111111111111111111111111111111 ;;
  "api "*) echo "${PR_FILE:-apps/api/src/x.ts}" ;;
  "workflow run "*) echo "started $3" >>"$CALLS"; [ -z "${FAIL_RUN:-}" ] || exit 1 ;;
  "run list"*) echo "looked for the run" >>"$CALLS"; echo 1 ;;
esac
STUB
chmod +x "$WS/after-bin/gh"
after_merge() { # <outcome of the merge step> [env…]: prints the log of the dispatch step and its calls
  : >"$WS/calls"
  comment_of auto-merge-on-label.yml "Dispatch post-merge runs" PATH="$WS/after-bin:$PATH" CALLS="$WS/calls" \
    SQUASH_OUTCOME="$1" RUN_POLL_SLEEP=0 DISPATCH_RETRY_SLEEPS=0 DOCS_ONLY_RE='\.md$' "${@:2}" >/dev/null
  local rc=$?
  cat "$WS/step.log" "$WS/calls"
  return "$rc"
}
assert_green "auto-merge: an ordinary merge starts the deploy" --contains "started deploy.yml" \
  --contains "started ci.yml" --contains "looked for the run" -- after_merge success
assert_green "auto-merge: after a cancel both start, and the CI run is not looked up" \
  --contains "started deploy.yml" --contains "started ci.yml" --not-contains "looked for the run" \
  -- after_merge cancelled
calls_in_order() { after_merge success PR_FILE=.github/labels.yml >/dev/null && tr '\n' ' ' <"$WS/calls"; }
assert_green "auto-merge: every dispatch goes out before the CI run is looked up" \
  --contains "started deploy.yml started ci.yml started labels-sync.yml looked for the run" -- calls_in_order
assert_red "auto-merge: after a cancel a failed dispatch is named with its command" \
  --contains "gh workflow run deploy.yml --ref main" -- after_merge cancelled FAIL_RUN=1
assert_green "  ...with one try each" -- test "$(sort "$WS/calls" | uniq -c | awk '{ print $1 }' | sort -u)" = 1
landed() { # <workflow> <answers of the reads>: the step after a cancelled merge step; its log, outputs, reads
  : >"$WS/outputs"
  echo 0 >"$WS/reads"
  comment_of "$1" "See whether a cancelled merge landed" PATH="$WS/after-bin:$PATH" \
    GITHUB_OUTPUT="$WS/outputs" PR_STATE="$2" READS="$WS/reads" LAND_SECONDS=0 >/dev/null
  local rc=$?
  cat "$WS/step.log" "$WS/outputs"
  echo "reads=$(cat "$WS/reads")"
  return "$rc"
}
for wf in auto-merge-on-label owner-verdict-merge; do
  assert_green "$wf: a cancelled merge that landed is dispatched" --contains "merged=true" \
    --contains "reads=1" -- landed "$wf.yml" MERGED
  assert_green "$wf: ...also one that lands after several reads" --contains "merged=true" --contains "reads=4" \
    -- landed "$wf.yml" "OPEN OPEN fail MERGED"
  assert_green "$wf: still open after every read: nothing dispatched, the commands are given" \
    --contains "::warning title=Cancelled during the merge::" --contains "gh workflow run deploy.yml --ref main" \
    --contains "reads=6" --not-contains "merged=true" -- landed "$wf.yml" OPEN
  assert_green "$wf: a closed PR is not waited for" --contains "closed without a merge" --contains "reads=1" \
    --not-contains "merged=true" -- landed "$wf.yml" CLOSED
  assert_red "$wf: a cancelled merge that cannot be read says what to run" --contains "could not be read" \
    --contains "gh workflow run ci.yml --ref main" -- landed "$wf.yml" fail
  assert_green "$wf: only a cancelled merge step is asked about" \
    --contains "if: always() && steps.squash.outcome == 'cancelled'" \
    -- grep -A3 -F 'name: See whether a cancelled merge landed' "$WF_DIR/$wf.yml"
done
# Only a run whose job will merge shares the PR's group, so no other run cancels a merge in progress:
# the group suffix and the job's `if`, evaluated for the same label events.
cat >"$WS/group.py" <<'PY'
import re, sys
text = open(sys.argv[1], encoding="utf-8").read()
group = re.search(r"^  group: auto-merge-\$\{\{ github\.event\.pull_request\.number \}\}\$\{\{ (.*) \}\}$", text, re.M)[1]
job_if = re.search(r"^    if: \|\n((?:      .*\n)+)", text, re.M)[1]


def value(expr, label, labels):
    py = expr.replace("\n", " ").replace("github.event.pull_request.labels.*.name", "labels")
    py = py.replace("github.event.label.name", "label").replace("github.run_id", "'7'")
    py = re.sub(r"!(?!=)", " not ", py.replace("&&", " and ").replace("||", " or "))
    names = {"label": label, "labels": labels, "contains": lambda a, b: b in a, "format": str.format}
    return eval(f"({py})", {"__builtins__": {}}, names)


bad = []
for label in ("merge-approved", "ready", "do-not-merge"):
    for blocker in ([], ["do-not-merge"], ["awaiting-pm-review"]):
        labels = ["merge-approved", label, *blocker]
        merges, shared = bool(value(job_if, label, labels)), value(group, label, labels) == ""
        if merges != shared:
            bad.append(f"label {label} on {labels}: merges={merges}, shares the group={shared}")
if not re.search(r"^  cancel-in-progress: true$", text, re.M):
    bad.append("setting merge-approved again must replace the merge in progress")
print("\n".join(bad) or "OK: groups")
sys.exit(1 if bad else 0)
PY
assert_green "only a run that will merge can cancel a merge in progress" --contains "OK: groups" \
  -- python3 "$WS/group.py" "$WF_DIR/auto-merge-on-label.yml"
sed "s/ || contains(github.event.pull_request.labels.\*.name, 'do-not-merge'))/)/" "$WF_DIR/auto-merge-on-label.yml" >"$WS/shared-group.yml"
assert_red "groups: a skipped run that shares the group is refused" --contains "merges=False, shares the group=True" \
  -- python3 "$WS/group.py" "$WS/shared-group.yml"

# The comment is posted only while the job runs: every step has its own limit, the limits of the wait
# and merge steps cover the worst case of the scripts, and together they fit into the job's limit.
cat >"$WS/budget.py" <<'PY'
import re, sys
devops, problems = sys.argv[1], []


def default(script, name):
    text = open(f"{devops}/{script}", encoding="utf-8").read()
    return int(re.search(rf'^{name}="\$\{{{name}:-(\d+)\}}"$', text, re.M).group(1))


CALL = default("wait-required-checks.sh", "CALL_TIMEOUT_SECONDS") + 5  # run_with_timeout: TERM, KILL 5 s later
MERGE = "gh-merge-pr-with-retry.sh"
VERDICT, LABEL = "owner-verdict-recheck.sh", "merge-approval-recheck.sh"
RECHECK = {  # one read of the PR and the verdict on it; two reads of the PR and a pause
    VERDICT: default(VERDICT, "FETCH_TIMEOUT_SECONDS") + default(VERDICT, "EVALUATE_TIMEOUT_SECONDS") + 10,
    LABEL: 2 * (default(LABEL, "CALL_TIMEOUT_SECONDS") + 5) + default(LABEL, "READ_RETRY_SECONDS"),
}


def dispatches(code):
    """The worst case of the step that starts the runs after a merge: every call at its own limit."""
    code = re.sub(r"(?m)^\s*(FAILED=.*|echo .*|.*\) echo .*)$", "", code)
    code = re.sub(r"\becho \"[^\"]*\"", "", code)
    files = re.search(r"(?m)^\s*FILES_SECONDS=(\d+)$", code)
    code = code.replace('"$FILES_SECONDS"', files.group(1) if files else '"$FILES_SECONDS"')

    for call in re.findall(r"^.*\bgh (?:pr|api|run|workflow)\b.*$", code, re.M):
        if not re.search(r"\b(timeout -k 5 \d+|dispatch \S+) gh ", call):
            problems.append(f"{name}: a call without its own limit: {call.strip()}")

    def cap(pattern):
        m = re.search(r"timeout -k 5 (\d+) " + pattern, code)
        return int(m.group(1)) + 5 if m else 0

    sleeps = [int(n) for n in re.search(r"DISPATCH_RETRY_SLEEPS: '([\d ]+)'", code).group(1).split()]
    pause = int(re.search(r"RUN_POLL_SLEEP: '(\d+)'", code).group(1))
    polls = len(re.search(r"for poll in ([\d ]+);", code).group(1).split())
    if not cap(r'"\$@"'):
        problems.append(f"{name}: dispatch() runs its command without a limit")
    reads = sum(int(n) + 5 for n in re.findall(r"timeout -k 5 (\d+) gh pr view", code))
    # Every pause of RUN_POLL_SLEEP outside the poll loop, which is counted with its polls.
    extra = len(re.findall(r'(?m)^\s*sleep "\$RUN_POLL_SLEEP"', code)) - 1
    return (reads + extra * pause + cap("gh api")
            + len(re.findall(r"\bdispatch \S+ gh workflow run", code)) * ((len(sleeps) + 1) * cap(r'"\$@"') + sum(sleeps))
            + polls * (pause + cap("gh run list")))


def caps(code):
    return sum(int(n) + 5 for n in re.findall(r"timeout -k 5 (\d+) gh ", code))


def unlimited(code):
    """gh commands without a time limit; a command named inside a quoted text is not one."""
    bare = re.sub(r"'[^'\n]*'|\"[^\"\n]*\"", "", code)
    return [c.strip() for c in re.findall(r"^.*\bgh (?:pr|api|run|workflow)\b.*$", bare, re.M)
            if not re.search(r"timeout -k 5 \d+ gh ", c)]


# Digits only: the wait of the verdict workflow, `for _ in $(seq 1 20);`, is another loop.
LANDING = r"for _ in ([\d ]+);"


def landing(code):
    """The reads after a cancelled merge: each try is a pause and a read."""
    tries = len(re.search(LANDING, code).group(1).split())
    return tries * (int(re.search(r"LAND_SECONDS: '(\d+)'", code).group(1)) + caps(code))


def after_cancel(code):
    """The worst case of one step that runs after a cancelled merge step."""
    if re.search(LANDING, code):
        return landing(code)
    if "RUN_POLL_SLEEP: " in code:  # one try per dispatch, a shorter file read, no CI polls
        m = re.search(r'if \[ "\$SQUASH_OUTCOME" = cancelled \]; then\n\s+DISPATCH_RETRY_SLEEPS=\'\' FILES_SECONDS=(\d+)\n', code)
        if not m:
            problems.append(f"{name}: after a cancel the dispatch step still retries")
            return dispatches(code)
        each = int(re.search(r'timeout -k 5 (\d+) "\$@"', code).group(1)) + 5
        return int(m.group(1)) + 5 + len(re.findall(r"\bdispatch \S+ gh workflow run", code)) * each
    for call in unlimited(code):
        problems.append(f"{name}: a call without its own limit: {call}")
    return caps(code)


def wait(step):
    """The last poll (two calls) starts at most one interval after the time limit."""
    return env(step, "TIMEOUT_SECONDS") + env(step, "INTERVAL_SECONDS") + 2 * CALL


def env(step, key):
    m = re.search(rf"^          {key}: '(\d+)'$", step, re.M)
    return int(m.group(1)) if m else default("wait-required-checks.sh", key)


for path in sys.argv[2:]:
    name, text = path.rsplit("/", 1)[-1], open(path, encoding="utf-8").read()
    steps = re.split(r"^      - ", text, flags=re.M)[1:]
    total = 0
    cancel = []  # (the step's `if`, its worst case) of every step that runs after a cancel
    comments = re.sub(r"\s+", " ", " ".join(re.findall(r"(?m)^\s*# ?(.*)$", text)))
    for step in steps:
        title = step.splitlines()[0]
        m = re.search(r"^        timeout-minutes: (\d+)", step, re.M)
        if not m:
            problems.append(f"{name}: the step `{title}` has no timeout-minutes")
            continue
        limit, need = int(m.group(1)) * 60, 0
        total += limit
        code = re.sub(r"(?m)^\s*#.*$", "", step)
        fetch = default(VERDICT, "FETCH_TIMEOUT_SECONDS")
        if "bash scripts/devops/owner-verdict-fetch.sh" in code and fetch != limit:
            problems.append(f"{name}: the first read of the PR gets {limit} s, the read before a merge {fetch} s")
        if f"bash scripts/devops/{MERGE}" in code:
            tries = default(MERGE, "MAX_ATTEMPTS")
            one = wait(step) + sum(s for script, s in RECHECK.items() if script in code) + default(MERGE, "CALL_TIMEOUT_SECONDS") + 5
            need = tries * one + default(MERGE, "POLICY_RETRY_SLEEP_SECONDS") + (tries - 2) * default(MERGE, "RETRY_SLEEP_SECONDS")
            need += default(MERGE, "OUTCOME_TIMEOUT_SECONDS") + 5  # the read after a last hung call
        elif "run: bash scripts/devops/wait-required-checks.sh" in code:
            need = wait(step)
        elif "RUN_POLL_SLEEP: " in code:
            need = dispatches(code)
        elif re.search(LANDING, code):
            need = landing(code)
        condition = re.search(r"^        if: (.*)$", code, re.M)
        if condition and "always()" in condition[1]:
            cancel.append((condition[1], after_cancel(code)))
        if need:
            print(f"{name}: `{title}` needs {need} s of {limit} s")
        if need and f"= {need} s" not in comments:
            problems.append(f"{name}: no comment names the worst case of `{title}`: = {need} s")
        if need > limit:
            problems.append(f"{name}: the step `{title}` can take {need} s, its limit is {limit} s")
    # A dispatch step runs only for a landed merge, the comment step only for another end.
    worst = max(sum(s for c, s in cancel if "outputs.merged != 'true'" not in c),
                sum(s for c, s in cancel if "steps.landed.outputs.merged == 'true'" not in c))
    print(f"{name}: after a cancelled merge step {worst} s")
    # GitHub ends a cancelled job after 300 s; the cancelled step itself takes a part of them.
    if worst > 270:
        problems.append(f"{name}: after a cancel the steps need {worst} s, GitHub leaves 300 s")
    if f"= {worst} s" not in comments:
        problems.append(f"{name}: no comment names the worst case after a cancel: = {worst} s")
    job = int(re.search(r"^    timeout-minutes: (\d+)", text, re.M).group(1)) * 60
    print(f"{name}: {len(steps)} steps, {total} s of {job} s")
    if f"All limits together: {total // 60} min" not in comments:
        problems.append(f"{name}: no comment names the sum of the limits: {total // 60} min")
    if total + 60 > job:
        problems.append(f"{name}: the step limits add up to {total} s, the job limit is {job} s")
print("\n".join(problems) or "OK: budgets")
sys.exit(1 if problems else 0)
PY
budget() { python3 "$WS/budget.py" "$GUARD_DIR" "$@"; }
assert_green "the limits of both merge jobs hold in the worst case" --contains "OK: budgets" \
  -- budget "$WF_DIR/auto-merge-on-label.yml" "$WF_DIR/owner-verdict-merge.yml"
sed "s/TIMEOUT_SECONDS: '1800'/TIMEOUT_SECONDS: '2400'/" "$WF_DIR/auto-merge-on-label.yml" >"$WS/long-wait.yml"
assert_red "budget: a longer wait than its step allows" --contains "can take 2545 s" -- budget "$WS/long-wait.yml"
sed 's/timeout -k 5 20 gh run list/gh run list/' "$WF_DIR/auto-merge-on-label.yml" >"$WS/no-call-limit.yml"
assert_red "budget: a call after the merge without its own limit" --contains "a call without its own limit" \
  -- budget "$WS/no-call-limit.yml"
sed 's/= 2645 s/= 1 s/' "$WF_DIR/auto-merge-on-label.yml" >"$WS/wrong-sum.yml"
assert_red "budget: a comment with another sum" --contains "no comment names the worst case" -- budget "$WS/wrong-sum.yml"
sed 's/^    timeout-minutes: .*/    timeout-minutes: 60/' "$WF_DIR/auto-merge-on-label.yml" >"$WS/short-job.yml"
assert_red "budget: a job limit below the sum" --contains "the job limit is 3600 s" -- budget "$WS/short-job.yml"
awk '!cut && /^        timeout-minutes: / { cut = 1; next } 1' "$WF_DIR/owner-verdict-merge.yml" >"$WS/no-limit.yml"
assert_red "budget: a step without a limit" --contains "has no timeout-minutes" -- budget "$WS/no-limit.yml"
sed 's/for _ in 1 2 3 4 5 6;/for _ in 1 2 3 4 5 6 7 8;/' "$WF_DIR/auto-merge-on-label.yml" >"$WS/long-landing.yml"
assert_red "budget: more reads after a cancel than GitHub leaves time for" --contains "after a cancel the steps need 300 s" \
  -- budget "$WS/long-landing.yml"
sed "s/DISPATCH_RETRY_SLEEPS='' //" "$WF_DIR/auto-merge-on-label.yml" >"$WS/cancel-retries.yml"
assert_red "budget: retries after a cancel" --contains "after a cancel the dispatch step still retries" \
  -- budget "$WS/cancel-retries.yml"
sed 's/timeout -k 5 20 gh workflow run ci.yml/gh workflow run ci.yml/' "$WF_DIR/owner-verdict-merge.yml" >"$WS/bare-run.yml"
assert_red "budget: a call after a cancel without its own limit" --contains "a call without its own limit" \
  -- budget "$WS/bare-run.yml"
awk '/^        timeout-minutes: /{ last = NR } { line[NR] = $0 } /bash scripts\/devops\/owner-verdict-fetch.sh/{ at = last }
  END { sub(/[0-9]+/, "4", line[at]); for (i = 1; i <= NR; i++) print line[i] }' \
  "$WF_DIR/owner-verdict-merge.yml" >"$WS/other-fetch.yml"
assert_red "budget: the two reads of the PR get different time limits" \
  --contains "the first read of the PR gets 240 s, the read before a merge 180 s" -- budget "$WS/other-fetch.yml"

# The real repository.
assert_green "the real repository passes" --contains "OK: 5 required checks" \
  -- python3 "$REPO_ROOT/scripts/devops/$GUARD"

guard_test_summary "test-check-required-checks-file.sh"
