#!/usr/bin/env bash
# test-check-scheduled-workflows.sh — proves scripts/devops/check-scheduled-workflows.py
# (task-audit-hardening F5) opens one alert issue per scheduled workflow that has
# been red for more than 2 days or has stopped running, updates it in place,
# closes it when the workflow is green again, ignores cancelled and skipped runs,
# and fails (touching no issue it could not judge) when a GitHub call fails.
# `gh` is replaced by lib/fake-gh.py through the test-only GH_CMD, so nothing
# here talks to GitHub. The workflow list comes from fixture workflow files.
set -u
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$SELF_DIR/lib/harness.sh"

WS="$(guard_test_workspace)"
trap 'rm -rf "$WS"' EXIT

# Windows python needs C:/ paths inside env values; Linux keeps them as they are.
native() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }
FAKE_GH="$(native "$SELF_DIR/lib/fake-gh.py")"

NOW=1797768000 # 2026-12-20T12:00:00Z
META_OLD='{"state":"active","created_at":"2026-01-01T00:00:00Z"}'
TITLE='Scheduled workflow unhealthy: nightly.yml'

# new_case <name>: a fake repo with a daily `nightly.yml` (schedule) and a
# `manual.yml` (no schedule, must never be queried). Sets CASE.
new_case() {
  CASE="$WS/$1"
  guard_test_fake_repo "$CASE" check-scheduled-workflows.py
  mkdir -p "$CASE/gh"
  cat >"$CASE/.github/workflows/nightly.yml" <<'YML'
name: Nightly
on:
  schedule:
    # a comment inside the block
    - cron: '17 4 * * *'
  workflow_dispatch:
jobs:
  run:
    runs-on: ubuntu-latest
YML
  cat >"$CASE/.github/workflows/manual.yml" <<'YML'
name: Manual
on:
  workflow_dispatch:
jobs:
  run:
    runs-on: ubuntu-latest
YML
  printf '%s' "$META_OLD" >"$CASE/gh/wf-nightly.yml.json"
}

# runs <json>: the scheduled-run list the fake returns for nightly.yml.
runs() { printf '%s' "$1" >"$CASE/gh/runs-nightly.yml.json"; }

check() {
  GITHUB_ACTIONS=true REPO=acme/app ALERT_REPO=acme/telemetry NOW_EPOCH="$NOW" \
    GH_CMD="python3 $FAKE_GH" FAKE_GH_DIR="$(native "$CASE/gh")" \
    python3 "$CASE/scripts/devops/check-scheduled-workflows.py"
}

# check_env <GITHUB_ACTIONS value, "-" = unset> <ALERT_REPO> [args...]: prints EXIT=<code>.
check_env() {
  local ga="$1" alert="$2" rc
  shift 2
  local ga_arg=(-u GITHUB_ACTIONS)
  [ "$ga" = "-" ] || ga_arg=("GITHUB_ACTIONS=$ga")
  env "${ga_arg[@]}" REPO=acme/app ALERT_REPO="$alert" NOW_EPOCH="$NOW" \
    GH_CMD="python3 $FAKE_GH" FAKE_GH_DIR="$(native "$CASE/gh")" \
    python3 "$CASE/scripts/devops/check-scheduled-workflows.py" "$@"
  rc=$?
  echo "EXIT=$rc"
  return "$rc"
}

r() { # r <id> <conclusion> <createdAt>
  printf '{"databaseId":%s,"status":"completed","conclusion":"%s","createdAt":"%s","url":"https://example.invalid/runs/%s"}' "$1" "$2" "$3" "$1"
}

# ── red for more than 2 days ──────────────────────────────────────────────────
new_case red
runs "[$(r 5 failure 2026-12-20T04:17:00Z),$(r 4 failure 2026-12-19T04:17:00Z),$(r 3 cancelled 2026-12-18T05:00:00Z),$(r 2 failure 2026-12-18T04:17:00Z),$(r 1 success 2026-12-17T04:17:00Z)]"
assert_green "red since 2026-12-18 (cancelled run inside the streak ignored) opens an issue" \
  --contains "nightly.yml: red since 2026-12-18T04:17:00Z" \
  --contains "opened issue for nightly.yml" \
  -- check
assert_green "the issue names the workflow and the first red run" \
  --contains "nightly.yml" --contains "https://example.invalid/runs/2" \
  --not-contains "https://example.invalid/runs/3" \
  -- cat "$CASE/gh/created-body.txt"
assert_green "the issue goes to the alert repo with the stable title" \
  --contains "issue create --repo acme/telemetry --title $TITLE" \
  -- cat "$CASE/gh/calls.log"
assert_green "a workflow without schedule: is never queried" \
  --not-contains "manual.yml" \
  -- cat "$CASE/gh/calls.log"

# Same state again, the open issue already carries this exact body: no edit.
python3 -c 'import json,sys; print(json.dumps([{"number":12,"title":sys.argv[1],"body":open(sys.argv[2],encoding="utf-8").read()}]))' \
  "$TITLE" "$CASE/gh/created-body.txt" >"$CASE/gh/issues.json"
rm -f "$CASE/gh/calls.log"
assert_green "an unchanged state leaves the open issue alone" \
  --contains "issue #12 for nightly.yml unchanged" \
  -- check
assert_green "no edit and no second issue on an unchanged state" \
  --not-contains "issue edit" --not-contains "issue create" \
  -- cat "$CASE/gh/calls.log"

# A new red run since: the body changes, the same issue is edited in place.
runs "[$(r 6 failure 2026-12-20T11:00:00Z),$(r 5 failure 2026-12-20T04:17:00Z),$(r 4 failure 2026-12-19T04:17:00Z),$(r 2 failure 2026-12-18T04:17:00Z),$(r 1 success 2026-12-17T04:17:00Z)]"
rm -f "$CASE/gh/calls.log"
assert_green "a changed state edits the open issue in place" \
  --contains "updated issue #12 for nightly.yml" \
  -- check
assert_green "edited, not re-created" \
  --contains "issue edit 12 --repo acme/telemetry" --not-contains "issue create" \
  -- cat "$CASE/gh/calls.log"

# Green again: the open issue is closed.
runs "[$(r 7 success 2026-12-20T11:30:00Z),$(r 6 failure 2026-12-20T11:00:00Z)]"
rm -f "$CASE/gh/calls.log"
assert_green "green again closes the open issue" \
  --contains "closed issue #12 for nightly.yml" \
  -- check
assert_green "closed with a comment" \
  --contains "issue close 12 --repo acme/telemetry --comment" \
  -- cat "$CASE/gh/calls.log"

# ── red inside the 2-day grace ───────────────────────────────────────────────
new_case grace
runs "[$(r 3 failure 2026-12-20T04:17:00Z),$(r 2 failure 2026-12-19T04:17:00Z),$(r 1 success 2026-12-18T04:17:00Z)]"
printf '[{"number":12,"title":"%s","body":"x"}]' "$TITLE" >"$CASE/gh/issues.json"
assert_green "red for 1 day 8 hours is not reported yet; the green run since the alert closes it" \
  --contains "nightly.yml: healthy" --contains "closed issue #12" --not-contains "opened issue" \
  -- check
assert_green "the close comment links the green run, not the newest (red) one" \
  --contains "green again: https://example.invalid/runs/1" --not-contains "runs/3" \
  -- cat "$CASE/gh/calls.log"

# ── timed_out and startup_failure are red; a window with no green at all ─────
new_case timedout
runs "[$(r 3 timed_out 2026-12-20T04:17:00Z),$(r 2 startup_failure 2026-12-19T04:17:00Z),$(r 1 timed_out 2026-12-17T04:17:00Z)]"
assert_green "timed_out / startup_failure streak with no green in the window is red since its oldest run" \
  --contains "nightly.yml: red since 2026-12-17T04:17:00Z" --contains "opened issue for nightly.yml" \
  -- check

# ── cancelled and skipped are neither red nor green ──────────────────────────
new_case skipped
runs "[$(r 3 skipped 2026-12-20T04:17:00Z),$(r 2 cancelled 2026-12-19T04:17:00Z),$(r 1 failure 2026-12-17T04:17:00Z)]"
assert_green "cancelled and skipped on top of an old failure: still red, not green" \
  --contains "nightly.yml: red since 2026-12-17T04:17:00Z" \
  -- check

new_case onlycancelled
runs "[$(r 2 cancelled 2026-12-20T04:17:00Z),$(r 1 skipped 2026-12-19T04:17:00Z)]"
printf '%s' '{"state":"active","created_at":"2026-12-18T00:00:00Z"}' >"$CASE/gh/wf-nightly.yml.json"
printf '[{"number":12,"title":"%s","body":"x"}]' "$TITLE" >"$CASE/gh/issues.json"
assert_green "only cancelled / skipped runs on a workflow younger than interval + 2 days: no verdict" \
  --contains "nightly.yml: no verdict" \
  -- check
assert_green "no verdict neither opens nor closes" \
  --not-contains "issue close" --not-contains "issue create" --not-contains "issue edit" \
  -- cat "$CASE/gh/calls.log"

new_case oldcancelled
runs "[$(r 2 cancelled 2026-12-20T04:17:00Z),$(r 1 skipped 2026-12-19T04:17:00Z)]"
assert_green "only cancelled / skipped runs on an old workflow is unhealthy" \
  --contains "nightly.yml: not running (no scheduled run finished with success or failure" \
  --contains "opened issue for nightly.yml" \
  -- check

# 23 nightly cancelled runs (12-20 back to 11-28) over a success 28 days old.
new_case cancelledstreak
list=""
for day in 20 19 18 17 16 15 14 13 12 11 10 09 08 07 06 05 04 03 02 01; do
  list="$list$(r "1$day" cancelled "2026-12-${day}T04:17:00Z"),"
done
for day in 30 29 28; do
  list="$list$(r "2$day" cancelled "2026-11-${day}T04:17:00Z"),"
done
runs "[$list$(r 1 success 2026-11-22T04:17:00Z)]"
printf '[{"number":12,"title":"%s","body":"x"}]' "$TITLE" >"$CASE/gh/issues.json"
assert_green "23 cancelled nights over a 28-day-old success are unhealthy, not green" \
  --contains "nightly.yml: not running (no scheduled run finished with success or failure since 2026-11-22T04:17:00Z)" \
  --contains "updated issue #12 for nightly.yml" \
  -- check
assert_green "the open issue stays open" \
  --not-contains "issue close" \
  -- cat "$CASE/gh/calls.log"
assert_green "the body names the newest conclusive run and the newest run of any kind" \
  --contains "https://example.invalid/runs/1 " --contains "https://example.invalid/runs/120" \
  -- python3 -c 'import sys; print(open(sys.argv[1], encoding="utf-8").read())' "$CASE/gh/calls.log"

new_case cancelledlastnight
runs "[$(r 2 cancelled 2026-12-20T04:17:00Z),$(r 1 success 2026-12-19T04:17:00Z)]"
assert_green "one cancelled run last night over a success the night before is healthy" \
  --contains "nightly.yml: healthy" --not-contains "opened issue" \
  -- check

# ── not running ──────────────────────────────────────────────────────────────
new_case stopped
runs "[$(r 1 success 2026-12-16T04:17:00Z)]"
assert_green "a daily workflow whose newest scheduled run is 4 days old is not running" \
  --contains "nightly.yml: not running" --contains "opened issue for nightly.yml" \
  -- check
assert_green "the not-running issue says so" \
  --contains "not running" --contains "https://example.invalid/runs/1" \
  -- cat "$CASE/gh/created-body.txt"

new_case late
runs "[$(r 1 success 2026-12-18T04:17:00Z)]"
assert_green "2 days 8 hours since the last daily run is still inside interval + 2 days" \
  --contains "nightly.yml: healthy" \
  -- check

new_case never
runs "[]"
assert_green "a schedule that never ran is not running" \
  --contains "nightly.yml: not running" --contains "opened issue for nightly.yml" \
  -- check

new_case new
runs "[]"
printf '%s' '{"state":"active","created_at":"2026-12-19T00:00:00Z"}' >"$CASE/gh/wf-nightly.yml.json"
assert_green "a workflow added yesterday is not reported as not running" \
  --contains "nightly.yml: too new" --not-contains "opened issue" \
  -- check

new_case disabled
runs "[$(r 1 success 2026-12-20T04:17:00Z)]"
printf '%s' '{"state":"disabled_inactivity","created_at":"2026-01-01T00:00:00Z"}' >"$CASE/gh/wf-nightly.yml.json"
assert_green "a disabled workflow is not running whatever its last run" \
  --contains "nightly.yml: not running" --contains "disabled_inactivity" \
  -- check

new_case twocrons
cat >"$CASE/.github/workflows/nightly.yml" <<'YML'
name: Nightly
on:
  schedule:
    - cron: '0 7 * * 1'
    - cron: 0 * * * * # unquoted
jobs: {}
YML
runs "[$(r 1 success 2026-12-17T07:00:00Z)]"
assert_green "the most frequent cron sets the interval: hourly + weekly, 3 days silent = not running" \
  --contains "nightly.yml: not running" \
  -- check

new_case flowstyle
cat >"$CASE/.github/workflows/flow.yml" <<'YML'
name: Flow
on:
  schedule: [{ cron: '0 1 * * *' }]
jobs: {}
YML
runs "[$(r 1 success 2026-12-20T04:17:00Z)]"
printf '[{"number":15,"title":"Scheduled workflow unhealthy: flow.yml","body":"x"}]' >"$CASE/gh/issues.json"
assert_red "a schedule: key this check cannot read is an error, not an unmonitored workflow" \
  --contains "::error::" --contains "flow.yml" --contains "nightly.yml: healthy" \
  -- check
assert_green "the issue of a workflow whose schedule could not be read stays open" \
  --not-contains "issue close 15" \
  -- cat "$CASE/gh/calls.log"

new_case orphan
runs "[$(r 1 success 2026-12-20T04:17:00Z)]"
printf '[{"number":12,"title":"%s","body":"x"},{"number":13,"title":"Scheduled workflow unhealthy: gone.yml","body":"x"},{"number":14,"title":"Something else: gone.yml","body":"x"}]' "$TITLE" >"$CASE/gh/issues.json"
assert_green "an open issue for a workflow no longer scheduled is closed" \
  --contains "closed issue #13 for gone.yml (no longer scheduled)" --contains "closed issue #12 for nightly.yml" \
  -- check
assert_green "the close says why; an issue with another title form is left alone" \
  --contains "issue close 13 --repo acme/telemetry --comment" --contains "no longer scheduled" \
  --not-contains "issue close 14" \
  -- cat "$CASE/gh/calls.log"

# ── a failed GitHub call makes the run red and touches no issue ──────────────
new_case apifail
runs "[$(r 1 failure 2026-12-10T04:17:00Z)]"
touch "$CASE/gh/fail-runs-nightly.yml"
printf '[{"number":12,"title":"%s","body":"x"}]' "$TITLE" >"$CASE/gh/issues.json"
assert_red "a failed run-list call is an error" \
  --contains "::error::" --contains "nightly.yml" \
  -- check
assert_green "after a failed read nothing is opened, edited or closed (the workflow is still discovered)" \
  --not-contains "issue close" --not-contains "issue create" --not-contains "issue edit" \
  -- cat "$CASE/gh/calls.log"

new_case metafail
runs "[$(r 1 success 2026-12-20T04:17:00Z)]"
rm -f "$CASE/gh/wf-nightly.yml.json"
assert_red "a failed workflow-metadata call is an error" --contains "::error::" -- check

new_case issuesfail
runs "[$(r 1 failure 2026-12-10T04:17:00Z)]"
touch "$CASE/gh/fail-issues"
assert_red "a failed issue-list call is an error" --contains "::error::" -- check

new_case writefail
runs "[$(r 1 failure 2026-12-10T04:17:00Z)]"
touch "$CASE/gh/fail-write"
assert_red "a failed issue write is an error" --contains "::error::" -- check

new_case none
rm -f "$CASE/.github/workflows/nightly.yml"
assert_red "no scheduled workflow found is an error, not an all-clear" \
  --contains "::error::" \
  -- check

# ── a run by hand prints the verdict and writes no issue ──────────────────────
# Red for more than 2 days, an open issue for a workflow that is gone: a real
# run would open one issue and close the other. A dry run touches neither.
dry_case() {
  new_case "$1"
  runs "[$(r 2 failure 2026-12-20T04:17:00Z),$(r 1 failure 2026-12-10T04:17:00Z)]"
  printf '[{"number":13,"title":"Scheduled workflow unhealthy: gone.yml","body":"x"}]' >"$CASE/gh/issues.json"
}
no_issue_calls() { # the run list was read (non-empty log), and no issue or label call was made
  [ -s "$CASE/gh/calls.log" ] || { echo "FAIL: calls.log is empty: nothing was read"; return 1; }
  cat "$CASE/gh/calls.log"
}
dry_case dry-local
assert_green "outside GitHub Actions: verdict printed, dry run, exit 0" \
  --contains "nightly.yml: red since 2026-12-10T04:17:00Z" \
  --contains "dry run (outside GitHub Actions): no issue was read or written" --contains "EXIT=0" \
  -- check_env - acme/telemetry
assert_green "outside GitHub Actions: no issue or label call" \
  --contains "run list" --not-contains "issue " --not-contains "label " -- no_issue_calls
dry_case dry-flag
assert_green "--dry-run inside GitHub Actions: verdict printed, exit 0" \
  --contains "nightly.yml: red since" --contains "dry run (--dry-run)" --contains "EXIT=0" \
  -- check_env true acme/telemetry --dry-run
assert_green "--dry-run: no issue or label call" \
  --contains "run list" --not-contains "issue " --not-contains "label " -- no_issue_calls
dry_case dry-noalert
assert_green "no ALERT_REPO outside GitHub Actions: verdict printed, exit 0" \
  --contains "nightly.yml: red since" --contains "dry run (outside GitHub Actions)" --contains "EXIT=0" \
  -- check_env - ""
dry_case dry-noalert-actions
assert_red "no ALERT_REPO inside GitHub Actions: verdict printed, then exit 2" \
  --contains "nightly.yml: red since" --contains "dry run (no ALERT_REPO)" \
  --contains "ALERT_REPO is required in GitHub Actions" --contains "EXIT=2" \
  -- check_env true ""
assert_green "no ALERT_REPO inside GitHub Actions: no issue or label call" \
  --contains "run list" --not-contains "issue " --not-contains "label " -- no_issue_calls
dry_case dry-badarg
assert_red "an unknown argument is a usage error" --contains "usage:" --contains "EXIT=2" \
  -- check_env true acme/telemetry --dryrun
dry_case real-in-actions
assert_green "control: inside GitHub Actions with ALERT_REPO the same state writes issues" \
  --contains "opened issue for nightly.yml" --contains "closed issue #13 for gone.yml" --contains "EXIT=0" \
  -- check_env true acme/telemetry

# ── the real host: audit-nightly.yml runs the check with the right env ───────
# Line-based, like the other workflow guards. Each mutation below removes or
# swaps one line in a temp copy and must turn the check red.
cat >"$WS/host-check.py" <<'PY'
import re, sys
lines = open(sys.argv[1], encoding="utf-8").read().splitlines()
errors = []
run = [i for i, l in enumerate(lines) if re.match(r"^\s+run: python3 scripts/devops/check-scheduled-workflows\.py\s*$", l)]
if len(run) != 1:
    sys.exit("FAIL: no step runs scripts/devops/check-scheduled-workflows.py")
start = run[0]
while not re.match(r"^      - ", lines[start]):
    start -= 1
end = start + 1
while end < len(lines) and not re.match(r"^      - |^  \S|^\S", lines[end]):
    end += 1
step = {m.group(1): m.group(2).strip() for m in (re.match(r"^\s+-?\s*([A-Za-z_]+):\s*(.*)$", l) for l in lines[start:end]) if m}
if step.get("if") != "always()":
    errors.append("the step needs `if: always()`: without it a red earlier step skips it")
want = {
    "REPO": "${{ github.repository }}",
    "ALERT_REPO": "${{ steps.channel.outputs.repo }}",
    "READ_TOKEN": "${{ github.token }}",
    "GH_TOKEN": "${{ steps.channel.outputs.use_pat == 'true' && secrets.TELEMETRY_ISSUES_PAT || github.token }}",
}
for key, value in want.items():
    if step.get(key) != value:
        errors.append(f"env {key} must be {value}, found {step.get(key)!r}")
if "GITHUB_ACTIONS" in step:
    errors.append("the step env must not set GITHUB_ACTIONS: the check reads the runner's own value")
job_perms = [l.strip() for l in lines[:start] if re.match(r"^      [a-z-]+: (read|write)", l)]
if "actions: read" not in job_perms:
    errors.append("the job needs `actions: read` to read the scheduled runs")
for e in errors:
    print("FAIL:", e)
print("host OK" if not errors else f"{len(errors)} problem(s)")
sys.exit(1 if errors else 0)
PY
HOST="$REPO_ROOT/.github/workflows/audit-nightly.yml"
assert_green "the real audit-nightly.yml runs the check with the right if, env and permission" \
  --contains "host OK" \
  -- python3 "$WS/host-check.py" "$HOST"

mutate() { # mutate <name> <sed expression>: a temp copy of the host with one change
  sed "$2" "$HOST" >"$WS/host-$1.yml"
  printf '%s' "$WS/host-$1.yml"
}
assert_red "host check: the step removed" --contains "no step runs" \
  -- python3 "$WS/host-check.py" "$(mutate norun '/run: python3 scripts\/devops\/check-scheduled-workflows.py/d')"
assert_red "host check: if: always() removed" --contains "if: always()" \
  -- python3 "$WS/host-check.py" "$(mutate noif '/^        id: schedule_health/{n;d;}')"
assert_red "host check: actions: read removed" --contains "actions: read" \
  -- python3 "$WS/host-check.py" "$(mutate noactions '/^      actions: read/d')"
for key in REPO ALERT_REPO READ_TOKEN GH_TOKEN; do
  assert_red "host check: env $key removed" --contains "env $key must be" \
    -- python3 "$WS/host-check.py" "$(mutate "no$key" "/- name: Scheduled workflow health/,/run: python3/{/^          $key: /d;}")"
done
python3 - "$HOST" "$WS/host-swap.yml" <<'PY'
import sys
s = open(sys.argv[1], encoding="utf-8").read()
read = "          READ_TOKEN: ${{ github.token }}\n"
gh = "          GH_TOKEN: ${{ steps.channel.outputs.use_pat == 'true' && secrets.TELEMETRY_ISSUES_PAT || github.token }}\n          READ_TOKEN"
head, tail = s.split("      - name: Scheduled workflow health", 1)
tail = tail.replace(gh, "          GH_TOKEN: ${{ github.token }}\n          READ_TOKEN", 1)
tail = tail.replace("          READ_TOKEN: ${{ github.token }}\n", "          READ_TOKEN: ${{ steps.channel.outputs.use_pat == 'true' && secrets.TELEMETRY_ISSUES_PAT || github.token }}\n", 1)
open(sys.argv[2], "w", encoding="utf-8").write(head + "      - name: Scheduled workflow health" + tail)
PY
assert_red "host check: READ_TOKEN and GH_TOKEN swapped" \
  --contains "env READ_TOKEN must be" --contains "env GH_TOKEN must be" \
  -- python3 "$WS/host-check.py" "$WS/host-swap.yml"
assert_red "host check: a GITHUB_ACTIONS key in the step env" --contains "must not set GITHUB_ACTIONS" \
  -- python3 "$WS/host-check.py" "$(mutate ghactions '/- name: Scheduled workflow health/,/run: python3/{s/^\(          READ_TOKEN: .*\)$/\1\n          GITHUB_ACTIONS: ""/;}')"

# ── the issue label is declared in labels.yml ────────────────────────────────
# A labels-sync.yml run with `delete-undeclared` deletes undeclared labels: an
# undeclared one would vanish from the fallback repo, and the next run would open
# a duplicate issue. The same holds for every default label of post-merge-alert.sh
# (`LABEL="${LABEL:-x}"`), which alerts through the same fallback channel (audit J7).
cat >"$WS/label-check.py" <<'PY'
import re, sys
script, alert, labels_yml = (open(p, encoding="utf-8").read() for p in sys.argv[1:4])
used = re.findall(r'^LABEL = "([^"]+)"', script, re.M)
kinds = re.findall(r'LABEL="\$\{LABEL:-([^}]+)\}"', alert)
declared = re.findall(r"^- name: (\S+)\s*$", labels_yml, re.M)
print(f"labels checked: {len(used)} script + {len(kinds)} post-merge-alert defaults")
missing = [l for l in used + kinds if l not in declared]
if not used or not kinds:
    print("FAIL: no label read (the pattern no longer matches)")
    sys.exit(1)
print("FAIL: label(s) not in labels.yml: " + ", ".join(missing) if missing else "all labels declared")
sys.exit(1 if missing else 0)
PY
LABELS="$REPO_ROOT/.github/labels.yml"
ALERT_SH="$GUARD_DIR/post-merge-alert.sh"
assert_green "the script's and post-merge-alert.sh's issue labels are declared in .github/labels.yml" \
  --contains "all labels declared" --contains "1 script + " \
  -- python3 "$WS/label-check.py" "$GUARD_DIR/check-scheduled-workflows.py" "$ALERT_SH" "$LABELS"
grep -v "^- name: scheduled-workflow-health" "$LABELS" >"$WS/labels-missing.yml"
assert_red "label check: the script's declaration removed" --contains "not in labels.yml: scheduled-workflow-health" \
  -- python3 "$WS/label-check.py" "$GUARD_DIR/check-scheduled-workflows.py" "$ALERT_SH" "$WS/labels-missing.yml"
grep -v "^- name: backup-stale" "$LABELS" >"$WS/labels-no-backup.yml"
assert_red "label check: a post-merge-alert kind's declaration removed" --contains "not in labels.yml: backup-stale" \
  -- python3 "$WS/label-check.py" "$GUARD_DIR/check-scheduled-workflows.py" "$ALERT_SH" "$WS/labels-no-backup.yml"
sed 's/LABEL="\${LABEL:-/LABEL="${LBL:-/' "$ALERT_SH" >"$WS/alert-renamed.sh"
assert_red "label check: post-merge-alert defaults unreadable -> red, not a silent pass" \
  --contains "no label read" \
  -- python3 "$WS/label-check.py" "$GUARD_DIR/check-scheduled-workflows.py" "$WS/alert-renamed.sh" "$LABELS"

# The same for the labels the workflows set themselves in this repository.
cat >"$WS/workflow-labels.py" <<'PY'
import glob, re, sys
used = set()
for path in glob.glob(sys.argv[1] + "/*.yml"):
    text = open(path, encoding="utf-8").read()
    used |= set(re.findall(r"labels: \['([^']+)'\]", text))
    used |= set(re.findall(r'gh label create "([^"$]+)" --repo "\$REPO"', text))
declared = re.findall(r"^- name: (\S+)\s*$", open(sys.argv[2], encoding="utf-8").read(), re.M)
print(f"labels set by workflows: {len(used)}")
missing = sorted(used - set(declared))
print("FAIL: not in labels.yml: " + ", ".join(missing) if missing else "all declared")
sys.exit(1 if missing or not used else 0)
PY
WF="$REPO_ROOT/.github/workflows"
assert_green "every label a workflow sets in this repository is declared" --contains "labels set by workflows: 4" \
  -- python3 "$WS/workflow-labels.py" "$WF" "$LABELS"
grep -v "^- name: needs-guard-test" "$LABELS" >"$WS/labels-no-guard.yml"
assert_red "workflow labels: a declaration removed" --contains "not in labels.yml: needs-guard-test" \
  -- python3 "$WS/workflow-labels.py" "$WF" "$WS/labels-no-guard.yml"

# ── a merge that changes labels.yml applies it, and deletes nothing ──────────
cat >"$WS/sync-check.py" <<'PY'
import re, sys
sync, auto, owner = (open(p, encoding="utf-8").read() for p in sys.argv[1:4])
problems = []
if not re.search(r"^  push:\n    branches: \[main\]\n    paths:\n      - '\.github/labels\.yml'$", sync, re.M):
    problems.append("no push trigger on the label list")
if "skip-delete: ${{ !inputs.delete-undeclared }}" not in sync or not re.search(
    r"      delete-undeclared:\n(?:        .*\n)*?        default: false\n", sync):
    problems.append("the sync can delete a label nobody asked it to delete")
if "&& '-refused' || inputs.dry-run && '-dry-run' || '' }}" not in sync:
    problems.append("a dry run shares the group of a real sync")
dispatch = 'gh workflow run labels-sync.yml --repo "$REPO" --ref main -f dry-run=false'
for name, text in (("auto-merge-on-label.yml", auto), ("owner-verdict-merge.yml", owner)):
    calls = [l for l in text.splitlines() if "run labels-sync.yml --repo" in l]
    if len(calls) != 1 or dispatch not in calls[0] or "delete-undeclared" in calls[0]:
        problems.append(f"{name} does not dispatch the sync after a bot merge")
print("; ".join(problems) or "label sync wired")
sys.exit(1 if problems else 0)
PY
assert_green "the label sync runs after every merge that changes the list" --contains "label sync wired" \
  -- python3 "$WS/sync-check.py" "$WF/labels-sync.yml" "$WF/auto-merge-on-label.yml" "$WF/owner-verdict-merge.yml"
sed 's/!inputs.delete-undeclared/false/' "$WF/labels-sync.yml" >"$WS/sync-deletes.yml"
assert_red "label sync: deleting by default" --contains "can delete a label" \
  -- python3 "$WS/sync-check.py" "$WS/sync-deletes.yml" "$WF/auto-merge-on-label.yml" "$WF/owner-verdict-merge.yml"
# One run at most waits in a concurrency group, and a newer one replaces it.
sed "s/ || inputs.dry-run && '-dry-run'//" "$WF/labels-sync.yml" >"$WS/sync-one-group.yml"
assert_red "label sync: a dry run in the group of the real syncs" --contains "a dry run shares the group" \
  -- python3 "$WS/sync-check.py" "$WS/sync-one-group.yml" "$WF/auto-merge-on-label.yml" "$WF/owner-verdict-merge.yml"
sed '/^  push:/,/labels.yml/d' "$WF/labels-sync.yml" >"$WS/sync-by-hand.yml"
assert_red "label sync: the push trigger removed" --contains "no push trigger" \
  -- python3 "$WS/sync-check.py" "$WS/sync-by-hand.yml" "$WF/auto-merge-on-label.yml" "$WF/owner-verdict-merge.yml"
sed 's/-f dry-run=false//' "$WF/owner-verdict-merge.yml" >"$WS/owner-dry.yml"
assert_red "label sync: a merge workflow dispatches only a dry run" --contains "owner-verdict-merge.yml does not dispatch" \
  -- python3 "$WS/sync-check.py" "$WF/labels-sync.yml" "$WF/auto-merge-on-label.yml" "$WS/owner-dry.yml"

# --- telemetry digest: a missing route is a failure, never a quiet green run --
# Runs the real "Fetch ... digest" steps with a curl that only prints a status.
cat >"$WS/fetch-steps.py" <<'PY'
import re, sys, textwrap
text = open(sys.argv[1], encoding="utf-8").read()
steps = re.findall(r"\n      - name: (Fetch [^\n]*digest)\n(.*?)(?=\n      - name: |\n      #|\Z)", text, re.S)
if len(steps) != 3:
    sys.exit(f"expected 3 fetch steps, found {len(steps)}")
name, body = steps[int(sys.argv[2])]
print(textwrap.dedent(body.split("        run: |\n", 1)[1]))
PY
mkdir -p "$WS/fakebin"
printf '#!/usr/bin/env bash\nprintf %%s "$FAKE_HTTP_CODE"\n' >"$WS/fakebin/curl"
# macOS has no `date -d`. Where it works, the steps run the real one.
date -u -d '-24 hours' >/dev/null 2>&1 || printf '#!/usr/bin/env bash\necho 2026-12-01\n' >"$WS/fakebin/date"
chmod +x "$WS/fakebin/"*
for i in 0 1 2; do
  python3 "$WS/fetch-steps.py" "$WF/telemetry-digest.yml" "$i" >"$WS/fetch-$i.sh" || printf 'exit 99\n' >"$WS/fetch-$i.sh"
  : >"$WS/fetch-out"
  assert_red "telemetry digest, fetch step $i: a 404 fails the run" --contains "http_code=404" --contains "::error::" \
    -- env PATH="$WS/fakebin:$PATH" FAKE_HTTP_CODE=404 TOKEN=x DIGEST_URL=https://example.test GITHUB_OUTPUT="$WS/fetch-out" \
    bash -e "$WS/fetch-$i.sh"
  assert_green "telemetry digest, fetch step $i: a 200 passes" --contains "http_code=200" \
    -- env PATH="$WS/fakebin:$PATH" FAKE_HTTP_CODE=200 TOKEN=x DIGEST_URL=https://example.test GITHUB_OUTPUT="$WS/fetch-out" \
    bash -e "$WS/fetch-$i.sh"
done

guard_test_summary "test-check-scheduled-workflows.sh"
