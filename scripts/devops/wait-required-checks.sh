#!/usr/bin/env bash
# wait-required-checks.sh — waits until every required context is green ON ONE COMMIT (HEAD_SHA),
# for auto-merge-on-label.yml and owner-verdict-merge.yml (task-audit-hardening §M2). It reads
# `commits/HEAD_SHA/check-runs`, not `gh pr checks <number>`: the latter follows the PR's CURRENT
# head, so a push during the wait would be judged instead of the commit the merge is pinned to
# (`--match-head-commit`). The context list comes from resolve-required-checks.sh.
#
# A context is satisfied when, on HEAD_SHA, EVERY workflow that reports it is green: both its latest
# GitHub Actions check run and the check run of its newest workflow run are completed with success /
# skipped / neutral (app id 15368, the app that branch protection pins every required context to; runs
# of other apps are ignored). A newer run of the same workflow replaces its older result; a run of
# another workflow never does. Only check runs of workflow runs started by a `pull_request` or
# `pull_request_target` event count (`actions/runs?head_sha=`, joined on the check suite id); runs of
# other events do not count. Any other completed conclusion fails at once. Pending: a context with no
# run yet, a GitHub Actions check run of that name whose workflow run is not in the runs list (of any
# event; checks of other apps have no run and are ignored), a check run that is not completed or names no
# conclusion, a newer run without its check run,
# and a check run older than the last start of its unfinished run (a re-run keeps the run's id, the
# checks of the earlier attempt stay listed until the new ones exist). Pending at the timeout is a
# failure: a missing check is never read as a green one.
# The unlisted-run rule comes before the failure rules on purpose: that run may be the one that
# replaces a failed result. A run that never gets listed (deleted) therefore holds the context until
# the timeout, also beside a failed listed check.
# Every workflow run that should report the context counts, not only the check run that started last:
# a label starts Flow Gate again, a queued check run carries its CREATION time as started_at, and so
# it used to sort behind an older green one; GitHub then refused the merge (#1565, #1576). A failed or
# unparseable API read (either list) is transient (the next poll retries it), never a pass.
# Env: REPO, HEAD_SHA, REQUIRED_CONTEXTS (one per line), REPORT_FILE (optional), GH_BIN (default
#      gh), INTERVAL_SECONDS (15), TIMEOUT_SECONDS (600), CALL_TIMEOUT_SECONDS (60).
# Exit: 0 all satisfied; 1 a failure, a timeout, or bad input.
# Tests: scripts/devops/tests/test-wait-required-checks.sh.
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/run-with-timeout.sh
. "$SCRIPT_DIR/lib/run-with-timeout.sh"

: "${REPO:?}" "${HEAD_SHA:?}" "${REQUIRED_CONTEXTS:?}"
GH_BIN="${GH_BIN:-gh}"
INTERVAL_SECONDS="${INTERVAL_SECONDS:-15}"
TIMEOUT_SECONDS="${TIMEOUT_SECONDS:-600}"
CALL_TIMEOUT_SECONDS="${CALL_TIMEOUT_SECONDS:-60}"
REPORT_FILE="${REPORT_FILE:-/dev/null}"
[[ "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::HEAD_SHA is not a 40-hex sha"; exit 1; }
contexts=$(printf '%s\n' "$REQUIRED_CONTEXTS" | sed '/^[[:space:]]*$/d')
[ -n "$contexts" ] || { echo "::error::REQUIRED_CONTEXTS is empty — refusing to guess"; exit 1; }
ctx_json=$(printf '%s\n' "$contexts" | jq -R . | jq -s .)

# One line per context: "<state> <context>", state = pass | fail:<conclusion> | pending.
# $all = every workflow run of HEAD_SHA. Only check runs of the suites in $wf count (the runs started by a
# pull_request or pull_request_target event; a re-run keeps its event). $unlisted = Actions check runs of the
# context whose run is not listed: they can belong to a newer run, so they are never skipped. $same = the runs of the workflows that report
# the context, each with its own check run of that name ($check, null = none yet); $flows = the same runs
# grouped by workflow, oldest first.
# A check run without started_at has not started yet, so it sorts as the newest and reads as pending.
# A finished re-run of only the failed jobs keeps the old started_at on the checks of the other jobs, so
# the age of a check matters only while its run is not completed.
# shellcheck disable=SC2016 # a jq program: $runs / $ctx / $all are jq variables
EVAL='
  def newest: sort_by(.started_at // "9999") | last;
  ($all | map(select(.event | IN("pull_request", "pull_request_target")))) as $wf
  | $ctx[] as $c
  | ($runs | map(select(.app_id == 15368 and .name == $c and (.suite as $s | any($wf[]; .suite == $s))))) as $r
  | ($wf | map(select(.suite as $s | any($r[]; .suite == $s)) | .workflow)) as $reporting
  | ($wf | map(select(.workflow | IN($reporting[])))
      | map(. as $w | . + {check: ($r | map(select(.suite == $w.suite)) | newest)})) as $same
  | ($same | group_by(.workflow) | map(sort_by(.id))) as $flows
  | ($r | map(select(.status != "completed"))) as $running
  | ($runs | map(select(.app_id == 15368 and .name == $c and (.suite as $s | all($all[]; .suite != $s))))) as $unlisted
  | if $r == [] then "pending \($c) (no run on this commit)"
    elif $running != [] then "pending \($c) (\($running[0].status // "no status"))"
    elif $unlisted != [] then "pending \($c) (its workflow run is not listed yet)"
    elif any($same[]; .check != null and .status != "completed" and .check.started_at < .started)
      then "pending \($c) (its run was started again)"
    elif any($same[]; .check == null and .status != "completed") then "pending \($c) (a new run has not reported it yet)"
    elif any($flows[]; last.check == null) then "pending \($c) (the newest run did not report it)"
    else ($flows | map(last.check, (map(.check | values) | newest)) | map(.conclusion)) as $results
      | ($results | map(select(IN("success", "skipped", "neutral") | not))) as $bad
      | if any($results[]; . == null) then "pending \($c) (completed without a conclusion)"
        elif $bad == [] then "pass \($c)"
        else "fail:\($bad[0]) \($c)" end
    end'

# read_failed <what> [detail]: a failed poll; the WARN line carries the first error line (not a
# data line of an earlier page, a `{...}` object), escaped as workflow command data.
read_failed() {
  local first
  first=$(printf '%s\n' "${2:-$_TIMEOUT_OUT}" | tr -d '\r' | grep -v -m1 -E '^\{' | cut -c1-200)
  first=${first//%/%25}
  lines="WARN: $1 read failed this poll (rc=$_TIMEOUT_RC: ${first:-no output}) — treated as transient"
}

# poll: sets $lines; returns 1 when a read failed (never an empty filter that passes).
poll() {
  local wf runs
  # Check runs first: every suite they name already exists when the workflow runs are read next, and
  # a workflow run that starts in between is seen without its check run, which reads as pending.
  run_with_timeout "$CALL_TIMEOUT_SECONDS" "$GH_BIN" api --paginate \
    "repos/$REPO/commits/$HEAD_SHA/check-runs?per_page=100&filter=latest" \
    --jq '.check_runs[] | {name, status, conclusion, started_at, app_id: .app.id, suite: .check_suite.id}'
  [ "$_TIMEOUT_RC" -eq 0 ] || { read_failed check-runs; return 1; }
  runs=$(printf '%s\n' "$_TIMEOUT_OUT" | jq -s . 2>&1) || { read_failed check-runs "$runs"; return 1; }
  run_with_timeout "$CALL_TIMEOUT_SECONDS" "$GH_BIN" api --paginate \
    "repos/$REPO/actions/runs?head_sha=$HEAD_SHA&per_page=100" \
    --jq '.workflow_runs[] | {id, event, status, workflow: .workflow_id, suite: .check_suite_id, started: .run_started_at}'
  [ "$_TIMEOUT_RC" -eq 0 ] || { read_failed workflow-runs; return 1; }
  wf=$(printf '%s\n' "$_TIMEOUT_OUT" | jq -s 'def str: type == "string";
      if all(.[]; (.id, .workflow, .suite | type == "number") and (.event | str)
        and ((.event | IN("pull_request", "pull_request_target") | not) or (.status, .started | str)))
      then . else error("not a workflow run") end' 2>&1) ||
    { read_failed workflow-runs "$wf"; return 1; }
  lines=$(jq -nr --argjson runs "$runs" --argjson ctx "$ctx_json" --argjson all "$wf" "$EVAL" 2>&1) ||
    { read_failed check-runs "$lines"; return 1; }
}

deadline=$(($(date +%s) + TIMEOUT_SECONDS))
while :; do
  if poll; then
    printf '%s\n' "$lines" >"$REPORT_FILE"
    if printf '%s\n' "$lines" | grep -q '^fail'; then
      echo "::error::a required check failed on $HEAD_SHA:"
      printf '%s\n' "$lines"
      exit 1
    fi
    if ! printf '%s\n' "$lines" | grep -qv '^pass'; then
      printf '%s\n' "$lines"
      echo "all required checks are green on $HEAD_SHA"
      exit 0
    fi
  else
    printf '%s\n' "$lines" >"$REPORT_FILE"
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::error::required checks not all green on $HEAD_SHA after ${TIMEOUT_SECONDS}s:"
    printf '%s\n' "$lines"
    exit 1
  fi
  sleep "$INTERVAL_SECONDS"
done
