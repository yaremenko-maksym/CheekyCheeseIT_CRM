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
  REPO=acme/app ALERT_REPO=acme/telemetry NOW_EPOCH="$NOW" \
    GH_CMD="python3 $FAKE_GH" FAKE_GH_DIR="$(native "$CASE/gh")" \
    python3 "$CASE/scripts/devops/check-scheduled-workflows.py"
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
printf '[{"number":12,"title":"%s","body":"x"}]' "$TITLE" >"$CASE/gh/issues.json"
assert_green "only cancelled / skipped runs: no verdict" \
  --contains "nightly.yml: no verdict" \
  -- check
assert_green "no verdict neither opens nor closes" \
  --not-contains "issue close" --not-contains "issue create" --not-contains "issue edit" \
  -- cat "$CASE/gh/calls.log"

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
assert_red "a schedule: key this check cannot read is an error, not an unmonitored workflow" \
  --contains "::error::" --contains "flow.yml" --contains "nightly.yml: healthy" \
  -- check

# ── a failed GitHub call makes the run red and touches no issue ──────────────
new_case apifail
runs "[$(r 1 failure 2026-12-10T04:17:00Z)]"
touch "$CASE/gh/fail-runs-nightly.yml"
printf '[{"number":12,"title":"%s","body":"x"}]' "$TITLE" >"$CASE/gh/issues.json"
assert_red "a failed run-list call is an error" \
  --contains "::error::" --contains "nightly.yml" \
  -- check
assert_green "after a failed read nothing is opened, edited or closed" \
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

guard_test_summary "test-check-scheduled-workflows.sh"
