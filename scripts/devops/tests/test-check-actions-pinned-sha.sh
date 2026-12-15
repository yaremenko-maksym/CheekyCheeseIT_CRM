#!/usr/bin/env bash
# test-check-actions-pinned-sha.sh — proves scripts/devops/check-actions-pinned-sha.py
# goes RED on a mutable action ref (tag, branch, SHA without its tag comment, an empty
# pin-exempt reason), GREEN on a SHA + tag comment, a local path and a reasoned
# exemption, exits 2 on a scan that found nothing, and passes on the real repository.
#
# Why by running: a tag ref works exactly like a SHA ref until the day the tag moves.
# The guard is the only signal, so it must be seen going red on the broken input.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="check-actions-pinned-sha.py"
SHA="11d5960a326750d5838078e36cf38b85af677262"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# $1 = case name, $2 = workflow content ("" = no workflow file at all)
make_case() {
  local name="$1" workflow="$2"
  local root="$WS/$name"
  guard_test_fake_repo "$root" "$GUARD"
  if [ -n "$workflow" ]; then printf '%s' "$workflow" >"$root/.github/workflows/ci.yml"; fi
  printf '%s' "$root"
}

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

HEAD='name: CI
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
'

echo "== test-check-actions-pinned-sha.sh =="
echo

# ── positive ───────────────────────────────────────────────────────────────────
assert_green "SHA + '# vX.Y.Z' comment passes" \
  --contains "uses: lines found:            1" --contains "Violations found:             0" \
  -- run_guard "$(make_case sha-ok "${HEAD}      - uses: actions/checkout@$SHA # v4.4.0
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
  --contains "Exempt (pin-exempt, listed):  1" --contains "exempt: .github/workflows/ci.yml:7 — vendor publishes no tags" \
  -- run_guard "$(make_case exempt-ok "${HEAD}      - uses: some/action@main # pin-exempt: vendor publishes no tags
")"

# ── negative ───────────────────────────────────────────────────────────────────
assert_red "tag ref -> red" \
  --contains "ci.yml:7 — not pinned to a 40-hex commit SHA" \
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
  -- run_guard "$(make_case mixed "${HEAD}      - uses: actions/checkout@$SHA # v4.4.0
      - uses: ./.github/actions/setup
      - uses: actions/setup-node@v4
")"

# ── a scan that reads nothing ──────────────────────────────────────────────────
assert_red "empty workflows dir -> exit 2 (reading nothing is not a pass)" \
  --contains "EXIT=2" --contains "found 0 \`uses:\` lines" \
  -- run_guard_status "$(make_case empty "")"

# ── the real repository ────────────────────────────────────────────────────────
assert_green "the real repository passes" \
  --contains "Violations found:             0" \
  -- python3 "$SELF_DIR/../$GUARD"

guard_test_summary "test-check-actions-pinned-sha.sh"
