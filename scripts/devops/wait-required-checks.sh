#!/usr/bin/env bash
# wait-required-checks.sh — waits until every required context is green ON ONE COMMIT (HEAD_SHA),
# for auto-merge-on-label.yml and owner-verdict-merge.yml (task-audit-hardening §M2). It reads
# `commits/HEAD_SHA/check-runs`, not `gh pr checks <number>`: the latter follows the PR's CURRENT
# head, so a push during the wait would be judged instead of the commit the merge is pinned to
# (`--match-head-commit`). The context list comes from resolve-required-checks.sh.
#
# A context is satisfied when its latest GitHub Actions check run (app id 15368, the app that
# branch protection pins every required context to; runs of other apps are ignored) on
# HEAD_SHA is completed with success / skipped / neutral. Only check runs of workflow runs started
# by a `pull_request` or `pull_request_target` event count (`actions/runs?head_sha=`, joined on the
# check suite id); runs of other events are not read. Any other completed conclusion fails at
# once. A context with no run yet, or a run in progress, is pending — and pending at the timeout is
# a failure: a missing check is never read as a green one. A failed or unparseable API read (either
# list) is transient (the next poll retries it), never a pass.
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
# Only check runs of the suites in $suites count (workflow runs of HEAD_SHA started by a
# pull_request or pull_request_target event; a re-run keeps its event). A run without started_at
# has not started yet, so it sorts as the newest and reads as pending.
# shellcheck disable=SC2016 # a jq program: $runs / $ctx / $suites are jq variables
EVAL='
  ($runs | map(select(.app_id == 15368 and (.suite as $s | any($suites[]; . == $s))))) as $r
  | $ctx[] as $c
  | ($r | map(select(.name == $c)) | sort_by(.started_at // "9999") | last) as $run
  | if $run == null then "pending \($c) (no run on this commit)"
    elif $run.status != "completed" then "pending \($c) (\($run.status))"
    elif ($run.conclusion | IN("success", "skipped", "neutral")) then "pass \($c)"
    else "fail:\($run.conclusion) \($c)" end'

# read_failed <what> [detail]: a failed poll; the WARN line carries the first error line (not a
# data line of an earlier page: a `{...}` object or a bare suite id), escaped as workflow command data.
read_failed() {
  local first
  first=$(printf '%s\n' "${2:-$_TIMEOUT_OUT}" | tr -d '\r' | grep -v -m1 -E '^(\{|[0-9]+$)' | cut -c1-200)
  first=${first//%/%25}
  lines="WARN: $1 read failed this poll (rc=$_TIMEOUT_RC: ${first:-no output}) — treated as transient"
}

# poll: sets $lines; returns 1 when a read failed (never an empty filter that passes).
poll() {
  local suites runs
  # Check runs first: every suite they name already exists when the workflow runs are read next.
  run_with_timeout "$CALL_TIMEOUT_SECONDS" "$GH_BIN" api --paginate \
    "repos/$REPO/commits/$HEAD_SHA/check-runs?per_page=100&filter=latest" \
    --jq '.check_runs[] | {name, status, conclusion, started_at, app_id: .app.id, suite: .check_suite.id}'
  [ "$_TIMEOUT_RC" -eq 0 ] || { read_failed check-runs; return 1; }
  runs=$(printf '%s\n' "$_TIMEOUT_OUT" | jq -s . 2>&1) || { read_failed check-runs "$runs"; return 1; }
  run_with_timeout "$CALL_TIMEOUT_SECONDS" "$GH_BIN" api --paginate \
    "repos/$REPO/actions/runs?head_sha=$HEAD_SHA&per_page=100" \
    --jq '.workflow_runs[] | select(.event == "pull_request" or .event == "pull_request_target") | .check_suite_id'
  [ "$_TIMEOUT_RC" -eq 0 ] || { read_failed workflow-runs; return 1; }
  suites=$(printf '%s\n' "$_TIMEOUT_OUT" | jq -s 'if all(type == "number") then . else error("not a check suite id") end' 2>&1) ||
    { read_failed workflow-runs "$suites"; return 1; }
  lines=$(jq -nr --argjson runs "$runs" --argjson ctx "$ctx_json" --argjson suites "$suites" "$EVAL" 2>&1) ||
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
