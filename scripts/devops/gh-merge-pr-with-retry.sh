#!/usr/bin/env bash
# gh-merge-pr-with-retry.sh — squash-merges a PR, retrying ONLY the harmless
# "another merge landed on main a moment ago" race, never the "you are not
# allowed to merge this" case (backlog item 103, task-infra-honest-ci-verdicts,
# 2026-08-18).
#
# WHY: 2026-08-17, six PRs got `merge-approved` back to back. Five squashed
# within 40 seconds. The sixth hit
#   GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)
# — it landed in the exact window a sibling merge was rewriting main a
# moment earlier. Nothing about the sixth PR itself was wrong: re-adding
# `merge-approved` re-ran this workflow and it squashed on the very first
# try. That is retry-worthy — a blind, momentary race with the merge
# target, not a verdict about the PR.
#
# It is NOT the same class of error as
#   GraphQL: the base branch policy prohibits the merge (mergePullRequest)
# (backlog item 40 / PR #503's failure mode — a required check genuinely
# missing or not yet green). THAT one gets ONE delayed retry, never the
# whole budget: spending the budget re-asks a question whose answer stays
# no. One retry is there because the refusal can also be stale: on PR #1127
# it came one second after all five required checks were confirmed green, and
# the same merge went through minutes later with nothing changed (backlog 336).
#
# Distinguish PURELY BY THE ERROR TEXT `gh pr merge` prints, not by exit
# code — `gh` exits non-zero for both cases alike; there is no separate
# code for "transient race" vs "policy refusal". Explicitly enumerated
# below:
#   RETRY:      "Base branch was modified" (GitHub's own GraphQL message;
#               the transient race above).
#   RETRY ONCE: "the base branch policy prohibits the merge" (branch
#               protection not satisfied, or not caught up yet).
#   FAIL FAST:  anything else. An unrecognized error is exactly the case
#               where blind retrying is LEAST justified — better to name it
#               and stop than to spend the retry budget guessing.
#
# CASE-INSENSITIVE ON PURPOSE (review round, PR #558): both patterns are
# matched against a lower-cased copy of the error text. GitHub does not
# publish a stability guarantee on GraphQL error message casing, and the
# two ways this can go wrong are NOT symmetric — a case-sensitive match
# failing on the RETRY pattern just makes an occasional merge fail once and
# need a manual re-label (annoying, visible, matches today's actual bug);
# failing on the policy pattern loses the named reason. Lower-casing both
# the haystack and the needles once, instead of relying on bash's
# `nocasematch` shell option (a global, easy-to-forget-to-scope toggle),
# keeps the fix local to the two comparisons that need it.
#
# THE CALL ITSELF IS TIMEOUT-WRAPPED (review round 2, PR #558): a hung
# `gh pr merge` (network stall, GitHub API slowness) used to have NO cap —
# this script would just sit inside the `run:` step until GitHub Actions'
# own default 6-HOUR job timeout finally killed it. That is the exact
# failure mode this whole task exists to close, only worse than the
# original bug: `merge-approved` stays on the PR, the job is red for hours
# without ever finishing, and PR #542's "Explain why auto-merge did not
# complete" step — the loud, named-reason signal — NEVER FIRES, because it
# only runs once THIS step reaches a terminal outcome. A silent hang here
# defeats the very mechanism built to prevent silent hangs.
#
# CALL_TIMEOUT_SECONDS default is 60 — reasoning is about ONE call's
# reasonable latency, not the job's lifetime: `gh pr merge` is a single
# synchronous GraphQL mutation, and this repo's own
# wait-required-checks.sh already treats 60s as a reasonable cap
# for a comparable single `gh` API round-trip (see CALL_TIMEOUT_SECONDS
# there) — reusing the same number keeps one convention instead of two
# guesses about what "too slow" means for this API.
#
# A TIMED-OUT CALL IS RETRIED, not failed fast — deliberately, and this is
# NOT the same branch as the "Base branch was modified" race (a timeout has
# no GraphQL error text to match; `gh` was killed before it could print
# one). The tradeoff considered: retrying costs more wall-clock time per
# hang (argument against); but a hang is, by nature, MORE likely to be
# transient (network blip, momentary GitHub slowness) than a deterministic
# policy answer is to change on a retry (argument for) — and because each
# attempt is now individually capped at CALL_TIMEOUT_SECONDS, retrying a
# hang is bounded, not unbounded: worst case is
# MAX_ATTEMPTS × CALL_TIMEOUT_SECONDS + (MAX_ATTEMPTS-1) × RETRY_SLEEP_SECONDS
# (≈4 minutes at the defaults below, plus 30 s after a policy refusal, the
# time of PRE_ATTEMPT before each attempt, and up to OUTCOME_TIMEOUT_SECONDS
# for one read of the PR after a last hung attempt) — a fixed, small ceiling, a
# world away from the 6-hour ceiling this fix removes. A hung call is NEVER
# read as "the base branch policy prohibits the merge": it has no error
# text at all, so it cannot fall into that `case` pattern by accident
# (see the dedicated `$rc -eq 124` branch below, checked BEFORE the
# text-matching `case`).
#
# Env:
#   REPO           owner/repo (required)
#   PR_NUMBER      pull request number (required)
#   GH_BIN         gh binary to invoke (default: gh) — tests point this at
#                  tests/lib/fake-gh.sh.
#   MAX_ATTEMPTS   total attempts including the first (default: 4)
#   RETRY_SLEEP_SECONDS  pause between retryable attempts (default: 5)
#   POLICY_RETRY_SLEEP_SECONDS  pause before the single retry of a policy
#                  refusal (default: 30)
#   CALL_TIMEOUT_SECONDS  cap on a SINGLE `gh pr merge` invocation
#                  (default: 60) — see "THE CALL ITSELF IS TIMEOUT-WRAPPED"
#                  above.
#   OUTCOME_TIMEOUT_SECONDS  cap on the one read of the PR after the last attempt hung: that call
#                  may have merged without an answer (default: 20)
#   MATCH_HEAD     optional 40-hex sha. When set, the merge is pinned to it
#                  (`--match-head-commit`): GitHub refuses the merge if the PR
#                  head moved after the caller verified it, and that refusal is
#                  an unrecognized error, so it fails fast. Both merge workflows
#                  set it (task-audit-hardening §M2). Unset = no pin.
#   PRE_ATTEMPT    optional scripts (paths separated by spaces), each run with bash, in this
#                  order, before EVERY attempt, the first included, with ATTEMPT = the
#                  number of the attempt. The first one that exits non-zero stops the loop
#                  with no merge call: exit code 20 means the PR no longer asks for this
#                  merge (exit 0 here, no `merged` output), any other code is a failure
#                  (exit 1). Both merge workflows pass wait-required-checks.sh (a required
#                  check that started again is waited for) and, after it, the script that
#                  reads the approval closest to the merge: merge-approval-recheck.sh (the
#                  label) or owner-verdict-recheck.sh (the verdict). Unset = no check.
#   REPORT_FILE    optional file. After every stop it holds the reason, with the output of the
#                  check that refused or the error of the last merge call, for the PR
#                  comment of the calling workflow. "pass" lines and backticks are taken out,
#                  and the PRE_ATTEMPT scripts cannot write to it.
#   GITHUB_OUTPUT  optional. `merged=true` is written to it after a merge, and only then: a
#                  caller that acts on the merge reads this output, not the exit code.
#
# Exit codes:
#   0  merged (first try, after a retry, or the last call hung and the read after it says
#      merged), or called off by a PRE_ATTEMPT script (code 20).
#   1  gave up — either a non-retryable error (fails on the FIRST attempt),
#      a policy refusal that its one retry did not clear, or a retryable condition (the base-branch race, or a hung call) kept
#      recurring past MAX_ATTEMPTS. After a last hung call REPORT_FILE says one of two things:
#      the read says not merged, or the outcome is unknown.
#
# The callers read the exit code (the outcome of their merge step), the `merged` output and, when
# nothing was merged, REPORT_FILE.
#
# Tests: scripts/devops/tests/test-gh-merge-pr-with-retry.sh
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/run-with-timeout.sh
. "$SCRIPT_DIR/lib/run-with-timeout.sh"

REPO="${REPO:?REPO env var required (owner/repo)}"
PR_NUMBER="${PR_NUMBER:?PR_NUMBER env var required}"
GH_BIN="${GH_BIN:-gh}"
MAX_ATTEMPTS="${MAX_ATTEMPTS:-4}"
RETRY_SLEEP_SECONDS="${RETRY_SLEEP_SECONDS:-5}"
POLICY_RETRY_SLEEP_SECONDS="${POLICY_RETRY_SLEEP_SECONDS:-30}"
CALL_TIMEOUT_SECONDS="${CALL_TIMEOUT_SECONDS:-60}"
OUTCOME_TIMEOUT_SECONDS="${OUTCOME_TIMEOUT_SECONDS:-20}"
MATCH_HEAD="${MATCH_HEAD:-}"
PRE_ATTEMPT="${PRE_ATTEMPT:-}"
REPORT_FILE="${REPORT_FILE:-/dev/null}"
CALLED_OFF=20

# report <reason> [detail]: the callers put REPORT_FILE into a code block of a PR comment, so it holds
# no backtick, and no "pass" line of the check that refused.
report() {
  printf '%s\n' "$1" ${2:+"$2"} | sed -e 's/^::error:://' -e '/^pass /d' | tr '`' "'" >"$REPORT_FILE"
}

# give_up <reason> [detail]: a failed merge. Says why in the log and in REPORT_FILE.
give_up() {
  echo "::error::$1"
  [ -z "${2:-}" ] || printf '%s\n' "$2"
  report "$@"
  exit 1
}

# merged_and_exit: the only place that says `merged` to the caller.
merged_and_exit() {
  echo "Merged PR #$PR_NUMBER on attempt $attempt/$MAX_ATTEMPTS."
  [ -z "${GITHUB_OUTPUT:-}" ] || echo "merged=true" >>"$GITHUB_OUTPUT"
  exit 0
}

pin=()
if [ -n "$MATCH_HEAD" ]; then
  case "$MATCH_HEAD" in
    *[!0-9a-f]*) give_up "MATCH_HEAD is not a 40-hex sha — refusing to merge." ;;
  esac
  [ "${#MATCH_HEAD}" -eq 40 ] || give_up "MATCH_HEAD is not a 40-hex sha — refusing to merge."
  pin=(--match-head-commit "$MATCH_HEAD")
fi

check_out="$(mktemp)"
trap 'rm -f "$check_out"' EXIT
attempt=1
policy_retried=no
last_out=""
while [ "$attempt" -le "$MAX_ATTEMPTS" ]; do
  for check in $PRE_ATTEMPT; do
    ATTEMPT="$attempt" REPORT_FILE=/dev/null bash "$check" 2>&1 | tee "$check_out"
    rc="${PIPESTATUS[0]}"
    if [ "$rc" -eq "$CALLED_OFF" ]; then
      echo "::notice::PR #$PR_NUMBER was not merged: $check ended the merge before attempt $attempt/$MAX_ATTEMPTS."
      report "$(cat "$check_out")"
      exit 0
    fi
    [ "$rc" -eq 0 ] || give_up \
      "the pre-attempt check ($check) refused attempt $attempt/$MAX_ATTEMPTS — not merging." "$(cat "$check_out")"
  done
  run_with_timeout "$CALL_TIMEOUT_SECONDS" "$GH_BIN" pr merge "$PR_NUMBER" --repo "$REPO" --squash --delete-branch ${pin[@]+"${pin[@]}"}
  last_out="$_TIMEOUT_OUT"
  rc="$_TIMEOUT_RC"

  if [ "$rc" -eq 0 ]; then
    printf '%s\n' "$last_out"
    merged_and_exit
  fi

  # A hung call (see "THE CALL ITSELF IS TIMEOUT-WRAPPED" above) has no
  # GraphQL error text to match — checked BEFORE the text-based `case`
  # below so it can never be misread as the policy-refusal branch.
  if [ "$rc" -eq 124 ]; then
    if [ "$attempt" -lt "$MAX_ATTEMPTS" ]; then
      echo "Attempt $attempt/$MAX_ATTEMPTS: 'gh pr merge' did not respond within ${CALL_TIMEOUT_SECONDS}s (hung call, treated as transient) — retrying in ${RETRY_SLEEP_SECONDS}s."
      [ -n "$last_out" ] && printf '%s\n' "$last_out"
      sleep "$RETRY_SLEEP_SECONDS"
      attempt=$((attempt + 1))
      continue
    fi
    # After an earlier attempt the next one finds out; after the last one, ask the PR.
    run_with_timeout "$OUTCOME_TIMEOUT_SECONDS" "$GH_BIN" api "repos/$REPO/pulls/$PR_NUMBER" --jq .merged
    answer=""
    [ "$_TIMEOUT_RC" -ne 0 ] || answer="${_TIMEOUT_OUT//$'\r'/}"
    [ "$answer" != true ] || merged_and_exit
    outcome="the merge's actual outcome is unknown"
    # Only a read that answered may say so; the hung call can still land after it.
    [ "$answer" != false ] || outcome="the PR read right after said it is not merged, though GitHub may still finish that call"
    give_up "gh pr merge did not respond within ${CALL_TIMEOUT_SECONDS}s on any of $MAX_ATTEMPTS attempts — giving up. This is a HUNG CALL (network stall / GitHub API slowness), not a policy refusal and not the base-branch race — $outcome; check the PR and GitHub's status page before re-adding merge-approved."
  fi

  # Bash-3.2 compatible lower-casing (no `${var,,}`, that's bash 4+) — same
  # constraint tests/lib/harness.sh and lib/run-with-timeout.sh
  # already document for this repo's guard scripts.
  last_out_lc="$(printf '%s' "$last_out" | tr '[:upper:]' '[:lower:]')"

  case "$last_out_lc" in
    *"base branch was modified"*)
      if [ "$attempt" -lt "$MAX_ATTEMPTS" ]; then
        echo "Attempt $attempt/$MAX_ATTEMPTS: base branch moved under the merge (transient race) — retrying in ${RETRY_SLEEP_SECONDS}s:"
        printf '%s\n' "$last_out"
        sleep "$RETRY_SLEEP_SECONDS"
        attempt=$((attempt + 1))
        continue
      fi
      give_up "gh pr merge kept hitting the 'Base branch was modified' race after $MAX_ATTEMPTS attempts — giving up. Last error:" "$last_out"
      ;;
    *"the base branch policy prohibits the merge"*)
      if [ "$policy_retried" = no ] && [ "$attempt" -lt "$MAX_ATTEMPTS" ]; then
        policy_retried=yes
        echo "Attempt $attempt/$MAX_ATTEMPTS: refused by branch protection policy — retrying ONCE in ${POLICY_RETRY_SLEEP_SECONDS}s, GitHub can still be catching up with checks that just turned green:"
        printf '%s\n' "$last_out"
        sleep "$POLICY_RETRY_SLEEP_SECONDS"
        attempt=$((attempt + 1))
        continue
      fi
      give_up "gh pr merge was refused by branch protection policy — giving up after $attempt attempt(s). Usually a required check is missing or not green yet, or a review conversation is open. If everything on the PR is green, add merge-approved again. Error:" "$last_out"
      ;;
    *)
      give_up "gh pr merge failed with an unrecognized error (neither the known base-branch-moved race nor the known policy refusal) — not retrying:" "$last_out"
      ;;
  esac
done
