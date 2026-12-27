#!/usr/bin/env bash
# test-deploy-alert-decide.sh — proves scripts/devops/deploy-alert-decide.py
# (task-audit-hardening J7) stays silent on a Deploy run superseded on its
# concurrency group, and alerts on a failed run, a job cut by its own
# timeout-minutes (named "(timed out)"), a cancel it cannot prove is supersession,
# and an unreadable job list or annotation (the gh error is printed). Fixture
# shapes are real: supersession from Deploy run 51402124704, a job timeout from
# run 51371263528 (both runs end `cancelled`). `gh` is a fake through GH_CMD.
# Also pins the deploy-alert.yml wiring, with a red mutation per line.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT
native() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }

SCRIPT="$(native "$GUARD_DIR/deploy-alert-decide.py")"
REPO_ROOT="$(cd "$GUARD_DIR/../.." && pwd)"

# Fake gh: `api <path>` -> jobs.json for .../jobs, ann-<id>.json for
# .../check-runs/<id>/annotations; fail-jobs / fail-ann-<id> make the call fail.
cat >"$WS/fake-gh.py" <<'PY'
import os, re, sys
d = os.environ["FAKE_DIR"]
with open(os.path.join(d, "calls.log"), "a", encoding="utf-8") as log:
    log.write(" ".join(sys.argv[1:]) + "\n")
path = sys.argv[2] if sys.argv[1:2] == ["api"] else ""
m = re.search(r"check-runs/(\d+)/annotations(\?|$)", path)
name, fail = ("ann-%s.json" % m.group(1), "fail-ann-" + m.group(1)) if m else ("jobs.json", "fail-jobs")
if path.endswith("/actions/workflows/7/runs?per_page=100"):
    name, fail = "runs.json", "fail-runs"
elif path.endswith("/actions/runs/42"):
    name, fail = "run.json", "fail-run"
if os.path.exists(os.path.join(d, fail)):
    sys.stderr.write("HTTP 403: Resource not accessible by integration\n")
    sys.exit(1)
p = os.path.join(d, name)
sys.stdout.write(open(p, encoding="utf-8").read() if os.path.exists(p) else "[]")
PY

# new_case <name> <jobs json>: sets CASE.
new_case() {
  CASE="$WS/$1"
  mkdir -p "$CASE"
  printf '{"jobs":%s}' "$2" >"$CASE/jobs.json"
}
ann() { printf '%s' "$2" >"$CASE/ann-$1.json"; } # ann <job id> <annotations json>
job() { printf '{"id":%s,"name":"%s","conclusion":"%s"}' "$1" "$2" "$3"; }
decide() { # decide <conclusion> [group]
  : >"$CASE/out.txt"
  RUN_CONCLUSION="$1" RUN_ID=42 REPO=acme/app GROUP="${2:-deploy-production}" \
    GITHUB_OUTPUT="$(native "$CASE/out.txt")" GH_CMD="python3 $(native "$WS/fake-gh.py")" \
    FAKE_DIR="$(native "$CASE")" python3 "$SCRIPT"
  echo "EXIT=$?"
  echo "-- output file:"
  cat "$CASE/out.txt"
}

SUPERSEDED='[{"annotation_level":"failure","message":"Canceling since a higher priority waiting request for deploy-production exists"}]'
TIMEOUT='[{"annotation_level":"failure","message":"The job has exceeded the maximum execution time of 10m0s"},{"annotation_level":"failure","message":"The operation was canceled."}]'
ALL_CANCELLED="[$(job 1 'Build & Push to GHCR' cancelled),$(job 2 'Write .env.production on VPS' cancelled),$(job 3 'Copy compose files to VPS' cancelled),$(job 4 'Deploy Stack on VPS' cancelled),$(job 5 'Post-deploy smoke' cancelled)]"
SMOKE_CUT="[$(job 1 'Build & Push to GHCR' success),$(job 2 'Write .env.production on VPS' success),$(job 3 'Copy compose files to VPS' success),$(job 4 'Deploy Stack on VPS' success),$(job 5 'Post-deploy smoke' cancelled)]"

echo "== test-deploy-alert-decide.sh =="
echo

# ── silent ────────────────────────────────────────────────────────────────────
new_case superseded "$ALL_CANCELLED"
ann 1 "$SUPERSEDED"
assert_green "cancelled, superseded on deploy-production (run 51402124704 shape) -> skip" \
  --contains "result=skip" --contains "EXIT=0" --not-contains "result=failure" -- decide cancelled
new_case success "[]"
assert_green "success -> success, no API read" --contains "result=success" -- decide success
assert_green "success reads nothing" --contains "no API call" -- \
  bash -c "test ! -e '$CASE/calls.log' && echo 'no API call'"

# ── alert ─────────────────────────────────────────────────────────────────────
new_case timeout "$SMOKE_CUT"
ann 5 "$TIMEOUT"
assert_green "cancelled, a job cut by its timeout (run 51371263528 shape) -> failure, named" \
  --contains "result=failure" --contains "failed_legs=Post-deploy smoke (timed out)" -- decide cancelled
new_case timeout-and-superseded "$SMOKE_CUT"
printf '[%s,%s]' "$(sed 's/^\[//; s/\]$//' <<<"$TIMEOUT")" "$(sed 's/^\[//; s/\]$//' <<<"$SUPERSEDED")" >"$CASE/ann-5.json"
assert_green "a timeout beats a supersession annotation in the same run -> failure" \
  --contains "result=failure" --contains "(timed out)" -- decide cancelled
new_case manual "$ALL_CANCELLED"
ann 1 '[{"annotation_level":"failure","message":"The run was canceled by @someone."}]'
assert_green "cancelled with no supersession annotation (manual) -> failure" \
  --contains "result=failure" --contains "not superseded by a newer run" -- decide cancelled
new_case other-group "$ALL_CANCELLED"
ann 1 "$SUPERSEDED"
assert_green "supersession on another concurrency group is not proof -> failure" \
  --contains "result=failure" -- decide cancelled deploy-staging
new_case no-annotation "$ALL_CANCELLED"
assert_green "cancelled, no annotation at all -> failure" --contains "result=failure" -- decide cancelled
new_case jobs-unreadable "[]"
touch "$CASE/fail-jobs"
assert_green "job list unreadable -> failure with the generic leg, the gh error printed" \
  --contains "result=failure" --contains "failed_legs=deploy" \
  --contains "::warning::" --contains "Resource not accessible by integration" -- decide cancelled
new_case ann-unreadable "$ALL_CANCELLED"
ann 1 "$SUPERSEDED"
touch "$CASE/fail-ann-1"
assert_green "annotation unreadable -> failure (supersession unproven)" \
  --contains "result=failure" --contains "Resource not accessible by integration" -- decide cancelled
new_case failed "[$(job 1 'Build & Push to GHCR' success),$(job 4 'Deploy Stack on VPS' failure),$(job 5 'Post-deploy smoke' skipped)]"
assert_green "failure -> failure, the failed job named" \
  --contains "result=failure" --contains "failed_legs=Deploy Stack on VPS" -- decide failure
new_case failed-and-timeout "[$(job 4 'Deploy Stack on VPS' failure),$(job 5 'Post-deploy smoke' cancelled)]"
ann 5 "$TIMEOUT"
assert_green "failure with a timed-out job -> both named" \
  --contains "failed_legs=Deploy Stack on VPS, Post-deploy smoke (timed out)" -- decide failure
new_case run-timed-out "[$(job 5 'Post-deploy smoke' timed_out)]"
assert_green "run conclusion timed_out -> failure, the job named" \
  --contains "result=failure" --contains "failed_legs=Post-deploy smoke (timed out)" -- decide timed_out
new_case superseded-and-failed "[$(job 4 'Deploy Stack on VPS' failure),$(job 5 'Post-deploy smoke' cancelled)]"
ann 5 "$SUPERSEDED"
assert_green "a superseded run with a really failed job -> failure, the job named" \
  --contains "result=failure" --contains "failed_legs=Deploy Stack on VPS" -- decide cancelled
assert_green "annotations are read with per_page=100" --contains "check-runs/5/annotations?per_page=100" -- \
  cat "$CASE/calls.log"
# A run replaced while it waited has no jobs (run 51761818303 shape): only a newer run proves it.
waited() { # waited <case> <run_started_at of the other run> [its id] [its branch]; run 42 waited 10:00 to 10:05
  new_case "$1" "[]"
  printf '{"id":42,"workflow_id":7,"head_branch":"main","run_started_at":"2026-12-25T10:00:00Z","updated_at":"2026-12-25T10:05:00Z"}' >"$CASE/run.json"
  printf '{"workflow_runs":[{"id":42,"head_branch":"main","run_started_at":"2026-12-25T10:00:00Z"},{"id":%s,"head_branch":"%s","run_started_at":"%s"}]}' "${3:-43}" "${4:-main}" "$2" >"$CASE/runs.json"
}
waited zero-jobs 2026-12-25T09:59:00Z
assert_green "cancelled with zero jobs, no newer run -> failure (supersession unproven)" \
  --contains "result=failure" --contains "not superseded by a newer run" --not-contains "::warning::" -- decide cancelled
waited zero-jobs-later 2026-12-25T10:20:00Z
assert_green "cancelled with zero jobs, the newer run came after the cancel -> failure" \
  --contains "result=failure" --not-contains "::warning::" -- decide cancelled
# Runs 38318369847 and 38318370325 started in the same second: the id says which one is newer.
waited zero-jobs-same-second 2026-12-25T10:00:00Z
assert_green "cancelled with zero jobs, a newer run started in the same second -> skip" \
  --contains "result=skip" --not-contains "result=failure" -- decide cancelled
waited zero-jobs-same-second-older 2026-12-25T10:00:00Z 41
assert_green "cancelled with zero jobs, an OLDER run started in the same second -> failure" \
  --contains "result=failure" --not-contains "::warning::" -- decide cancelled
waited zero-jobs-replaced 2026-12-25T10:04:58Z
assert_green "cancelled with zero jobs, a newer run started while it waited -> skip" \
  --contains "result=skip" --contains "EXIT=0" --not-contains "result=failure" -- decide cancelled
# deploy.yml gives a run from another branch its own group, so it replaces nothing.
waited zero-jobs-other-branch 2026-12-25T10:04:58Z 43 feat/x
assert_green "cancelled with zero jobs, the newer run is from another branch -> failure" \
  --contains "result=failure" --not-contains "::warning::" -- decide cancelled
waited zero-jobs-replaced-failed 2026-12-25T10:04:58Z
assert_green "a FAILED run with zero jobs still alerts beside a newer run" --contains "result=failure" -- decide failure
for part in run runs; do
  waited "zero-jobs-lookup-$part" 2026-12-25T10:04:58Z
  touch "$CASE/fail-$part"
  assert_green "cancelled with zero jobs, the $part lookup failed -> failure, the gh error printed" \
    --contains "result=failure" --contains "::warning::" \
    --contains "Resource not accessible by integration" -- decide cancelled
done
new_case ann-not-object "$ALL_CANCELLED"
ann 1 '["Canceling since a higher priority waiting request for deploy-production exists"]'
assert_green "an annotation that is not a JSON object -> failure, read as unreadable" \
  --contains "result=failure" --contains "failed_legs=deploy" --contains "::warning::" \
  --not-contains "Traceback" -- decide cancelled
new_case msg-not-string "$ALL_CANCELLED"
ann 1 '[{"message": ["Canceling since a higher priority waiting request for deploy-production exists"]}]'
assert_green "an annotation message that is not a string -> failure, read as unreadable" \
  --contains "result=failure" --contains "failed_legs=deploy" --contains "not a string" \
  --not-contains "Traceback" -- decide cancelled
new_case crlf-name "[$(job 4 'Deploy\r\nStack' failure)]"
assert_green "CR and LF in a job name do not split the output line" \
  --contains "failed_legs=Deploy  Stack" -- decide failure
assert_green "the output file holds exactly two lines" --contains "lines=2" -- \
  bash -c "echo lines=\$((\$(wc -l <'$CASE/out.txt')))"

# ── refusals ──────────────────────────────────────────────────────────────────
new_case unknown "[]"
assert_red "an unhandled conclusion is an error, not a silent pass" --contains "is not handled" -- \
  env RUN_CONCLUSION=skipped RUN_ID=1 REPO=a/b GROUP=g python3 "$SCRIPT"
assert_red "a missing env value is an error" --contains "missing RUN_ID" -- \
  env RUN_CONCLUSION=cancelled RUN_ID= REPO=a/b GROUP=g python3 "$SCRIPT"

# ── deploy-alert.yml wiring ───────────────────────────────────────────────────
cat >"$WS/wiring.py" <<'PY'
import json, re, sys
alert, deploy = (open(p, encoding="utf-8").read() for p in sys.argv[1:3])
# The group of a main run: the text before the suffix that only another ref gets.
group = re.search(
    r"(?m)^concurrency:\n(?:  .*\n)*?  group: ([\w-]+)"
    r"\$\{\{ github\.ref != 'refs/heads/main' && '-refused' \|\| '' \}\}$", deploy)
allow = re.search(r"contains\(fromJSON\('(\[[^']*\])'\), github\.event\.workflow_run\.event\) &&", alert)
on = re.search(r"(?m)^on:\n((?:  .*\n|[ \t]*\n)*)", deploy)
events = set(re.findall(r"(?m)^  ([a-z_]+):", on.group(1))) if on else set()
checks = {
    "job if admits cancelled": "github.event.workflow_run.conclusion == 'cancelled'" in alert,
    "job if admits timed_out": "github.event.workflow_run.conclusion == 'timed_out'" in alert,
    "job if requires this repository's run": "github.event.workflow_run.head_repository.full_name == github.repository &&" in alert,
    "job if allows exactly deploy.yml's own events": bool(allow) and bool(events) and set(json.loads(allow.group(1))) == events,
    "checks: read": re.search(r"(?m)^      checks: read\b", alert) is not None,
    "decide step runs the script": "run: python3 scripts/devops/deploy-alert-decide.py" in alert,
    "GROUP is deploy.yml's concurrency group": bool(group) and f"GROUP: {group.group(1)}\n" in alert,
    "alert step skips only on skip": "if: steps.decide.outputs.result != 'skip'" in alert,
    "RESULT from decide": "RESULT: ${{ steps.decide.outputs.result }}" in alert,
    "FAILED_LEGS from decide": "FAILED_LEGS: ${{ steps.decide.outputs.failed_legs }}" in alert,
    "fail step keyed on decide": "if: steps.decide.outputs.result == 'failure'" in alert,
    "no stderr discarded": "2>/dev/null" not in alert,
}
bad = [k for k, ok in checks.items() if not ok]
print("wiring checks: %d" % len(checks))
print("FAIL: " + "; ".join(bad) if bad else "OK: wiring")
sys.exit(1 if bad else 0)
PY
ALERT_YML="$REPO_ROOT/.github/workflows/deploy-alert.yml"
DEPLOY_YML="$REPO_ROOT/.github/workflows/deploy.yml"
assert_green "the real deploy-alert.yml is wired" --contains "wiring checks: 12" --contains "OK: wiring" \
  -- python3 "$WS/wiring.py" "$ALERT_YML" "$DEPLOY_YML"
mutate() { # mutate <name> <sed expression>: prints a mutated copy of deploy-alert.yml
  sed "$2" "$ALERT_YML" >"$WS/alert-$1.yml"
  printf '%s' "$WS/alert-$1.yml"
}
for m in \
  "nocancelled|s/github.event.workflow_run.conclusion == 'cancelled' || //" \
  "notimedout|s/ || github.event.workflow_run.conclusion == 'timed_out'//" \
  "norepo|/github.event.workflow_run.head_repository.full_name == github.repository/d" \
  "noevent|/github.event.workflow_run.event) &&/d" \
  "eventmore|s/\"workflow_dispatch\"\]/\"workflow_dispatch\",\"pull_request\"]/" \
  "eventless|s/,\"schedule\"//" \
  "nochecks|/^      checks: read/d" \
  "norun|/run: python3 scripts\/devops\/deploy-alert-decide.py/d" \
  "group|s/GROUP: deploy-production/GROUP: other/" \
  "skipif|s/if: steps.decide.outputs.result != 'skip'/if: always()/" \
  "result|s/RESULT: \${{ steps.decide.outputs.result }}/RESULT: x/" \
  "legs|s/FAILED_LEGS: \${{ steps.decide.outputs.failed_legs }}/FAILED_LEGS: x/" \
  "failif|s/if: steps.decide.outputs.result == 'failure'/if: false/" \
  "devnull|s/run: python3 scripts\/devops\/deploy-alert-decide.py/run: python3 scripts\/devops\/deploy-alert-decide.py 2>\/dev\/null/"; do
  assert_red "wiring mutation ${m%%|*} -> red" --contains "FAIL:" \
    -- python3 "$WS/wiring.py" "$(mutate "${m%%|*}" "${m#*|}")" "$DEPLOY_YML"
done

# deploy.yml gaining an event the allowlist does not name is red too: the two must change together.
sed 's/^  workflow_dispatch:/  workflow_call:\n  workflow_dispatch:/' "$DEPLOY_YML" >"$WS/deploy-more.yml"
assert_red "wiring: deploy.yml with an event the allowlist lacks -> red" --contains "own events" \
  -- python3 "$WS/wiring.py" "$ALERT_YML" "$WS/deploy-more.yml"

guard_test_summary "test-deploy-alert-decide.sh"
