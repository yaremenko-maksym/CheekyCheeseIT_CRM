#!/usr/bin/env bash
# Guard test: the arm-4 verdict of scripts/devops/mutation-gate-vacuum-proof.sh.
#
# Arm 4 runs the gate against a vacuum test (renders, asserts nothing) and must find that it kills
# NOTHING. From 2026-12-18 to 2026-12-22 the nightly self-check failed "expected 8, got 6": two
# mutants TIMED OUT and the old single count read the timeouts as missing survivors. The verdict
# now asserts killed, timed out and survived separately. These cases drive `--arm4-verdict` with
# fixture Stryker reports (no Stryker run) and pin both sides:
#   - a vacuum test that really kills a mutant still turns the check red (the negative control);
#   - a timeout turns it red under its OWN name, not as a lost survivor.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

GUARD="$GUARD_DIR/mutation-gate-vacuum-proof.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# report <name> <status>... → path of a Stryker-shaped report with one mutant per status.
report() {
  local name="$1" mutants="" s
  shift
  for s in "$@"; do mutants="${mutants:+$mutants,}{\"status\":\"$s\"}"; done
  printf '{"files":{"PostingMarkdown.tsx":{"mutants":[%s]}}}\n' "$mutants" > "$WS/$name.json"
  printf '%s\n' "$WS/$name.json"
}

ALL_SURVIVE="$(report all-survive Survived Survived Survived Survived)"
ONE_KILLED="$(report one-killed Survived Survived Killed Survived)"
ONE_TIMEOUT="$(report one-timeout Survived Survived Timeout Survived)"

echo

assert_green "every mutant survives the vacuum test → arm 4 passes" \
  --contains "3 passed, 0 failed" \
  -- bash "$GUARD" --arm4-verdict "$ALL_SURVIVE" 4

assert_red "a vacuum test that KILLS a mutant is caught (negative control)" \
  --contains "FAIL  arm 4 — the vacuum test kills NOTHING" \
  -- bash "$GUARD" --arm4-verdict "$ONE_KILLED" 4

assert_red "a timeout fails under its own name, not as a lost survivor" \
  --contains "FAIL  arm 4 — no mutant timed out" \
  --contains "PASS  arm 4 — every mutant that finished survives it" \
  --not-contains "FAIL  arm 4 — the vacuum test kills NOTHING" \
  -- bash "$GUARD" --arm4-verdict "$ONE_TIMEOUT" 4

assert_red "a missing survivor with no timeout is still caught" \
  --contains "FAIL  arm 4 — every mutant that finished survives it" \
  -- bash "$GUARD" --arm4-verdict "$ALL_SURVIVE" 5

assert_red "wrong argument count is a usage error, not a pass" \
  -- bash "$GUARD" --arm4-verdict "$ALL_SURVIVE"

guard_test_summary "test-mutation-gate-vacuum-proof.sh"
