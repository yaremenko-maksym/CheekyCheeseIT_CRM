#!/usr/bin/env bash
# test-gh-merge-pr-with-retry.sh — proves
# scripts/devops/gh-merge-pr-with-retry.sh retries the harmless "Base branch
# was modified" race up to its budget, and the "the base branch policy
# prohibits the merge" refusal exactly ONCE, telling them apart by error
# TEXT, not exit code (backlog #103, #336).
#
# THE HEADLINE CASES reproduce the shapes named in the backlog items:
#   - 2026-08-17's six-PR pile-up: the FIRST attempt hits "Base branch was
#     modified", the SECOND succeeds. Must end up merged.
#   - PR #1127: the policy refusal was stale and cleared by itself. Must end
#     up merged on the one retry.
#   - backlog #40 / PR #503: the policy refusal is real and stays. Must fail
#     after two calls, not after the whole budget.
#
# CASE-INSENSITIVITY (PR #558 review, MED): the script matches error text
# lower-cased on purpose; the `*-different-casing` cases below prove it for
# both messages.
#
# HUNG-CALL TIMEOUT (PR #558 review, round 3): before this round, a hung
# `gh pr merge` had NO cap at all — the script would sit inside the caller's
# `run:` step until GitHub Actions' own default 6-HOUR job timeout finally
# killed it, and PR #542's "Explain why auto-merge did not complete" step
# would never even fire (it only runs once this step reaches a terminal
# outcome). The `*-hang-*` cases below are the actual headline proof for
# this round: not just "the right words appear in the output" but "the job
# ACTUALLY FINISHES in bounded wall-clock time" — measured with
# date +%s around the call, the same way the call-count checks above prove
# "fast" rather than trusting the printed claim alone.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

SCRIPT="$GUARD_DIR/gh-merge-pr-with-retry.sh"
FAKE_GH="$SELF_DIR/lib/fake-gh.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

run_merge() {
  # $1 = FAKE_GH_MERGE_RC_SEQUENCE, $2 = FAKE_GH_MERGE_MSG_SEQUENCE,
  # $3 = path to write the call-counter to (so a case can assert call COUNT,
  # not just outcome), remaining = extra env assignments as NAME=value.
  local rc_seq="$1" msg_seq="$2" counter="$3"
  shift 3
  local extra_env=("$@")
  env \
    REPO="acme/crm" \
    PR_NUMBER="551" \
    GH_BIN="$FAKE_GH" \
    FAKE_GH_MERGE_RC_SEQUENCE="$rc_seq" \
    FAKE_GH_MERGE_MSG_SEQUENCE="$msg_seq" \
    FAKE_GH_MERGE_CALL_COUNTER="$counter" \
    RETRY_SLEEP_SECONDS="0" \
    POLICY_RETRY_SLEEP_SECONDS="0" \
    ${extra_env[@]+"${extra_env[@]}"} \
    bash "$SCRIPT"
}

# ── green: merges cleanly on the first try, no retry needed ────────────────
COUNTER1="$WS/counter-clean"
assert_green "merges cleanly on the first attempt" \
  --contains "Merged PR #551 on attempt 1/4" \
  -- run_merge "0" "" "$COUNTER1"

# ── GREEN: THE 2026-08-17 SHAPE — race on attempt 1, succeeds on attempt 2 ─
COUNTER2="$WS/counter-race-recovers"
assert_green "THE 2026-08-17 SHAPE: 'Base branch was modified' race recovers on retry" \
  --contains "transient race" \
  --contains "Merged PR #551 on attempt 2/4" \
  -- run_merge "1:0" "GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)|merged ok" "$COUNTER2"

# ── GREEN: a re-cased race message still retries and recovers ──────────────
# Proves the match is genuinely case-insensitive, not merely coincidentally
# matching GitHub's current casing — if GitHub ever ships ALL-CAPS,
# Title-Case, or any other casing of this same message, this must still
# behave exactly like COUNTER2 above.
COUNTER2B="$WS/counter-race-recovers-different-casing"
assert_green "a DIFFERENTLY-CASED 'Base branch was modified' race still retries and recovers" \
  --contains "transient race" \
  --contains "Merged PR #551 on attempt 2/4" \
  -- run_merge "1:0" "GraphQL: BASE BRANCH WAS MODIFIED. Review and try the merge again. (mergePullRequest)|merged ok" "$COUNTER2B"

# ── RED: the race keeps recurring past MAX_ATTEMPTS — gives up, named ──────
COUNTER3="$WS/counter-race-exhausted"
assert_red "the race is retried up to MAX_ATTEMPTS, then reported by name, not silently" \
  --contains "kept hitting the 'Base branch was modified' race after 2 attempts" \
  -- run_merge "1:1" \
       "GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)|GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)" \
       "$COUNTER3" MAX_ATTEMPTS=2

# ── GREEN: THE PR #1127 SHAPE — a stale policy refusal clears on its one retry ─
POLICY_MSG="GraphQL: the base branch policy prohibits the merge (mergePullRequest)"
COUNTER4A="$WS/counter-policy-recovers"
assert_green "THE PR #1127 SHAPE: a policy refusal that clears merges on the one retry" \
  --contains "refused by branch protection policy — retrying ONCE" \
  --contains "Merged PR #551 on attempt 2/4" \
  -- run_merge "1:0" "$POLICY_MSG|merged ok" "$COUNTER4A" MAX_ATTEMPTS=4

# ── RED: THE #40/#503 SHAPE — a lasting refusal gets one retry, not four ───
# The call COUNT is what proves the budget is not burnt; the text alone would
# not. Both casings must land in the policy branch, not in the unrecognized
# one, which prints other text and makes one call.
assert_policy_calls() {
  local label="$1" counter="$2" calls
  calls="$(cat "$counter" || echo '?')"
  if [ "$calls" = "2" ]; then
    GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
    printf 'PASS  [RED  ] %s made exactly TWO gh calls\n' "$label"
  else
    GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
    printf 'FAIL  [RED  ] %s made exactly TWO gh calls\n      reason: got %s\n' "$label" "$calls"
  fi
}

COUNTER4="$WS/counter-policy"
assert_red "THE #40/#503 SHAPE: a lasting policy refusal is reported by name after one retry" \
  --contains "refused by branch protection policy — giving up after 2 attempt(s)" \
  --not-contains "not a transient error" \
  -- run_merge "1:1:0" "$POLICY_MSG|$POLICY_MSG|merged ok" "$COUNTER4" MAX_ATTEMPTS=4
assert_policy_calls "a lasting policy refusal" "$COUNTER4"

COUNTER4B="$WS/counter-policy-different-casing"
RECASED_MSG="GraphQL: The Base Branch Policy Prohibits The Merge (mergePullRequest)"
assert_red "a DIFFERENTLY-CASED policy refusal is still refused by name after one retry" \
  --contains "refused by branch protection policy — giving up after 2 attempt(s)" \
  -- run_merge "1:1:0" "$RECASED_MSG|$RECASED_MSG|merged ok" "$COUNTER4B" MAX_ATTEMPTS=4
assert_policy_calls "a differently-cased policy refusal" "$COUNTER4B"

# ── RED: an unrecognized error also fails fast (unknown != blindly retried) ─
COUNTER5="$WS/counter-unknown"
assert_red "an unrecognized error fails fast too — unknown is not a license to retry" \
  --contains "neither the known base-branch-moved race nor the known policy refusal" \
  -- run_merge "1" "GraphQL: some brand new error message nobody has seen (mergePullRequest)" "$COUNTER5" MAX_ATTEMPTS=4

# ── GREEN: a hung 'gh pr merge' call is cut off and retried, not left ──────
# The FIRST call sleeps 3s but CALL_TIMEOUT_SECONDS=1 — run_with_timeout
# must kill it before it can answer, and the SECOND call (which does not
# hang) must still merge. rc_seq "0:0" — the first entry is irrelevant
# (that attempt is killed mid-sleep, never reaches its own exit code); only
# the second is actually observed.
COUNTER6="$WS/counter-hang-recovers"
START6=$(date +%s)
assert_green "a hung 'gh pr merge' call is killed after CALL_TIMEOUT_SECONDS and retried" \
  --contains "did not respond within 1s" \
  --contains "Merged PR #551 on attempt 2/4" \
  -- run_merge "0:0" "" "$COUNTER6" \
       CALL_TIMEOUT_SECONDS=1 FAKE_GH_MERGE_SLEEP_ON_FIRST_CALL_SECONDS=3
END6=$(date +%s)
DURATION6=$((END6 - START6))
# Generous bound (CALL_TIMEOUT_SECONDS=1 + a fast second call + process
# overhead should be a couple of seconds; 8s leaves ample room on a loaded
# CI runner without weakening the point — this is still two orders of
# magnitude below "left hanging").
if [ "$DURATION6" -le 8 ]; then
  GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
  printf 'PASS  [green] hang-then-recover finished in bounded time (%ss, not left hanging)\n' "$DURATION6"
else
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  printf 'FAIL  [green] hang-then-recover took %ss — expected well under 8s (CALL_TIMEOUT_SECONDS=1, RETRY_SLEEP_SECONDS=0)\n' "$DURATION6"
fi

# ── RED: a call that hangs on EVERY attempt gives up in BOUNDED time ───────
# THE HEADLINE CASE FOR THIS REVIEW ROUND. Before this round this scenario
# ran for up to GitHub Actions' 6-hour default job timeout with
# merge-approved still on the PR and PR #542's "explain why" step never
# firing. Now: every attempt hangs (FAKE_GH_MERGE_SLEEP_SECONDS, not just
# ...ON_FIRST_CALL), so the script must give up after MAX_ATTEMPTS,
# deterministically bounded by MAX_ATTEMPTS x CALL_TIMEOUT_SECONDS — proven
# by measuring actual wall-clock time, not merely reading the failure
# message that claims it.
COUNTER7="$WS/counter-hang-exhausted"
START7=$(date +%s)
assert_red "a call that hangs on EVERY attempt gives up after MAX_ATTEMPTS, in bounded time" \
  --contains "did not respond within 1s on any of 2 attempts" \
  --contains "HUNG CALL" \
  -- run_merge "0:0" "" "$COUNTER7" \
       MAX_ATTEMPTS=2 CALL_TIMEOUT_SECONDS=1 FAKE_GH_MERGE_SLEEP_SECONDS=3
END7=$(date +%s)
DURATION7=$((END7 - START7))
if [ "$DURATION7" -le 6 ]; then
  GUARD_TEST_PASS=$((GUARD_TEST_PASS + 1))
  printf 'PASS  [RED  ] exhausted-hang gave up in %ss — bounded, nowhere near the 6h job default\n' "$DURATION7"
else
  GUARD_TEST_FAIL=$((GUARD_TEST_FAIL + 1))
  printf 'FAIL  [RED  ] exhausted-hang took %ss — expected well under 6s (2 attempts x CALL_TIMEOUT_SECONDS=1, RETRY_SLEEP_SECONDS=0)\n' "$DURATION7"
fi

# ── MATCH_HEAD (PR 11, Master addendum 5 item 1): the merge is pinned to the verified head ──
PIN_SHA=abcdef0123456789abcdef0123456789abcdef01
ARGS_PIN="$WS/args-pin"
assert_green "MATCH_HEAD set: merges with --match-head-commit <sha>" \
  --contains "Merged PR #551 on attempt 1/4" \
  -- run_merge "0" "" "$WS/counter-pin" MATCH_HEAD="$PIN_SHA" FAKE_GH_MERGE_ARGS_LOG="$ARGS_PIN"
assert_green "MATCH_HEAD set: the argv carries --match-head-commit $PIN_SHA" \
  --contains "--match-head-commit $PIN_SHA" -- cat "$ARGS_PIN"
ARGS_NOPIN="$WS/args-nopin"
assert_green "MATCH_HEAD unset: merges as before" \
  --contains "Merged PR #551 on attempt 1/4" \
  -- run_merge "0" "" "$WS/counter-nopin" FAKE_GH_MERGE_ARGS_LOG="$ARGS_NOPIN"
assert_green "MATCH_HEAD unset: argv is unchanged (no --match-head-commit)" \
  --contains "pr merge 551 --repo acme/crm --squash --delete-branch" \
  --not-contains "match-head-commit" -- cat "$ARGS_NOPIN"
assert_red "MATCH_HEAD not a 40-hex sha: refuses before calling gh" \
  --contains "MATCH_HEAD is not a 40-hex sha" \
  -- run_merge "0" "" "$WS/counter-badpin" MATCH_HEAD="main"
assert_green "MATCH_HEAD not a 40-hex sha: gh pr merge never called" \
  -- test ! -e "$WS/counter-badpin"
assert_red "MATCH_HEAD set, head moved (GitHub refuses): fails fast, one call" \
  --contains "unrecognized error" \
  -- run_merge "1:0" "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)|ok" "$WS/counter-moved" MATCH_HEAD="$PIN_SHA"
assert_green "head-moved refusal: exactly one merge call" -- test "$(cat "$WS/counter-moved")" = 1

# ── PRE_ATTEMPT (PR 11, Master addendum 7 LOW): the verdict is re-checked before EACH attempt ──
# The check passes on its first run and refuses on its second: attempt 1 hits the base-branch race,
# the retry is refused before any second merge call.
PRE_ONCE="$WS/pre-once.sh"
cat >"$PRE_ONCE" <<'PRE'
n=$(cat "$PRE_COUNT" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" >"$PRE_COUNT"
[ "$n" -le 1 ]
PRE
assert_red "PRE_ATTEMPT refuses the retry: stops after the race, no second merge call" \
  --contains "pre-attempt check" --contains "refused attempt 2/4" \
  -- run_merge "1:0" "GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)|merged ok" \
  "$WS/counter-pre" PRE_ATTEMPT="$PRE_ONCE" PRE_COUNT="$WS/pre-count"
assert_green "PRE_ATTEMPT refusal: exactly one merge call, check ran twice" \
  -- test "$(cat "$WS/counter-pre")/$(cat "$WS/pre-count")" = 1/2
assert_red "PRE_ATTEMPT refuses the first attempt: gh pr merge never called" \
  --contains "refused attempt 1/4" \
  -- run_merge "0" "" "$WS/counter-pre0" PRE_ATTEMPT="$PRE_ONCE" PRE_COUNT="$WS/pre-count"
assert_green "PRE_ATTEMPT first-attempt refusal: no merge call" -- test ! -e "$WS/counter-pre0"
rm -f "$WS/pre-count"
assert_green "PRE_ATTEMPT passing: merges on attempt 1" --contains "Merged PR #551 on attempt 1/4" \
  -- run_merge "0" "" "$WS/counter-pre1" PRE_ATTEMPT="$PRE_ONCE" PRE_COUNT="$WS/pre-count"

# Several checks: each runs before every attempt, in the given order; one refusal is enough.
printf 'echo first >>"$ORDER"\n' >"$WS/pre-first.sh"
printf 'echo second >>"$ORDER"\necho "::error::second says no: check Lint is pending"\nexit "${SECOND_RC:-0}"\n' >"$WS/pre-second.sh"
BOTH="$WS/pre-first.sh $WS/pre-second.sh"
assert_green "two PRE_ATTEMPT checks that pass: merges after the race" --contains "Merged PR #551 on attempt 2/4" \
  -- run_merge "1:0" "GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)|ok" \
  "$WS/counter-both" PRE_ATTEMPT="$BOTH" ORDER="$WS/order"
assert_green "both checks ran before each of the two attempts, in order" \
  -- test "$(paste -sd, "$WS/order")" = first,second,first,second
assert_red "the second check refuses: named, and no merge call" \
  --contains "pre-attempt check ($WS/pre-second.sh) refused attempt 1/4" \
  -- run_merge "0" "" "$WS/counter-second" PRE_ATTEMPT="$BOTH" ORDER="$WS/order2" SECOND_RC=1 REPORT_FILE="$WS/report-pre"
assert_green "the second check refused: gh pr merge never called" -- test ! -e "$WS/counter-second"
printf 'echo first >>"$ORDER"\nexit 1\n' >"$WS/pre-refuses.sh"
assert_red "the first check refuses: named" --contains "pre-attempt check ($WS/pre-refuses.sh) refused attempt 1/4" \
  -- run_merge "0" "" "$WS/counter-first" PRE_ATTEMPT="$WS/pre-refuses.sh $WS/pre-second.sh" ORDER="$WS/order3"
assert_green "the first check refused: the second never ran and nothing merged" \
  -- test "$(cat "$WS/order3")/$(ls "$WS" | grep -c '^counter-first$')" = first/0

# ── REPORT_FILE: the reason of every stop, for the PR comment of the calling workflow ──
assert_green "REPORT_FILE: a refused re-check leaves its own words" \
  --contains "refused attempt 1/4" --contains "second says no: check Lint is pending" --not-contains "::error::" \
  -- cat "$WS/report-pre"
report_of() { # <rc sequence> <messages> [env…]: runs a merge that stops and prints its report
  rm -f "$WS/report" "$WS/counter-report"
  run_merge "$1" "$2" "$WS/counter-report" REPORT_FILE="$WS/report" MAX_ATTEMPTS=1 "${@:3}" >/dev/null && return 1
  cat "$WS/report"
}
assert_green "REPORT_FILE: a policy refusal is named with GitHub's text" \
  --contains "refused by branch protection policy" --contains "$POLICY_MSG" -- report_of "1" "$POLICY_MSG"
assert_green "REPORT_FILE: the base-branch race is named" \
  --contains "kept hitting the 'Base branch was modified' race" \
  -- report_of "1" "GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)"
assert_green "REPORT_FILE: a moved head is named with GitHub's text" --contains "Head branch was modified" \
  -- report_of "1" "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)"
assert_green "REPORT_FILE: a hung call is named" --contains "HUNG CALL" \
  -- report_of "0" "" CALL_TIMEOUT_SECONDS=1 FAKE_GH_MERGE_SLEEP_SECONDS=3
assert_green "REPORT_FILE: a bad pin is named" --contains "MATCH_HEAD is not a 40-hex sha" \
  -- report_of "0" "" MATCH_HEAD=main

guard_test_summary "test-gh-merge-pr-with-retry.sh"
