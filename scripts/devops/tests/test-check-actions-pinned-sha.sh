#!/usr/bin/env bash
# test-check-actions-pinned-sha.sh — proves scripts/devops/check-actions-pinned-sha.py
# goes RED on a mutable action ref (tag, branch, SHA without its tag comment, an empty
# pin-exempt reason), GREEN on a SHA + tag comment, a local path and a reasoned
# exemption, exits 2 on a scan that found nothing, and passes on the real repository.
# It also goes RED on a job that runs actions/checkout under a `permissions:` block (job
# or workflow level) that lists no `contents:` (task-audit-hardening §F follow-up), and on a
# workflow that runs actions/checkout without the two limits for a hanging git fetch.
#
# Why by running: a tag ref works exactly like a SHA ref until the day the tag moves.
# The guard is the only signal, so it must be seen going red on the broken input.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="check-actions-pinned-sha.py"
READER="workflow_yaml.py"
SHA="3d3c42e5aac5ba805825da76410c181273ba90b1"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = case name, $2 = workflow content ("" = no workflow file at all)
make_case() {
  local name="$1" workflow="$2"
  local root="$WS/$name"
  guard_test_fake_repo "$root" "$GUARD" "$READER"
  if [ -n "$workflow" ]; then printf '%s' "$workflow" >"$root/.github/workflows/ci.yml"; fi
  if [[ "$workflow" == *"uses: ./.github/actions/setup"* ]]; then
    mkdir -p "$root/.github/actions/setup"
    printf '%s' "$SETUP_ACTION" >"$root/.github/actions/setup/action.yaml"
  fi
  printf '%s' "$root"
}

SETUP_ACTION='name: setup
runs: { using: composite, steps: [{ run: ls, shell: bash }] }
'
run_guard() { python3 "$1/scripts/devops/$GUARD"; }

# Exit 2 is its own outcome: print the status so the case can assert the exact code
# (assert_red alone would also accept 1), and keep the guard's non-zero exit.
run_guard_status() {
  local rc
  run_guard "$1"
  rc=$?
  echo "EXIT=$rc"
  return "$rc"
}

STALL='env: { GIT_HTTP_LOW_SPEED_LIMIT: 1000000, GIT_HTTP_LOW_SPEED_TIME: 60 }
'
HEAD="name: CI
on: [push]
${STALL}jobs:
  build:
    runs-on: ubuntu-latest
    steps:
"

echo "== test-check-actions-pinned-sha.sh =="
echo

# ── positive ───────────────────────────────────────────────────────────────────
assert_green "SHA + '# vX.Y.Z' comment passes" \
  --contains "uses: lines found:            1" --contains "Violations found:             0" \
  -- run_guard "$(make_case sha-ok "${HEAD}      - uses: actions/checkout@$SHA # v7.0.1
")"

assert_green "SHA + '# vX' (major-only) comment, subpath action passes" \
  --contains "Violations found:             0" \
  -- run_guard "$(make_case sha-major "${HEAD}      - uses: github/codeql-action/init@$SHA # v3
")"

assert_green "local action path passes" \
  --contains "Violations found:             0" \
  -- run_guard "$(make_case local "${HEAD}      - uses: ./.github/actions/setup
")"

assert_green "pin-exempt with a reason passes and is listed" \
  --contains "Exempt (pin-exempt, listed):  1" --contains "exempt: .github/workflows/ci.yml:8 — vendor publishes no tags" \
  -- run_guard "$(make_case exempt-ok "${HEAD}      - uses: some/action@main # pin-exempt: vendor publishes no tags
")"

# ── negative ───────────────────────────────────────────────────────────────────
assert_red "tag ref -> red" \
  --contains "ci.yml:8 — not pinned to a 40-hex commit SHA" \
  -- run_guard "$(make_case tag "${HEAD}      - uses: actions/checkout@v4
")"

assert_red "branch ref -> red" \
  --contains "not pinned to a 40-hex commit SHA" \
  -- run_guard "$(make_case branch "${HEAD}      - uses: actions/checkout@main
")"

assert_red "SHA without the tag comment -> red" \
  --contains "commit SHA without a trailing" \
  -- run_guard "$(make_case sha-no-comment "${HEAD}      - uses: actions/checkout@$SHA
")"

assert_red "pin-exempt with an empty reason -> red" \
  --contains "without a reason" \
  -- run_guard "$(make_case exempt-empty "${HEAD}      - uses: some/action@main # pin-exempt:
")"

assert_red "one bad ref among good ones is still caught -> red" \
  --contains "uses: lines found:            3" --contains "Violations found:             1" \
  -- run_guard "$(make_case mixed "${HEAD}      - uses: actions/checkout@$SHA # v7.0.1
      - uses: ./.github/actions/setup
      - uses: actions/setup-node@v4
")"

# ── every way to write a step is read ──────────────────────────────────────────
# Flow style sits in a variable: the bash 3.2 of macOS brace-expands it inside "$(...)".
FLOW_TAG="${HEAD}      - { uses: actions/checkout@v4 }
"
FLOW_SHA="${HEAD}      - { uses: actions/checkout@$SHA } # v7.0.1
"
assert_red "tag ref in a one-line step -> red" \
  --contains "uses: lines found:            1" --contains "not pinned to a 40-hex" \
  -- run_guard "$(make_case flow-tag "$FLOW_TAG")"

assert_green "SHA + tag comment in a one-line step passes" \
  --contains "uses: lines found:            1" \
  -- run_guard "$(make_case flow-sha "$FLOW_SHA")"

assert_red "tag ref under a quoted key -> red" \
  --contains "not pinned to a 40-hex" \
  -- run_guard "$(make_case quoted-key "${HEAD}      - 'uses': actions/checkout@v4
")"

assert_green "a uses: line inside a script is not a ref" \
  --contains "uses: lines found:            1" --contains "Violations found:             0" \
  -- run_guard "$(make_case in-script "${HEAD}      - uses: actions/checkout@$SHA # v7.0.1
      - run: |
          printf '%s' '
          uses: actions/checkout@v4'
")"

assert_red "broken YAML -> red" \
  --contains "is not YAML this guard can read" \
  -- run_guard "$(make_case broken "${HEAD}      - uses: 'actions/checkout@$SHA
")"

# ── checkout under a permissions block without contents (audit F follow-up) ────
CO="      - uses: actions/checkout@$SHA # v7.0.1
"
JOB="${STALL}jobs:
  alert:
    runs-on: ubuntu-latest
"
assert_red "job-level permissions without contents + checkout -> red, names the job" \
  --contains "Checkout jobs without contents: 1" --contains "job \`alert\` runs actions/checkout" \
  -- run_guard "$(make_case perm-job "name: A
on: [push]
${JOB}    permissions:
      issues: write
    steps:
${CO}")"

assert_red "workflow-level permissions without contents + checkout -> red" \
  --contains "Checkout jobs without contents: 1" \
  -- run_guard "$(make_case perm-wf "name: A
on: [push]
permissions:
  issues: write
${JOB}    steps:
${CO}")"

assert_red "permissions: {} + checkout -> red" \
  --contains "Checkout jobs without contents: 1" \
  -- run_guard "$(make_case perm-empty "name: A
on: [push]
${JOB}    permissions: {}
    steps:
${CO}")"

FLOW_CO="name: A
on: [push]
${JOB}    permissions: { issues: write }
    steps:
      - { uses: actions/checkout@$SHA } # v7.0.1
"
assert_red "one-line checkout step under a block without contents -> red" \
  --contains "Checkout jobs without contents: 1" \
  -- run_guard "$(make_case perm-flow "$FLOW_CO")"

assert_red "contents: none + checkout -> red" \
  --contains "Checkout jobs without contents: 1" \
  -- run_guard "$(make_case perm-none "name: A
on: [push]
${JOB}    permissions:
      contents: none
    steps:
${CO}")"

assert_green "job-level block with contents overrides a workflow block without it -> green" \
  --contains "Checkout jobs without contents: 0" \
  -- run_guard "$(make_case perm-ok "name: A
on: [push]
permissions:
  issues: write
${JOB}    permissions:
      contents: read # comment
      issues: write
    steps:
${CO}")"

assert_green "permissions block without contents but no checkout -> green" \
  --contains "Checkout jobs without contents: 0" \
  -- run_guard "$(make_case perm-no-co "name: A
on: [push]
${JOB}    permissions:
      issues: write
    steps:
      - uses: ./.github/actions/setup
")"

assert_green "permissions: read-all + checkout -> green" \
  --contains "Checkout jobs without contents: 0" \
  -- run_guard "$(make_case perm-read-all "name: A
on: [push]
permissions: read-all
${JOB}    steps:
${CO}")"

# ── the comment belongs to the step, not to its neighbour or to a string ───────
BLOCK_USES="${HEAD}      - uses: >-
          evil/x@main
      - run: ls # pin-exempt: other step
"
assert_red "a block value does not take the exemption of the next step -> red" \
  --contains "Exempt (pin-exempt, listed):  0" --contains "Violations found:             1" \
  -- run_guard "$(make_case block-exempt "$BLOCK_USES")"

assert_red "a block value does not take the tag comment of the next step -> red" \
  --contains "without a trailing" \
  -- run_guard "$(make_case block-tag "${HEAD}      - uses: >-
          actions/checkout@$SHA
      - run: ls # v1.0.0
")"

STRING_EXEMPT="${HEAD}      - { uses: evil/x@main, with: { n: \"x # pin-exempt: y\" } }
"
assert_red "an exemption inside a string is text -> red" \
  --contains "Exempt (pin-exempt, listed):  0" --contains "Violations found:             1" \
  -- run_guard "$(make_case string-exempt "$STRING_EXEMPT")"

STRING_HASH="${HEAD}      - { uses: a/b@$SHA, with: { n: \"to #dep\" } } # v1.0.0
"
assert_green "a # inside a string does not hide the real tag comment" \
  --contains "Violations found:             0" \
  -- run_guard "$(make_case string-hash "$STRING_HASH")"

LINE_SEPARATOR="# a$(printf '\342\200\250')
${HEAD}      - uses: a/b@$SHA # v1.0.0
"
assert_green "a line separator character in a comment does not shift the lines" \
  --contains "Violations found:             0" \
  -- run_guard "$(make_case line-separator "$LINE_SEPARATOR")"

# ── local actions the scan does not read ───────────────────────────────────────
assert_red "a local action outside .github/actions -> red" \
  --contains "local action this scan does not read" \
  -- run_guard "$(make_case local-outside "${HEAD}      - uses: ./tools/act
")"

assert_red "a path that leaves .github/actions again -> red" \
  --contains "local action this scan does not read" \
  -- run_guard "$(make_case local-dots "${HEAD}      - uses: ./.github/actions/../../tools/act
")"

linked="$(make_case local-link "${HEAD}      - uses: ./.github/actions/linked
")"
mkdir -p "$linked/tools/act" "$linked/.github/actions"
printf '%s' "$SETUP_ACTION" >"$linked/tools/act/action.yml"
ln -s ../../tools/act "$linked/.github/actions/linked"
assert_red "a linked folder in .github/actions -> red" \
  --contains "local action this scan does not read" \
  -- run_guard "$linked"

nested="$(make_case yaml-suffix "${HEAD}      - uses: ./.github/actions/setup
")"
printf '%s' "${SETUP_ACTION/run: ls, shell: bash/uses: evil/x@main}" >"$nested/.github/actions/setup/action.yaml"
assert_red "an action.yaml is read like an action.yml -> red" \
  --contains "setup/action.yaml:2" \
  -- run_guard "$nested"

assert_green "a tag comment on a last line without a line end counts" \
  --contains "Violations found:             0" \
  -- run_guard "$(make_case no-line-end "${HEAD}      - uses: actions/checkout@$SHA # v7.0.1")"

assert_red "a # that touches the value is no comment -> red" \
  --contains "without a trailing \`# vX.Y.Z\` tag comment" \
  -- run_guard "$(make_case no-blank "${HEAD}      - uses: \"actions/checkout@$SHA\"# v7.0.1
")"

# ── names and keys ─────────────────────────────────────────────────────────────
assert_red "Actions/Checkout in another case is still checkout -> red" \
  --contains "Checkout jobs without contents: 1" \
  -- run_guard "$(make_case perm-case "name: A
on: [push]
${JOB}    permissions:
      issues: write
    steps:
      - uses: Actions/Checkout@$SHA # v7.0.1
")"

assert_red "actions/checkout/. is refused, so no rule can miss it -> red" \
  --contains "not pinned to a 40-hex commit SHA" \
  -- run_guard "$(make_case dot-path "${HEAD}      - uses: actions/checkout/.@$SHA # v7.0.1
")"

assert_red "a key written twice in another case -> red" \
  --contains "has the key \`uses\` twice" \
  -- run_guard "$(make_case double-key-case "${HEAD}      - Uses: evil/x@main
        uses: actions/checkout@$SHA # v7.0.1
")"

assert_red "a \`|\` value does not take the exemption of the next step -> red" \
  --contains "Exempt (pin-exempt, listed):  0" --contains "Violations found:             1" \
  -- run_guard "$(make_case block-literal "${BLOCK_USES/>-/|}")"

assert_green "a local workflow is named by its file" \
  --contains "Violations found:             0" \
  -- run_guard "$(make_case local-workflow "${HEAD}      - uses: ./.github/workflows/ci.yml
")"

assert_red "a key written twice -> red" \
  --contains "has the key \`uses\` twice" \
  -- run_guard "$(make_case double-key "${HEAD}      - uses: evil/x@main
        uses: actions/checkout@$SHA # v7.0.1
")"

utf16="$(make_case utf16 "")"
printf 'name: A\n' | iconv -f UTF-8 -t UTF-16 >"$utf16/.github/workflows/ci.yml"
assert_red "a file that is not UTF-8 -> red with the file named" \
  --contains "ci.yml is not YAML this guard can read" \
  -- run_guard "$utf16"

# ── the limits for a slow git fetch ─────────────────────────────────────────────
assert_red "checkout without the two limits -> red, names both" \
  --contains "Git stall limit problems:     2" \
  --contains "ci.yml: \`GIT_HTTP_LOW_SPEED_LIMIT\` is missing" --contains "ci.yml: \`GIT_HTTP_LOW_SPEED_TIME\` is missing" \
  -- run_guard "$(make_case stall-none "${HEAD/"$STALL"/}${CO}")"

assert_red "a limit of 0 is switched off -> red" \
  --contains "Git stall limit problems:     1" --contains "ci.yml: \`GIT_HTTP_LOW_SPEED_TIME\` is missing" \
  -- run_guard "$(make_case stall-zero "${HEAD/SPEED_TIME: 60/SPEED_TIME: 0}${CO}")"

assert_red "1000 bytes per second lets a crawling fetch live -> red" \
  --contains "Git stall limit problems:     1" --contains "ci.yml: \`GIT_HTTP_LOW_SPEED_LIMIT\` is missing or not 1000000" \
  -- run_guard "$(make_case stall-low "${HEAD/LIMIT: 1000000/LIMIT: 1000}${CO}")"

assert_red "a wait of 600 s is too long -> red" \
  --contains "Git stall limit problems:     1" --contains "ci.yml: \`GIT_HTTP_LOW_SPEED_TIME\` is missing or not 60" \
  -- run_guard "$(make_case stall-long "${HEAD/SPEED_TIME: 60/SPEED_TIME: 600}${CO}")"

assert_red "the limits on one job do not cover the workflow -> red" \
  --contains "Git stall limit problems:     4" --contains "\`GIT_HTTP_LOW_SPEED_TIME\` is missing" \
  -- run_guard "$(make_case stall-job "name: A
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    ${STALL}    steps:
${CO}")"

assert_red "a job that sets a limit again -> red with the line" \
  --contains "Git stall limit problems:     1" --contains "ci.yml:7: \`GIT_HTTP_LOW_SPEED_LIMIT\` is named below the top level" \
  -- run_guard "$(make_case stall-again-job "${HEAD%    steps:*}    env: { GIT_HTTP_LOW_SPEED_LIMIT: 0 }
    steps:
${CO}")"

assert_red "a step that sets a limit again -> red" \
  --contains "Git stall limit problems:     1" --contains "\`GIT_HTTP_LOW_SPEED_TIME\` is named below the top level" \
  -- run_guard "$(make_case stall-again-step "${HEAD}${CO}        env: { GIT_HTTP_LOW_SPEED_TIME: 0 }
")"

assert_red "a script that sets a limit for the steps after it -> red" \
  --contains "Git stall limit problems:     1" --contains "\`GIT_HTTP_LOW_SPEED_LIMIT\` is named below the top level" \
  -- run_guard "$(make_case stall-again-script "${HEAD}      - run: echo GIT_HTTP_LOW_SPEED_LIMIT=0 >> \"\$GITHUB_ENV\"
${CO}")"

stall_action="$(make_case stall-composite "${HEAD/"$STALL"/}      - uses: ./.github/actions/get
")"
mkdir -p "$stall_action/.github/actions/get"
printf 'name: G\ndescription: g\nruns:\n  using: composite\n  steps:\n%s' "$CO" >"$stall_action/.github/actions/get/action.yml"
assert_red "a composite action that runs actions/checkout -> red" \
  --contains "Git stall limit problems:     1" --contains "get/action.yml: a composite action runs actions/checkout" \
  -- run_guard "$stall_action"

assert_green "no checkout, no limits needed -> green" \
  --contains "Git stall limit problems:     0" \
  -- run_guard "$(make_case stall-no-co "${HEAD/"$STALL"/}      - uses: ./.github/actions/setup
")"

# ── a scan that reads nothing ──────────────────────────────────────────────────
assert_red "empty workflows dir -> exit 2 (reading nothing is not a pass)" \
  --contains "EXIT=2" --contains "found 0 \`uses:\` lines" \
  -- run_guard_status "$(make_case empty "")"

# ── the real repository ────────────────────────────────────────────────────────
assert_green "the real repository passes" \
  --contains "Violations found:             0" --contains "Checkout jobs without contents: 0" \
  --contains "Git stall limit problems:     0" \
  -- python3 "$SELF_DIR/../$GUARD"

guard_test_summary "test-check-actions-pinned-sha.sh"
