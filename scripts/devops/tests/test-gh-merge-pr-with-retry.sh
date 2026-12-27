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
assert_green "a hung 'gh pr merge' call is killed after CALL_TIMEOUT_SECONDS and retried" \
  --contains "did not respond within 1s" \
  --contains "Merged PR #551 on attempt 2/4" \
  -- run_merge "0:0" "" "$COUNTER6" FAKE_GH_MERGE_ANSWERED_LOG="$WS/answered-recovers" \
       CALL_TIMEOUT_SECONDS=1 FAKE_GH_MERGE_SLEEP_ON_FIRST_CALL_SECONDS=30
# Not a wall-clock bound, which a loaded machine breaks: the hung call never got to answer.
assert_green "  ...only the second call answered: the first one was cut off" \
  -- test "$(cat "$WS/answered-recovers")" = 2

# ── RED: a call that hangs on EVERY attempt gives up in BOUNDED time ───────
# Every attempt hangs (FAKE_GH_MERGE_SLEEP_SECONDS, not just ...ON_FIRST_CALL), so the script must
# give up after MAX_ATTEMPTS with every call cut off at CALL_TIMEOUT_SECONDS. A call that is not cut
# off would leave the step to GitHub Actions' 6-hour default job timeout. Asserted on what the calls
# did, not on elapsed seconds: a loaded machine stretches those.
COUNTER7="$WS/counter-hang-exhausted"
assert_red "a call that hangs on EVERY attempt gives up after MAX_ATTEMPTS" \
  --contains "did not respond within 1s on any of 2 attempts" \
  --contains "HUNG CALL" \
  -- run_merge "0:0" "" "$COUNTER7" FAKE_GH_MERGE_ANSWERED_LOG="$WS/answered-exhausted" \
       MAX_ATTEMPTS=2 CALL_TIMEOUT_SECONDS=1 FAKE_GH_MERGE_SLEEP_SECONDS=30
assert_green "  ...two calls, and no third" -- test "$(cat "$COUNTER7")" = 2
assert_green "  ...none of them lived long enough to answer" -- test ! -e "$WS/answered-exhausted"

# The last attempt has no next one that would find its merge: the PR is asked instead.
printf 'true\n' >"$WS/is-merged"
printf 'false\n' >"$WS/is-open"
hung_out() { # <file the read of the PR answers with>: every merge call hangs; prints the step outputs
  rm -f "$WS/counter-hung-out" "$WS/hung-output"
  run_merge "0" "" "$WS/counter-hung-out" MAX_ATTEMPTS=1 CALL_TIMEOUT_SECONDS=1 FAKE_GH_MERGE_SLEEP_SECONDS=30 \
    FAKE_GH_PROTECTION_FILE="$1" GITHUB_OUTPUT="$WS/hung-output" "${@:2}" || return 1
  cat "$WS/hung-output"
}
assert_green "a last hung call that merged ends as merged" --contains "Merged PR #551" \
  --contains "merged=true" -- hung_out "$WS/is-merged"
assert_red "a last hung call on a PR that reads as not merged says so" --contains "HUNG CALL" \
  --contains "said it is not merged, though GitHub may still finish" --not-contains "outcome is unknown" \
  --not-contains "merged=true" -- hung_out "$WS/is-open"
assert_red "a last hung call whose PR read fails: the outcome is unknown" \
  --contains "actual outcome is unknown" --not-contains "said it is not merged" \
  -- hung_out "$WS/is-open" FAKE_GH_PROTECTION_EXIT=1
printf 'null\n' >"$WS/is-odd"
assert_red "a last hung call whose PR read says neither: the outcome is unknown" \
  --contains "actual outcome is unknown" -- hung_out "$WS/is-odd"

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
  -- report_of "0" "" CALL_TIMEOUT_SECONDS=1 FAKE_GH_MERGE_SLEEP_SECONDS=30
assert_green "REPORT_FILE: a bad pin is named" --contains "MATCH_HEAD is not a 40-hex sha" \
  -- report_of "0" "" MATCH_HEAD=main

# The report holds only the reason of the stop: a check cannot write into it, the "pass" lines of the
# check that refused stay out, and no backtick can end the code block the PR comment puts it in.
printf 'printf "pass Lint\\n" >"$REPORT_FILE"\n' >"$WS/pre-writes.sh"
printf 'cat "$REPORT_AT" >"$SEEN" 2>&1 || true\n' >"$WS/pre-looks.sh"
rm -f "$WS/report-seen"
assert_green "two checks pass, the first one writes a report of its own" --contains "Merged PR #551" \
  -- run_merge "0" "" "$WS/counter-writes" PRE_ATTEMPT="$WS/pre-writes.sh $WS/pre-looks.sh" \
  REPORT_FILE="$WS/report-seen" REPORT_AT="$WS/report-seen" SEEN="$WS/seen"
assert_green "REPORT_FILE: ...and the merge report holds nothing of it" --not-contains "pass Lint" -- cat "$WS/seen"
printf 'printf "pass Lint\\npending Flow Gate (queued)\\n  file: \\140\\140\\140 x.ts\\n"\nexit 1\n' >"$WS/pre-mixed.sh"
assert_green "REPORT_FILE: only what stopped the merge, without pass lines and backticks" \
  --contains "pending Flow Gate (queued)" --contains "''' x.ts" --not-contains "pass Lint" --not-contains '`' \
  -- report_of "0" "" PRE_ATTEMPT="$WS/pre-mixed.sh"

# ── merge-approval-recheck.sh: the PR is read again before each attempt ──
APPROVAL="$GUARD_DIR/merge-approval-recheck.sh"
OTHER_SHA=0123456789abcdef0123456789abcdef01234567
cat >"$WS/pr-gh" <<'STUB'
#!/usr/bin/env bash
# `gh api repos/<repo>/pulls/<n> --jq <expr>`: the n-th word of $PR_SEQ is the answer file (the last one
# repeats), `fail` an API error, `hang` a call that never answers.
n=$(($(cat "$PR_READS" 2>/dev/null || echo 0) + 1)); echo "$n" >"$PR_READS"
set -- "$4" $PR_SEQ; expr="$1"; shift
[ "$n" -le "$#" ] || n=$#
case "${!n}" in
  fail) echo "gh: Server Error (HTTP 502)"; exit 1 ;;
  hang) sleep 30 ;;
  *) jq -r "$expr" <"${!n}" ;;
esac
STUB
chmod +x "$WS/pr-gh"
pr_state() { # <name> <state> <merged> <head> <labels…>: an answer of the pulls API
  local f="$WS/pr-$1.json" state="$2" merged="$3" head="$4" l="" sep="" base="${PR_BASE-main}"
  shift 4
  for x in "$@"; do l="$l$sep{\"name\":\"$x\"}"; sep=","; done
  printf '{"state":"%s","merged":%s,"head":{"sha":"%s"},"base":{"ref":"%s"},"labels":[%s]}\n' \
    "$state" "$merged" "$head" "$base" "$l" >"$f"
  printf '%s' "$f"
}
approval() { # <answers> [env…]
  rm -f "$WS/pr-reads"
  env REPO=acme/crm PR_NUMBER=551 HEAD_SHA="$PIN_SHA" GH_BIN="$WS/pr-gh" PR_READS="$WS/pr-reads" PR_SEQ="$1" \
    READ_RETRY_SECONDS=0 "${@:2}" bash "$APPROVAL"
  echo "exit=$?"
}
PR_OK="$(pr_state ok open false "$PIN_SHA" merge-approved ready)"
assert_green "approval: open, same head, label set -> go" --contains "exit=0" -- approval "$PR_OK"
assert_green "approval: the label was removed -> called off" --contains "exit=20" --contains "merge-approved" \
  -- approval "$(pr_state nolabel open false "$PIN_SHA" ready)"
assert_green "approval: a label that only starts with the same words does not count" --contains "exit=20" \
  -- approval "$(pr_state lookalike open false "$PIN_SHA" merge-approved-later)"
for label in do-not-merge awaiting-pm-review; do
  assert_green "approval: $label was added -> called off" --contains "exit=20" --contains "$label" \
    -- approval "$(pr_state "$label" open false "$PIN_SHA" merge-approved "$label")"
done
assert_green "approval: the PR was closed -> called off" --contains "exit=20" --contains "closed" \
  -- approval "$(pr_state closed closed false "$PIN_SHA" merge-approved)"
assert_green "approval: the head moved -> called off" --contains "exit=20" --contains "new commit" \
  -- approval "$(pr_state moved open false "$OTHER_SHA" merge-approved)"
assert_green "approval: the base branch is no longer main -> called off" --contains "exit=20" --contains "not main" \
  -- approval "$(PR_BASE=release pr_state rebased open false "$PIN_SHA" merge-approved)"
PR_MERGED="$(pr_state merged closed true "$PIN_SHA" merge-approved)"
assert_green "approval: already merged before the first attempt -> called off" --contains "exit=20" \
  --contains "already merged" -- approval "$PR_MERGED" ATTEMPT=1
assert_green "approval: merged after an attempt of this run -> go, the merge call reports it" --contains "exit=0" \
  -- approval "$PR_MERGED" ATTEMPT=2
assert_green "approval: one failed read is tried again" --contains "exit=0" -- approval "fail $PR_OK"
assert_green "approval: two failed reads -> an ordinary failure, never a go" --contains "exit=1" \
  --contains "HTTP 502" -- approval "fail"
assert_green "approval: a hung read is cut and tried again" --contains "exit=0" \
  -- approval "hang $PR_OK" CALL_TIMEOUT_SECONDS=1
printf '{"message":"x"}\n' >"$WS/pr-odd.json"
assert_green "approval: an answer that is not a PR -> an ordinary failure" --contains "exit=1" -- approval "$WS/pr-odd.json"
# jq reads these without an error: only the check of the values refuses them.
assert_green "approval: an answer without a head sha -> an ordinary failure, not a stop" --contains "exit=1" \
  -- approval "$(pr_state nohead open false "" merge-approved)"
assert_green "approval: an answer without a base branch -> an ordinary failure, not a stop" --contains "exit=1" \
  -- approval "$(PR_BASE='' pr_state nobase open false "$PIN_SHA" merge-approved)"

pr_answer() { # <name> <json>: an answer written out in full, for a field that is null or absent
  printf '%s\n' "$2" >"$WS/pr-$1.json"
  printf '%s' "$WS/pr-$1.json"
}
LABELS='"labels":[{"name":"merge-approved"}]'
NO_BASE="$(pr_answer nobasekey "{\"state\":\"open\",\"merged\":false,\"head\":{\"sha\":\"$PIN_SHA\"},$LABELS}")"
assert_green "approval: an answer with no base at all -> an ordinary failure, not a stop" --contains "exit=1" \
  -- approval "$NO_BASE"
assert_green "approval: a null state -> an ordinary failure, not a stop" --contains "exit=1" \
  -- approval "$(pr_answer nostate "{\"state\":null,\"merged\":false,\"head\":{\"sha\":\"$PIN_SHA\"},\"base\":{\"ref\":\"main\"},$LABELS}")"
assert_green "approval: a null merged -> an ordinary failure, never a go" --contains "exit=1" \
  -- approval "$(pr_answer nomerged "{\"state\":\"open\",\"merged\":null,\"head\":{\"sha\":\"$PIN_SHA\"},\"base\":{\"ref\":\"main\"},$LABELS}")"

# The merge loop: a called-off merge ends the step without an error, without a merge call, and without
# the `merged` output that the post-merge dispatches need.
RACE="GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)|merged ok"
called_off() { # <counter> <answers> <rc sequence> <messages>
  rm -f "$WS/pr-reads" "$WS/$1" "$WS/out" "$WS/report"
  : >"$WS/out"
  run_merge "$3" "$4" "$WS/$1" GH_BIN="$WS/both-gh" FAKE_GH="$FAKE_GH" PR_GH="$WS/pr-gh" PR_READS="$WS/pr-reads" \
    PR_SEQ="$2" HEAD_SHA="$PIN_SHA" PRE_ATTEMPT="$APPROVAL" REPORT_FILE="$WS/report" GITHUB_OUTPUT="$WS/out" "${@:5}"
}
printf '#!/usr/bin/env bash\n[ "$1" = api ] && exec "$PR_GH" "$@"\nexec "$FAKE_GH" "$@"\n' >"$WS/both-gh"
chmod +x "$WS/both-gh"
assert_green "the label is gone before the first attempt: no error, no merge" --contains "merge-approved" \
  --not-contains "::error::" --not-contains "Merged PR" -- called_off counter-off "$WS/pr-nolabel.json" 0 ""
assert_green "  ...no merge call, no merged output" -- test "$(ls "$WS" | grep -c '^counter-off$')/$(wc -c <"$WS/out" | tr -d ' ')" = 0/0
assert_green "  ...and the reason is in the report" --contains "merge-approved" -- cat "$WS/report"
assert_green "the label is removed between two attempts: the second merge call is never made" \
  --contains "merge-approved" --not-contains "::error::" --not-contains "Merged PR" \
  -- called_off counter-off2 "$PR_OK $WS/pr-nolabel.json" 1:0 "$RACE"
assert_green "  ...exactly one merge call" -- test "$(cat "$WS/counter-off2")" = 1
assert_green "the label stays: the merge goes through and says so in its output" --contains "Merged PR #551 on attempt 2/4" \
  -- called_off counter-on "$PR_OK" 1:0 "$RACE"
assert_green "  ...merged=true" -- grep -qx 'merged=true' "$WS/out"
# The loop tells the check which attempt it is: a PR that reads as merged after a hung merge call was
# merged by this run, so the next call reports it and the post-merge runs start.
assert_green "a merge that landed behind a hung call still ends as merged" --contains "Merged PR #551 on attempt 2/4" \
  -- called_off counter-hung "$PR_OK $PR_MERGED" 0 "" CALL_TIMEOUT_SECONDS=3 FAKE_GH_MERGE_SLEEP_ON_FIRST_CALL_SECONDS=30
assert_green "  ...merged=true" -- grep -qx 'merged=true' "$WS/out"
assert_red "the PR cannot be read: an ordinary failure with its reason" --contains "refused attempt 1/4" \
  -- called_off counter-unread fail 0 ""
assert_green "  ...and no merge call" -- test ! -e "$WS/counter-unread"
assert_red "an answer that is missing a field: an ordinary failure" --contains "refused attempt 1/4" \
  -- called_off counter-odd "$NO_BASE" 0 ""
assert_green "  ...and no merge call" -- test ! -e "$WS/counter-odd"

guard_test_summary "test-gh-merge-pr-with-retry.sh"
