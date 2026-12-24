#!/usr/bin/env bash
# test-check-required-checks-file.sh — proves scripts/devops/check-required-checks-file.py goes RED
# when .github/required-checks.json is malformed, names a check no pull-request workflow produces,
# or when a merge workflow stops using the shared scripts, drops the head pin, uses --admin or keeps
# its own list; GREEN on a correct fixture and on the real repository (task-audit-hardening §M2).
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
      - run: bash scripts/devops/resolve-required-checks.sh
      - run: bash scripts/devops/wait-required-checks.sh
      - env:
          MATCH_HEAD: abc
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
      - run: bash scripts/devops/resolve-required-checks.sh
      - run: bash scripts/devops/wait-required-checks.sh
      - run: MATCH_HEAD=\"\$HEAD_SHA\" bash scripts/devops/gh-merge-pr-with-retry.sh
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
assert_red "auto-merge without checks: read" --contains "auto-merge-on-label.yml: no \`checks: read\` permission" \
  -- run_guard "$(case_of nochecks "$LIST_OK" "$CI_OK" "${AUTO_OK/      checks: read
/}" "$OWNER_OK")"
assert_red "owner-verdict without actions: read" --contains "owner-verdict-merge.yml: no \`actions: read\` permission" \
  -- run_guard "$(case_of noactions "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/  actions: read # a trailing comment is fine
/}")"
assert_red "a scope only in a comment does not count" --contains "no \`checks: read\` permission" \
  -- run_guard "$(case_of scopecomment "$LIST_OK" "$CI_OK" "${AUTO_OK/      checks: read/      # checks: read}" "$OWNER_OK")"
assert_red "checks: none does not count" --contains "no \`checks: read\` permission" \
  -- run_guard "$(case_of scopenone "$LIST_OK" "$CI_OK" "$AUTO_OK" "${OWNER_OK/  checks: read/  checks: none}")"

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

# The real repository.
assert_green "the real repository passes" --contains "OK: 5 required checks" \
  -- python3 "$REPO_ROOT/scripts/devops/$GUARD"

guard_test_summary "test-check-required-checks-file.sh"
