#!/usr/bin/env bash
# test-wait-required-checks.sh — proves scripts/devops/wait-required-checks.sh is GREEN only when every
# required context has a newest check run on HEAD_SHA, from app 15368, in a check suite of a
# `pull_request` / `pull_request_target` workflow run, completed with success / skipped / neutral;
# RED (at once or at the timeout) on a failure, a missing or pending context, an Actions check run whose
# workflow run is not listed, a run of another event or app, a newer run of the same workflow that is not finished, a check older than its restarted run,
# a check that is not green in any one of the workflows that report the name, a check without a status or
# conclusion, and on any failed, hung or unparseable read (task-audit-hardening §M2).
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WAIT="$GUARD_DIR/wait-required-checks.sh"
T="$(guard_test_workspace)"
trap 'rm -rf "$T"' EXIT
HEAD=1111111111111111111111111111111111111111

# The stub answers `gh api <url> ... --jq <expr>` by running the real <expr> with jq over a raw API
# answer file: $RUNS_OUT for actions/runs, the n-th file of $CR_OUT (space separated, the last one
# repeats) for check-runs on the n-th call. RUNS_RC / CR_RC set the exit code (with RUNS_ERR /
# CR_ERR printed; CR_PAGE1 prints that answer's data first, as a later page failing), STUB_SLEEP
# makes every call hang. argv is logged to $STUB_LOG.
STUB="$T/stub-gh"
cat >"$STUB" <<'STUB_EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"${STUB_LOG:-/dev/null}"
[ -z "${STUB_SLEEP:-}" ] || sleep "$STUB_SLEEP"
expr=""; url=""; prev=""
for a in "$@"; do
  [ "$prev" = "--jq" ] && expr="$a"
  case "$a" in repos/*) url="$a" ;; esac
  prev="$a"
done
case "$url" in
  */actions/runs*) [ "${RUNS_RC:-0}" -eq 0 ] || { printf '%s\n' "${RUNS_ERR:-}"; exit "$RUNS_RC"; }
    file="$RUNS_OUT" ;;
  */check-runs*) [ -z "${CR_PAGE1:-}" ] || [ "${CR_RC:-0}" -eq 0 ] || jq -c "$expr" <"$CR_PAGE1"
    [ "${CR_RC:-0}" -eq 0 ] || { printf '%s\n' "${CR_ERR:-}"; exit "$CR_RC"; }
    n=$(($(cat "$CR_COUNT" 2>/dev/null || echo 0) + 1)); echo "$n" >"$CR_COUNT"
    set -- $CR_OUT; [ "$n" -le "$#" ] || n=$#; eval "file=\${$n}" ;;
  *) echo "unexpected url: $url"; exit 9 ;;
esac
jq -c "$expr" <"$file"
STUB_EOF
chmod +x "$STUB"

# Raw API answers. suite 10 = pull_request CI, 20 = pull_request_target Flow Gate, 30 = workflow_dispatch.
cat >"$T/runs.json" <<'EOF'
{"total_count":3,"workflow_runs":[
 {"id":1,"event":"pull_request","name":"CI","status":"in_progress","workflow_id":7,"check_suite_id":10,"run_started_at":"2026-11-28T00:00:00Z"},
 {"id":2,"event":"pull_request_target","name":"Flow Gate","status":"completed","workflow_id":8,"check_suite_id":20,"run_started_at":"2026-11-28T00:00:00Z"},
 {"id":3,"event":"workflow_dispatch","name":"CI","status":"completed","workflow_id":7,"check_suite_id":30,"run_started_at":"2026-11-28T00:00:00Z"}]}
EOF
jq '.workflow_runs[0].check_suite_id = "x"' "$T/runs.json" >"$T/runs-bad.json"
jq 'del(.workflow_runs[0].run_started_at)' "$T/runs.json" >"$T/runs-nostart.json"
# The label started Flow Gate again: suite 40, with $1 as the status of that run.
relabeled() {
  jq --arg s "$1" '.workflow_runs = [{"id":4,"event":"pull_request_target","name":"Flow Gate","status":$s,
    "workflow_id":8,"check_suite_id":40,"run_started_at":"2026-11-28T00:00:00Z"}] + .workflow_runs' "$T/runs.json" >"$T/runs-relabeled-$1.json"
  printf '%s' "$T/runs-relabeled-$1.json"
}

# cr <file> <run>...: a check-runs answer; run = name|status|conclusion|started_at|app|suite
cr() {
  local out="$T/$1" sep="" r name status concl started app suite
  shift
  printf '{"total_count":%s,"check_runs":[' "$#" >"$out"
  for r in "$@"; do
    IFS='|' read -r name status concl started app suite <<<"$r"
    [ "$status" = null ] || status="\"$status\""
    [ "$concl" = null ] || concl="\"$concl\""
    [ "$started" = null ] || started="\"$started\""
    printf '%s{"name":"%s","status":%s,"conclusion":%s,"started_at":%s,"app":{"id":%s},"check_suite":{"id":%s}}' \
      "$sep" "$name" "$status" "$concl" "$started" "${app:-15368}" "${suite:-10}" >>"$out"
    sep=","
  done
  printf ']}\n' >>"$out"
  printf '%s' "$out"
}
T0=2026-11-28T00:00:00Z
T1=2026-11-28T00:00:01Z
T9=2026-11-28T00:00:09Z
FG_OK="Flow Gate|completed|success|$T0|15368|20"

# wait_checks <check-runs files> [extra env...]: contexts CI + Flow Gate, no wait between polls.
wait_checks() {
  local files="$1"
  shift
  rm -f "$T/cr-count"
  env REPO=acme/crm HEAD_SHA="$HEAD" REQUIRED_CONTEXTS="CI
Flow Gate" GH_BIN="$STUB" RUNS_OUT="$T/runs.json" CR_OUT="$files" CR_COUNT="$T/cr-count" \
    STUB_LOG="$T/wait.log" INTERVAL_SECONDS=0 TIMEOUT_SECONDS=0 "$@" bash "$WAIT"
}

echo "== test-wait-required-checks.sh =="
echo

GREEN="$(cr green "CI|completed|success|$T0" "$FG_OK")"
rm -f "$T/wait.log"
assert_green "all required contexts green on HEAD_SHA -> merge" --contains "all required checks are green" \
  -- wait_checks "$GREEN"
assert_green "it reads commits/<HEAD_SHA>/check-runs and actions/runs?head_sha=<HEAD_SHA>, not the PR's checks" \
  --contains "commits/$HEAD/check-runs" --contains "actions/runs?head_sha=$HEAD" --not-contains "pr checks" \
  -- cat "$T/wait.log"
assert_green "the check-runs read is paginated and asks for the latest run of each name" \
  --contains "--paginate" --contains "filter=latest" -- grep 'check-runs' "$T/wait.log"
assert_green "the workflow runs read is paginated" --contains "--paginate" -- grep 'actions/runs' "$T/wait.log"
assert_green "check runs are read before workflow runs" --contains "check-runs" --not-contains "actions/runs" \
  -- sed -n 1p "$T/wait.log"
assert_green "a pull_request_target run (Flow Gate) counts" --contains "pass Flow Gate" -- wait_checks "$GREEN"
assert_red "a failed required check -> refused" --contains "fail:failure CI" \
  -- wait_checks "$(cr red "CI|completed|failure|$T0" "$FG_OK")"
assert_red "a required context with no run on HEAD_SHA -> not green at the timeout" \
  --contains "pending Flow Gate (no run on this commit)" -- wait_checks "$(cr missing "CI|completed|success|$T0")"
assert_red "a run still in progress -> not green at the timeout" --contains "pending Flow Gate (in_progress)" \
  -- wait_checks "$(cr pending "CI|completed|success|$T0" "Flow Gate|in_progress|null|$T0|15368|20")"
assert_red "a look-alike from another app does not count" --contains "pending Flow Gate (no run on this commit)" \
  -- wait_checks "$(cr otherapp "CI|completed|success|$T0" "Flow Gate|completed|success|$T0|99|20")"

# Newest run decides; skipped / neutral satisfy (as branch protection does); a run not started yet is newest.
assert_green "an older failure and a newer success of one name -> the newer decides (green)" \
  --contains "all required checks are green" \
  -- wait_checks "$(cr rerun-green "CI|completed|success|$T9" "CI|completed|failure|$T1" "$FG_OK")"
assert_red "an older success and a newer failure of one name -> the newer decides (red)" --contains "fail:failure CI" \
  -- wait_checks "$(cr rerun-red "CI|completed|failure|$T9" "CI|completed|success|$T1" "$FG_OK")"
assert_green "skipped and neutral satisfy a required context" --contains "all required checks are green" \
  -- wait_checks "$(cr skip "CI|completed|skipped|$T0" "Flow Gate|completed|neutral|$T0|15368|20")"
assert_red "a cancelled run does not satisfy a required context" --contains "fail:cancelled CI" \
  -- wait_checks "$(cr cancelled "CI|completed|cancelled|$T0" "$FG_OK")"
assert_red "a run without started_at counts as the newest -> pending, never ignored" --contains "pending CI (queued)" \
  -- wait_checks "$(cr nostart "CI|completed|success|$T9" "CI|queued|null|null" "$FG_OK")"

# Event filter (F1): only suites of pull_request / pull_request_target workflow runs count.
assert_red "a green workflow_dispatch run newer than a red pull_request run -> still red" \
  --contains "fail:failure CI" \
  -- wait_checks "$(cr dispatch-newer "CI|completed|success|$T9|15368|30" "CI|completed|failure|$T1|15368|10" "$FG_OK")"
assert_red "only a workflow_dispatch run of a name -> missing" --contains "pending CI (no run on this commit)" \
  -- wait_checks "$(cr dispatch-only "CI|completed|success|$T0|15368|30" "$FG_OK")"
assert_red "a check run whose suite is in no workflow run of HEAD_SHA -> missing" \
  --contains "pending CI (no run on this commit)" \
  -- wait_checks "$(cr unknown-suite "CI|completed|success|$T0|15368|99" "$FG_OK")"
# A check run whose workflow run is not in the runs list yet can belong to a newer run.
assert_red "an older green run, and a check whose run is not listed yet -> pending" \
  --contains "pending CI (its workflow run is not listed yet)" --not-contains "all required checks are green" \
  -- wait_checks "$(cr unlisted-newer "CI|completed|success|$T0" "CI|completed|success|$T9|15368|99" "$FG_OK")"
assert_red "a failed listed check beside a check whose run is not listed -> pending, not a failure yet" \
  --contains "pending CI (its workflow run is not listed yet)" --not-contains "fail:failure CI" \
  -- wait_checks "$(cr unlisted-red "CI|completed|failure|$T0" "CI|completed|success|$T9|15368|99" "$FG_OK")"
assert_green "a check of another app in no workflow run, and a listed workflow_dispatch run, hold nothing back" \
  --contains "all required checks are green" \
  -- wait_checks "$(cr others "CI|completed|success|$T0" "CI|completed|failure|$T9|777|99" \
    "CI|completed|failure|$T9|15368|30" "$FG_OK")"
assert_red "the workflow runs list read fails -> a failed poll, not an empty filter" \
  --contains "workflow-runs read failed" --contains "HTTP 502" --not-contains "all required checks are green" \
  -- wait_checks "$GREEN" RUNS_RC=1 RUNS_ERR="gh: Server Error (HTTP 502)"
assert_red "the workflow runs list is unparseable -> a failed poll" --contains "workflow-runs read failed" \
  -- wait_checks "$GREEN" RUNS_OUT="$T/runs-bad.json"

# The label starts Flow Gate again (runs of one workflow on one commit). Suite 40 is the newest run.
QUEUED_RUNS="$(relabeled queued)"
DONE_RUNS="$(relabeled completed)"
assert_red "a newer Flow Gate run that has no check run yet -> pending, the older green one is not enough" \
  --contains "pending Flow Gate (a new run has not reported it yet)" --not-contains "all required checks are green" \
  -- wait_checks "$GREEN" RUNS_OUT="$QUEUED_RUNS"
assert_red "a newer Flow Gate check run is queued since before the older one started -> pending" \
  --contains "pending Flow Gate (queued)" --not-contains "all required checks are green" \
  -- wait_checks "$(cr relabel-queued "CI|completed|success|$T0" "Flow Gate|completed|success|$T9|15368|20" \
    "Flow Gate|queued|null|$T1|15368|40")" RUNS_OUT="$QUEUED_RUNS"
assert_red "an older Flow Gate run is still running next to a newer green one -> pending" \
  --contains "pending Flow Gate (in_progress)" \
  -- wait_checks "$(cr older-running "CI|completed|success|$T0" "Flow Gate|in_progress|null|$T1|15368|20" \
    "Flow Gate|completed|success|$T9|15368|40")" RUNS_OUT="$DONE_RUNS"
assert_red "the newest Flow Gate run ended without the check -> not green" \
  --contains "pending Flow Gate (the newest run did not report it)" -- wait_checks "$GREEN" RUNS_OUT="$DONE_RUNS"
for concl in failure cancelled; do
  assert_red "the newest Flow Gate run is $concl, an older one started later and is green -> red" \
    --contains "fail:$concl Flow Gate" \
    -- wait_checks "$(cr "newest-$concl" "CI|completed|success|$T0" "Flow Gate|completed|success|$T9|15368|20" \
      "Flow Gate|completed|$concl|$T1|15368|40")" RUNS_OUT="$DONE_RUNS"
done
assert_red "an older run started later and failed, the newest is green -> red" --contains "fail:failure Flow Gate" \
  -- wait_checks "$(cr older-red "CI|completed|success|$T0" "Flow Gate|completed|failure|$T9|15368|20" \
    "Flow Gate|completed|success|$T1|15368|40")" RUNS_OUT="$DONE_RUNS"
assert_red "an old failure waits for the newer run, it does not fail at once" --contains "pending Flow Gate (queued)" \
  --not-contains "a required check failed" \
  -- wait_checks "$(cr old-red-queued "CI|completed|success|$T0" "Flow Gate|completed|failure|$T9|15368|20" \
    "Flow Gate|queued|null|$T1|15368|40")" RUNS_OUT="$QUEUED_RUNS"
RELABEL_OK="$(cr relabel-ok "CI|completed|success|$T0" "$FG_OK" "Flow Gate|completed|success|$T9|15368|40")"
assert_green "the newest Flow Gate run finishes green while the script waits -> merge" \
  --contains "all required checks are green" -- wait_checks "$GREEN $RELABEL_OK" RUNS_OUT="$QUEUED_RUNS" TIMEOUT_SECONDS=30
assert_green "a newer run of a workflow that reports no required check (the merge job itself) is not waited for" \
  --contains "all required checks are green" -- wait_checks "$GREEN" RUNS_OUT="$(
    jq '.workflow_runs = [{"id":5,"event":"pull_request","name":"Auto-Merge on Label","status":"in_progress",
      "workflow_id":9,"check_suite_id":50,"run_started_at":"2026-11-28T00:00:00Z"}] + .workflow_runs' "$T/runs.json" >"$T/runs-self.json"
    printf '%s' "$T/runs-self.json"
  )"

# A check counts only when it says that it completed, and with which result.
assert_red "a completed check without a conclusion -> not green" \
  --contains "pending CI (completed without a conclusion)" --not-contains "pass CI" \
  -- wait_checks "$(cr no-concl "CI|completed|null|$T0" "$FG_OK")"
assert_red "a check without a status -> not green, whatever its conclusion" \
  --contains "pending CI (no status)" --not-contains "pass CI" \
  -- wait_checks "$(cr no-status "CI|null|success|$T0" "$FG_OK")"

# One name reported by two workflows (suite 60 = another pull_request workflow): both must be green.
jq '.workflow_runs = [{"id":6,"event":"pull_request","name":"Other","status":"completed","workflow_id":11,
  "check_suite_id":60,"run_started_at":"2026-11-28T00:00:00Z"}] + .workflow_runs' "$T/runs.json" >"$T/runs-two.json"
for pair in "10 60" "60 10"; do
  read -r first second <<<"$pair"
  assert_red "a name of two workflows: suite $first failed, suite $second is green later -> red" \
    --contains "fail:failure CI" -- wait_checks "$(cr "two-red-$first" "CI|completed|failure|$T1|15368|$first" \
      "CI|completed|success|$T9|15368|$second" "$FG_OK")" RUNS_OUT="$T/runs-two.json"
  assert_red "a name of two workflows: suite $first is not finished, suite $second is green later -> pending" \
    --contains "pending CI (in_progress)" -- wait_checks "$(cr "two-run-$first" "CI|in_progress|null|$T1|15368|$first" \
      "CI|completed|success|$T9|15368|$second" "$FG_OK")" RUNS_OUT="$T/runs-two.json"
done
assert_green "a name of two workflows, both green -> merge" --contains "all required checks are green" \
  -- wait_checks "$(cr two-ok "CI|completed|success|$T1|15368|10" "CI|completed|success|$T9|15368|60" "$FG_OK")" \
  RUNS_OUT="$T/runs-two.json"
assert_green "a newer green run of the SAME workflow replaces its older failure -> merge" \
  --contains "all required checks are green" \
  -- wait_checks "$(cr same-replaced "CI|completed|success|$T0" "Flow Gate|completed|failure|$T1|15368|20" \
    "Flow Gate|completed|success|$T9|15368|40")" RUNS_OUT="$DONE_RUNS"
jq '.workflow_runs = [{"id":6,"event":"pull_request","name":"Other","status":"completed","workflow_id":11,
  "check_suite_id":60,"run_started_at":"2026-11-28T00:00:00Z"},{"id":0,"event":"pull_request","name":"CI",
  "status":"completed","workflow_id":7,"check_suite_id":5,"run_started_at":"2026-11-28T00:00:00Z"}]
  + (.workflow_runs | map(if .id == 1 then .status = "completed" else . end))' "$T/runs.json" >"$T/runs-two-lost.json"
assert_red "a name of two workflows: the newest run of the first did not report it -> pending" \
  --contains "pending CI (the newest run did not report it)" \
  -- wait_checks "$(cr two-lost "CI|completed|success|$T1|15368|5" "CI|completed|success|$T9|15368|60" "$FG_OK")" \
  RUNS_OUT="$T/runs-two-lost.json"

# A re-run keeps the id and the suite of its run; only run_started_at moves. Until its new check exists,
# the check of the earlier attempt is still listed.
restarted() { # <status of the Flow Gate run>
  jq --arg s "$1" '.workflow_runs[1] += {status: $s, run_started_at: "2026-11-28T00:00:09Z"}' "$T/runs.json" \
    >"$T/runs-restarted-$1.json"
  printf '%s' "$T/runs-restarted-$1.json"
}
for status in queued in_progress; do
  assert_red "a run started again ($status) -> its earlier green check is not enough" \
    --contains "pending Flow Gate (its run was started again)" --not-contains "all required checks are green" \
    -- wait_checks "$GREEN" RUNS_OUT="$(restarted "$status")"
done
assert_red "a run started again -> its earlier failure does not fail the wait at once" \
  --contains "pending Flow Gate (its run was started again)" --not-contains "a required check failed" \
  -- wait_checks "$(cr restarted-red "CI|completed|success|$T0" "Flow Gate|completed|failure|$T0|15368|20")" \
  RUNS_OUT="$(restarted queued)"
assert_green "the check of the new attempt is green while other jobs of the run still work -> merge" \
  --contains "all required checks are green" \
  -- wait_checks "$(cr restarted-new "CI|completed|success|$T0" "Flow Gate|completed|success|$T9|15368|20")" \
  RUNS_OUT="$(restarted in_progress)"
assert_green "a finished re-run of the failed jobs keeps the older checks of the other jobs -> merge" \
  --contains "all required checks are green" -- wait_checks "$GREEN" RUNS_OUT="$(restarted completed)"
assert_red "a workflow run without run_started_at -> a failed poll" --contains "workflow-runs read failed" \
  -- wait_checks "$GREEN" RUNS_OUT="$T/runs-nostart.json"
jq '.workflow_runs[0].status = null' "$T/runs.json" >"$T/runs-nostatus.json"
assert_red "a pull_request run without a status -> a failed poll" --contains "workflow-runs read failed" \
  -- wait_checks "$GREEN" RUNS_OUT="$T/runs-nostatus.json"
jq '.workflow_runs[1].status = null' "$T/runs.json" >"$T/runs-nostatus-target.json"
assert_red "a pull_request_target run without a status -> a failed poll" --contains "workflow-runs read failed" \
  -- wait_checks "$GREEN" RUNS_OUT="$T/runs-nostatus-target.json"
# `status` and `run_started_at` are read for pull_request(_target) runs only, so another event may lack them.
jq '.workflow_runs[2].status = null | del(.workflow_runs[2].run_started_at)' "$T/runs.json" >"$T/runs-other-bare.json"
assert_green "another event's run without them does not block the merge" --contains "all required checks are green" \
  -- wait_checks "$GREEN" RUNS_OUT="$T/runs-other-bare.json"

# Read failures and timing (CR-M-4, SR-M-1).
assert_red "the check-runs read fails -> not green; the WARN line names the first error line" \
  --contains "check-runs read failed this poll (rc=1: gh: Not Found (HTTP 404))" \
  -- wait_checks "$GREEN" CR_RC=1 CR_ERR=$'gh: Not Found (HTTP 404)\nsecond line'
assert_red "the WARN line escapes % as workflow command data" --contains "rc=1: 100%25 broken" \
  --not-contains "second line" -- wait_checks "$GREEN" CR_RC=1 CR_ERR=$'100% broken\r\nsecond line'
assert_red "a later page fails after page 1 -> the WARN line holds the error, no page 1 data" \
  --contains "rc=1: gh: Server Error (HTTP 502))" --not-contains '{"name"' \
  -- wait_checks "$GREEN" CR_RC=1 CR_PAGE1="$GREEN" CR_ERR="gh: Server Error (HTTP 502)"
PEND="$(cr poll-pending "CI|in_progress|null|$T0" "$FG_OK")"
assert_green "pending on the first poll, green on the second -> merge" --contains "all required checks are green" \
  -- wait_checks "$PEND $GREEN" TIMEOUT_SECONDS=30
assert_green "  ...and it polled check-runs twice" --contains "2" -- cat "$T/cr-count"
start=$(date +%s)
assert_red "a hung gh is cut by CALL_TIMEOUT_SECONDS -> a failed poll (rc=124)" --contains "rc=124" \
  -- wait_checks "$GREEN" STUB_SLEEP=30 CALL_TIMEOUT_SECONDS=1
elapsed=$(($(date +%s) - start))
assert_green "  ...within seconds, not the hang (${elapsed}s)" -- test "$elapsed" -lt 15

# Input checks.
assert_red "a non-40-hex HEAD_SHA -> refused" --contains "not a 40-hex sha" \
  -- env REPO=acme/crm HEAD_SHA=abc1234 REQUIRED_CONTEXTS=CI GH_BIN="$STUB" bash "$WAIT"
assert_red "empty REQUIRED_CONTEXTS -> refused" --contains "REQUIRED_CONTEXTS is empty" \
  -- env REPO=acme/crm HEAD_SHA="$HEAD" REQUIRED_CONTEXTS=$'\n  \n' GH_BIN="$STUB" bash "$WAIT"

guard_test_summary "test-wait-required-checks.sh"
